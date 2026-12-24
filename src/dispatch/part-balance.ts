// How even the parts of a phase were, for the run record (`build.parallel.similarSizedParts` asks the planner for parts of similar size; this shows whether
// it did). Reads git and the parts' own timings and writes nothing. A figure that cannot be read is null, never guessed.
//
// Size is what the part's branch changed from the phase base: files, lines added and lines deleted (`git diff --numstat --no-renames`, a binary file counts as
// a file and no lines). Time is wall time from the part's start (before its worktree was made) to the end of its builder run, its setup time (start to the
// first builder dispatch: worktree and install, but not the wait for a provider slot, which comes after it) and, when it had one, its reviewer's time.
// `builder_turns` says when each builder really had a slot and a running process: that, and no other figure here, tells how many ran at once.

import { runProcess } from "../util/exec.ts";
import type { TurnLedgerEntry } from "./turn-ledger.ts";

const GIT_TIMEOUT_MS = 60_000;

export interface PartSize {
  readonly files: number;
  readonly added: number;
  readonly deleted: number;
}

/** What one part changed from `baseSha` on `branch`, or null when git cannot say. */
export async function partSizeOf(repoDir: string, baseSha: string, branch: string): Promise<PartSize | null> {
  try {
    const result = await runProcess({ command: "git", args: ["diff", "--numstat", "--no-renames", "-z", `${baseSha}..${branch}`, "--"], cwd: repoDir, timeoutMs: GIT_TIMEOUT_MS });
    if (result.exitCode !== 0) return null;
    return parseNumstat(result.stdout);
  } catch {
    return null;
  }
}

/** `git diff --numstat -z` output as a size. Pure. */
export function parseNumstat(stdout: string): PartSize {
  let files = 0;
  let added = 0;
  let deleted = 0;
  for (const record of stdout.split("\0")) {
    if (record === "") continue;
    const match = /^(\d+|-)\t(\d+|-)\t/.exec(record);
    if (match === null) continue;
    files += 1;
    if (match[1] !== "-") added += Number.parseInt(match[1] as string, 10);
    if (match[2] !== "-") deleted += Number.parseInt(match[2] as string, 10);
  }
  return { files, added, deleted };
}

/** One builder turn of a part by Harnessify's own clock (ISO-8601 UTC), copied from the part's turn ledger. A null time is not known. */
export interface BuilderTurnTimes {
  readonly turn_index: number;
  readonly slot_granted_at: string | null;
  readonly process_ended_at: string | null;
}

/**
 * The builder turns of part `name` in its ledger. A turn that was closed without running a process (stopped while it waited for a slot, refused by the
 * token cap) is left out: no builder was at work. A turn whose times were not recorded (an older ledger, or a turn Harnessify never saw end) is kept with
 * null, so a reader can tell "not known" from "did not run". Pure.
 */
export function builderTurnsOf(entries: readonly TurnLedgerEntry[], name: string): BuilderTurnTimes[] {
  return entries
    .filter((e) => e.part === name && e.archetype === "executor")
    .filter((e) => !(e.ended_at !== null && e.process_ended_at === null))
    .map((e) => ({ turn_index: e.turn_index, slot_granted_at: e.slot_granted_at ?? null, process_ended_at: e.process_ended_at ?? null }));
}

export interface PartBalanceInput {
  readonly part: string;
  readonly state: string;
  readonly size: PartSize | null;
  /** Epoch ms. Null when the parts runner did not report it. */
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly builderStartedAt: number | null;
  /** Wall time of the part's own reviewer (`build.parallel.partReviewers`), or null when it had none. */
  readonly reviewMs: number | null;
  /** From `builderTurnsOf`, or null when the part's ledger could not be read. */
  readonly builderTurns: readonly BuilderTurnTimes[] | null;
}

export interface PartBalanceRow {
  readonly part: string;
  readonly state: string;
  readonly files: number | null;
  readonly lines_added: number | null;
  readonly lines_deleted: number | null;
  readonly lines_changed: number | null;
  readonly wall_ms: number | null;
  readonly setup_ms: number | null;
  readonly review_ms: number | null;
  /** Null when the part's turn ledger could not be read: nothing is then known about its builders. */
  readonly builder_turns: readonly BuilderTurnTimes[] | null;
}

export interface PartBalanceReport {
  readonly parts: readonly PartBalanceRow[];
  /** Largest part's changed lines over the smallest's (at least 1). Null with fewer than two readable sizes or a part that changed no line. */
  readonly lines_ratio: number | null;
  /** Longest part's wall time over the shortest's. Null with fewer than two readable times. */
  readonly wall_ratio: number | null;
  /** The part with the longest wall time, or null. */
  readonly slowest_part: string | null;
  /** Longest wall time minus the mean wall time: the most that perfect balance could have taken off the builder phase. Null with no readable time. */
  readonly imbalance_ms: number | null;
}

function ratio(values: readonly number[]): number | null {
  if (values.length < 2) return null;
  const low = Math.min(...values);
  if (low <= 0) return null;
  return Math.round((Math.max(...values) / low) * 100) / 100;
}

/** The per-part rows and the imbalance figures of a phase. Pure. */
export function balanceReport(inputs: readonly PartBalanceInput[]): PartBalanceReport {
  const rows: PartBalanceRow[] = inputs.map((p) => ({
    part: p.part,
    state: p.state,
    files: p.size?.files ?? null,
    lines_added: p.size?.added ?? null,
    lines_deleted: p.size?.deleted ?? null,
    lines_changed: p.size === null ? null : p.size.added + p.size.deleted,
    wall_ms: p.startedAt !== null && p.endedAt !== null ? Math.max(0, p.endedAt - p.startedAt) : null,
    setup_ms: p.startedAt !== null && p.builderStartedAt !== null ? Math.max(0, p.builderStartedAt - p.startedAt) : null,
    review_ms: p.reviewMs,
    builder_turns: p.builderTurns,
  }));
  const lines = rows.flatMap((r) => (r.lines_changed === null ? [] : [r.lines_changed]));
  const walls = rows.flatMap((r) => (r.wall_ms === null ? [] : [r.wall_ms]));
  const slowest = walls.length === 0 ? null : (rows.find((r) => r.wall_ms === Math.max(...walls))?.part ?? null);
  const mean = walls.length === 0 ? null : walls.reduce((a, b) => a + b, 0) / walls.length;
  return {
    parts: rows,
    lines_ratio: ratio(lines),
    wall_ratio: ratio(walls),
    slowest_part: slowest,
    imbalance_ms: mean === null ? null : Math.round(Math.max(...walls) - mean),
  };
}
