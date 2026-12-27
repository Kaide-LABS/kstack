// Terminal control of a run: the cancel request, the foreground cancel watcher and wrapper, the default cancel and the default resume.
// Child processes are started with execFile and an argument array only (never a shell).

import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { isValidRunId } from "./route.ts";
import { CANCEL_REQUEST, CLI_FINAL_STATE, FINAL_STATE, FOREGROUND_RECORD, finalStateOfThisAttempt, finalStatusOf, hasEvent, readFinalState, readRunSnapshot, startedSpecOnly, stoppedByCapState } from "./run-store.ts";
import { notifyMessageFor, sendNotification } from "./notify.ts";
import type { NotifyMessage } from "./notify.ts";
import { recordRunLocation } from "./run-index.ts";
import type { OsaToolDeps } from "../../mcp/tools/osa.ts";
import { PlanRequestFile, backfillPlanRequest, planRequestPath } from "../../osa/plan-request.ts";
import { endedBeforeAnyModelAnswer, stoppedByCapBeforeBuild } from "../../osa/text-cap.ts";
import { savedReplyTokens } from "../../osa/token-totals.ts";
import { lookAtRun, takeRun } from "../../osa/run-owner.ts";
import type { RunLook, RunOwner } from "../../osa/run-owner.ts";
import { runCancelScope, runProcess } from "../../util/exec.ts";
import type { OsaRunReport } from "../../osa/pipeline.ts";
import { OsaError, UsageError } from "../../domain/errors.ts";
import { redactJson } from "../../util/redact.ts";

export interface CancelRequest { runId: string; requestedAt: string }
export interface ForegroundRecord { runId: string; pid: number; host: string; startedAt: string }

export interface CancelDeps {
  runsDir: string;
  graceMs: number;
  pollIntervalMs: number;
  isAlive(pid: number): boolean;
  processName(pid: number): Promise<string | null>;
  killTree(pid: number): Promise<boolean>;
  hostName(): string;
  now(): number;
}

export const DEFAULT_CANCEL_GRACE_MS = 30_000;
export const DEFAULT_CANCEL_POLL_MS = 500;
export const POSIX_KILL_GRACE_MS = 5_000;

type Writer = { write(chunk: string): void };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function runFolder(runsDir: string, runId: string): string {
  if (!isValidRunId(runId)) throw new Error(`invalid run id ${runId}`);
  return resolve(runsDir, runId);
}

/** Creates cancel-request.json with an exclusive create. "exists" when a request is already there. */
export async function writeCancelRequest(runsDir: string, runId: string, requestedAt: string): Promise<"created" | "exists"> {
  const body: CancelRequest = { runId, requestedAt };
  try {
    await writeFile(join(runFolder(runsDir, runId), CANCEL_REQUEST), JSON.stringify(body) + "\n", { encoding: "utf8", flag: "wx" });
    return "created";
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return "exists";
    throw err;
  }
}

/** Removes the request this command created (only after a failed cancel). */
export async function removeCancelRequest(runsDir: string, runId: string): Promise<void> {
  await rm(join(runFolder(runsDir, runId), CANCEL_REQUEST), { force: true });
}

/**
 * Polls for cancel-request.json naming this run and aborts the controller when it appears. A request for another id, or one that does not
 * parse, is ignored.
 */
export function watchForCancel(runsDir: string, runId: string, abort: AbortController, pollIntervalMs: number): { stop(): void } {
  const path = join(runFolder(runsDir, runId), CANCEL_REQUEST);
  let stopped = false;
  let busy = false;
  const timer = setInterval(() => {
    if (stopped || busy) return;
    busy = true;
    readFile(path, "utf8")
      .then((text) => {
        const v: unknown = JSON.parse(text);
        if (!stopped && typeof v === "object" && v !== null && (v as Record<string, unknown>)["runId"] === runId) {
          abort.abort();
          stop();
        }
      })
      .catch(() => undefined)
      .finally(() => {
        busy = false;
      });
  }, pollIntervalMs);
  timer.unref?.();
  const stop = (): void => {
    stopped = true;
    clearInterval(timer);
  };
  return { stop };
}

export interface ForegroundInput<R> {
  runsDir: string;
  runId: string;
  pid: number;
  host: string;
  pollIntervalMs: number;
  err: Writer;
  now(): Date;
  /** Runs the pipeline; the signal aborts when a cancel request for this run appears. */
  run(abort: AbortController): Promise<R>;
  /** The run as the caller owns it already. Absent: the run is taken here, and given free at the end. */
  owner?: RunOwner;
}

/** Takes a run that nobody works on. A failure to write is only warned about, like the other records of a foreground run. */
async function ownForeground(folder: string, err: Writer): Promise<RunOwner | null> {
  try {
    const look = await lookAtRun(folder);
    const owner = look.heldBy === null ? await takeRun(folder, look) : null;
    if (owner !== null) return owner;
    throw new Error("another process took the run");
  } catch (e) {
    err.write(`warning: could not record that this process works on the run: ${e instanceof Error ? e.message : String(e)}\n`);
    return null;
  }
}

/**
 * Writes cli-run.json, runs the pipeline with the cancel watcher, then writes cli-result.json (same shape as mcp-result.json). A write
 * failure prints a warning to err and changes nothing else; an error from the pipeline is rethrown after the result is written.
 */
export async function runForeground<R>(input: ForegroundInput<R>): Promise<R> {
  const folder = runFolder(input.runsDir, input.runId);
  const record: ForegroundRecord = { runId: input.runId, pid: input.pid, host: input.host, startedAt: input.now().toISOString() };
  try {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, FOREGROUND_RECORD), JSON.stringify(record) + "\n", "utf8");
  } catch (e) {
    input.err.write(`warning: could not write ${FOREGROUND_RECORD}: ${e instanceof Error ? e.message : String(e)}\n`);
  }
  const owner = input.owner ?? (await ownForeground(folder, input.err));
  const abort = new AbortController();
  owner?.lost.addEventListener("abort", () => abort.abort(), { once: true });
  const watcher = watchForCancel(input.runsDir, input.runId, abort, input.pollIntervalMs);
  let report: R | null = null;
  let error: string | null = null;
  let thrown: { e: unknown } | null = null;
  try {
    report = await input.run(abort);
  } catch (e) {
    thrown = { e };
    error = e instanceof Error ? e.message : String(e);
  } finally {
    watcher.stop();
  }
  const cancelled = abort.signal.aborted;
  if (owner?.stillOwns() === false) {
    // This process was paused and another one took the run over: what the run came to is that one's to record.
    const why = `run ${input.runId} was taken over by another process while this one was paused, so it was stopped here`;
    if (thrown === null) throw new Error(why);
    input.err.write(`error: ${why}.\n`);
    throw thrown.e;
  }
  try {
    // A run whose AI tools were gone, or whose planner could not be reached, began no build work: like after a cap stop, `harnessify resume` can carry it on.
    const toolsGone = thrown?.e instanceof OsaError && thrown.e.details["toolsGone"] === true;
    const body = { finished_at: input.now().toISOString(), report: cancelled ? null : report, error: cancelled ? null : error, cancelled, ...(!cancelled && (toolsGone || stoppedByCapBeforeBuild(report as Partial<OsaRunReport> | null, thrown?.e)) ? { cap_stopped: true } : {}) };
    await writeFile(join(folder, CLI_FINAL_STATE), JSON.stringify(redactJson(body), null, 2) + "\n", "utf8");
  } catch (e) {
    input.err.write(`warning: could not write ${CLI_FINAL_STATE}: ${e instanceof Error ? e.message : String(e)}\n`);
  }
  if (input.owner === undefined) await owner?.release();
  if (thrown !== null) throw thrown.e;
  return report as R;
}

export interface ForegroundCommandInput<R> {
  repoDir: string;
  runId: string;
  /** Where the run's repo dir is recorded (run-index.ts), so the verbs find it from another cwd. */
  indexDir: string;
  pid: number;
  host: string;
  pollIntervalMs: number;
  err: Writer;
  now(): Date;
  run(abort: AbortController): Promise<R>;
  /** Prints the report of a run that returned (not called when it threw). */
  print(report: R): Promise<void>;
  /** --notify or the notify config key; asked once the run has ended. */
  notifyEnabled(): Promise<boolean>;
  notifier(message: NotifyMessage): Promise<void>;
}

/**
 * The `osa` foreground run: records the run's repo dir, runs it through runForeground, prints the report, then sends the notification
 * when enabled. A run that throws is still notified (after cli-result.json recorded the error) before the error is rethrown, so the exit
 * code and the printed error are those of before. If cli-result.json could not be written the snapshot still reads running; a thrown run
 * has ended, so it is notified as failed.
 */
export async function runForegroundCommand<R>(input: ForegroundCommandInput<R>): Promise<R> {
  await recordRunLocation(input.indexDir, input.runId, input.repoDir, input.err);
  const runsDir = resolve(input.repoDir, ".osa", "runs");
  const notifyEnded = async (threw: boolean): Promise<void> => {
    if (!(await input.notifyEnabled())) return;
    const snap = await readRunSnapshot(runsDir, input.runId);
    if (snap === null) return;
    if (snap.status !== "running") await sendNotification(input.notifier, notifyMessageFor(snap));
    else if (threw) await sendNotification(input.notifier, notifyMessageFor({ ...snap, status: "failed" }));
  };
  let report: R;
  try {
    report = await runForeground({
      runsDir,
      runId: input.runId,
      pid: input.pid,
      host: input.host,
      pollIntervalMs: input.pollIntervalMs,
      err: input.err,
      now: input.now,
      run: input.run,
    });
  } catch (e) {
    await notifyEnded(true);
    throw e;
  }
  await input.print(report);
  await notifyEnded(false);
  return report;
}

// ---- default cancel ------------------------------------------------------------------------------------------------------------

export type ExecFileFn = (file: string, args: readonly string[]) => Promise<string>;

/** Runs a program through runProcess (argument array, no shell); rejects on a non-zero exit. */
export const realExecFile: ExecFileFn = async (file, args) => {
  const r = await runProcess({ command: file, args, cwd: process.cwd(), timeoutMs: 15_000, noShellFallback: true });
  if (r.exitCode !== 0 || r.timedOut) throw new Error(`${file} exited with ${String(r.exitCode)}`);
  return r.stdout;
};

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The process name of a pid (tasklist on Windows, ps elsewhere), or null when it cannot be read. */
export function makeProcessName(platform: NodeJS.Platform, run: ExecFileFn): (pid: number) => Promise<string | null> {
  return async (pid) => {
    try {
      if (platform === "win32") {
        const out = (await run("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"])).trim();
        const m = /^"([^"]+)","(\d+)"/.exec(out);
        return m !== null && Number(m[2]) === pid ? (m[1] as string) : null;
      }
      const out = (await run("ps", ["-p", String(pid), "-o", "comm="])).trim();
      return out === "" ? null : out;
    } catch {
      return null;
    }
  };
}

export interface KillTreeDeps {
  platform: NodeJS.Platform;
  exec: ExecFileFn;
  kill(pid: number, signal: NodeJS.Signals): void;
  isAlive(pid: number): boolean;
  sleep(ms: number): Promise<void>;
  posixGraceMs: number;
}

/** Windows: taskkill /PID <pid> /T /F. POSIX: SIGTERM, then SIGKILL after the grace if still alive. True when the kill succeeded. */
export function makeKillTree(d: KillTreeDeps): (pid: number) => Promise<boolean> {
  return async (pid) => {
    try {
      if (d.platform === "win32") {
        await d.exec("taskkill", ["/PID", String(pid), "/T", "/F"]);
        return true;
      }
      d.kill(pid, "SIGTERM");
      await d.sleep(d.posixGraceMs);
      if (d.isAlive(pid)) d.kill(pid, "SIGKILL");
      return true;
    } catch {
      return false;
    }
  };
}

export function realCancelDeps(runsDir: string): CancelDeps {
  return {
    runsDir,
    graceMs: DEFAULT_CANCEL_GRACE_MS,
    pollIntervalMs: DEFAULT_CANCEL_POLL_MS,
    isAlive: isPidAlive,
    processName: makeProcessName(process.platform, realExecFile),
    killTree: makeKillTree({
      platform: process.platform,
      exec: realExecFile,
      kill: (pid, sig) => void process.kill(pid, sig),
      isAlive: isPidAlive,
      sleep,
      posixGraceMs: POSIX_KILL_GRACE_MS,
    }),
    hostName: hostname,
    now: () => Date.now(),
  };
}

/**
 * Called after cancel-request.json was created for a running foreground run. 0 when the run ended cancelled (or its process had already
 * ended); 1 otherwise. The caller removes the request on 1.
 */
export async function defaultCancel(runId: string, pid: number, deps: CancelDeps, err: Writer): Promise<number> {
  const folder = runFolder(deps.runsDir, runId);
  if (!deps.isAlive(pid)) {
    err.write(`The run's process (pid ${pid}) had already ended; the run is recorded as cancelled.\n`);
    return 0;
  }
  const start = deps.now();
  while (deps.now() - start < deps.graceMs) {
    const final = await finalStatusOf(folder);
    if (final === "cancelled") {
      err.write(`Run ${runId} was cancelled.\n`);
      return 0;
    }
    if (final === "completed") {
      err.write(`Run ${runId} finished before the cancel took effect.\n`);
      return 1;
    }
    if (final === "failed") {
      err.write(`Run ${runId} ended with an error before the cancel took effect.\n`);
      return 0;
    }
    if (!deps.isAlive(pid)) {
      err.write(`The run's process (pid ${pid}) ended; the run is recorded as cancelled.\n`);
      return 0;
    }
    await sleep(deps.pollIntervalMs);
  }
  if (!deps.isAlive(pid)) {
    err.write(`The run's process (pid ${pid}) ended; the run is recorded as cancelled.\n`);
    return 0;
  }
  const name = await deps.processName(pid);
  if (name === null || !name.toLowerCase().includes("node")) {
    err.write(`error: pid ${pid} is not a node process (${name ?? "unknown"}); it was not stopped.\n`);
    return 1;
  }
  if (!(await deps.killTree(pid))) {
    err.write(`error: stopping the process tree of pid ${pid} failed.\n`);
    return 1;
  }
  err.write(`Run ${runId} did not stop within ${Math.round(deps.graceMs / 1000)} s; its process tree was stopped.\n`);
  return 0;
}

// ---- default resume ------------------------------------------------------------------------------------------------------------

/** Said when a command waits to find out whether another process still works on a run. */
export const SLOW_LOOK = "Checking whether another window or program still works on this run. This can take half a minute.\n";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Carries on a run through the existing osa_build carry-on (imported, unchanged), in this process. A run started from the terminal has its plan record
 * from the pipeline; one from before that gets it made here from its own files, or is refused with what is missing. The carry-on's own checks all still run.
 */
export async function defaultResume(repoDir: string, runsDir: string, runId: string, opts: { acceptRisky: boolean }, err: Writer, given: OsaToolDeps = {}): Promise<number> {
  // What the run says while it works, such as that the final check begins and how long it may take: this window shows nothing else until the end.
  const toolDeps: OsaToolDeps = { ...given, pipeline: { say: (line) => void err.write(`${line}\n`), ...given.pipeline } };
  if (!UUID_RE.test(runId)) {
    err.write(`error: ${runId} is not a run id the carry-on can use.\n`);
    return 1;
  }
  const folder = runFolder(runsDir, runId);
  // Looked at before anything about the run is read: if another process takes it after this, takeRun in resumeAfterCap refuses. A build is looked at again
  // by startOsaBuild.
  const look = await lookAtRun(folder, undefined, () => err.write(SLOW_LOOK));
  if (look.heldBy !== null) {
    err.write(`error: ${await (await import("../../mcp/tools/osa.ts")).ownedElsewhere(repoDir, runId, look)}\n`);
    return 1;
  }
  const final = await readFinalState(folder);
  if (!(await hasEvent(folder, "build_started"))) {
    // Also a run whose window was closed before its approval. If another process has taken it since the look above, takeRun refuses.
    const closed = (await finalStateOfThisAttempt(folder)) === null && (await hasEvent(folder, "prd_locked"));
    if (closed || stoppedByCapState(final)) return resumeAfterCap(repoDir, runsDir, runId, opts, err, toolDeps, look, closed);
  }
  const filled = await backfillPlanRequest(repoDir, runId);
  if (!filled.ok) {
    err.write(filled.message + "\n");
    return 1;
  }
  if (filled.wrote) err.write(`Run ${runId} was started from the terminal before its plan record was kept; the record was made from the run's own files (the original prompt was not saved).\n`);
  const mcp = await import("../../mcp/tools/osa.ts");
  const st = await mcp.osaRunStatus({ repo_dir: repoDir, run_id: runId }, toolDeps);
  if ("refusal" in st) {
    err.write(st.refusal + "\n");
    return 1;
  }
  const sha = (st as { spec_sha256?: string | null }).spec_sha256;
  if (typeof sha !== "string") {
    err.write(`error: run ${runId} has no spec to carry on from.\n`);
    return 1;
  }
  const out = await mcp.startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: sha, decision: "lock", accept_risky_assumptions: opts.acceptRisky }, toolDeps);
  if ("refusal" in out) {
    err.write(out.refusal + "\n");
    return 1;
  }
  err.write(out.message + "\n");
  if (out.status !== "started") return 1;
  await mcp.waitForJobs();
  const snap = await readRunSnapshot(runsDir, runId);
  return snap?.status === "completed" ? 0 : 1;
}

/** Moves the terminal's result of a run aside (never over an earlier one). The new path, or null when there is none. */
async function archiveCliResult(folder: string, kind: "capped" | "failed" = "capped"): Promise<string | null> {
  for (let n = 1; ; n++) {
    const target = join(folder, `cli-result.${kind}${n === 1 ? "" : `.${String(n)}`}.json`);
    if (await stat(target).then(() => true, () => false)) continue;
    return rename(join(folder, CLI_FINAL_STATE), target).then(() => target, () => null);
  }
}

/** Puts the records of the cap stop back after a carry-on that did nothing; the failed attempt's own result is kept beside them. */
async function putBackCapStop(folder: string, cli: string | null, mcpRecord: string | null): Promise<void> {
  await archiveCliResult(folder, "failed");
  if (cli !== null) await rename(cli, join(folder, CLI_FINAL_STATE));
  if (mcpRecord !== null) await rename(mcpRecord, join(folder, FINAL_STATE));
}

/**
 * Carries on a run that the token cap or a usage limit stopped before its build, or whose window was `closed` before it: the pipeline runs here from the saved plan (research that finished is reused), and the person
 * is asked at the approval gate in this terminal. A run started with `--spec-only` ends at its spec again, before the gate. Every refusal comes before anything is changed.
 */
async function resumeAfterCap(repoDir: string, runsDir: string, runId: string, opts: { acceptRisky: boolean }, err: Writer, toolDeps: OsaToolDeps, look: RunLook, closed: boolean): Promise<number> {
  const refuse = (why: string): number => {
    err.write(`error: ${why}\n`);
    return 1;
  };
  let request: PlanRequestFile;
  try {
    request = PlanRequestFile.parse(JSON.parse(await readFile(planRequestPath(repoDir, runId), "utf8")));
  } catch {
    return refuse(`the plan record of run ${runId} (.osa/runs/${runId}/plan-request.json) is missing or unreadable, so it cannot be carried on. Nothing was changed.`);
  }
  const specOnly = await startedSpecOnly(runFolder(runsDir, runId));
  if (!specOnly && !(toolDeps.pipeline?.interactive ?? (process.stdin.isTTY === true && process.stdout.isTTY === true))) {
    return refuse(`carrying run ${runId} on reaches the approval gate, which asks you. Run \`harnessify resume ${runId}\` in an interactive terminal, or call osa_spec again for it from your AI tool. Nothing was changed.`);
  }
  const mcp = await import("../../mcp/tools/osa.ts");
  const badConfig = await mcp.unreadableConfig(repoDir, toolDeps);
  if (badConfig !== null) return refuse(`${badConfig}\nNothing was changed. Correct the file, then run \`harnessify resume ${runId}\` again.`);
  const overCap = await mcp.tokenCapRefusal(repoDir, runId, toolDeps);
  if (overCap !== null) return refuse(overCap);
  const folder = runFolder(runsDir, runId);
  const owner = await takeRun(folder, look);
  if (owner === null) return refuse(`run ${runId} is already being carried on. Nothing was started.`);
  try {
    return await carryOnAfterCap(repoDir, runsDir, runId, request, opts, err, toolDeps, owner, refuse, closed, specOnly);
  } finally {
    await owner.release();
  }
}

/** {@link resumeAfterCap} once this process owns the run. */
async function carryOnAfterCap(repoDir: string, runsDir: string, runId: string, request: PlanRequestFile, opts: { acceptRisky: boolean }, err: Writer, toolDeps: OsaToolDeps, owner: RunOwner, refuse: (why: string) => number, closed: boolean, specOnly: boolean): Promise<number> {
  const mcp = await import("../../mcp/tools/osa.ts");
  const folder = runFolder(runsDir, runId);
  // The record of the stop is kept under another name. A run stopped over MCP is decided by its MCP record, which osa_spec moves aside too.
  const fromMcp = await mcp.stoppedByCap(repoDir, runId);
  const cliRecord = await archiveCliResult(folder);
  const mcpRecord = fromMcp ? await mcp.archiveResult(repoDir, runId, "capped") : null;
  if (!closed && (fromMcp ? mcpRecord === null : cliRecord === null)) {
    if (!(await hasEvent(folder, "prd_locked"))) return refuse(`the event log of run ${runId} (.osa/runs/${runId}/events.jsonl) is missing or damaged, so it cannot be shown that the run may be carried on. Nothing was changed.`);
    return refuse(`run ${runId} is already being carried on. Nothing was started.`);
  }
  const repliesBefore = await savedReplyTokens(repoDir, runId);
  const keepChance = async (report: { ok?: boolean; exit_code?: number } | null, error: string | null): Promise<void> => {
    // The old record must never go back over the work of another process.
    if (!owner.stillOwns()) return;
    const final = await readFinalState(folder);
    if (final?.["cap_stopped"] === true || final?.["cancelled"] === true) return;
    if (!endedBeforeAnyModelAnswer({ report, error, cancelled: false, buildStarted: await hasEvent(folder, "build_started"), repliesBefore, repliesAfter: await savedReplyTokens(repoDir, runId) })) return;
    await putBackCapStop(folder, cliRecord, mcpRecord);
    err.write(`No AI model answered, so the run can still be carried on: correct the problem, then run \`harnessify resume ${runId}\` again.\n`);
  };
  if (specOnly) err.write("This run was started with --spec-only, so it goes on up to its spec and ends there: nothing is approved and nothing is built.\n");
  if (opts.acceptRisky) err.write(specOnly ? "--accept-risky is not used here: there is no approval in such a run.\n" : "--accept-risky is not used here: you are asked at the approval gate.\n");

  const { runOsaCommand, renderOsaRunReport } = await import("../../osa/pipeline.ts");
  try {
    const report = await runForeground({
      runsDir,
      runId,
      pid: process.pid,
      host: hostname(),
      pollIntervalMs: DEFAULT_CANCEL_POLL_MS,
      err,
      now: () => new Date(),
      owner,
      run: (abort) =>
        runCancelScope(abort.signal, () =>
          runOsaCommand(
            { prompt: request.prompt, files: request.files, repoDir, yes: false, json: false, build: !specOnly, fromDraft: true, ...(Object.keys(request.answers).length > 0 ? { answers: request.answers } : {}) },
            // Without a build nobody is asked, so no terminal is needed; a question that came all the same would find none and stop the run.
            { ...toolDeps.pipeline, ...(specOnly ? { interactive: true } : {}), runId },
          ),
        ),
    });
    err.write(renderOsaRunReport(report) + "\n");
    await keepChance(report, null);
    return report.ok ? 0 : 1;
  } catch (e) {
    const code = refuse(e instanceof Error ? e.message : String(e));
    await keepChance(null, e instanceof Error ? e.message : String(e));
    return code;
  }
}
