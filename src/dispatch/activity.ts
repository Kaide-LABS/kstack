// The build-turn activity probes: the evidence, beyond process output, that a provider is still working. Each probe is sampled once per
// poll round by the watchdog in `src/util/exec.ts`. They are read-only: git is run with `--no-optional-locks`, session logs are only
// stat'ed (never read), and the process table is a snapshot. Output alone is not enough because Claude Code's JSON output mode prints only
// at the end, and a silent provider waiting on a long test suite is working, not stalled.

import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ProviderId } from "../domain/run.ts";
import { runProcess, trustTrackedPids } from "../util/exec.ts";
import type { ActivityProbe, ProbeSample } from "../util/exec.ts";
import { descendantsOf, listProcessTable } from "../util/process-tree.ts";

/** What the default probes need to know about one build turn. */
export interface ActivityProbeInput {
  readonly provider: ProviderId;
  readonly repoDir: string;
  readonly cwd: string;
  /** The turn's merged spawn environment (session-log locations are resolved from it). */
  readonly env: Readonly<Record<string, string>>;
  readonly now?: () => number;
  readonly homeDir?: string;
  /** The turn's caller-chosen provider session id, when it has one; narrows Claude Code's session-log watch to that session's file and its subagent logs. */
  readonly sessionId?: string;
}

const GIT_TIMEOUT_MS = 10_000;
const MAX_TRACKED_FILES = 2000;
const MAX_LOG_FILES = 500;
const MAX_LISTED_PIDS = 5;

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isEnoent(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as NodeJS.ErrnoException).code === "ENOENT";
}

/** A new commit: HEAD's oid changed. An unborn branch fingerprints as `(no commits)`. */
export function commitProbe(repoDir: string): ActivityProbe {
  return {
    kind: "commit",
    async sample(): Promise<ProbeSample> {
      const raw = await runProcess({
        command: "git",
        args: ["--no-optional-locks", "rev-parse", "--verify", "-q", "HEAD"],
        cwd: repoDir,
        timeoutMs: GIT_TIMEOUT_MS,
      });
      if (raw.exitCode === null) return { error: `git rev-parse: ${raw.stderr.trim() || (raw.timedOut ? "timed out" : "could not be started")}` };
      const oid = raw.stdout.trim();
      if (raw.exitCode !== 0) {
        if (oid === "") return { fingerprint: "(no commits)", detail: "no commits yet" };
        return { error: `git rev-parse exited ${String(raw.exitCode)}` };
      }
      return { fingerprint: oid, detail: `new commit ${oid.slice(0, 12)}` };
    },
  };
}

/**
 * A change in the path, size or mtime of a modified or untracked, non-ignored file. OSA's own `.osa/` and `node_modules/` are excluded, so
 * OSA's writes cannot keep a stalled turn alive. Capped at the first 2000 sorted paths.
 */
export function fileChangeProbe(repoDir: string): ActivityProbe {
  let previous = new Map<string, string>();
  return {
    kind: "file_change",
    async sample(): Promise<ProbeSample> {
      const raw = await runProcess({
        command: "git",
        args: ["--no-optional-locks", "ls-files", "--modified", "--others", "--exclude-standard", "-z", "--", ":(top)", ":(exclude,top).osa", ":(exclude).osa", ":(exclude,top,glob)**/.osa/**", ":(exclude,top)node_modules"],
        cwd: repoDir,
        timeoutMs: GIT_TIMEOUT_MS,
      });
      if (raw.exitCode !== 0 || raw.timedOut) {
        return { error: `git ls-files: ${raw.exitCode === null ? raw.stderr.trim() || "could not be started" : `exited ${String(raw.exitCode)}`}` };
      }
      const paths = [...new Set(raw.stdout.split("\0").filter((p) => p !== ""))].sort().slice(0, MAX_TRACKED_FILES);
      const current = new Map<string, string>();
      await Promise.all(
        paths.map(async (p) => {
          try {
            const s = await stat(join(repoDir, p));
            current.set(p, `${String(s.size)}\0${String(s.mtimeMs)}`);
          } catch {
            current.set(p, "gone");
          }
        }),
      );
      const hash = createHash("sha256");
      for (const p of paths) hash.update(`${p}\0${current.get(p) ?? "gone"}\n`);
      const changed: string[] = [];
      for (const p of paths) {
        if (previous.get(p) !== current.get(p)) changed.push(p);
      }
      for (const p of previous.keys()) {
        if (!current.has(p)) changed.push(p);
      }
      previous = current;
      return { fingerprint: hash.digest("hex"), detail: `files changed: ${changed.slice(0, 3).join(", ")}` };
    },
  };
}

/** One watched session-log location. */
export interface WatchTarget {
  readonly path: string;
  readonly type: "file" | "dir";
  /** Directory walk depth, default 1 (the directory's own entries). */
  readonly depth?: number;
  /** Only files whose name ends with this count. */
  readonly suffix?: string;
}

interface DirSummary {
  count: number;
  size: number;
  maxMtime: number;
}

async function walkDir(dir: string, depth: number, suffix: string | undefined, acc: DirSummary): Promise<void> {
  if (depth <= 0 || acc.count >= MAX_LOG_FILES) return;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    if (acc.count >= MAX_LOG_FILES) return;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      try {
        await walkDir(full, depth - 1, suffix, acc);
      } catch (err) {
        if (!isEnoent(err)) throw err;
      }
    } else if (e.isFile() && (suffix === undefined || e.name.endsWith(suffix))) {
      try {
        const s = await stat(full);
        acc.count += 1;
        acc.size += s.size;
        acc.maxMtime = Math.max(acc.maxMtime, s.mtimeMs);
      } catch (err) {
        if (!isEnoent(err)) throw err;
      }
    }
  }
}

async function targetPart(t: WatchTarget): Promise<string> {
  try {
    if (t.type === "file") {
      const s = await stat(t.path);
      return `${String(s.size)}:${String(s.mtimeMs)}`;
    }
    const acc: DirSummary = { count: 0, size: 0, maxMtime: 0 };
    await walkDir(t.path, t.depth ?? 1, t.suffix, acc);
    return `${String(acc.count)}:${String(acc.size)}:${String(acc.maxMtime)}`;
  } catch (err) {
    if (isEnoent(err)) return "absent";
    throw err;
  }
}

/** Growth of the provider's own session log or event store: sizes and mtimes only, contents are never read. */
export function sessionLogProbe(targets: () => readonly WatchTarget[]): ActivityProbe {
  let previous: readonly string[] = [];
  let rounds = 0;
  let absentRounds = 0;
  let firstTarget: string | null = null;
  return {
    summary: () => (rounds > 0 && rounds === absentRounds && firstTarget !== null ? `no provider session log was found (${firstTarget})` : null),
    kind: "session_log",
    async sample(): Promise<ProbeSample> {
      const list = targets();
      let parts: string[];
      try {
        parts = await Promise.all(list.map((t) => targetPart(t)));
      } catch (err) {
        return { error: `session log: ${errText(err)}` };
      }
      rounds += 1;
      firstTarget ??= list[0]?.path ?? null;
      if (parts.length > 0 && parts.every((p) => p === "absent")) absentRounds += 1;
      const changedIndex = parts.findIndex((p, i) => previous[i] !== p);
      const changed = changedIndex >= 0 ? list[changedIndex]?.path ?? "" : "";
      previous = parts;
      return { fingerprint: parts.join("|"), detail: `session log grew (${changed})` };
    },
  };
}

/** Claude Code's project directory name: the absolute cwd with every non-alphanumeric character replaced by `-`. */
export function encodeClaudeProjectDir(cwd: string): string {
  return resolve(cwd).replace(/[^A-Za-z0-9]/g, "-");
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function dayDir(root: string, d: Date): string {
  return join(root, "sessions", String(d.getFullYear()), pad2(d.getMonth() + 1), pad2(d.getDate()));
}

/** Where each provider writes its session log or event store, resolved from the turn's environment. Best effort; Antigravity has none. */
export function sessionLogTargets(input: ActivityProbeInput): readonly WatchTarget[] {
  const home = input.homeDir ?? homedir();
  const env = input.env;
  switch (input.provider) {
    case "claude-code": {
      const base = env["CLAUDE_CONFIG_DIR"] || join(home, ".claude");
      const enc = encodeClaudeProjectDir(input.cwd);
      // A subagent's transcript is <session-id>/subagents/*.jsonl, one level below the session's own file. With the id known, that folder is
      // watched next to the file; without it, the project folder is walked down to those files (depth 3 from the project, 4 from `projects`).
      if (enc.length <= 200 && input.sessionId !== undefined) {
        const project = join(base, "projects", enc);
        return [
          { type: "file", path: join(project, `${input.sessionId}.jsonl`) },
          { type: "dir", path: join(project, input.sessionId, "subagents"), depth: 1, suffix: ".jsonl" },
        ];
      }
      if (enc.length <= 200) return [{ type: "dir", path: join(base, "projects", enc), depth: 3, suffix: ".jsonl" }];
      return [{ type: "dir", path: join(base, "projects"), depth: 4, suffix: ".jsonl" }];
    }
    case "opencode-cli": {
      // OpenCode keeps its data under XDG_DATA_HOME or ~/.local/share on every platform, Windows included (`opencode debug paths` on 2.1.1
      // reports C:\Users\<user>\.local\share\opencode), not under %LOCALAPPDATA%. OPENCODE_DATA overrides it.
      const data = env["OPENCODE_DATA"] || join(env["XDG_DATA_HOME"] || join(home, ".local", "share"), "opencode");
      return [
        { type: "file", path: join(data, "opencode.db") },
        { type: "file", path: join(data, "opencode.db-wal") },
        { type: "dir", path: join(data, "log"), depth: 1, suffix: ".log" },
      ];
    }
    case "codex-cli": {
      const root = env["CODEX_HOME"] || join(home, ".codex");
      const nowMs = (input.now ?? Date.now)();
      const today = new Date(nowMs);
      const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
      return [
        { type: "dir", path: dayDir(root, today), depth: 1, suffix: ".jsonl" },
        { type: "dir", path: dayDir(root, yesterday), depth: 1, suffix: ".jsonl" },
      ];
    }
    case "copilot-cli": {
      const root = env["COPILOT_HOME"] || join(home, ".copilot");
      return [
        { type: "dir", path: join(root, "session-state"), depth: 2 },
        { type: "dir", path: join(root, "logs"), depth: 1 },
      ];
    }
    case "antigravity-cli":
      return [];
    case "kiro-cli":
      // Kiro's session store location was not verified on this machine, so no session-log growth is watched; file and output activity still are.
      return [];
  }
}

/** Child CPU at or above this share of one core, over the time it was measured, is progress. A test run, a build or an install is well above it. */
export const CHILD_CPU_SHARE = 0.05;
/** The least CPU, in ms, that counts as progress: `ps` reports whole seconds, so less than that cannot be told from rounding. */
export const CHILD_CPU_MIN_MS = 1000;
/**
 * The CPU share is measured over about this much time (the latest rounds), not since the last progress: a child that sat idle for 25 minutes and then
 * works at 20% of a core would otherwise be judged against all 25 minutes and stay "idle" until the stall window had run out on it.
 */
export const CHILD_CPU_WINDOW_MS = 120_000;

function pidList(pids: readonly number[]): string {
  return pids.slice(0, MAX_LISTED_PIDS).map(String).join(", ");
}

/**
 * Running descendants of the provider process. A long silent command (a test suite, a build, an install) is work, but a child that is merely
 * still there is not: a test watcher, a dev server or an open prompt left running by the agent stays for hours and used to keep the turn alive
 * until the hard ceiling. A round counts as a sign of life only when it shows progress:
 *   - a descendant that was not there in the previous round (a command was started), or any descendant has just ended (a command finished), or
 *   - the descendants together used at least {@link CHILD_CPU_SHARE} of one core over the last {@link CHILD_CPU_WINDOW_MS} (or since the last progress, if that is
 *     shorter), and at least
 *     {@link CHILD_CPU_MIN_MS} ms of CPU (an idle watcher polling now and then stays below it).
 * Every `busy` answer is marked `childOnly` (`cpu`, or `churn` when a command started or ended): children are evidence that something is still running, not
 * that it gets anywhere, so the watchdog bounds how long they alone may keep a turn alive (`providers.turnBusyChildMs`, `providers.turnChildChurnMs`).
 * Children with neither are reported `idle`: no sign of life, and the watchdog then waits a longer stall window (see `idleChildMs`) before it
 * stops the turn. When the process table gives no CPU figure at all (an unsupported platform), nothing can be told, so the children are reported
 * busy as before and only the ceiling bounds them. Through the `cmd.exe` shim the provider is itself a child of `cmd.exe`, so only depth 2 and
 * below counts there. The PIDs seen in the latest snapshot are remembered so the stop can kill any that outlive the tree kill.
 */
export function processTreeProbe(list: typeof listProcessTable = listProcessTable, now: () => number = Date.now): ActivityProbe {
  let tracked: readonly number[] = [];
  let seen = new Set<number>();
  // CPU samples of the latest rounds since the last progress, oldest first; the first one is the reference of the CPU share (see CHILD_CPU_WINDOW_MS).
  let history: { readonly at: number; readonly cpu: ReadonlyMap<number, number> }[] = [];
  let idleNote: string | null = null;
  return trustTrackedPids({
    kind: "child_process",
    async sample(ctx): Promise<ProbeSample> {
      if (ctx.pid === undefined) return null;
      const snap = await list();
      if ("error" in snap) return { error: snap.error };
      const all = descendantsOf(ctx.pid, snap.rows, 1);
      tracked = all.map((d) => d.pid).filter((pid) => pid !== process.pid);
      const working = all.filter((d) => d.depth >= (ctx.viaCmdShim ? 2 : 1));
      if (working.length === 0) {
        // A command that was running has finished: that is progress too. Without it, a child that waited longer than the stall window would get the
        // turn stopped in the round right after it ended, before the provider has had a chance to react to it.
        const ended = seen.size;
        seen = new Set();
        history = [];
        idleNote = null;
        return ended > 0 ? { busy: true, detail: `${String(ended)} child process(es) ended`, childOnly: "churn" } : null;
      }
      const cpuOf = new Map(snap.rows.flatMap((r) => (r.cpuMs === undefined ? [] : [[r.pid, r.cpuMs] as const])));
      const at = now();
      const pids = working.map((d) => d.pid);
      const started = pids.filter((pid) => !seen.has(pid));
      // A command that finished while others keep running is progress too, whatever the others do.
      const finished = [...seen].filter((pid) => !pids.includes(pid));
      seen = new Set(pids);
      const cpu = new Map(pids.flatMap((pid) => (cpuOf.has(pid) ? [[pid, cpuOf.get(pid) as number] as const] : [])));
      const count = `${String(working.length)} running child process(es) (pids ${pidList(pids)})`;
      if (cpu.size === 0) {
        // No CPU figure for any child: cannot tell working from idle, so keep the earlier rule (busy while children exist).
        idleNote = null;
        // Left unmarked, as before: on a platform with no CPU figures nothing can tell work from waiting, so only the hard ceiling bounds these children.
        return { busy: true, detail: count };
      }
      const progress = (): { busy: true; detail: string; childOnly: "cpu" | "churn" } => {
        history = [{ at, cpu }];
        idleNote = null;
        const changes = [...(started.length > 0 ? [`${String(started.length)} new child process(es) started`] : []), ...(finished.length > 0 ? [`${String(finished.length)} child process(es) ended`] : [])];
        // A command that started or ended is one kind of progress, CPU alone another: the watchdog bounds each by its own window (see `busyChildMs`).
        return { busy: true, detail: changes.length > 0 ? `${changes.join("; ")}; ${count}` : `${count}, using CPU`, childOnly: changes.length > 0 ? "churn" : "cpu" };
      };
      if (started.length > 0 || finished.length > 0 || history.length === 0) return progress();
      history.push({ at, cpu });
      while (history.length > 2 && (history[1] as { at: number }).at <= at - CHILD_CPU_WINDOW_MS) history.shift();
      const baseline = history[0] as { readonly at: number; readonly cpu: ReadonlyMap<number, number> };
      let gained = 0;
      for (const [pid, ms] of cpu) gained += Math.max(0, ms - (baseline.cpu.get(pid) ?? ms));
      const elapsed = Math.max(1, at - baseline.at);
      if (gained >= CHILD_CPU_MIN_MS && gained >= CHILD_CPU_SHARE * elapsed) return progress();
      idleNote = `${count} were running, and in the last ${String(Math.round(elapsed / 1000))}s used ${String(Math.round(gained / 100) / 10)}s of CPU and started nothing new, so they were not counted as work (a test watcher, dev server or open prompt looks like this)`;
      return { idle: true, detail: idleNote };
    },
    trackedPids: () => tracked,
    summary: () => idleNote,
  });
}

/** The default probes of a build turn: commits, repo file changes, the provider's session log, and running child processes. */
export function defaultActivityProbes(input: ActivityProbeInput): readonly ActivityProbe[] {
  return [commitProbe(input.repoDir), fileChangeProbe(input.repoDir), sessionLogProbe(() => sessionLogTargets(input)), processTreeProbe()];
}
