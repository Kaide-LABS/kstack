// Implements PHASE_1_SPEC.md §6.1
//
// The single sanctioned child-process wrapper. This is the ONLY module in the codebase permitted
// to import `node:child_process` -- boundary/reviewer tooling greps for it and fails any other
// file that imports this module directly (PHASE_1_SPEC.md §8 acceptance check #8).
//
// Windows note (AUTONOMOUS CRITIQUE adjustment, see the executor's handoff): npm's global install
// mechanism on Windows publishes CLI tools (including both provider CLIs this project drives) as
// `.cmd` launcher shims, not `.exe` files. Node's `child_process.spawn` cannot execute a `.cmd`/
// `.bat` file at all when `shell: false` -- it fails with `ENOENT` regardless of whether the
// command is genuinely on PATH -- which is a real, OS-level limitation, not a bug in this file
// [observed locally: `spawn("claude", ["--version"], { shell: false })` -> `ENOENT`, while `where
// claude` resolves it to `...\npm\claude.cmd`]. `shell: false` for the primary spawn stays exactly
// as specified (arguments are never handed to a shell for metacharacter interpretation). The
// narrow fallback below only engages when that primary spawn fails with `ENOENT` on `win32`, and
// relaunches through `cmd.exe /d /s /v:OFF /c` -- so the fallback lets cmd.exe do its own
// PATH+PATHEXT resolution (finding the `.cmd` shim, exactly as a human typing the same command at
// a prompt would) without reintroducing shell-injection risk through argument content.
//
// Why the fallback builds the command line itself (bug fix; see `buildWindowsCmdRelaunch`): the
// fallback originally passed `["/d", "/s", "/c", command, ...args]` as a normal argv array with
// `shell: false`, and simply *refused* to engage whenever any argument contained one of
// `& | < > ^ % " \r \n`. Both halves of that were wrong for arguments containing `"`:
//
//   * Node/libuv quote an argv array using the MSVCRT/`CommandLineToArgvW` convention, in which an
//     embedded quote is escaped as `\"`. cmd.exe has never understood `\"` -- it is a *different*
//     grammar, and it tracks quote state by counting raw `"` characters. Handing a `\"`-escaped
//     line to `cmd /c` therefore desynchronises cmd's quote parity, which is precisely the
//     dialect mismatch behind CVE-2024-27980 / CVE-2024-24576 ("BatBadBut").
//   * The blanket refusal meant the `codex` adapter -- whose `-c key="value"` config overrides
//     unavoidably contain literal `"` (Codex's own documented override syntax) -- could never be
//     relaunched at all, so every real Codex turn failed with `ENOENT` on Windows while
//     `doctor --providers` still reported it healthy (its preflight probes use unquoted args).
//
// The fix builds the full cmd.exe command line as one correctly-escaped string and spawns it with
// `windowsVerbatimArguments: true`, bypassing libuv's argv quoting entirely. See
// `quoteForWindowsCommandLine` for the escaping rule and `CMD_IRREDUCIBLY_UNSAFE_CHARS` for the
// (now much narrower, but still genuinely fail-safe) set of characters the fallback still refuses.
//
// exitCode:null caveat on the fallback path (disclosed in Step 12's adversarial review, approved
// commit e389620): PHASE_1_SPEC.md §6.1's contract that a spawn error resolves with
// `exitCode: null` describes the non-Windows-fallback path. When the cmd.exe relaunch above
// engages and the underlying command genuinely isn't found by cmd.exe's own PATH+PATHEXT
// resolution either, the result comes from cmd.exe's own `close` event, not from a second spawn
// error -- so `exitCode` is cmd.exe's real (non-null) exit code, observed on this machine as `1`.
// That is the same code some legitimate business-logic outcomes already use elsewhere in this
// codebase (e.g. `codex login status` returning `1` for "not logged in"), and there is no
// reliable, locale-independent numeric signal to tell the two apart; parsing cmd.exe's own
// (potentially localized) stderr text to disambiguate would be exactly the non-deterministic
// heuristic the I2 invariant (PRD §7) forbids, so this file does not attempt it. This is a
// documented, deliberate, narrower exception to §6.1 on Windows, not an oversight. Any caller
// that needs a reliable "is this CLI even installed" signal on Windows must not rely on
// `exitCode === null` specifically -- treat any non-zero exit code as the failure signal, which
// every current caller already does.
//
// A bare name is now resolved here first (`planStart`), so a shim is started through cmd.exe directly, by its full path, and a name that is on no
// PATH folder resolves with `exitCode: null`. The ENOENT relaunch is left for a command given as a path without its extension.

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";
import { RunCancelledError } from "../domain/errors.ts";
import { descendantsOf, listProcessTable } from "./process-tree.ts";
import type { ActivityEvent, ActivityKind, NewsForm, NoProgressStop, OutputKeeper, ProcessStop, RawInvocationResult } from "../domain/run.ts";
import { markedForBuild, NO_FETCHING, NO_MONITOR, missingHistory, switchesFor, withGitSettings, withSafeOptions } from "./git-switches.ts";
import type { GitSwitches } from "./git-switches.ts";
import { childEnvironment, findProgram, isFullPath, trustedFolders, windowsProgram } from "./program-path.ts";

// ---- cancellation ----------------------------------------------------------------------------------------------------------------
// A run is cancelled from outside the pipeline (osa_cancel), and the pipeline has no signal parameter threaded through its dozens of call
// sites. Instead the job runs inside `runCancelScope`, and every `runProcess` started within that async context watches the scope's signal:
// on abort it kills its child's whole process tree, and any spawn attempted after the abort throws `RunCancelledError`, so the pipeline
// unwinds at its next step rather than starting more work.
const cancelScope = new AsyncLocalStorage<AbortSignal>();

/** Runs `fn` so that every child process it starts is stopped when `signal` aborts. */
export function runCancelScope<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  return cancelScope.run(signal, fn);
}

/** True when the surrounding run has been cancelled (outside a cancel scope: always false). */
export function currentRunCancelled(): boolean {
  return cancelScope.getStore()?.aborted === true;
}

/**
 * Runs `fn` with the surrounding cancel scope exited, so a process it starts is not refused for the run having been cancelled. For READS made
 * after a cancelled child is already dead (git rev-parse / rev-list to close a cut-off turn's ledger entry), never for anything that writes or
 * starts new work. The process's own hard timeout (`timeoutMs`) still applies; only the abort-on-cancel link is absent.
 */
export function outsideCancelScope<T>(fn: () => Promise<T>): Promise<T> {
  return cancelScope.exit(fn);
}

const wholeCommits = new AsyncLocalStorage<true>();

/** Runs `fn` so that a commit KStack makes itself (`commitPaths`, `stageAllAndCommit`, `commitEmpty`) is finished once it has begun, also when the run is cancelled meanwhile: a git process killed part-way leaves `.git/index.lock` behind. */
export function runWithWholeCommits<T>(fn: () => Promise<T>): Promise<T> {
  return wholeCommits.run(true, fn);
}

/** How long a git command that writes may go on after its run was cancelled. */
const GIT_FINISH_MS = 10_000;
/**
 * Runs one short git command that writes. When the run is cancelled meanwhile it has {@link GIT_FINISH_MS} to finish, and is stopped only then: killed in the
 * middle of writing a branch, git leaves `<branch>.lock` behind and refuses that name ever after. A run that is cancelled already starts nothing.
 */
export async function runToItsEnd<T>(command: () => Promise<T>): Promise<T> {
  const outer = cancelScope.getStore();
  if (outer === undefined || outer.aborted) return command();
  const own = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const onAbort = (): void => void (timer = setTimeout(() => own.abort(), GIT_FINISH_MS));
  outer.addEventListener("abort", onAbort, { once: true });
  try {
    return await cancelScope.run(own.signal, command);
  } finally {
    clearTimeout(timer);
    outer.removeEventListener("abort", onAbort);
  }
}

/** Whether the surrounding run asked for whole commits. */
export function commitsAreWhole(): boolean {
  return wholeCommits.getStore() === true;
}

// ---- the approval ----------------------------------------------------------------------------------------------------------------
// Until the person approved the build, git may start no program that the repository itself names, and fetch nothing (src/util/git-switches.ts).
// Outside of these scopes there was no approval.
const approval = new AsyncLocalStorage<{ given: boolean }>();

/** Runs `fn` as work before the approval, until something in it calls {@link giveApproval}. */
export function beforeApproval<T>(fn: () => Promise<T>): Promise<T> {
  return approval.run({ given: false }, fn);
}

/** Runs `fn`, a build the person has approved or started themselves. */
export function afterApproval<T>(fn: () => Promise<T>): Promise<T> {
  return approval.run({ given: true }, fn);
}

/** The person approved the build of the surrounding {@link beforeApproval}. */
export function giveApproval(): void {
  const state = approval.getStore();
  if (state !== undefined) state.given = true;
}

export function approvalGiven(): boolean {
  return approval.getStore()?.given === true;
}

/** The cancel signal of the surrounding run, or undefined outside a cancel scope. Reads only: it changes nothing and starts nothing. */
export function currentRunSignal(): AbortSignal | undefined {
  return cancelScope.getStore();
}

/**
 * Waits `ms`, but rejects with `RunCancelledError` the moment the surrounding run is cancelled (or immediately if it already was), so a
 * back-off wait never delays `osa_cancel`. Outside a cancel scope it is a plain timer.
 */
export function cancellableSleep(ms: number): Promise<void> {
  const signal = cancelScope.getStore();
  const cancelled = (): RunCancelledError => new RunCancelledError("The run was cancelled; no further attempt was made.");
  if (signal?.aborted === true) return Promise.reject(cancelled());
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(cancelled());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** How often KStack looks whether a tool that has ended left something in its group. */
const GROUP_LOOK_MS = 100;

interface LedGroup {
  /** Signals the whole group. False when nothing of ours can be in it any more; nobody is signalled then. */
  signal(sig: NodeJS.Signals): boolean;
  /** Stops looking after the group: the call is over. */
  leave(): void;
}

/**
 * The process group a child leads (Mac and Linux). Once the child has ended and nobody is left in its group, the system may give the number to any other
 * program, while something that left the group can still keep the call open. So from that moment on the number is never signalled again, and `empty` is called.
 */
function groupLedBy(child: ChildProcess, empty: () => void = () => undefined): LedGroup {
  let ours = child.pid !== undefined && process.platform !== "win32";
  let timer: NodeJS.Timeout | undefined;
  const send = (sig: NodeJS.Signals | 0): boolean => {
    if (!ours) return false;
    try {
      return process.kill(-(child.pid as number), sig);
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "EPERM";
    }
  };
  const look = (): void => {
    if (send(0)) {
      timer = setTimeout(look, GROUP_LOOK_MS).unref();
      return;
    }
    ours = false;
    empty();
  };
  child.once("exit", look);
  return { signal: send, leave: () => clearTimeout(timer) };
}

/** Whether a child has ended: its number may be another program's then. */
const hasEnded = (child: ChildProcess): boolean => child.exitCode !== null || child.signalCode !== null;

/**
 * Kills the group of an AI call when KStack ends in any way, also by force: a shell waits for the end of a pipe only KStack holds. Without a group of its own
 * the call got a terminal's Ctrl+C, and died with KStack when both were killed at once; that must stay so. Returns what sends the shell away.
 */
function guardGroup(child: ChildProcess): () => void {
  if (child.pid === undefined) return () => undefined;
  const guard = spawn("/bin/sh", ["-c", 'read -r _; kill -9 -"$1"', "kstack-guard", String(child.pid)], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
  guard.on("error", () => undefined);
  guard.stdin.on("error", () => undefined);
  guard.unref();
  (guard.stdin as unknown as { unref(): void }).unref();
  return () => void guard.kill("SIGKILL");
}

let doubtfulStops = 0;
/**
 * How many children that had to be stopped may have left something running: they have not ended yet, or nothing could tell what they had started outside their
 * group. Who asks for a stop compares the number before and after it, and says "stopped" only when it is the same.
 */
export function stopsInDoubt(): number {
  return doubtfulStops;
}

/**
 * Stops a child and everything it started. On Windows the provider CLIs run under a `cmd.exe` shim, and `child.kill()` ends only the shim,
 * leaving the real process running, so the tree is taken down with `taskkill /T /F`. Elsewhere a provider CLI can be a launcher too (npm's `codex` starts
 * the real program as its child). With `group` the child leads a group, which is killed whole. Its descendants are also read from the process table while
 * they are still linked to it: without a group that is the only way to them, with one it finds those that left it. `unsure` is called when that failed.
 * Of a child that has ended only the group is left to signal: nothing is linked to it any more, and its number may be another program's.
 */
function killProcessTree(child: ChildProcess, group: LedGroup | null = null, unsure: () => void = () => undefined): void {
  if (hasEnded(child)) {
    group?.signal("SIGKILL");
    return;
  }
  if (process.platform === "win32" && child.pid !== undefined) {
    try {
      spawn(windowsProgram("taskkill.exe"), ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => {
        unsure();
        child.kill("SIGKILL");
      });
    } catch {
      unsure();
      child.kill("SIGKILL");
    }
    return;
  }
  const root = child.pid;
  if (root === undefined) {
    child.kill("SIGKILL");
    return;
  }
  // A process list that does not answer must not keep the child alive: then only the child, or its group, is stopped.
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<{ readonly error: string }>((resolve) => {
    timer = setTimeout(() => resolve({ error: "the process list did not answer in time" }), KILL_LIST_WAIT_MS);
  });
  void Promise.race([outsideCancelScope(listProcessTable), late])
    .finally(() => clearTimeout(timer))
    .then((table) => {
      if ("rows" in table) return descendantsOf(root, table.rows, 1).map((d) => d.pid);
      unsure();
      return [];
    })
    .then((pids) => {
      group?.signal("SIGKILL");
      // The child may have ended while the table was read; its number is then not ours to signal, but `child.kill` knows that.
      child.kill("SIGKILL");
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    });
}

/** Options for {@link runProcess}. */
export interface RunProcessOptions {
  /** A path, or a bare name. A bare name is looked up by {@link planStart}, never by the system, so a program planted in the project is not started. */
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: string | null;
  /** Required: no default. A turn without an explicit timeout is precisely FM7 (PRD §9). */
  readonly timeoutMs: number;
  /** Default 10_000_000 bytes, applied independently to stdout and stderr. */
  readonly maxOutputBytes?: number;
  /**
   * Never relaunch through `cmd.exe` when the command is not found. For native executables at a fixed path (trim-1,
   * codebase-memory-mcp): there is no `.cmd` shim to resolve, and "no shell, ever" is then literally true.
   */
  readonly noShellFallback?: boolean;
  /**
   * Activity watchdog for a build turn. When set, `timeoutMs` is the hard ceiling: the process is stopped only after `stallMs` with no
   * sign of life (output, or evidence from a probe), or when the ceiling is reached, and its whole process tree is killed. Absent = the
   * fixed-timeout path, unchanged.
   */
  readonly activity?: ActivityMonitorOptions;
  /**
   * Fixed-timeout path only: a timeout or a cancel kills the whole process tree (the process group on POSIX, `taskkill /T` on Windows)
   * instead of the direct child alone. Off by default, so every existing caller keeps its behaviour.
   */
  readonly killTree?: boolean;
  /**
   * Fixed-timeout path, inside a cancel scope, on POSIX: the child leads a process group of its own, so a stop reaches everything it started without a list of
   * processes. For AI calls. Outside a cancel scope nobody can stop the call but the terminal, and it stays in the terminal's group.
   */
  readonly ownGroup?: boolean;
  /** Spawn with `windowsVerbatimArguments`: only for a `cmd.exe` line built by {@link buildWindowsCmdRelaunch}. */
  readonly windowsVerbatimArguments?: boolean;
  /**
   * The project's own test or install command, which the person approved. It may rightly run programs of the project, so PATH and the environment are
   * left as they are. The working folder itself is still not searched for a bare name.
   */
  readonly projectCommand?: boolean;
  /**
   * A turn after the person approved the build: the child keeps the PATH entries that lead into the project (an active virtual environment), as long as
   * they are full paths. The program itself is still not taken from there. Everything else gets a PATH without them.
   */
  readonly keepProjectPath?: boolean;
  /** An AI tool before the approval: the git it starts gets the settings that KStack's own git calls get then. */
  readonly guardGit?: boolean;
  /**
   * Returns stdout byte for byte: each byte becomes one character (latin1), so a binary blob is not mangled by UTF-8 decoding. The caller turns the
   * string back into bytes with `Buffer.from(stdout, "latin1")`. Off by default: stdout is UTF-8 text.
   */
  readonly binaryStdout?: boolean;
  /** Told each chunk of stdout as it arrives (read-only; the live turn monitor). A throw is swallowed and never affects the process or its result. */
  readonly onStdout?: (chunk: Buffer) => void;
  /** The same for stderr. */
  readonly onStderr?: (chunk: Buffer) => void;
  /**
   * `args` ask the program to report while it works. {@link onStdout} gets all of it; the result's `stdout`, the output limit and the activity watchdog see only
   * what the program would have printed without that. A program that refuses to report is started once more without being asked to.
   */
  readonly news?: NewsForm;
}

/** What a probe is told about the monitored process. */
export interface ProbeContext {
  readonly pid: number | undefined;
  /** True when the process was relaunched through the Windows `cmd.exe` shim, so the provider itself is a child of `cmd.exe`. */
  readonly viaCmdShim: boolean;
  readonly startedAt: number;
}

/** One probe's answer for one round. */
export type ProbeSample =
  /** A change against the previous fingerprint is activity; the first one is only the baseline. */
  | { readonly fingerprint: string; readonly detail: string }
  /**
   * Activity on every round it is returned. `childOnly` marks activity that is only the provider's child processes (the process-tree probe): `"cpu"`
   * when they just used CPU, `"churn"` when a command started or ended. Such activity keeps the turn alive, but only up to the no-progress windows
   * ({@link ActivityMonitorOptions.busyChildMs}, {@link ActivityMonitorOptions.churnChildMs}); without the mark the activity is real progress.
   */
  | { readonly busy: true; readonly detail: string; readonly childOnly?: "cpu" | "churn" }
  /**
   * Evidence that something is still there but no sign that it is working (child processes that used no CPU and started nothing new). It is not
   * activity, but while it is returned a stall is declared only after `idleChildMs` of silence instead of `stallMs`: an honest wait gets a longer
   * window, and a process left idle (a test watcher, a dev server, an open prompt) can no longer keep a turn alive until the hard ceiling.
   */
  | { readonly idle: true; readonly detail: string }
  /** No evidence; the text is kept for the failure message. */
  | { readonly error: string }
  /** No evidence. */
  | null;

/** A source of evidence that a monitored process is still working. Sampled once per poll round. */
export interface ActivityProbe {
  readonly kind: ActivityKind;
  sample(ctx: ProbeContext): Promise<ProbeSample>;
  /** PIDs to kill individually after the tree kill if still alive (process-tree probe only). */
  trackedPids?(): readonly number[];
  /** A sentence for the stop message when this probe has something worth telling the operator; null otherwise. Called once, at a stop. */
  summary?(): string | null;
}

const trackedPidProbes = new WeakSet<ActivityProbe>();

/**
 * Marks a probe whose `trackedPids()` are descendants of the monitored provider taken from its own process-table snapshot (the process-tree
 * probe). Only such probes may have PIDs killed at a stop: any other probe's PIDs could belong to an unrelated process.
 */
export function trustTrackedPids<T extends ActivityProbe>(probe: T): T {
  trackedPidProbes.add(probe);
  return probe;
}

/** Options of the activity watchdog ({@link RunProcessOptions.activity}). */
export interface ActivityMonitorOptions {
  readonly stallMs: number;
  /**
   * The stall window used while a probe reports idle child processes (see {@link ProbeSample}). Default {@link IDLE_CHILD_STALL_FACTOR} x `stallMs`;
   * never shorter than `stallMs`.
   */
  readonly idleChildMs?: number;
  readonly pollMs: number;
  /**
   * The no-progress window for child processes that only use CPU: when the only sign of life for this long is a busy child (no output, commit, file
   * change, session-log growth, and no command started or ended), the turn is stopped as a stall with `noProgress` set. Absent or 0 = off, and the
   * watchdog behaves exactly as it did before the window existed.
   */
  readonly busyChildMs?: number;
  /** The same window when children also started and ended commands: only output, a commit, a file change or session-log growth restarts it. Absent or 0 = off. */
  readonly churnChildMs?: number;
  readonly probes: readonly ActivityProbe[];
  /** Default `Date.now`. */
  readonly now?: () => number;
  /** How long after the tree kill the result is settled even if the output pipes never closed. Default 5000. */
  readonly killDrainMs?: number;
}

/** Calls the read-only stdout listener; whatever it throws is swallowed. */
function notifyStdout(listener: ((chunk: Buffer) => void) | undefined, chunk: Buffer): void {
  if (listener === undefined) return;
  try {
    listener(chunk);
  } catch {
    // a monitor must never break a run
  }
}

/** With idle child processes and no other sign of life, a turn gets this many stall windows before it is stopped as stalled. */
export const IDLE_CHILD_STALL_FACTOR = 3;

const DEFAULT_MAX_OUTPUT_BYTES = 10_000_000;
const DEFAULT_KILL_DRAIN_MS = 5000;
const TASKKILL_WAIT_MS = 10_000;
const MAX_PROBE_ERRORS = 3;
const MAX_PROBE_NOTES = 3;
const MAX_NO_PROGRESS_PIDS = 10;
const SIGKILL_GRACE_MS = 5000;
/** How long stopping a child waits for the list of processes (normally some milliseconds). */
const KILL_LIST_WAIT_MS = 1500;
/** How long the pipes of a child whose tree was killed may take to close. */
const KILL_DRAIN_MS = 1000;

/** What the two ways to start a process take: the caller's options, and what takes the news out of its output. */
type SpawnOptions = RunProcessOptions & { readonly keeper?: OutputKeeper };

/** The output of a process: all of it, or what its keeper kept, held to the same limit. */
function keptOf(keeper: OutputKeeper | undefined, chunks: readonly Buffer[], maxOutputBytes: number): Buffer {
  if (keeper === undefined) return Buffer.concat(chunks);
  const kept: Buffer[] = [];
  appendChunk(kept, keeper.end(), { bytes: 0, truncated: false }, maxOutputBytes, "stdout");
  return Buffer.concat(kept);
}

interface AccumState {
  readonly bytes: number;
  readonly truncated: boolean;
}

function appendChunk(
  chunks: Buffer[],
  chunk: Buffer,
  state: AccumState,
  maxOutputBytes: number,
  streamLabel: "stdout" | "stderr",
): AccumState {
  if (state.truncated) {
    return state;
  }
  if (state.bytes + chunk.length > maxOutputBytes) {
    const remaining = Math.max(0, maxOutputBytes - state.bytes);
    if (remaining > 0) {
      chunks.push(chunk.subarray(0, remaining));
    }
    chunks.push(Buffer.from(`\n...[${streamLabel} truncated at ${maxOutputBytes} bytes]...\n`, "utf8"));
    return { bytes: maxOutputBytes, truncated: true };
  }
  chunks.push(chunk);
  return { bytes: state.bytes + chunk.length, truncated: false };
}

/**
 * The characters that genuinely cannot be made safe inside a `cmd.exe /c` command line, and so are
 * still refused outright rather than escaped (fail-safe: refuse, don't guess). This is deliberately
 * much narrower than the blanket `[&|<>^%"\r\n]` blocklist it replaces -- `& | < > ^` and `"` are
 * now *correctly handled* by {@link quoteForWindowsCommandLine} instead of being rejected.
 *
 * Each remaining character was verified empirically on Windows 11 (26200) by round-tripping it
 * through a real `%*`-forwarding `.cmd` shim, which is the exact shape of the npm launcher shims
 * this fallback exists to reach:
 *
 *   * `%` -- cmd.exe performs `%VAR%` expansion *before* the quote/caret processing phase, so it
 *     happens even inside a fully quoted token and cannot be suppressed by any quoting this
 *     function can emit [observed: `pct-%PATH%-end` arrived as `pct-C:\Users\me\bin;...-end`].
 *     Rust's std works around this with a `%%cd:~,%` no-op-substring trick that depends on command
 *     extensions being enabled; this file refuses instead, which is strictly safer and needs no
 *     assumption about the inherited cmd.exe configuration.
 *   * `\r` / `\n` -- terminate or truncate the command line [observed: `lf-\n-end` arrived as
 *     `lf-`, `cr-\r-end` arrived as `cr--end`], so a trailing fragment could become a *second*
 *     command. This matches the same refusal in Rust std's own `make_bat_command_line`.
 *   * `\0` -- cannot appear in a Win32 command line at all.
 *
 * Note that `!` is *not* in this set: delayed expansion (`!VAR!`) is what would make it dangerous,
 * and the relaunch passes `/v:OFF` explicitly to guarantee it is disabled regardless of the
 * machine's `HKCU\Software\Microsoft\Command Processor\DelayedExpansion` registry setting
 * [verified: `bang-!PATH!-end` round-trips verbatim].
 */
const CMD_IRREDUCIBLY_UNSAFE_CHARS = /[%\r\n\0]/;

/**
 * Quotes one token for a Windows command line that will be parsed **twice**: first by cmd.exe's own
 * `/c` line grammar, and then by the ultimately-spawned program's `CommandLineToArgvW`/MSVCRT argv
 * parser (with, in the `.cmd`-shim case this fallback exists for, cmd.exe's `%*` raw-tail
 * forwarding in between -- so the same string is re-parsed by cmd a second time).
 *
 * The rule -- taken from Rust std's `append_bat_arg`, the implementation hardened in response to
 * CVE-2024-24576, and cross-checked against Node's `child_process` docs on `windowsVerbatimArguments`:
 *
 *   1. Wrap the whole token in `"` unconditionally. Everything inside a cmd.exe quoted region is
 *      inert, which is what neutralises `& | < > ^ ( )` without needing caret escapes at all.
 *   2. Escape an embedded `"` by **doubling** it (`""`), not as `\"`. Both parsers accept `""` as a
 *      literal quote, and -- critically -- doubling keeps cmd.exe's raw `"` count even, so the
 *      token never falls out of quoted context. `\"` is understood by the argv parser but *not* by
 *      cmd.exe, and using it here is the actual root cause of the bug this replaces.
 *   3. Double any run of backslashes that immediately precedes a `"` (embedded or the closing one),
 *      per the documented `CommandLineToArgvW` rule that `2n` backslashes before a quote mean `n`
 *      literal backslashes. Backslashes elsewhere are literal and are left alone, so ordinary
 *      Windows paths (`C:\Users\me\OSA`) pass through untouched.
 *
 * Verified by round-tripping every case in `exec.test.ts` through both a real `%*`-forwarding
 * `.cmd` shim and a directly-spawned `.exe`, in both cases recovering the argv byte-for-byte.
 */
export function quoteForWindowsCommandLine(arg: string): string {
  let out = '"';
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === "\\") {
      backslashes += 1;
    } else {
      if (ch === '"') {
        // 2n backslashes before the literal quote we are about to double.
        out += "\\".repeat(backslashes);
        out += '"';
      }
      backslashes = 0;
    }
    out += ch;
  }
  // 2n backslashes before the closing quote, so a trailing `\` cannot escape it.
  return `${out}${"\\".repeat(backslashes)}"`;
}

/**
 * Builds the `cmd.exe` argv for the ENOENT relaunch, or returns `null` if no safe command line can
 * be constructed -- in which case the caller must *not* relaunch and surfaces the original spawn
 * error instead.
 *
 * The returned array is meant to be spawned with `windowsVerbatimArguments: true`: the final
 * element is a single pre-escaped string, and letting libuv re-quote it would reintroduce exactly
 * the `\"` dialect mismatch this function exists to avoid.
 *
 * `/d` skips AutoRun commands, `/v:OFF` disables delayed (`!VAR!`) expansion, and `/s` makes cmd
 * strip only the outermost quote pair and treat the remainder verbatim -- which is why the whole
 * line is wrapped in one extra pair of quotes here, leaving every individual token still quoted.
 */
export function buildWindowsCmdRelaunch(command: string, args: readonly string[]): readonly string[] | null {
  // Windows file names can contain neither `"` nor a trailing `\` (the latter would escape the
  // closing quote of the command token), so refusing them costs nothing real and keeps the command
  // token unambiguous. Same guard as Rust std's `make_bat_command_line`.
  if (command.includes('"') || command.endsWith("\\") || CMD_IRREDUCIBLY_UNSAFE_CHARS.test(command)) {
    return null;
  }
  if (args.some((a) => CMD_IRREDUCIBLY_UNSAFE_CHARS.test(a))) {
    return null;
  }
  const line = [command, ...args].map(quoteForWindowsCommandLine).join(" ");
  return ["/d", "/s", "/v:OFF", "/c", `"${line}"`];
}

/** How a process is started, see {@link planStart}. */
interface StartPlan {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>> | undefined;
  /** The program is a Windows `.cmd` or `.bat` shim, and `command` is cmd.exe with a finished command line. */
  readonly viaCmdShim: boolean;
}

/**
 * The one place that decides which file a bare program name starts (see src/util/program-path.ts), and with which environment. A string is the reason
 * why nothing is started. A command given as a path is left alone.
 */
function planStart(o: Pick<RunProcessOptions, "command" | "args" | "cwd" | "env" | "noShellFallback" | "projectCommand" | "keepProjectPath">): StartPlan | string {
  const windows = process.platform === "win32";
  const trusted = o.projectCommand === true ? () => true : trustedFolders(o.cwd);
  const env = o.projectCommand === true ? o.env : childEnvironment(o.env, o.keepProjectPath === true ? isFullPath : trusted);
  const plan: StartPlan = { command: o.command, args: o.args, env, viaCmdShim: false };
  if (windows && /^cmd(?:\.exe)?$/i.test(o.command)) return { ...plan, command: windowsProgram("cmd.exe") };
  if (o.command.includes("/") || (windows && o.command.includes("\\"))) return plan;
  const found = findProgram(o.command, { cwd: o.cwd, env: o.env ?? process.env, trusted, shims: o.noShellFallback !== true });
  if (found === null) return `spawn ${o.command} ENOENT`;
  if ("refusal" in found) return found.refusal;
  if (!windows || o.noShellFallback === true || /\.(?:exe|com)$/i.test(found.path)) return { ...plan, command: found.path };
  const line = buildWindowsCmdRelaunch(found.path, o.args);
  return line === null ? `spawn ${o.command} ENOENT` : { ...plan, command: windowsProgram("cmd.exe"), args: line, viaCmdShim: true };
}

function isEnoent(err: Error): boolean {
  return "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT";
}

/**
 * Spawns `command`/`args` with `shell: false` (mandatory -- a shell would reintroduce
 * argument-injection and make an adapter's argv contract meaningless) and resolves with a
 * {@link RawInvocationResult}. Never rejects: a spawn failure (e.g. `ENOENT`, the CLI is not
 * installed) resolves with `exitCode: null` and the error text in `stderr`, so callers cannot
 * confuse "not installed" with a thrown bug.
 *
 * `allowWindowsCmdFallback` gates the one-time `cmd.exe` relaunch described at the top of this
 * file; it is only ever `false` on the relaunch attempt itself, preventing a retry loop. Note
 * that the `exitCode: null` guarantee above holds for the initial spawn's own error path, but not
 * for a fallback relaunch that itself fails to find the command: see the "exitCode:null caveat"
 * paragraph in the file-level comment for why that case surfaces a real, non-null exit code
 * instead.
 */
function spawnOnce(
  o: SpawnOptions,
  command: string,
  args: readonly string[],
  allowWindowsCmdFallback: boolean,
  windowsVerbatimArguments = false,
): Promise<RawInvocationResult> {
  return new Promise((resolve) => {
    const start = Date.now();
    const maxOutputBytes = o.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const cancelSignal = cancelScope.getStore();
    const group = o.ownGroup === true && cancelSignal !== undefined && process.platform !== "win32";

    let child: ChildProcess;
    try {
      child = spawn(command, [...args], {
        cwd: o.cwd,
        env: o.env,
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments,
        ...(group || o.killTree === true && process.platform !== "win32" ? { detached: true } : {}),
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({
        exitCode: null,
        signal: null,
        stdout: "",
        stderr: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - start,
        timedOut: false,
      });
      return;
    }

    const dismissGuard = group ? guardGroup(child) : (): void => undefined;
    const led = groupLedBy(child, dismissGuard);
    let settled = false;
    let timedOut = false;
    let sigkillTimer: NodeJS.Timeout | null = null;

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutState: AccumState = { bytes: 0, truncated: false };
    let stderrState: AccumState = { bytes: 0, truncated: false };

    child.stdout?.on("data", (chunk: Buffer) => {
      if (o.keeper === undefined) stdoutState = appendChunk(stdoutChunks, chunk, stdoutState, maxOutputBytes, "stdout");
      else o.keeper.push(chunk);
      notifyStdout(o.onStdout, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrState = appendChunk(stderrChunks, chunk, stderrState, maxOutputBytes, "stderr");
      notifyStdout(o.onStderr, chunk);
    });

    // A child that exits before it reads its input (a failing binary) makes the write fail with EPIPE; that arrives as an 'error' event and would
    // crash the whole process if nobody listens. The exit code already says what happened.
    child.stdin?.on("error", () => undefined);
    // [DET, FM7] never inherit the parent TTY on stdin.
    if (typeof o.stdin === "string") {
      child.stdin?.end(o.stdin, "utf8");
    } else {
      child.stdin?.end();
    }

    let markChildClosed: () => void = () => undefined;
    const childClosed = new Promise<void>((r) => {
      markChildClosed = r;
    });
    let aborted = false;
    let sure = true;
    let drainTimer: NodeJS.Timeout | undefined;
    const terminateTree = (): void => {
      if (o.killTree === true) {
        void killLinkedTree(child, led, childClosed)
          .catch(() => undefined)
          .then(() => {
            if (settled) return;
            // Something that was not reached still holds the pipes: the caller must not wait for it.
            drainTimer = setTimeout(() => {
              child.stdout?.destroy();
              child.stderr?.destroy();
              sure = false;
              settle(null, null);
            }, KILL_DRAIN_MS);
          });
        return;
      }
      killProcessTree(child, group ? led : null, () => (sure = false));
    };

    const onAbort = (): void => {
      aborted = true;
      doubtfulStops += 1;
      terminateTree();
    };
    if (cancelSignal !== undefined) {
      if (cancelSignal.aborted) {
        onAbort();
      } else {
        cancelSignal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const killTimer: NodeJS.Timeout = setTimeout(() => {
      timedOut = true;
      if (o.killTree === true) {
        terminateTree();
        return;
      }
      if (process.platform === "win32") {
        // The provider CLIs sit behind a cmd.exe shim: SIGTERM would end only the shim and leave the real process running (and holding
        // the output pipes, so this call would not return). Take the whole tree down, as cancel does.
        killProcessTree(child);
        return;
      }
      child.kill("SIGTERM");
      sigkillTimer = setTimeout(() => {
        if (group) led.signal("SIGKILL");
        child.kill("SIGKILL");
      }, SIGKILL_GRACE_MS);
    }, o.timeoutMs);

    function settle(exitCode: number | null, signal: NodeJS.Signals | null, stderrOverride?: string): void {
      if (settled) {
        return;
      }
      settled = true;
      if (aborted && sure) doubtfulStops -= 1;
      led.leave();
      dismissGuard();
      clearTimeout(killTimer);
      clearTimeout(drainTimer);
      cancelSignal?.removeEventListener("abort", onAbort);
      if (sigkillTimer !== null) {
        clearTimeout(sigkillTimer);
      }
      resolve({
        exitCode,
        signal,
        stdout: keptOf(o.keeper, stdoutChunks, maxOutputBytes).toString(o.binaryStdout === true ? "latin1" : "utf8"),
        stderr: stderrOverride ?? Buffer.concat(stderrChunks).toString("utf8"),
        durationMs: Date.now() - start,
        timedOut,
      });
    }

    child.on("error", (err) => {
      // Asynchronous spawn failures (e.g. ENOENT) surface here rather than as a thrown exception.
      const relaunchArgs =
        allowWindowsCmdFallback && process.platform === "win32" && isEnoent(err)
          ? buildWindowsCmdRelaunch(command, args)
          : null;
      if (relaunchArgs !== null) {
        settled = true;
        clearTimeout(killTimer);
        if (sigkillTimer !== null) {
          clearTimeout(sigkillTimer);
        }
        // `windowsVerbatimArguments: true` -- `relaunchArgs`'s last element is already a fully
        // escaped cmd.exe line; letting libuv re-quote it would corrupt it (see the file header).
        resolve(spawnOnce(o, windowsProgram("cmd.exe"), relaunchArgs, false, true));
        return;
      }
      settle(null, null, err.message);
    });

    child.on("close", (code, signal) => {
      markChildClosed();
      settle(code, signal);
    });
  });
}

/**
 * Spawns `o.command`/`o.args` and resolves with a {@link RawInvocationResult}. See the file-level
 * comment for the narrow, safety-gated Windows `.cmd`/`.bat` shim fallback this delegates to.
 *
 * [DET, PRD §9 FM7] stdin is never inherited from the parent TTY: a string payload is written and
 * closed, and when no payload is given stdin is closed immediately. A provider CLI that tries to
 * prompt therefore reads EOF and fails fast instead of hanging the run.
 *
 * [DET, PRD §9 FM7] `timeoutMs` is mandatory and always armed: on expiry the process is sent
 * `SIGTERM`, escalated to `SIGKILL` after a 5 second grace (on Windows the whole process tree is
 * killed at once, see `killProcessTree`), and the result always carries `timedOut: true`
 * regardless of what exit code the process eventually reports.
 */
export function runProcess(o: RunProcessOptions): Promise<RawInvocationResult> {
  return o.news === undefined ? runOnce(o) : runWithNews(o, o.news);
}

/** Programs that refused to report while they work: they are not asked again. */
const withoutNews = new Set<string>();

async function runWithNews(o: RunProcessOptions, news: NewsForm): Promise<RawInvocationResult> {
  const plain = { ...o, args: news.plainArgs(o.args) };
  const program = JSON.stringify([o.command, (o.env ?? process.env)["PATH"] ?? ""]);
  if (withoutNews.has(program)) return runOnce(plain);
  const keeper = news.keeper();
  const startedAt = Date.now();
  const raw = await runOnce({ ...o, keeper });
  if (currentRunCancelled() || !news.refused(raw, keeper.sawStream())) return raw;
  withoutNews.add(program);
  return runOnce({ ...plain, timeoutMs: Math.max(1, o.timeoutMs - (Date.now() - startedAt)) });
}

function runOnce(o: SpawnOptions): Promise<RawInvocationResult> {
  if (cancelScope.getStore()?.aborted === true) {
    return Promise.reject(new RunCancelledError("The run was cancelled; no further process was started."));
  }
  if (o.command === "git") {
    // The hooks and filters of an approved build are the project's own programs and need its virtual environment or node_modules/.bin, as in a terminal.
    // Not for a reset: it makes no commit, and in git's log a person should still read where it went.
    if (approvalGiven()) {
      const env = withGitSettings(o.env ?? process.env, NO_MONITOR);
      return start({ ...o, env: o.args[0] === "reset" ? env : markedForBuild(env), keepProjectPath: true });
    }
    return startGuarded({ ...o, args: withSafeOptions(o.args) });
  }
  return o.guardGit === true ? startGuarded(o) : start(o);
}

const failed = (stderr: string): RawInvocationResult => ({ exitCode: null, signal: null, stdout: "", stderr, durationMs: 0, timedOut: false });

const MAX_GIT_SETTINGS_BYTES = 50_000_000;
const knownSwitches = new Map<string, { readonly stamp: string; readonly switches: GitSwitches }>();

/** What must be switched off in the repository around `cwd` before the approval, or why its settings could not be read. Reading them starts no program. */
export async function repositorySwitches(cwd: string, env: Readonly<Record<string, string | undefined>> = process.env): Promise<GitSwitches | string> {
  const key = JSON.stringify([cwd, Object.entries(env).filter(([k]) => /^(?:GIT_.*|HOME|USERPROFILE|XDG_CONFIG_HOME)$/i.test(k))]);
  const stampOf = async (files: readonly string[]): Promise<string> =>
    (await Promise.all(files.map((f) => stat(resolvePath(cwd, f)).then((s) => `${String(s.ino)} ${String(s.size)} ${String(s.mtimeMs)} ${String(s.ctimeMs)}`, () => "gone")))).join("\n");
  const known = knownSwitches.get(key);
  if (known !== undefined && (await stampOf(known.switches.files)) === known.stamp) return known.switches;
  const listed = await start({
    command: "git",
    args: ["config", "--null", "--show-scope", "--show-origin", "--list"],
    cwd,
    env: withGitSettings(env, NO_MONITOR),
    timeoutMs: 30_000,
    maxOutputBytes: MAX_GIT_SETTINGS_BYTES,
  });
  if (listed.exitCode === null) return listed.stderr;
  if (listed.stdout.length >= MAX_GIT_SETTINGS_BYTES) return "KStack did not start git: the Git settings of this repository are too large to check.";
  const switches = switchesFor(listed.stdout);
  // Git names the files from the top of the repository, so they can be looked at again only there.
  if (existsSync(resolvePath(cwd, ".git"))) knownSwitches.set(key, { stamp: await stampOf(switches.files), switches });
  return switches;
}

async function startGuarded(o: SpawnOptions): Promise<RawInvocationResult> {
  const switches = await repositorySwitches(o.cwd, o.env);
  if (typeof switches === "string" && o.command === "git") return failed(switches);
  const env = { ...withGitSettings(o.env ?? process.env, typeof switches === "string" ? switchesFor("").settings : switches.settings), ...NO_FETCHING };
  const result = await start({ ...o, env });
  const missing = o.command === "git" && result.exitCode !== 0 ? missingHistory(result.stderr) : null;
  return missing === null ? result : { ...result, stderr: `${missing}\n${result.stderr}` };
}

function start(o: SpawnOptions): Promise<RawInvocationResult> {
  if (cancelScope.getStore()?.aborted === true) {
    return Promise.reject(new RunCancelledError("The run was cancelled; no further process was started."));
  }
  const plan = planStart(o);
  if (typeof plan === "string") return Promise.resolve(failed(plan));
  const { env, ...rest } = o;
  const planned: SpawnOptions = plan.env === undefined ? rest : { ...rest, env: plan.env };
  const fallback = o.noShellFallback !== true && !plan.viaCmdShim;
  if (o.activity !== undefined) {
    const now = o.activity.now ?? Date.now;
    return spawnMonitored(planned, o.activity, plan.command, plan.args, fallback, plan.viaCmdShim, now(), plan.viaCmdShim);
  }
  return spawnOnce(planned, plan.command, plan.args, fallback, plan.viaCmdShim || o.windowsVerbatimArguments === true);
}

// ---- activity-monitored spawn (build turns) --------------------------------------------------------------------------------------

/** process.kill(pid, 0) liveness; EPERM means it exists but belongs to someone else. */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Runs `taskkill /pid <pid> /T /F` and resolves when it exits (or after {@link TASKKILL_WAIT_MS}). Never rejects. */
function taskkillTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, TASKKILL_WAIT_MS);
    try {
      const tk = spawn(windowsProgram("taskkill.exe"), ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      tk.on("error", finish);
      tk.on("exit", finish);
    } catch {
      finish();
    }
  });
}

/**
 * Kills a monitored child's whole tree and resolves once that has been done. Windows: `taskkill /T /F`, which also reaches the provider
 * behind a `cmd.exe` shim, then SIGKILL on the direct child if it somehow survived. POSIX: the child was spawned `detached`, so it leads
 * its own process group; SIGTERM the group, then SIGKILL what is left of it once the child has closed or the grace is over.
 */
async function killTreeAndWait(child: ChildProcess, group: LedGroup, closed: Promise<void>): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) {
    child.kill("SIGKILL");
    return;
  }
  if (process.platform === "win32") {
    if (hasEnded(child)) return;
    await taskkillTree(pid);
    if (pidAlive(pid)) child.kill("SIGKILL");
    return;
  }
  const signalGroup = (sig: NodeJS.Signals): void => {
    if (!group.signal(sig)) child.kill(sig);
  };
  signalGroup("SIGTERM");
  let graceTimer: NodeJS.Timeout | undefined;
  await Promise.race([
    closed,
    new Promise<void>((resolve) => {
      graceTimer = setTimeout(resolve, SIGKILL_GRACE_MS);
    }),
  ]);
  clearTimeout(graceTimer);
  // Also when the child has ended: something it started may have ignored the SIGTERM.
  signalGroup("SIGKILL");
}

/**
 * {@link killTreeAndWait}, and also what left the child's process group (a server that a test starts detached): it is read from the process table while it is
 * still linked to the child. Windows ends the tree by these links anyway. Between the two signals each of them is looked after: one that has ended is not
 * signalled again, because its number may be another program's by then.
 */
async function killLinkedTree(child: ChildProcess, group: LedGroup, closed: Promise<void>): Promise<void> {
  const root = child.pid;
  if (process.platform === "win32" || root === undefined || hasEnded(child)) return killTreeAndWait(child, group, closed);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), KILL_LIST_WAIT_MS);
  });
  const table = await Promise.race([outsideCancelScope(listProcessTable), late]).catch(() => null);
  clearTimeout(timer);
  const linked = new Set(table !== null && "rows" in table ? descendantsOf(root, table.rows, 1).map((d) => d.pid) : []);
  const signalLinked = (sig: NodeJS.Signals | 0): void => {
    for (const pid of linked) {
      try {
        process.kill(pid, sig);
      } catch {
        linked.delete(pid);
      }
    }
  };
  const stopped = killTreeAndWait(child, group, closed);
  signalLinked("SIGTERM");
  const look = setInterval(() => signalLinked(0), GROUP_LOOK_MS);
  await stopped.finally(() => clearInterval(look));
  signalLinked("SIGKILL");
}

/** The probes' own remarks for a stop message: at most {@link MAX_PROBE_NOTES}, never throwing. */
function probeNotes(probes: readonly ActivityProbe[]): string[] {
  const notes: string[] = [];
  for (const p of probes) {
    try {
      const note = p.summary?.() ?? null;
      if (note !== null && notes.length < MAX_PROBE_NOTES && !notes.includes(note)) notes.push(note);
    } catch {
      // A probe that cannot summarise itself has nothing to add.
    }
  }
  return notes;
}

/** The PIDs the trusted probes last saw below the provider (never OSA's own). */
function trackedPidsOf(probes: readonly ActivityProbe[]): Set<number> {
  const pids = new Set<number>();
  for (const p of probes) {
    if (!trackedPidProbes.has(p)) continue;
    try {
      for (const pid of p.trackedPids?.() ?? []) pids.add(pid);
    } catch {
      // A probe that cannot report its PIDs has nothing to kill.
    }
  }
  return pids;
}

/** Kills, one by one, the PIDs the probes last saw below the provider that are still alive after the tree kill. Errors are ignored. */
async function killTrackedPids(probes: readonly ActivityProbe[]): Promise<void> {
  const pids = trackedPidsOf(probes);
  for (const pid of pids) {
    if (pid === process.pid || pid <= 0 || !pidAlive(pid)) continue;
    if (process.platform === "win32") {
      await taskkillTree(pid);
    } else {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
}

/**
 * The monitored counterpart of {@link spawnOnce}: same argv discipline, same output caps, same stdin handling and the same Windows
 * `cmd.exe` relaunch, but instead of one fixed kill timer it runs a chain of probe rounds and stops the process only on a stall, a
 * no-progress window or at the hard ceiling (`o.timeoutMs`, a separate timer). The stall check and the two no-progress windows are made at the
 * end of a completed round and measure the silence up to that round's start, not to the moment its answer arrived; activity is credited when it is
 * detected. A slow probe can therefore delay such a stop by up to one round, but its answer time never counts as silence. `startedAt` and the ceiling carry over to the relaunch.
 */
function spawnMonitored(
  o: SpawnOptions,
  a: ActivityMonitorOptions,
  command: string,
  args: readonly string[],
  allowWindowsCmdFallback: boolean,
  windowsVerbatimArguments: boolean,
  startedAt: number,
  viaCmdShim: boolean,
): Promise<RawInvocationResult> {
  return new Promise((resolve) => {
    const now = a.now ?? Date.now;
    const start = Date.now();
    const maxOutputBytes = o.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

    let child: ChildProcess;
    try {
      child = spawn(command, [...args], {
        cwd: o.cwd,
        env: o.env,
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments,
        detached: process.platform !== "win32",
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({ exitCode: null, signal: null, stdout: "", stderr: err instanceof Error ? err.message : String(err), durationMs: Date.now() - start, timedOut: false });
      return;
    }

    let settled = false;
    let timedOut = false;
    let stop: ProcessStop | undefined;
    let terminating = false;
    let lastActivity: ActivityEvent | null = null;
    let lastActivityAt = startedAt;
    // The no-progress windows (see ActivityMonitorOptions.busyChildMs): `lastHard` is the last sign of life that is not the provider's children
    // (output, a commit, a file change, session-log growth); `lastChildChurnAt` the last time a command of theirs started or ended.
    const busyChildMs = a.busyChildMs !== undefined && a.busyChildMs > 0 ? a.busyChildMs : null;
    const churnChildMs = a.churnChildMs !== undefined && a.churnChildMs > 0 ? a.churnChildMs : null;
    let lastHard: ActivityEvent | null = null;
    let lastHardAt = startedAt;
    let lastChildChurnAt = startedAt;
    // The last round in which the process-table check could not run. Not a sign of life (it is never `lastActivity`), but while it cannot run
    // OSA cannot tell a silent test run from a stall, so no stall is declared and the silence is counted from the first round that can tell.
    let lastBlindAt: number | null = null;
    let stallHeldBack = false;
    // The longer window that applies while the latest round found idle child processes (see ProbeSample): never shorter than the stall window.
    const idleChildMs = Math.max(a.stallMs, a.idleChildMs ?? a.stallMs * IDLE_CHILD_STALL_FACTOR);
    let idleChildren = false;
    const probeErrors: string[] = [];
    const fingerprints = new Map<number, string>();
    let pollTimer: NodeJS.Timeout | undefined;
    let drainTimer: NodeJS.Timeout | undefined;
    let markClosed: () => void = () => undefined;
    const closed = new Promise<void>((r) => {
      markClosed = r;
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutState: AccumState = { bytes: 0, truncated: false };
    let stderrState: AccumState = { bytes: 0, truncated: false };

    const recordActivity = (ev: ActivityEvent, childOnly?: "cpu" | "churn"): void => {
      lastActivity = ev;
      lastActivityAt = ev.at;
      if (childOnly === undefined) {
        lastHard = ev;
        lastHardAt = ev.at;
      } else if (childOnly === "churn") {
        lastChildChurnAt = ev.at;
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      let counts = true;
      if (o.keeper === undefined) stdoutState = appendChunk(stdoutChunks, chunk, stdoutState, maxOutputBytes, "stdout");
      else counts = o.keeper.push(chunk);
      notifyStdout(o.onStdout, chunk);
      // News are no sign of life: when a turn is stopped must not depend on whether the program tells what it does (a retry it reports for ever is none).
      if (counts) recordActivity({ kind: "output", at: now(), detail: `stdout (+${String(chunk.length)} bytes)` });
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrState = appendChunk(stderrChunks, chunk, stderrState, maxOutputBytes, "stderr");
      recordActivity({ kind: "output", at: now(), detail: `stderr (+${String(chunk.length)} bytes)` });
    });

    // A child that exits before it reads its input (a failing binary) makes the write fail with EPIPE; that arrives as an 'error' event and would
    // crash the whole process if nobody listens. The exit code already says what happened.
    child.stdin?.on("error", () => undefined);
    if (typeof o.stdin === "string") {
      child.stdin?.end(o.stdin, "utf8");
    } else {
      child.stdin?.end();
    }

    // POSIX: the child leads its own process group (`detached`), so a terminal SIGINT or the death of OSA would leave the whole provider tree
    // running, writing to the repo and spending credits. Kill the group when OSA itself is told to stop or exits, and drop the hooks on settle.
    let detachExitHooks: () => void = () => undefined;
    const led = groupLedBy(child, () => detachExitHooks());
    if (process.platform !== "win32" && child.pid !== undefined) {
      const killGroup = (): void => void led.signal("SIGKILL");
      const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
      const onSignal = (sig: NodeJS.Signals): void => {
        killGroup();
        detachExitHooks();
        // Adding a handler cancels the default exit; restore it when nobody else is listening for this signal.
        if (process.listenerCount(sig) === 0) process.kill(process.pid, sig);
      };
      const handlers = signals.map((sig) => [sig, () => onSignal(sig)] as const);
      for (const [sig, h] of handlers) process.on(sig, h);
      process.on("exit", killGroup);
      detachExitHooks = (): void => {
        for (const [sig, h] of handlers) process.off(sig, h);
        process.off("exit", killGroup);
        detachExitHooks = () => undefined;
      };
    }

    let aborted = false;
    let sure = true;

    let ceilingTimer: NodeJS.Timeout | undefined;
    const clearTimers = (): void => {
      if (ceilingTimer !== undefined) clearTimeout(ceilingTimer);
      ceilingTimer = undefined;
      if (pollTimer !== undefined) clearTimeout(pollTimer);
      pollTimer = undefined;
    };

    /** Tree kill, then the tracked descendants, then a bounded wait for the pipes to close. Runs at most once. */
    const terminate = (): void => {
      if (terminating) return;
      terminating = true;
      void killTreeAndWait(child, led, closed)
        .catch(() => undefined)
        .then(() => killTrackedPids(a.probes))
        .catch(() => undefined)
        .then(() => {
          if (settled) return;
          drainTimer = setTimeout(() => {
            if (settled) return;
            child.stdout?.destroy();
            child.stderr?.destroy();
            // Something still holds the pipes: it was not reached.
            sure = false;
            settle(null, null);
          }, a.killDrainMs ?? DEFAULT_KILL_DRAIN_MS);
        });
    };

    const stopProcess = (reason: "stall" | "ceiling", noProgress?: NoProgressStop): void => {
      if (settled || stop !== undefined) return;
      const notes = probeNotes(a.probes);
      stop = {
        reason,
        startedAt,
        stoppedAt: now(),
        stallMs: a.stallMs,
        ceilingMs: o.timeoutMs,
        lastActivity,
        probeErrors: [...probeErrors],
        ...(stallHeldBack && reason === "ceiling" ? { stallHeldBack: true as const } : {}),
        ...(idleChildren && reason === "stall" && noProgress === undefined ? { idleChildMs } : {}),
        ...(notes.length > 0 ? { notes } : {}),
        ...(noProgress !== undefined ? { noProgress } : {}),
      };
      timedOut = true;
      clearTimers();
      terminate();
    };

    const cancelSignal = cancelScope.getStore();
    const onAbort = (): void => {
      aborted = true;
      doubtfulStops += 1;
      clearTimers();
      terminate();
    };
    if (cancelSignal !== undefined) {
      if (cancelSignal.aborted) {
        onAbort();
      } else {
        cancelSignal.addEventListener("abort", onAbort, { once: true });
      }
    }

    // Re-armed if it fires a little early by the `now()` clock (timer granularity), so the ceiling is never reported before it was reached.
    const armCeiling = (): void => {
      const remaining = o.timeoutMs - (now() - startedAt);
      ceilingTimer = setTimeout(() => {
        if (now() - startedAt < o.timeoutMs) armCeiling();
        else stopProcess("ceiling");
      }, Math.max(0, remaining));
    };
    if (!terminating) armCeiling();

    const round = async (): Promise<void> => {
      pollTimer = undefined;
      // When this round began. A probe reads its evidence at some moment inside the round and may then take a long time to answer (a git process on a
      // loaded machine), so the evidence is no fresher than the round's start: the silence that is proven is measured to here, not to the answer's arrival.
      const roundStartedAt = now();
      // This whole process stood still (Ctrl+Z, a computer asleep), and the provider with it: that was no silence of the provider's.
      if (roundStartedAt - dueAt >= a.stallMs) lastActivityAt = lastHardAt = lastChildChurnAt = roundStartedAt;
      // Nothing is linked to a child that has ended (Windows keeps the link), and its number may be another program's: then no process is looked for below it.
      const ctx: ProbeContext = { pid: hasEnded(child) && process.platform !== "win32" ? -1 : child.pid, viaCmdShim, startedAt };
      const results = await Promise.all(
        a.probes.map((p) =>
          Promise.resolve()
            .then(() => p.sample(ctx))
            .catch((reason: unknown): ProbeSample => ({ error: String(reason) })),
        ),
      );
      if (settled || stop !== undefined || terminating) return;
      // A round in which a fingerprint probe only took its baseline cannot have seen that probe's activity, so it decides no stall:
      // otherwise a first round slower than the stall window (PowerShell on Windows) would stop a process that is changing files.
      let baselineTaken = false;
      let blind = false;
      // What this round's children showed, when they are the only thing a probe called busy: "churn" beats "cpu".
      let childRound: "cpu" | "churn" | null = null;
      idleChildren = false;
      results.forEach((r, i) => {
        const probe = a.probes[i] as ActivityProbe;
        if (r === null) return;
        if ("fingerprint" in r) {
          const prev = fingerprints.get(i);
          if (prev === undefined) baselineTaken = true;
          else if (prev !== r.fingerprint) recordActivity({ kind: probe.kind, at: now(), detail: r.detail });
          fingerprints.set(i, r.fingerprint);
        } else if ("busy" in r) {
          recordActivity({ kind: probe.kind, at: now(), detail: r.detail }, r.childOnly);
          if (r.childOnly === "churn" || (r.childOnly === "cpu" && childRound === null)) childRound = r.childOnly;
        } else if ("idle" in r) {
          idleChildren = true;
        } else {
          if (probe.kind === "child_process") blind = true;
          if (!probeErrors.includes(r.error) && probeErrors.length < MAX_PROBE_ERRORS) probeErrors.push(r.error);
        }
      });
      if (blind) {
        lastBlindAt = now();
        if (roundStartedAt - lastActivityAt >= a.stallMs) stallHeldBack = true;
      } else if (!baselineTaken && roundStartedAt - Math.max(lastActivityAt, lastBlindAt ?? 0) >= (idleChildren ? idleChildMs : a.stallMs)) {
        stopProcess("stall");
        return;
      } else if (!baselineTaken && childRound !== null) {
        // The children are the only thing keeping the turn alive. Only real progress (or, for the CPU window, a command starting or ending) restarts
        // the clock they are measured on. With the CPU window off (0) a round of children that only use CPU is not bounded by the churn window either.
        // Measured to the round's start like the stall check: a slow answer does not lengthen the silence.
        const cpuSince = roundStartedAt - Math.max(lastHardAt, lastChildChurnAt);
        const anySince = roundStartedAt - lastHardAt;
        const stopped: Pick<NoProgressStop, "cause" | "setting" | "windowMs" | "sinceMs"> | null =
          busyChildMs !== null && childRound === "cpu" && cpuSince >= busyChildMs
            ? { cause: "cpu", setting: "providers.turnBusyChildMs", windowMs: busyChildMs, sinceMs: cpuSince }
            : churnChildMs !== null && anySince >= churnChildMs && (childRound === "churn" || busyChildMs !== null)
              ? { cause: childRound === "cpu" ? "cpu" : "child_activity", setting: "providers.turnChildChurnMs", windowMs: churnChildMs, sinceMs: anySince }
              : null;
        if (stopped !== null) {
          // Taken before the kill: the process table is read again by nothing after it.
          const pids = [...trackedPidsOf(a.probes)].slice(0, MAX_NO_PROGRESS_PIDS);
          stopProcess("stall", { ...stopped, lastProgress: lastHard, pids });
          return;
        }
      }
      schedule();
    };
    let dueAt = 0;
    const schedule = (): void => {
      dueAt = now() + a.pollMs;
      pollTimer = setTimeout(() => void round(), a.pollMs);
    };
    if (!terminating) schedule();

    function settle(exitCode: number | null, signal: NodeJS.Signals | null, stderrOverride?: string): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimers();
      if (aborted && sure) doubtfulStops -= 1;
      led.leave();
      detachExitHooks();
      if (drainTimer !== undefined) clearTimeout(drainTimer);
      cancelSignal?.removeEventListener("abort", onAbort);
      resolve({
        exitCode,
        signal,
        stdout: keptOf(o.keeper, stdoutChunks, maxOutputBytes).toString(o.binaryStdout === true ? "latin1" : "utf8"),
        stderr: stderrOverride ?? Buffer.concat(stderrChunks).toString("utf8"),
        durationMs: Date.now() - start,
        timedOut,
        ...(stop !== undefined ? { stop } : {}),
      });
    }

    child.on("error", (err) => {
      const relaunchArgs =
        allowWindowsCmdFallback && process.platform === "win32" && isEnoent(err) ? buildWindowsCmdRelaunch(command, args) : null;
      if (relaunchArgs !== null && !settled && stop === undefined && !terminating) {
        settled = true;
        clearTimers();
        detachExitHooks();
        cancelSignal?.removeEventListener("abort", onAbort);
        resolve(spawnMonitored(o, a, windowsProgram("cmd.exe"), relaunchArgs, false, true, startedAt, true));
        return;
      }
      settle(null, null, err.message);
    });

    child.on("close", (code, signal) => {
      markClosed();
      settle(code, signal);
    });
  });
}

/**
 * Runs `commandLine` through the platform shell with the parent's stdio inherited, so an interactive
 * program (the operator's `$VISUAL`/`$EDITOR`) can take over the terminal. This is the one deliberate
 * exception to "stdin is never inherited" (PRD §9 FM7): that rule exists to stop *provider CLIs* from
 * hanging a headless run, whereas this is invoked only at OSA's lock prompt, which is itself interactive
 * by definition, and the command line is composed from the operator's own editor setting plus a path
 * OSA created. Resolves with the exit code (`null` if it could not be started).
 */
export function runInteractive(commandLine: string, cwd: string): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(commandLine, { cwd, env: childEnvironment(undefined, trustedFolders(cwd)), stdio: "inherit", shell: process.platform === "win32" ? windowsProgram("cmd.exe") : true });
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code));
  });
}

// ---- long-lived child (the codebase-memory-mcp stdio session) --------------------------------------------------------------

/** Options of {@link startLongLived}. */
export interface LongLivedOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** The child's complete environment. Default: inherit. */
  readonly env?: Readonly<Record<string, string>>;
  /** After stdin is closed, how long a child gets to exit before it is killed. Default 3000 ms. */
  readonly stopGraceMs?: number;
}

/** How a long-lived child ended. */
export interface LongLivedExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: false;
  /** Set when the child could not be started at all (ENOENT ...). */
  readonly error?: string;
}

/** A running child with a line-oriented stdout. */
export interface LongLived {
  /** Registers a handler for each complete stdout line (without the newline). Lines are delivered whole and in order. */
  onLine(handler: (line: string) => void): void;
  /** Writes `line` plus a newline to the child's stdin. */
  writeLine(line: string): void;
  closeStdin(): void;
  stderrText(): string;
  /** Closes stdin, waits up to `stopGraceMs`, then kills. Resolves when the child is gone. */
  stop(): Promise<void>;
  readonly exited: Promise<LongLivedExit>;
}

/**
 * Starts a child that stays alive across many requests. Same discipline as {@link runProcess}: an argument array, `shell: false`, a fixed
 * command, never a shell fallback, a bare name looked up by {@link planStart}; a command that cannot start is reported through `exited`, not thrown. Used only for the
 * codebase-memory-mcp session, whose start-up costs ~10 s and which would otherwise be paid on every query.
 */
export function startLongLived(o: LongLivedOptions): Promise<LongLived> {
  return new Promise((resolve) => {
    const handlers: ((line: string) => void)[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBuf = "";
    let settleExit: (e: LongLivedExit) => void = () => undefined;
    const exited = new Promise<LongLivedExit>((r) => {
      settleExit = r;
    });
    let child: ChildProcess;
    try {
      const plan = planStart({ ...o, noShellFallback: true });
      if (typeof plan === "string") throw new Error(plan);
      child = spawn(plan.command, [...plan.args], { cwd: o.cwd, ...(plan.env !== undefined ? { env: plan.env } : {}), shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (err) {
      settleExit({ code: null, signal: null, timedOut: false, error: err instanceof Error ? err.message : String(err) });
      stderrChunks.push(Buffer.from(err instanceof Error ? err.message : String(err)));
      resolve(handle());
      return;
    }
    let ended = false;
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => {
      stdoutBuf += d;
      let i = stdoutBuf.indexOf("\n");
      while (i >= 0) {
        const line = stdoutBuf.slice(0, i).replace(/\r$/, "");
        stdoutBuf = stdoutBuf.slice(i + 1);
        for (const h of handlers) h(line);
        i = stdoutBuf.indexOf("\n");
      }
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (Buffer.concat(stderrChunks).length < 1_000_000) stderrChunks.push(d);
    });
    child.on("error", (err) => {
      stderrChunks.push(Buffer.from(err.message));
      if (!ended) {
        ended = true;
        settleExit({ code: null, signal: null, timedOut: false, error: err.message });
      }
    });
    child.on("close", (code, signal) => {
      if (!ended) {
        ended = true;
        settleExit({ code, signal, timedOut: false });
      }
    });
    resolve(handle());

    function handle(): LongLived {
      return {
        onLine: (h) => void handlers.push(h),
        writeLine: (line) => void child?.stdin?.write(`${line}\n`),
        closeStdin: () => void child?.stdin?.end(),
        stderrText: () => Buffer.concat(stderrChunks).toString("utf8"),
        exited,
        stop: async () => {
          if (child === undefined || ended) return;
          child.stdin?.on("error", () => undefined);
          child.stdin?.end();
          const grace = o.stopGraceMs ?? 3000;
          const timer = setTimeout(() => child.kill("SIGKILL"), grace);
          await exited;
          clearTimeout(timer);
        },
      };
    }
  });
}
