// The time limit of the test suite. An explicit `tests.timeoutMs` is used as is. When the user did not set one, the baseline run keeps the flat default
// (it is what measures) and the phase runs get max(default, 2 x the measured baseline duration), capped at the schema maximum.
//
// The limit is not part of what the person approved about the command: a change of it never touches `command_sha256`, `argv`, `approved` or the drift list.

import { readdir } from "node:fs/promises";
import { DEFAULT_TEST_TIMEOUT_MS, MAX_TEST_TIMEOUT_MS, type OsaConfig } from "../domain/osa-config.ts";
import { osaDir } from "../util/paths.ts";
import { readSuiteRuns, type SuiteRunEntry } from "./test-runner.ts";
import { writePin, type TestCommandPin } from "./test-command.ts";

export const LIMIT_SCALE_FACTOR = 2;
/** The plan warns when the last known suite duration is at least this share of the limit in force. */
export const LIMIT_WARN_SHARE = 0.6;

/** Whether the pinned limit was set by the user. A pin from before `timeout_source` counts as set only when it differs from the default. */
export function pinLimitIsExplicit(pin: Pick<TestCommandPin, "timeout_ms" | "timeout_source">): boolean {
  return pin.timeout_source === undefined ? pin.timeout_ms !== DEFAULT_TEST_TIMEOUT_MS : pin.timeout_source === "config";
}

export interface PhaseLimit {
  readonly timeoutMs: number;
  /** True when the limit was scaled up from the baseline duration. */
  readonly scaled: boolean;
  /** Why the flat default is in force when no baseline duration could be used; null otherwise. */
  readonly fallbackReason: string | null;
}

/** A baseline entry that measured the suite's duration: it ran to the end (any exit), so its duration is the suite's. */
export function measuredBaselineMs(runs: readonly SuiteRunEntry[], commandSha256: string | null): number | null {
  const baseline = runs.filter((run) => run.kind === "baseline" && run.command_sha256 === commandSha256).at(-1);
  if (baseline === undefined) return null;
  if (baseline.result !== "passed" && baseline.result !== "flaky" && baseline.result !== "failed") return null;
  return baseline.duration_ms !== null && baseline.duration_ms > 0 ? baseline.duration_ms : null;
}

/** The limit of a PHASE suite run. */
export function phaseLimit(pin: Pick<TestCommandPin, "timeout_ms" | "timeout_source" | "command_sha256">, runs: readonly SuiteRunEntry[] | null): PhaseLimit {
  if (pinLimitIsExplicit(pin)) return { timeoutMs: pin.timeout_ms, scaled: false, fallbackReason: null };
  const measured = runs === null ? null : measuredBaselineMs(runs, pin.command_sha256);
  if (measured === null) {
    return { timeoutMs: pin.timeout_ms, scaled: false, fallbackReason: "the baseline run did not run or did not finish, so its duration is unknown" };
  }
  const scaledMs = Math.min(MAX_TEST_TIMEOUT_MS, Math.max(pin.timeout_ms, Math.ceil(measured * LIMIT_SCALE_FACTOR)));
  return { timeoutMs: scaledMs, scaled: scaledMs > pin.timeout_ms, fallbackReason: null };
}

/** The pin to hand a phase run: the same pin with the phase limit. Never written to disk. */
export async function pinForPhaseRun(repoDir: string, osaRunId: string, pin: TestCommandPin): Promise<TestCommandPin> {
  if (pinLimitIsExplicit(pin)) return pin;
  let runs: readonly SuiteRunEntry[] | null = null;
  try {
    runs = (await readSuiteRuns(repoDir, osaRunId))?.runs ?? null;
  } catch {
    runs = null;
  }
  const limit = phaseLimit(pin, runs);
  return limit.timeoutMs === pin.timeout_ms ? pin : { ...pin, timeout_ms: limit.timeoutMs };
}

function isRealDuration(run: SuiteRunEntry): run is SuiteRunEntry & { duration_ms: number } {
  return (run.result === "passed" || run.result === "flaky" || run.result === "failed") && run.duration_ms !== null && run.duration_ms > 0;
}

/**
 * The last known duration of the suite: this run's own baseline, else the newest baseline of another run of this project. Never throws.
 * (The project memory files hold facts about runs, not timings; the saved suite-run records are where the durations are.)
 */
export async function lastKnownSuiteMs(repoDir: string, osaRunId: string): Promise<number | null> {
  try {
    const own = (await readSuiteRuns(repoDir, osaRunId))?.runs.filter((run) => run.kind === "baseline" && isRealDuration(run)).at(-1);
    if (own !== undefined) return own.duration_ms;
  } catch {
    // Fall through to the other runs.
  }
  try {
    const dirs = await readdir(`${osaDir(repoDir)}/runs`);
    let best: { at: string; ms: number } | null = null;
    for (const dir of dirs) {
      if (dir === osaRunId) continue;
      try {
        for (const run of (await readSuiteRuns(repoDir, dir))?.runs ?? []) {
          if (run.kind === "baseline" && isRealDuration(run) && (best === null || run.started_at > best.at)) best = { at: run.started_at, ms: run.duration_ms };
        }
      } catch {
        // An unreadable record of another run is skipped.
      }
    }
    return best?.ms ?? null;
  } catch {
    return null;
  }
}

function minutes(ms: number): string {
  return ms >= 60_000 ? `${String(Math.round(ms / 60_000))} minutes` : `${String(Math.round(ms / 1000))} seconds`;
}

/** The plan-approval warning when the last known duration is at least 60% of the limit in force; null otherwise. */
export function suiteLimitWarning(lastMs: number | null, limitMs: number): string | null {
  if (lastMs === null || lastMs < limitMs * LIMIT_WARN_SHARE) return null;
  return `**Warning:** the test suite last took ${minutes(lastMs)}, which is ${String(Math.round((lastMs / limitMs) * 100))}% of the ${minutes(limitMs)} limit, so the limit may be too short. To raise it, set tests.timeoutMs in your own config, ~/.osa/config.json (milliseconds, up to ${String(MAX_TEST_TIMEOUT_MS)}).`;
}

export interface LimitChange {
  readonly old: number;
  readonly new: number;
}

/**
 * Carry-on/resume: re-reads `tests.timeoutMs` from the current config. When the limit in force differs from the pinned one, only the limit
 * fields of the pin are rewritten (the command, its hash, the approval and the drift record stay as they were) and the change is returned.
 */
export async function refreshPinLimit(repoDir: string, pin: TestCommandPin, config: OsaConfig): Promise<{ pin: TestCommandPin; change: LimitChange | null }> {
  const nextMs = config.tests.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
  const nextSource = config.tests.timeoutMs === undefined ? "default" : "config";
  const sameSource = pinLimitIsExplicit(pin) === (nextSource === "config");
  if (nextMs === pin.timeout_ms && sameSource) return { pin, change: null };
  const next: TestCommandPin = { ...pin, timeout_ms: nextMs, timeout_source: nextSource };
  await writePin(repoDir, next);
  return { pin: next, change: nextMs === pin.timeout_ms ? null : { old: pin.timeout_ms, new: nextMs } };
}
