// The early review of one part (`build.parallel.overlapReview`): while another part is still building, the part that finished is reviewed by the
// reviewer seat in its own worktree, so the combined review that follows has less to read.
//
// It is the ordinary review machinery, not a copy of it: one `runDispatch` with `reviewer_only`, under its own phase run id (so its hand-over record
// is never one of the part's builder records, which the combine step reads), seeded with the part's last builder record (`sealPartSeed`). The
// continuity checks, the hash attestation, the build-turn ledger and the per-provider slots all apply as they do to any reviewer turn.
//
// The early review only reads. A reviewer that changes the part anyway has its change undone (the worktree is put back on the tip it was reviewed
// at, an event says so, and the review counts as not completed); the one empty commit its record needs is dropped the same way, because the combine step trusts the tip the part's own records end at. What the
// reviewer finds is returned as text and handed to the combined review, which is mandatory and does the fixing, as it does for any finding.

import { randomUUID } from "node:crypto";
import type { HandoffRecord } from "../domain/relay.ts";
import { readHandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RunConfig } from "../domain/run.ts";
import type { EventSink } from "../osa/events.ts";
import { handoffPath } from "../util/paths.ts";
import { runProcess } from "../util/exec.ts";
import { changedPaths, isOsaPath, resetHard, revParse, workingTreeChanges } from "../verify/git.ts";
import type { PartLetter } from "./parts-index.ts";
import { sealPartSeed } from "./part-seed.ts";
import { planTurnSequence, type TurnPlan } from "./plan.ts";
import { waitingTestsReviewNote } from "./repair-tests.ts";
import type { RunDispatchDeps, RunResult } from "./run-loop.ts";

const GIT_TIMEOUT_MS = 120_000;
/** The most characters of one finding that go into the combined review's prompt. */
const FINDING_MAX_CHARS = 600;
/** The most findings of one part that go into the combined review's prompt. */
const FINDINGS_MAX = 12;

export type EarlyReviewOutcome =
  | { readonly kind: "skipped"; readonly letter: PartLetter; readonly part: string; readonly reason: string }
  | {
      readonly kind: "done";
      readonly letter: PartLetter;
      readonly part: string;
      /** True only when the review ran to a completed record and changed nothing. A review that is not complete leaves the part to the combined review in full. */
      readonly complete: boolean;
      /** Why the review is not complete, or null. */
      readonly reason: string | null;
      readonly reviewer: ProviderId | null;
      readonly runId: string;
      /** What the reviewer reported as wrong, one entry each, bounded. Empty when it found nothing. */
      readonly findings: readonly string[];
      readonly startedAt: number;
      readonly endedAt: number;
    };

/** The reviewer seat an early review would use, or null when the plan cannot say. */
export function earlyReviewerProvider(baseConfig: RunConfig): ProviderId | null {
  try {
    const { builder_only: _b, part_plan: _p, ...rest } = baseConfig;
    const slot: TurnPlan | undefined = planTurnSequence({ ...rest, reviewer_only: true })[0];
    return slot?.provider ?? null;
  } catch {
    return null;
  }
}

/**
 * Why the early review would take a provider slot a builder still needs, or null when it would not. `buildingNow` are the providers the other,
 * still-building parts run on for sure (a second pass that happens only when the first ended blocked is not counted). With a limit under two for
 * the reviewer's provider, its turn and a builder's would take turns instead of overlapping, so the review is not started early.
 */
export function earlyReviewConflict(reviewer: ProviderId | null, buildingNow: readonly ProviderId[], limits: Partial<Record<ProviderId, number>>): string | null {
  if (reviewer === null) return "the reviewer seat could not be worked out from the run's configuration";
  if (buildingNow.includes(reviewer) && (limits[reviewer] ?? 1) < 2) {
    return `the reviewer (${reviewer}) is also building the other part and allows only ${String(limits[reviewer] ?? 1)} turn at a time, so an early review would take turns with that builder`;
  }
  return null;
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > FINDING_MAX_CHARS ? `${flat.slice(0, FINDING_MAX_CHARS - 1)}…` : flat;
}

/** What a reviewer's record reports as wrong: its open questions, and the halt message (or, for a blocked record, the summary) of a record that is not completed. Bounded. */
export function findingsOf(record: HandoffRecord): string[] {
  const found = record.open_questions.map(oneLine).filter((t) => t !== "");
  if (record.status !== "completed") {
    const why = record.halt !== null && record.halt.message.trim() !== "" ? record.halt.message : record.work_done;
    if (why.trim() !== "") found.unshift(oneLine(why));
  }
  return found.slice(0, FINDINGS_MAX);
}

export interface EarlyReviewInput {
  readonly repoDir: string;
  readonly osaRunId: string;
  readonly phase: number;
  readonly letter: PartLetter;
  readonly name: string;
  /** The part's own phase run id (its builder records live under it). */
  readonly phaseRunId: string;
  readonly worktreePath: string;
  /** The commit the part started from. */
  readonly baseSha: string;
  /** The phase's RunConfig template. */
  readonly baseConfig: RunConfig;
  /** Letters of the parts still building, for the event. */
  readonly otherParts: readonly string[];
  /** The part's `After joining:` test files, which cannot pass before the parts are joined. Absent = none. */
  readonly afterJoining?: readonly string[];
}

export interface EarlyReviewDeps {
  /** One reviewer-only dispatch in the part's worktree, with the run's shared scheduler, cap and fallback (`runParts`' own `dispatchPart`). */
  readonly dispatch: (config: RunConfig, extra: RunDispatchDeps) => Promise<RunResult>;
  readonly events?: EventSink;
  /** Tests only: the clock. */
  readonly now?: () => number;
}

async function gitClean(dir: string): Promise<void> {
  await runProcess({ command: "git", args: ["clean", "-fdq", "-e", ".osa"], cwd: dir, timeoutMs: GIT_TIMEOUT_MS });
}

/**
 * Puts the part's worktree back on `tip`, where its own builder records end. The one empty commit a review turn must make (a completed record needs a
 * commit) is dropped without comment. Returns what the reviewer changed beyond that (file paths, or uncommitted changes), or null when nothing.
 */
async function undoReviewerChanges(worktree: string, tip: string): Promise<string | null> {
  const head = await revParse(worktree, "HEAD");
  const touched = head === tip ? [] : (await changedPaths(worktree, tip, head)).filter((p) => !isOsaPath(p));
  const dirty = (await workingTreeChanges(worktree, [".osa"])).hasAny;
  if (head === tip && !dirty) return null;
  await resetHard(worktree, tip, { own: true });
  await gitClean(worktree);
  if (touched.length === 0 && !dirty) return null;
  return touched.length > 0 ? touched.join(", ") : "uncommitted changes";
}

async function reviewerRecord(worktree: string, runId: string, phase: number, result: RunResult): Promise<HandoffRecord | null> {
  const turn = result.turns.find((t) => t.archetype === "reviewer");
  if (turn === undefined) return null;
  try {
    return await readHandoffRecord(handoffPath(worktree, runId, phase, turn.turnIndex, "reviewer", turn.provider));
  } catch {
    return null;
  }
}

/** Reviews one finished part early. Never throws: a review that cannot run or cannot be trusted is an outcome, and leaves the part to the combined review. */
export async function runEarlyReview(input: EarlyReviewInput, deps: EarlyReviewDeps): Promise<EarlyReviewOutcome> {
  const { letter, name, worktreePath, phase } = input;
  const clock = deps.now ?? Date.now;
  const skipped = async (reason: string): Promise<EarlyReviewOutcome> => {
    await deps.events?.emit("overlap_review_skipped", { phase, part: name, reason });
    return { kind: "skipped", letter, part: name, reason };
  };
  const sealed = await sealPartSeed({ worktreeDir: worktreePath, phaseRunId: input.phaseRunId, phase, baseSha: input.baseSha });
  if (!sealed.ok) return skipped(sealed.reason);
  const reviewer = earlyReviewerProvider(input.baseConfig);
  const runId = randomUUID();
  const { builder_only: _b, part_plan: _p, ...template } = input.baseConfig;
  const config: RunConfig = { ...template, repo_dir: worktreePath, run_id: runId, ledger_run_id: input.osaRunId, reviewer_only: true };
  const startedAt = clock();
  await deps.events?.emit("part_review_started", { phase, part: name, reviewer, run_id: runId, parts_still_building: input.otherParts });
  const finish = async (complete: boolean, reason: string | null, findings: readonly string[]): Promise<EarlyReviewOutcome> => {
    const endedAt = clock();
    await deps.events?.emit("part_review_done", { phase, part: name, complete, reason, findings: findings.length, run_id: runId, took_ms: endedAt - startedAt });
    return { kind: "done", letter, part: name, complete, reason, reviewer, runId, findings, startedAt, endedAt };
  };
  let result: RunResult;
  try {
    result = await deps.dispatch(config, { partReview: { seed: sealed.record, base: input.baseSha, letter }, ...(input.afterJoining !== undefined ? { turnNote: waitingTestsReviewNote(input.afterJoining) } : {}) });
  } catch (err) {
    // The run may have left changes behind; the part is put back before anything else reads it.
    await undoReviewerChanges(worktreePath, sealed.tip).catch(() => undefined);
    return finish(false, `the review stopped with an error (${err instanceof Error ? err.message : String(err)})`, []);
  }
  let undone: string | null;
  try {
    undone = await undoReviewerChanges(worktreePath, sealed.tip);
  } catch (err) {
    return finish(false, `the part could not be put back on the commit it was reviewed at (${err instanceof Error ? err.message : String(err)})`, []);
  }
  if (undone !== null) {
    await deps.events?.emit("part_review_invalidated", { phase, part: name, reason: "the reviewer changed the part", changed: undone });
    return finish(false, `the reviewer changed the part (${undone}), which an early review must not do; the change was undone`, []);
  }
  const record = await reviewerRecord(worktreePath, runId, phase, result);
  const findings = record === null ? [] : findingsOf(record);
  if (!result.ok || record === null) {
    const why = result.problems.length > 0 ? result.problems.join("; ") : "it did not end with a usable record";
    return finish(false, `the review did not complete (${oneLine(why)})`, findings);
  }
  if (record.status !== "completed") return finish(false, `the reviewer reported "${record.status}" for the part`, findings);
  return finish(true, null, findings);
}
