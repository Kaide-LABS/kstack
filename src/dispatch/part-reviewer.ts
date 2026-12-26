// The reviewer of one part (`build.parallel.partReviewers`): as soon as a part's builder finishes, a reviewer turn starts for THAT part, in the part's own
// worktree, beside the other part's builder and the other part's reviewer.
//
// Like the early review (`part-early-review.ts`) it is the ordinary review machinery: one `runDispatch` with `reviewer_only`, under its own phase run id (so
// its hand-over record is never one of the part's builder records, which the combine step reads), seeded with the part's last builder record (`sealPartSeed`).
// Unlike the early review it may FIX the part: its commits stay on the part's branch when they touch only the part's declared files. Any other change (a file
// the part did not declare, loose files, a review that did not complete) is undone, the part is put back on the tip it was reviewed at, and the review counts
// as not completed, so the full combined review covers that part. The one empty commit a review turn must make is dropped the same way.
//
// The reviewer's provider is never the part's builder when another provider can review it, and never one that would take turns behind a builder (or
// another reviewer) that is running now, because the point of the review is that it runs at the same time. When no provider qualifies the review is
// skipped, with the reason, and nothing is lost: that part gets the full combined review.

import { randomUUID } from "node:crypto";
import type { HandoffRecord } from "../domain/relay.ts";
import { readHandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RunConfig } from "../domain/run.ts";
import type { EventSink } from "../osa/events.ts";
import { handoffPath } from "../util/paths.ts";
import { runProcess } from "../util/exec.ts";
import { changedPaths, isOsaPath, resetHard, revParse, workingTreeChanges } from "../verify/git.ts";
import { earlyReviewerProvider, findingsOf } from "./part-early-review.ts";
import { sealPartSeed } from "./part-seed.ts";
import { waitingTestsReviewNote } from "./repair-tests.ts";
import { normaliseDeclaredPath } from "./part-split.ts";
import type { PartLetter } from "./parts-index.ts";
import type { RunDispatchDeps, RunResult } from "./run-loop.ts";

const GIT_TIMEOUT_MS = 120_000;

export type PartReviewOutcome =
  | { readonly kind: "skipped"; readonly letter: PartLetter; readonly part: string; readonly reason: string }
  | {
      readonly kind: "done";
      readonly letter: PartLetter;
      readonly part: string;
      /** True only when the review ran to a completed record and left the part as it should be. A review that is not complete leaves the part to the full combined review. */
      readonly complete: boolean;
      /** Why the review is not complete, or null. */
      readonly reason: string | null;
      readonly reviewer: ProviderId | null;
      readonly runId: string;
      /** What the reviewer reported as still wrong (its open questions), one entry each, bounded. */
      readonly findings: readonly string[];
      /** The files the reviewer fixed and committed (empty when it changed nothing, or when its change was undone). */
      readonly fixed: readonly string[];
      readonly startedAt: number;
      readonly endedAt: number;
    };

export type PartReviewerChoice = { readonly ok: true; readonly provider: ProviderId } | { readonly ok: false; readonly reason: string };

/**
 * The provider that reviews a part, or why none can. A provider other than the part's builders (`builders`: every provider that wrote the part), and one
 * that has a free slot beside what is running now (`busy`: the providers of the builders and reviewers running now; a provider in it needs a limit of
 * two or more). The reviewer seat is tried first, then the other seats. Pure.
 */
export function choosePartReviewer(input: {
  readonly baseConfig: RunConfig;
  readonly builders: readonly ProviderId[];
  readonly busy: readonly ProviderId[];
  readonly limits: Partial<Record<ProviderId, number>>;
}): PartReviewerChoice {
  const seat = earlyReviewerProvider(input.baseConfig);
  const candidates = [...new Set<ProviderId>([...(seat !== null ? [seat] : []), ...input.baseConfig.executor_providers])];
  const why: string[] = [];
  for (const provider of candidates) {
    if (input.builders.includes(provider)) {
      why.push(`${provider} wrote this part, so it would review its own work`);
      continue;
    }
    if (input.busy.includes(provider) && (input.limits[provider] ?? 1) < 2) {
      why.push(`${provider} is running another turn now and allows only ${String(input.limits[provider] ?? 1)} turn at a time, so a review would take turns behind it`);
      continue;
    }
    if (earlyReviewerProvider({ ...input.baseConfig, reviewer_provider: provider }) !== provider) {
      why.push(`the role pins do not let ${provider} review`);
      continue;
    }
    return { ok: true, provider };
  }
  return { ok: false, reason: `no provider can review the part without reviewing its own work or taking turns behind a running turn (${why.join("; ") || "no provider is configured"})` };
}

/** True when `path` is one of the declared files or sits inside a declared folder (letter case ignored, as the declarations are compared). An unreadable path is outside. */
export function insideDeclared(path: string, declared: readonly string[]): boolean {
  const p = normaliseDeclaredPath(path)?.toLowerCase();
  if (p === undefined) return false;
  return declared.some((d) => {
    const x = normaliseDeclaredPath(d)?.toLowerCase();
    return x !== undefined && (p === x || p.startsWith(`${x}/`));
  });
}

export interface PartReviewInput {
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
  /** The files (or folders) the spec declares for the part: the only ones its reviewer may change. */
  readonly files: readonly string[];
  /** The part's `After joining:` test files, which cannot pass before the parts are joined. Absent = none. */
  readonly afterJoining?: readonly string[];
  /** The reviewer chosen by `choosePartReviewer`. */
  readonly reviewer: ProviderId;
}

export interface PartReviewDeps {
  /** One reviewer-only dispatch in the part's worktree, with the run's shared scheduler, cap and fallback (`runParts`' own `dispatchPart`). */
  readonly dispatch: (config: RunConfig, extra: RunDispatchDeps) => Promise<RunResult>;
  readonly events?: EventSink;
  /** Tests only: the clock. */
  readonly now?: () => number;
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 600 ? `${flat.slice(0, 599)}…` : flat;
}

async function gitClean(dir: string): Promise<void> {
  await runProcess({ command: "git", args: ["clean", "-fdq", "-e", ".osa"], cwd: dir, timeoutMs: GIT_TIMEOUT_MS });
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

/** Reviews one finished part. Never throws: a review that cannot run or cannot be trusted is an outcome, and leaves the part to the full combined review. */
export async function runPartReviewer(input: PartReviewInput, deps: PartReviewDeps): Promise<PartReviewOutcome> {
  const { letter, name, worktreePath, phase } = input;
  const clock = deps.now ?? Date.now;
  const skipped = async (reason: string): Promise<PartReviewOutcome> => {
    await deps.events?.emit("part_reviewer_skipped", { phase, part: name, reason });
    return { kind: "skipped", letter, part: name, reason };
  };
  const sealed = await sealPartSeed({ worktreeDir: worktreePath, phaseRunId: input.phaseRunId, phase, baseSha: input.baseSha });
  if (!sealed.ok) return skipped(sealed.reason);
  const runId = randomUUID();
  const { builder_only: _b, part_plan: _p, ...template } = input.baseConfig;
  const config: RunConfig = { ...template, repo_dir: worktreePath, run_id: runId, ledger_run_id: input.osaRunId, reviewer_only: true, reviewer_provider: input.reviewer };
  const startedAt = clock();
  await deps.events?.emit("part_review_started", { phase, part: name, reviewer: input.reviewer, run_id: runId, mode: "part_reviewer" });
  const finish = async (complete: boolean, reason: string | null, findings: readonly string[], fixed: readonly string[]): Promise<PartReviewOutcome> => {
    const endedAt = clock();
    await deps.events?.emit("part_review_done", { phase, part: name, complete, reason, findings: findings.length, fixed: fixed.length, run_id: runId, took_ms: endedAt - startedAt });
    return { kind: "done", letter, part: name, complete, reason, reviewer: input.reviewer, runId, findings, fixed, startedAt, endedAt };
  };
  /** Puts the part back on the tip it was reviewed at. */
  const undo = async (): Promise<void> => {
    await resetHard(worktreePath, sealed.tip, { own: true });
    await gitClean(worktreePath);
  };
  let result: RunResult;
  try {
    result = await deps.dispatch(config, { partReview: { seed: sealed.record, base: input.baseSha, letter, files: input.files }, ...(input.afterJoining !== undefined ? { turnNote: waitingTestsReviewNote(input.afterJoining) } : {}) });
  } catch (err) {
    await undo().catch(() => undefined);
    return finish(false, `the review stopped with an error (${err instanceof Error ? err.message : String(err)})`, [], []);
  }
  const record = await reviewerRecord(worktreePath, runId, phase, result);
  const findings = record === null ? [] : findingsOf(record);
  const completed = result.ok && record !== null && record.status === "completed";
  let fixed: string[] = [];
  try {
    const head = await revParse(worktreePath, "HEAD");
    const changed = head === sealed.tip ? [] : (await changedPaths(worktreePath, sealed.tip, head)).filter((p) => !isOsaPath(p));
    const dirty = (await workingTreeChanges(worktreePath, [".osa"])).hasAny;
    const outside = changed.filter((p) => !insideDeclared(p, input.files));
    if (!completed || outside.length > 0 || dirty) {
      if (head !== sealed.tip || dirty) await undo();
      if (outside.length > 0 || dirty) {
        const touched = outside.length > 0 ? outside.join(", ") : "uncommitted changes";
        await deps.events?.emit("part_review_invalidated", { phase, part: name, reason: "the reviewer changed more than the part's declared files", changed: touched });
        return finish(false, `the reviewer changed ${touched}, which is outside the part's declared files; the change was undone`, [], []);
      }
    } else if (head !== sealed.tip && changed.length === 0) {
      // Only the empty commit the review turn must make: dropped, so the part's tip stays where its own records end.
      await undo();
    } else {
      fixed = changed;
    }
  } catch (err) {
    return finish(false, `the part could not be checked or put back after its review (${err instanceof Error ? err.message : String(err)})`, [], []);
  }
  if (!result.ok || record === null) {
    const why = result.problems.length > 0 ? result.problems.join("; ") : "it did not end with a usable record";
    return finish(false, `the review did not complete (${oneLine(why)})`, findings, []);
  }
  if (record.status !== "completed") return finish(false, `the reviewer reported "${record.status}" for the part`, findings, []);
  return finish(true, null, findings, fixed);
}
