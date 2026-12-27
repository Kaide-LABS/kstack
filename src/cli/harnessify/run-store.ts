// Runs root: <repo>/.osa/runs/<run-id> (eventsPath in src/osa/events.ts), not <cwd>/runs, which holds only tracked artifacts.
// EVENT_LOG = events.jsonl, one {schema_version, at, run_id, event, data} object per line (src/osa/events.ts).
// FINAL_STATE = mcp-result.json {finished_at, report, error, cancelled} (launchRunJob / osa_cancel in src/mcp/tools/osa.ts), else
// cli-result.json (same shape, written by the foreground wrapper in main.ts); when both parse, the later finished_at wins.
// FOREGROUND_RECORD = cli-run.json {runId, pid, host, startedAt}; CANCEL_REQUEST = cancel-request.json {runId, requestedAt}.
// Status: a completed final state wins; else a cancel request for this run gives cancelled; else the final state's status, or running.
// A final state and a cancel request belong to the attempt they were written in. `resume` starts another one and leaves the older files where they are, so
// both count only when they are newer than the moment the run was last taken (owner.<n>.json, src/osa/run-owner.ts). "running" here means that this attempt
// has no recorded end; whether its process still lives is asked by the verbs (whoWorks in index.ts), which then say "stopped".
// VERIFICATION.tests = report.tests.state of the final state, else the last phase entry of suite-runs.json, never as a pass (see testsState); typecheck has no existing record.
// VERIFICATION.reviewVerdict = report.review.level from mcp-result.json, verbatim.
// stage = report.stage from mcp-result.json, else the latest stage in progress.json.
// cap_stopped = true in either result file: the token cap stopped the run before its build, so it can be carried on.

import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { usageLimitTold } from "../../dispatch/usage-limit.ts";
import { finalCheckOpen } from "../../osa/errored-build.ts";
import { NO_PLAN_YET, stoppedByCapBeforeBuild } from "../../osa/text-cap.ts";
import { isValidRunId } from "./route.ts";
import { readLiveFile } from "./live-view.ts";
import { lastTaker } from "../../osa/run-owner.ts";
import type { TestsState } from "../../osa/tests-passed.ts";
import type { LiveTurnView } from "./live-view.ts";

/** `stopped`: no recorded end, and nobody works on it any more. Only the verbs find that out; {@link readRunSnapshot} says `running`. */
export type RunStatus = "running" | "completed" | "failed" | "cancelled" | "stopped";
export type CheckState = TestsState;

export interface VerificationView {
  tests: CheckState;
  typecheck: CheckState;
  reviewVerdict: string;
}

export interface RunSnapshot {
  runId: string;
  folder: string;
  status: RunStatus;
  stage: string | null;
  eventCount: number;
  lastEventType: string | null;
  /** Present only on a status of a build that somebody works on: the phase it is in, and how many the spec has (null when its record cannot be read). */
  phase?: { now: number; of: number | null };
  /** Present only on a status of a run that somebody works on while no turn is live: when the last event was written. */
  lastEventAt?: string;
  verification: VerificationView;
  /** Present only on a status of a run with a token cap: the run's estimate over all sessions (null when its totals file cannot be read) and the cap. */
  tokens?: { used: number | null; cap: number };
  /** Present only while the run is running and some turn is live: the running turns (see live-view.ts). */
  liveTurns?: LiveTurnView[];
  /** Present only when a run is `failed` but nothing of it failed: what kept it from its end, in a few words, and the command that carries it on. */
  open?: { what: string; next: string };
  /** Present only on a status, or at the end of a watch, of a run without a recorded end: where it is open and what to do there, or that nobody works on it. */
  note?: string;
}

export const EVENT_LOG = "events.jsonl";
export const FINAL_STATE = "mcp-result.json";
export const CLI_FINAL_STATE = "cli-result.json";
export const FOREGROUND_RECORD = "cli-run.json";
export const CANCEL_REQUEST = "cancel-request.json";
export const SUITE_RUNS = "suite-runs.json";
export const PROGRESS = "progress.json";
export const NOT_RECORDED = "not recorded";

export function eventLogPath(folder: string): string {
  return join(folder, EVENT_LOG);
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

async function readJsonObject(path: string): Promise<Record<string, unknown> | null> {
  const text = await readText(path);
  if (text === null) return null;
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function asObject(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function statusFromFinal(final: Record<string, unknown> | null): RunStatus {
  if (final === null || typeof final["finished_at"] !== "string") return "running";
  if (final["cancelled"] === true) return "cancelled";
  if (typeof final["error"] === "string") return "failed";
  const report = asObject(final["report"]);
  return report !== null && report["ok"] === true ? "completed" : "failed";
}

/**
 * Whether the tests passed. A finished run's report holds the answer (src/osa/tests-passed.ts) and is taken as it is. Before that, or for a run that stopped, the
 * last run of the tests during a phase is shown when it was not a pass; a pass is `unverified` then, because the files it saw were not the final ones.
 */
export function testsState(report: Record<string, unknown> | null, suite: Record<string, unknown> | null): CheckState {
  const final = asObject(report?.["tests"])?.["state"];
  if (typeof final === "string") return final as CheckState;
  const runs = suite?.["runs"];
  if (!Array.isArray(runs) || runs.length === 0) return "not recorded";
  const last = runs.map(asObject).filter((r) => r?.["kind"] === "phase").at(-1)?.["result"];
  return last === "failed" || last === "timed_out" ? "failed" : last === "flaky" ? "flaky" : "unverified";
}

function stageFromProgress(progress: Record<string, unknown> | null): string | null {
  if (progress === null) return null;
  let best: string | null = null;
  let bestAt = "";
  for (const [key, value] of Object.entries(progress)) {
    if (key === "schema_version" || key === "run_id" || key === "updated_at" || typeof value !== "string") continue;
    if (value >= bestAt) {
      best = key;
      bestAt = value;
    }
  }
  return best;
}

function countEvents(text: string | null): { count: number; last: string | null } {
  if (text === null) return { count: 0, last: null };
  let count = 0;
  let last: string | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    count += 1;
    try {
      const ev = asObject(JSON.parse(line))?.["event"];
      last = typeof ev === "string" ? ev : last;
    } catch {
      // A malformed line still counts as an event line.
    }
  }
  return { count, last };
}

/** The final state: mcp-result.json or cli-result.json, whichever parses; when both do, the later finished_at wins. */
export async function readFinalState(folder: string): Promise<Record<string, unknown> | null> {
  const mcp = await readJsonObject(join(folder, FINAL_STATE));
  const cli = await readJsonObject(join(folder, CLI_FINAL_STATE));
  const at = (o: Record<string, unknown> | null): string | null => (typeof o?.["finished_at"] === "string" ? (o["finished_at"] as string) : null);
  const mcpAt = at(mcp);
  const cliAt = at(cli);
  if (mcpAt === null) return cliAt === null ? mcp : cli;
  if (cliAt === null) return mcp;
  return Date.parse(cliAt) > Date.parse(mcpAt) ? cli : mcp;
}

/** True when the final state records that the token cap stopped the run before its build (never a cancelled one). */
export function stoppedByCapState(final: Record<string, unknown> | null): boolean {
  if (final === null || final["cancelled"] === true) return false;
  return final["cap_stopped"] === true || stoppedByCapBeforeBuild(asObject(final["report"]) as { stage?: string; exit_code?: number } | null);
}

const newer = (a: unknown, b: string): boolean => typeof a === "string" && Date.parse(a) > Date.parse(b);

/** True for the final state of an attempt that is over: the run was taken again since. A run that is finished stays finished; one paused after a phase is not. */
function ofEarlierAttempt(final: Record<string, unknown> | null, taken: { readonly since: string } | null): boolean {
  if (final === null || taken === null || !newer(taken.since, String(final["finished_at"]))) return false;
  return statusFromFinal(final) !== "completed" || asObject(asObject(final["report"])?.["build"])?.["final_state"] === "D6_PAUSED_AFTER_PHASE";
}

/** {@link readFinalState}, or null when it is the word of an earlier attempt. */
export async function finalStateOfThisAttempt(folder: string): Promise<Record<string, unknown> | null> {
  const final = await readFinalState(folder);
  return ofEarlierAttempt(final, await lastTaker(folder)) ? null : final;
}

/** The status the final state alone gives (running when there is none). */
export async function finalStatusOf(folder: string): Promise<RunStatus> {
  return statusFromFinal(await readFinalState(folder));
}

/** What a run that ended without a result is told as, where nothing of it failed: an AI provider's usage limit stopped it, or only its final check has no answer. Null for every other end. */
function openEnd(runId: string, final: Record<string, unknown> | null): NonNullable<RunSnapshot["open"]> | null {
  const report = asObject(final?.["report"]);
  const problems = Array.isArray(report?.["problems"]) ? report["problems"] : [final?.["error"]];
  const stopped = problems.filter((p) => typeof p === "string").join("\n");
  const limit = usageLimitTold(stopped);
  // Before the plan was locked there is no run to carry on, and `resume` refuses it.
  if (limit !== null && stopped.includes(NO_PLAN_YET)) return { what: "stopped at the usage limit of the AI provider before there was a plan, so nothing is lost", next: `send the same request again when the limit has lifted${limit.resets === null ? "" : ` (the provider says ${limit.resets})`}` };
  if (limit !== null) return { what: "stopped at the usage limit of the AI provider; what is finished is kept", next: `harnessify resume ${runId} (when the limit has lifted${limit.resets === null ? "" : `, the provider says ${limit.resets}`})` };
  if (!finalCheckOpen(report)) return null;
  return { what: "built, but the final check could not be carried out, so nothing is confirmed", next: `harnessify resume ${runId} (makes only the final check)` };
}

/** True when cancel-request.json parses, names this run and was not meant for an earlier attempt. */
async function hasCancelRequest(folder: string, runId: string, taken: { readonly since: string } | null): Promise<boolean> {
  const req = await readJsonObject(join(folder, CANCEL_REQUEST));
  return req !== null && req["runId"] === runId && !(taken !== null && newer(taken.since, String(req["requestedAt"])));
}

export interface ForegroundRecordView {
  runId: string;
  pid: number;
  host: string;
  startedAt: string;
}

/** cli-run.json when it parses, has the expected fields and names this run; otherwise null. */
export async function readForegroundRecord(folder: string, runId: string): Promise<ForegroundRecordView | null> {
  const r = await readJsonObject(join(folder, FOREGROUND_RECORD));
  if (r === null || r["runId"] !== runId) return null;
  const pid = r["pid"];
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
  if (typeof r["host"] !== "string" || typeof r["startedAt"] !== "string") return null;
  return { runId, pid, host: r["host"], startedAt: r["startedAt"] };
}

/** Whether the run was started to end at its spec (`--spec-only`): then carrying it on asks for no approval, because nothing is built. */
export async function startedSpecOnly(folder: string): Promise<boolean> {
  for (const raw of ((await readText(eventLogPath(folder))) ?? "").split("\n")) {
    if (!raw.includes('"run_started"')) continue;
    try {
      const e = asObject(JSON.parse(raw));
      // The first session decides: it is the one the person started with their words.
      if (e?.["event"] === "run_started") return asObject(e["data"])?.["spec_only"] === true;
    } catch {
      // ignore malformed lines
    }
  }
  return false;
}

/** True when the event log has an event with this name. */
export async function hasEvent(folder: string, name: string): Promise<boolean> {
  const text = await readText(eventLogPath(folder));
  if (text === null) return false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    try {
      if (asObject(JSON.parse(line))?.["event"] === name) return true;
    } catch {
      // ignore malformed lines
    }
  }
  return false;
}

export async function readRunSnapshot(runsDir: string, runId: string): Promise<RunSnapshot | null> {
  if (!isValidRunId(runId)) return null;
  const folder = resolve(runsDir, runId);
  try {
    if (!(await stat(folder)).isDirectory()) return null;
  } catch {
    return null;
  }
  // Read first: a run that is taken while the files are read is shown as it was before.
  const taken = await lastTaker(folder);
  const last = await readFinalState(folder);
  const final = ofEarlierAttempt(last, taken) ? null : last;
  const finalStatus = statusFromFinal(final);
  const cancelRequested = await hasCancelRequest(folder, runId, taken);
  const status: RunStatus = finalStatus === "completed" ? "completed" : cancelRequested ? "cancelled" : finalStatus;
  const report = finalStatus === "running" ? null : asObject(final?.["report"]);
  const open = status === "failed" ? openEnd(runId, final) : null;
  const review = asObject(report?.["review"]);
  const verdict = review?.["level"];
  const events = countEvents(await readText(eventLogPath(folder)));
  const reportStage = report?.["stage"];
  const live = status === "running" ? await readLiveFile(folder) : null;
  // A process that was killed leaves its turns "running" in the file; the one that carries the run on replaces the file with its own first turn.
  const liveTurns = live === null || (taken !== null && live.pid !== null && live.pid !== taken.pid) ? [] : live.turns;
  return {
    ...(liveTurns.length > 0 ? { liveTurns } : {}),
    ...(open !== null ? { open } : {}),
    runId,
    folder,
    status,
    stage: typeof reportStage === "string" ? reportStage : stageFromProgress(await readJsonObject(join(folder, PROGRESS))),
    eventCount: events.count,
    lastEventType: events.last,
    verification: {
      tests: testsState(report, await readJsonObject(join(folder, SUITE_RUNS))),
      typecheck: "not recorded",
      reviewVerdict: typeof verdict === "string" && verdict !== "" ? verdict : NOT_RECORDED,
    },
  };
}
