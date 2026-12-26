// Runs root: <repo>/.osa/runs/<run-id> (eventsPath in src/osa/events.ts), not <cwd>/runs, which holds only tracked artifacts.
// EVENT_LOG = events.jsonl, one {schema_version, at, run_id, event, data} object per line (src/osa/events.ts).
// FINAL_STATE = mcp-result.json {finished_at, report, error, cancelled} (launchRunJob / osa_cancel in src/mcp/tools/osa.ts), else
// cli-result.json (same shape, written by the foreground wrapper in main.ts); when both parse, the later finished_at wins.
// FOREGROUND_RECORD = cli-run.json {runId, pid, host, startedAt}; CANCEL_REQUEST = cancel-request.json {runId, requestedAt}.
// Status: a completed final state wins; else a cancel request for this run gives cancelled; else the final state's status, or running.
// VERIFICATION.tests = the latest phase entries of suite-runs.json, worst wins (passed / failed / flaky / unverified; see testsState); typecheck has no existing record.
// VERIFICATION.reviewVerdict = report.review.level from mcp-result.json, verbatim.
// stage = report.stage from mcp-result.json, else the latest stage in progress.json.
// cap_stopped = true in either result file: the token cap stopped the run before its build, so it can be carried on.

import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { stoppedByCapBeforeBuild } from "../../osa/text-cap.ts";
import { isValidRunId } from "./route.ts";
import { readLiveTurns } from "./live-view.ts";
import type { LiveTurnView } from "./live-view.ts";

export type RunStatus = "running" | "completed" | "failed" | "cancelled";
export type CheckState = "passed" | "failed" | "flaky" | "unverified" | "not recorded";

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
  verification: VerificationView;
  /** Present only on a status of a run with a token cap: the run's estimate over all sessions (null when its totals file cannot be read) and the cap. */
  tokens?: { used: number | null; cap: number };
  /** Present only while the run is running and some turn is live: the running turns (see live-view.ts). */
  liveTurns?: LiveTurnView[];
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
 * The suite result the run summary agrees with: only a full-suite run of a phase counts (a baseline run says nothing about the built code), the latest entry
 * of each phase wins, and the worst phase decides. Only `passed` is a pass: a re-run that rescued failed tests is `flaky`, and a run that never produced a
 * verdict (no command, could not start, cancelled) is `unverified`. A run with only a baseline is `unverified`, not `passed`.
 */
export function testsState(suite: Record<string, unknown> | null): CheckState {
  const runs = suite?.["runs"];
  if (!Array.isArray(runs) || runs.length === 0) return "not recorded";
  const latest = new Map<number, string>();
  let sawBaseline = false;
  for (const r of runs) {
    const o = asObject(r);
    if (o === null) continue;
    if (o["kind"] === "baseline") {
      sawBaseline = true;
      continue;
    }
    latest.set(typeof o["phase"] === "number" ? o["phase"] : -1, typeof o["result"] === "string" ? o["result"] : "");
  }
  if (latest.size === 0) return sawBaseline ? "unverified" : "not recorded";
  // A phase that had no test yet says nothing about a build whose later phases ran them: the last phase's run covers the whole project.
  const lastRun = Math.max(...[...latest].filter(([, r]) => r !== "no_tests").map(([phase]) => phase));
  const results = [...latest].filter(([phase, r]) => !(r === "no_tests" && phase < lastRun)).map(([, r]) => r);
  if (results.some((r) => r === "failed" || r === "timed_out")) return "failed";
  if (results.some((r) => r === "flaky")) return "flaky";
  return results.every((r) => r === "passed") ? "passed" : "unverified";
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

/** The status the final state alone gives (running when there is none). */
export async function finalStatusOf(folder: string): Promise<RunStatus> {
  return statusFromFinal(await readFinalState(folder));
}

/** True when cancel-request.json parses and names this run. */
export async function hasCancelRequest(folder: string, runId: string): Promise<boolean> {
  const req = await readJsonObject(join(folder, CANCEL_REQUEST));
  return req !== null && req["runId"] === runId;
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
  const final = await readFinalState(folder);
  const finalStatus = statusFromFinal(final);
  const cancelRequested = await hasCancelRequest(folder, runId);
  const status: RunStatus = finalStatus === "completed" ? "completed" : cancelRequested ? "cancelled" : finalStatus;
  const report = finalStatus === "running" ? null : asObject(final?.["report"]);
  const review = asObject(report?.["review"]);
  const verdict = review?.["level"];
  const events = countEvents(await readText(eventLogPath(folder)));
  const reportStage = report?.["stage"];
  const liveTurns = status === "running" ? await readLiveTurns(folder) : [];
  return {
    ...(liveTurns.length > 0 ? { liveTurns } : {}),
    runId,
    folder,
    status,
    stage: typeof reportStage === "string" ? reportStage : stageFromProgress(await readJsonObject(join(folder, PROGRESS))),
    eventCount: events.count,
    lastEventType: events.last,
    verification: {
      tests: testsState(await readJsonObject(join(folder, SUITE_RUNS))),
      typecheck: "not recorded",
      reviewVerdict: typeof verdict === "string" && verdict !== "" ? verdict : NOT_RECORDED,
    },
  };
}

/** The tests state of a run from its suite record, read the way `status` reads it. `repoDir/.osa/runs/<id>/suite-runs.json`. */
export async function readTestsState(runFolderPath: string): Promise<CheckState> {
  return testsState(await readJsonObject(join(runFolderPath, SUITE_RUNS)));
}
