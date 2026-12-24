// The build-turn stall window and hard ceiling, and how they are resolved from config. The defaults live here and only here: the
// `turn_stall_ms` fields of RunConfig and DriveConfig are optional with no schema default, so hand-built fixtures keep typechecking and
// there is a single place that decides what "absent" means.

import { z } from "zod";

/** Default stall window: a build turn with no sign of life for this long is stopped. */
export const DEFAULT_TURN_STALL_MS = 600_000;
/** Default hard ceiling on one build turn's total time. */
export const DEFAULT_TURN_CEILING_MS = 7_200_000;

/**
 * Default no-progress window for child processes that only use CPU: a turn whose only sign of life is its children using CPU, with no output, commit,
 * file change or session-log growth, is stopped after this long. 40 minutes: a healthy build takes 4 to 6 minutes and a large one with a slow suite
 * about 30, so this is a third more than the slowest build seen as a whole, and 80 minutes before the 2-hour ceiling.
 */
export const DEFAULT_TURN_BUSY_CHILD_MS = 2_400_000;
/**
 * Default no-progress window when the children also start and end commands: the same, but a command starting or ending does not restart it. 60 minutes,
 * twice the slowest build seen as a whole, and 60 minutes before the ceiling. It stops what the first window cannot: a loop that keeps launching short
 * commands (a poll with `sleep`, a test run repeated for ever) and so never looks like a child that merely burns CPU.
 */
export const DEFAULT_TURN_CHURN_CHILD_MS = 3_600_000;

/** A no-progress window setting: 0 switches it off, else 1000 to 7200000 ms. */
export const NoProgressWindow = z.number().int().refine((v) => v === 0 || (v >= 1000 && v <= 7_200_000), { message: "must be 0 (off) or between 1000 and 7200000" });

/** The resolved monitoring windows of one build turn. */
export interface TurnLimits {
  readonly ceilingMs: number;
  readonly stallMs: number;
  readonly pollMs: number;
}

/** min(5000, max(50, floor(stallMs / 4))): about four probe rounds per stall window, never more often than every 50 ms or rarer than 5 s. */
export function derivePollMs(stallMs: number): number {
  return Math.min(5000, Math.max(50, Math.floor(stallMs / 4)));
}

/** A stall window longer than the ceiling is clamped to it, so the ceiling decides. Pure. */
export function resolveTurnLimits(i: { readonly timeoutMs: number; readonly stallMs?: number | undefined }): TurnLimits {
  const stallMs = Math.min(i.stallMs ?? DEFAULT_TURN_STALL_MS, i.timeoutMs);
  return { ceilingMs: i.timeoutMs, stallMs, pollMs: derivePollMs(stallMs) };
}

/** The no-progress windows of one turn, as the watchdog takes them: a window that is off is absent. */
export interface NoProgressWindows {
  readonly busyChildMs?: number;
  readonly churnChildMs?: number;
}

/**
 * The two no-progress windows from a turn's settings. Absent = the default, 0 = off (the window is left out, so the watchdog behaves exactly as it did
 * before the windows existed). A window is never shorter than the stall window: the stall window is the shortest time a silent turn may be waited for.
 * Pure.
 */
export function resolveNoProgressWindows(i: { readonly stallMs: number; readonly busyChildMs?: number | undefined; readonly churnChildMs?: number | undefined }): NoProgressWindows {
  const one = (value: number | undefined, fallback: number): number | undefined => {
    const v = value ?? fallback;
    return v === 0 ? undefined : Math.max(v, i.stallMs);
  };
  const busyChildMs = one(i.busyChildMs, DEFAULT_TURN_BUSY_CHILD_MS);
  const churnChildMs = one(i.churnChildMs, DEFAULT_TURN_CHURN_CHILD_MS);
  return { ...(busyChildMs !== undefined ? { busyChildMs } : {}), ...(churnChildMs !== undefined ? { churnChildMs } : {}) };
}

/**
 * The no-progress settings a turn's monitor carries: the ones the run config (or a test's override) sets, and nothing else, so a config that sets none
 * gives a monitor of exactly `{ stallMs, pollMs }`. The default is applied later, by {@link resolveNoProgressWindows}. Pure.
 */
export function noProgressSettings(
  config: { readonly turn_busy_child_ms?: number | undefined; readonly turn_churn_child_ms?: number | undefined },
  override?: { readonly busyChildMs?: number | undefined; readonly churnChildMs?: number | undefined },
): { readonly busyChildMs?: number; readonly churnChildMs?: number } {
  const busyChildMs = override?.busyChildMs ?? config.turn_busy_child_ms;
  const churnChildMs = override?.churnChildMs ?? config.turn_churn_child_ms;
  return { ...(busyChildMs !== undefined ? { busyChildMs } : {}), ...(churnChildMs !== undefined ? { churnChildMs } : {}) };
}
