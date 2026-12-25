// The install step (SW5 build plan, step 9): runs the project's install command (`build.parallel.installCommand`, an argv such as ["npm", "ci"])
// ONCE in a part's worktree before the part's builder starts, so the builder can run its checks. The command comes only from the config file, never
// from the spec, the plan, an agent's output or a handoff record. Element 0 is the program and the rest are its arguments, passed as given: no shell
// parses them. It follows the test command's rules: a total timeout, the output capped by `runProcess`, a filtered environment with no OSA secrets and
// no credential variables, and the whole process tree killed on a timeout or a cancel. A failure is never retried. A marker under the worktree's `.osa`
// folder makes a second call for the same command a no-op. Only `parts-run.ts` calls it.

import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { RawInvocationResult } from "../domain/run.ts";
import type { EventSink } from "../osa/events.ts";
import { cmdShimPath, isResolvable, npmLaunch } from "../osa/test-runner.ts";
import { buildWindowsCmdRelaunch, currentRunCancelled, runProcess } from "../util/exec.ts";
import { sha256String } from "../util/hash.ts";
import { osaDir } from "../util/paths.ts";
import { testCommandEnv, withoutCredentials } from "../util/safe-env.ts";
import { writeDurably } from "./turn-ledger.ts";

/** The default total time for an install: the default of `tests.timeoutMs`. */
export const DEFAULT_INSTALL_TIMEOUT_MS = 1_800_000;
export const INSTALL_OUTPUT_TAIL_CHARS = 2000;
const MAX_CAPTURED_OUTPUT_BYTES = 2_000_000;
const WINDOWS_COMMAND_NOT_RECOGNISED = 9009;
const WITHHELD = "[withheld: the output looked like a credential]";
const UNMASKABLE = "[withheld: the output could not be checked for credentials]";

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const Iso = z.iso.datetime();

const InstallMarker = z.strictObject({
  schema_version: z.literal(1),
  command: z.string().min(1),
  command_sha256: Sha256,
  installed_at: Iso,
  duration_ms: z.number().nonnegative(),
  exit_code: z.literal(0),
  /** Set when this worktree got its dependencies by copying another part's installed folder (`build.parallel.sharedInstall`) instead of running the command. */
  copied_from: z.string().min(1).optional(),
});

export interface InstallStepInput {
  /** The part's worktree: the command runs here, and the marker goes under its `.osa` folder. */
  readonly worktreeDir: string;
  /** The part's name, as recorded in the install_step event. */
  readonly partName: string;
  /** `build.parallel.installCommand` from the config file: element 0 is the program, the rest its arguments. Absent = no install step. Nothing else may supply it. */
  readonly installCommand: readonly string[] | undefined;
  /** The total time allowed for the command. */
  readonly timeoutMs: number;
  /** The environment before filtering. Default: process.env. */
  readonly env?: Readonly<Record<string, string>>;
}

export interface InstallStepDeps {
  /** Receives the install_step event, once per command actually started. Absent = no event. */
  readonly events?: EventSink;
  /** Loads the masking functions. Default: a dynamic import of global memory's redaction. */
  readonly loadRedaction?: LoadRedaction;
}

type LoadRedaction = () => Promise<Pick<typeof import("../memory/global/redact.ts"), "redactSecrets" | "stillHasSecret">>;

const loadRedaction: LoadRedaction = () => import("../memory/global/redact.ts");

export interface InstallStepResult {
  /** True when the command was started in this call. */
  readonly ran: boolean;
  /** False when the install failed, timed out, was cancelled or could not run. True when nothing is configured or it is already installed. */
  readonly ok: boolean;
  /** True when the marker shows this worktree already has this command installed; nothing ran. */
  readonly alreadyInstalled: boolean;
  /** The configured command exactly as written; null when none is configured. */
  readonly command: string | null;
  readonly exitCode: number | null;
  readonly durationMs: number;
  /** The last 2000 characters of stdout and stderr, with secrets masked. */
  readonly outputTail: string;
  /** Why `ok` is false. Also set when an install succeeded but its marker could not be saved. Null otherwise. */
  readonly reason: string | null;
}

type Outcome = "ok" | "failed" | "timed_out" | "cancelled" | "could_not_start";

function skipped(command: string | null, alreadyInstalled: boolean): InstallStepResult {
  return { ran: false, ok: true, alreadyInstalled, command, exitCode: null, durationMs: 0, outputTail: "", reason: null };
}

function notRun(command: string, reason: string): InstallStepResult {
  return { ran: false, ok: false, alreadyInstalled: false, command, exitCode: null, durationMs: 0, outputTail: "", reason };
}

/** The marker of one worktree: `.osa/install-step.json` inside it. OSA's git helpers exclude `.osa/`, so it is never a tracked path. */
function markerPath(worktreeDir: string): string {
  return `${osaDir(worktreeDir)}/install-step.json`;
}

/** The identity of a configured argv: exactly its elements, so a changed argument is a changed command. Pure. */
function identityOf(argv: readonly string[]): string {
  return JSON.stringify(argv);
}

async function isInstalled(path: string, argv: readonly string[]): Promise<boolean> {
  const command = argv.join(" ");
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  const checked = InstallMarker.safeParse(parsed);
  return checked.success && checked.data.command === command && checked.data.command_sha256 === sha256String(identityOf(argv));
}

function processEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === "string") out[k] = v;
  return out;
}

/**
 * The program and arguments to spawn. On Windows an npm shim is run the way the test runner runs it (see `npmLaunch` and `cmdShimPath`).
 * Null when no safe command line can be built.
 */
async function launchFor(program: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<{ command: string; args: readonly string[]; verbatim: boolean } | null> {
  const npm = await npmLaunch(program, args, env);
  const shim = npm.command === program ? await cmdShimPath(program, env) : null;
  if (shim === null) return { command: npm.command, args: npm.args, verbatim: false };
  const line = buildWindowsCmdRelaunch(shim, args);
  return line === null ? null : { command: "cmd.exe", args: line, verbatim: true };
}

function outcomeOf(raw: RawInvocationResult | null, cancelled: boolean): Outcome {
  if (cancelled) return "cancelled";
  if (raw === null) return "could_not_start";
  if (raw.timedOut) return "timed_out";
  if (raw.exitCode === null && raw.signal === null) return "could_not_start";
  if (raw.exitCode === 0) return "ok";
  if (process.platform === "win32" && raw.exitCode === WINDOWS_COMMAND_NOT_RECOGNISED) return "could_not_start";
  return "failed";
}

function reasonFor(outcome: Outcome, exitCode: number | null, timeoutMs: number): string | null {
  switch (outcome) {
    case "ok":
      return null;
    case "failed":
      return `The install command exited with code ${String(exitCode)}; it is not retried.`;
    case "timed_out":
      return `The install command did not finish within ${String(timeoutMs)} ms and was stopped; it is not retried.`;
    case "cancelled":
      return "The install command was cancelled and its process was stopped; it is not retried.";
    case "could_not_start":
      return "The install command could not be started.";
  }
}

/**
 * The last characters of the output, masked the way global memory masks secrets; withheld when a credential still shows after masking, or when the
 * masking module cannot be loaded. The module is loaded here, so that no entry point statically imports src/memory/global/.
 */
async function outputTailOf(raw: RawInvocationResult, load: LoadRedaction): Promise<string> {
  let redaction: Awaited<ReturnType<LoadRedaction>>;
  try {
    redaction = await load();
  } catch {
    return UNMASKABLE;
  }
  const { redactSecrets, stillHasSecret } = redaction;
  const masked = redactSecrets(raw.stdout + raw.stderr).text;
  // The final gate looks at the tail that is kept, not at the whole output (up to 2 MB): `findSecret` is not linear on long runs of `a-a-a-...`, and nothing outside the tail is returned.
  const tail = masked.slice(-INSTALL_OUTPUT_TAIL_CHARS);
  return stillHasSecret(tail) ? WITHHELD : tail;
}

/**
 * Writes the marker that says `argv` is installed in `worktreeDir`, the same file a successful install writes. `copiedFrom` names the part whose installed
 * folder was copied in (`install-share.ts`); the marker then makes a second call for this worktree a no-op exactly as an install does. Throws when it cannot write.
 */
export async function writeInstallMarker(worktreeDir: string, argv: readonly string[], durationMs: number, copiedFrom?: string): Promise<void> {
  const record = {
    schema_version: 1 as const,
    command: argv.join(" "),
    command_sha256: sha256String(identityOf(argv)),
    installed_at: new Date().toISOString(),
    duration_ms: durationMs,
    exit_code: 0 as const,
    ...(copiedFrom !== undefined ? { copied_from: copiedFrom } : {}),
  };
  await writeDurably(markerPath(worktreeDir), `${JSON.stringify(InstallMarker.parse(record), null, 2)}\n`);
}

/**
 * Runs the configured install command once in `input.worktreeDir`. Never throws for an install outcome: every outcome is a result. Nothing is run
 * when no command is configured, when the marker shows the same command already ran in this worktree, or when the command is refused.
 */
export async function runInstallStep(input: InstallStepInput, deps: InstallStepDeps = {}): Promise<InstallStepResult> {
  const argv = input.installCommand;
  if (argv === undefined) return skipped(null, false);
  const command = argv.join(" ");
  const marker = markerPath(input.worktreeDir);
  if (await isInstalled(marker, argv)) return skipped(command, true);

  const [program, ...args] = argv;
  if (program === undefined || program.trim() === "") return notRun(command, "build.parallel.installCommand is blank; nothing was run.");
  const env = testCommandEnv(withoutCredentials(input.env ?? processEnv()));
  if (!(await isResolvable(program, env))) return notRun(command, `The install program ${program} was not found, so nothing was run.`);

  let raw: RawInvocationResult | null = null;
  const launch = await launchFor(program, args, env).catch(() => null);
  if (launch !== null) {
    raw = await runProcess({
      command: launch.command,
      args: launch.args,
      cwd: input.worktreeDir,
      env,
      timeoutMs: input.timeoutMs,
      maxOutputBytes: MAX_CAPTURED_OUTPUT_BYTES,
      killTree: true,
      projectCommand: true,
      ...(launch.verbatim ? { windowsVerbatimArguments: true } : {}),
    }).catch(() => null);
  }

  const outcome = outcomeOf(raw, currentRunCancelled());
  const ran = raw !== null && outcome !== "could_not_start";
  const exitCode = raw?.exitCode ?? null;
  const durationMs = raw?.durationMs ?? 0;
  const ok = outcome === "ok";
  let reason = reasonFor(outcome, exitCode, input.timeoutMs);
  if (ok) {
    try {
      const record = { schema_version: 1 as const, command, command_sha256: sha256String(identityOf(argv)), installed_at: new Date().toISOString(), duration_ms: durationMs, exit_code: 0 as const };
      await writeDurably(marker, `${JSON.stringify(InstallMarker.parse(record), null, 2)}\n`);
    } catch {
      reason = "The install succeeded, but its marker could not be saved, so the next call for this worktree will run it again.";
    }
  }
  if (ran && deps.events !== undefined) {
    await deps.events.emit("install_step", { part: input.partName, command, ok, exitCode, durationMs });
  }
  return { ran, ok, alreadyInstalled: false, command, exitCode, durationMs, outputTail: raw === null ? "" : await outputTailOf(raw, deps.loadRedaction ?? loadRedaction), reason };
}
