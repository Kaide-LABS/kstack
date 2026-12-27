// Carrying on a build that was interrupted part-way.
//
// A build is a series of phases. Each phase the driver dispatches ends, in the pipeline's `afterPhase` hook, with step 14: a hand-over note, a
// plain-language summary, a commit ("chore: step 14 handoff for phase N of OSA run <id>") and a `step14_done` event carrying `ok`. A phase counts as
// FINISHED only when that closing pass ran and said ok -- a phase with commits but no closing pass was interrupted, and a phase whose closing pass
// said "not ok" failed (the driver halts on it).
//
// To carry on, the repository is put back to the commit that closed the last finished phase with a SOFT reset: the interrupted phase's commits are
// folded back into the working tree (kept, staged) rather than discarded, so the retry's first commit covers them and the reviewer's diff still
// starts before them -- the same idea as the one-retry recovery of a turn that ended without its hand-over record. Nothing is thrown away: the old
// commits stay reachable through the reflog.
//
// When the build-turn ledger has entries for the interrupted phase, the build is carried on at its unfinished TURN instead: the finished turns
// are reused, only the unfinished one runs again, and every commit and file of the interrupted phase stays on the branch and in the working
// tree (no reset of any kind). That path first runs the read-only resume-safety check (`./resume-safety.ts`) and refuses, changing nothing,
// when the repository cannot be built on safely. The phase-level soft reset above remains only for a phase with no ledger entries and no
// hand-over records. A run recorded before the ledger existed has the records only: its unfinished turn is found from them and runs in a new
// session, or reopens the conversation whose id the person supplied.
//
// If the unfinished turn already committed, OSA counts those commits as the turn's work (its record, continuity checks and reviewer diff start where
// the turn first started) only when the ledger shows they are the turn's (`../dispatch/cut-off-work.ts`). When it cannot (HEAD moved after the stop, a
// crash or restart left no recorded stop, a run recorded before the ledger), the plan is refused, changing nothing, with the commits listed. The person
// accepts them by calling again with `acceptCutOffHead`: the exact HEAD commit id they reviewed. A stale or wrong id is refused the same way.

import { keptMarkerPath } from "./stale-marker.ts";
import { readFile, stat } from "node:fs/promises";
import { nextPhaseSpecPath } from "../dispatch/artifacts.ts";
import type { TurnPlan } from "../dispatch/plan.ts";
import type { ProviderId } from "../domain/run.ts";
import type { TurnResumeStart, UnfinishedTurn } from "../dispatch/turn-resume.ts";
import { planTurnResumeFromLedger, planTurnResumeFromRecords, reopenRefusedBecauseOf } from "../dispatch/turn-resume.ts";
import { sessionSupportFor } from "../adapters/session-support.ts";
import { isValidSessionId } from "../domain/session.ts";
import { repoRelToAbs } from "../util/paths.ts";
import { commitSummaries, commitsBetween, findCommitByMessage, foreignCommits, isAncestor, resetSoft, revParse } from "../verify/git.ts";
import type { CutOffWork } from "../dispatch/cut-off-work.ts";
import { readPartsIndex } from "../dispatch/parts-index.ts";
import { readTurnLedger } from "../dispatch/turn-ledger.ts";
import { eventsPath } from "./events.ts";
import { checkResumeSafety } from "./resume-safety.ts";

/** The phases whose closing pass ran and said ok, counted from 1 without a gap: 3 means phases 1, 2 and 3 are finished. 0 when none is. */
export async function lastFinishedPhase(repoDir: string, runId: string): Promise<number> {
  let lines: string[];
  try {
    lines = (await readFile(eventsPath(repoDir, runId), "utf8")).split("\n");
  } catch {
    return 0;
  }
  const ok = new Set<number>();
  for (const line of lines) {
    if (line === "") continue;
    try {
      const e = JSON.parse(line) as { event?: unknown; data?: { phase?: unknown; ok?: unknown } };
      if (e.event === "step14_done" && e.data?.ok === true && typeof e.data.phase === "number") ok.add(e.data.phase);
    } catch {
      // skip a damaged line
    }
  }
  let k = 0;
  while (ok.has(k + 1)) k += 1;
  return k;
}

/** The commit message that closes phase `phase` (`0` = the initial context commit, made before the first phase). */
export function phaseBoundaryMessage(runId: string, phase: number): string {
  return phase === 0 ? `chore: initial phase context for OSA run ${runId}` : `chore: step 14 handoff for phase ${String(phase)} of OSA run ${runId}`;
}

/** The message of the commit that holds the spec the person approved. */
export function specCommitMessage(runId: string): string {
  return `chore: spec for OSA run ${runId}`;
}

/** What to do with an interrupted build. */
export type BuildResumePlan =
  | {
      readonly kind: "drive";
      readonly lastFinishedPhase: number;
      readonly startingPhase: number;
      readonly startingSpecPath: string;
      readonly foldedCommits: number;
      /** Present when the build carries on at the unfinished turn of `startingPhase` (nothing was reset). */
      readonly turnResume?: TurnResumeStart;
    }
  | { readonly kind: "finished"; readonly lastFinishedPhase: number }
  /** Stopped before the commit that closes the setup and before any builder: there is nothing to carry on, and the build starts from its approved spec. */
  | { readonly kind: "not_begun" }
  | { readonly kind: "refused"; readonly reason: string };

export interface BuildResumeInput {
  readonly repoDir: string;
  readonly runId: string;
  /** Repo-relative path of phase 1's spec. */
  readonly specPath: string;
  readonly totalPhases: number;
  readonly buildCompletePath?: string;
  /** The phase's slot plan (`planTurnSequence` of the run's provider settings), used to resume at the unfinished turn. Absent = phase level only. */
  readonly plan?: readonly TurnPlan[];
  /** The run's per-provider model overrides, used to decide whether a cut-off conversation was made on the model that now resumes it. */
  readonly modelOverrides?: Partial<Record<ProviderId, string>>;
  /** An operator-supplied provider session id for the unfinished turn. */
  readonly sessionId?: string;
  /** The full HEAD commit id the person reviewed and accepts as the cut-off turn's work, when OSA could not show those commits are the turn's. */
  readonly acceptCutOffHead?: string;
  /**
   * True when `build.parallel.enabled` is set. Then a phase built as parts is carried on by the parts path (its own worktrees and ledgers, see
   * `parallel-phase.ts`) instead of being refused. Absent or false = refused, as before.
   */
  readonly partsAllowed?: boolean;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Attaches the session id the person supplied to the unfinished turn, so it is reopened. Refuses (nothing is changed) when the turn's provider cannot
 * be given a caller-chosen session, when the id is not in that provider's format, when the turn ended by itself (blocked or halted) or ran on another
 * provider or model than the slot now uses, or when the run already recorded a different id for the turn.
 */
function applyOperatorSession(
  unfinished: UnfinishedTurn,
  slot: TurnPlan | undefined,
  sessionId: string,
  modelOverrides: Partial<Record<ProviderId, string>> | undefined,
): { readonly unfinished: UnfinishedTurn } | { readonly refused: string } {
  if (slot === undefined) return { refused: `The session id cannot be used: turn ${String(unfinished.slotIndex + 1)} is not part of this phase's plan. Nothing was changed.` };
  const support = sessionSupportFor(slot.provider);
  if (support.kind !== "caller-chosen" || support.idFormat === null) {
    return { refused: `The session id cannot be used: turn ${String(unfinished.slotIndex + 1)} runs on ${slot.provider}, which does not reopen a conversation by an id KStack can give it. Leave session_id out and the turn runs in a new session. Nothing was changed.` };
  }
  if (!isValidSessionId(support.idFormat, sessionId)) {
    const expected = support.idFormat === "uuid" ? "a UUID" : "an id starting with ses_";
    return { refused: `The session id is not valid for ${slot.provider}: it expects ${expected}. Nothing was changed.` };
  }
  const lastAttempt = unfinished.lastAttempt;
  const notReopenable = lastAttempt !== null ? reopenRefusedBecauseOf(lastAttempt, slot, modelOverrides) : null;
  if (notReopenable !== null) {
    return { refused: `The session id cannot be used: ${notReopenable}. Leave session_id out and KStack plans the turn as usual. Nothing was changed.` };
  }
  // An id the ledger holds for this turn (one the provider could not find earlier, or one a new session replaced) may be given again.
  const recorded = unfinished.recordedSessionIds ?? [];
  if (recorded.length > 0 && !recorded.includes(sessionId)) {
    const newest = recorded[recorded.length - 1] as string;
    const others = recorded.filter((id) => id !== newest);
    return { refused: `The run recorded session ${newest} for this turn; leave session_id out for the turn to carry on as KStack plans it${others.length > 0 ? `, or give one of the other ids recorded for this turn: ${others.join(", ")}` : ""}. Nothing was changed.` };
  }
  return { unfinished: { ...unfinished, reopen: { id: sessionId, mode: "reopen" }, notReopenedReason: null } };
}

/** The refusal for commits OSA cannot show belong to the unfinished turn: what they are, why, and exactly how the person accepts them. */
async function cutOffRefusal(repoDir: string, work: CutOffWork, slotIndex: number, phase: number, given: string | undefined): Promise<string> {
  const listed = await commitSummaries(repoDir, work.unproven);
  const lines = listed.map((c) => `- ${c.id} ${c.subject}`);
  const earlier = work.commits.length - work.unproven.length;
  return [
    given !== undefined
      ? `The commit id you gave (${given}) was not accepted: it is not the current HEAD (${work.head}), so it is not the state you reviewed (or the id is wrong).`
      : "",
    `Turn ${String(slotIndex + 1)} of phase ${String(phase)} was cut off, and ${String(work.unproven.length)} commit(s) on the branch since it started cannot be shown to be its own work: ${work.why ?? "unproven"}.`,
    "Counting them as that turn's work would let them pass the file-hash and commit-neutrality checks unseen, so nothing was run and nothing was changed. The commits (oldest first):",
    ...lines,
    earlier > 0 ? `(${String(earlier)} earlier commit(s) since the turn started were already shown to be the turn's.)` : "",
    `If you have reviewed them and they are that turn's work, call osa_build again with the same run_id and spec_sha256 and accept_cut_off_head set to the current HEAD commit id ${work.head}. ` +
      "If they are not, deal with them first (for example move them to another branch), then call osa_build again.",
  ]
    .filter((l) => l !== "")
    .join("\n");
}

/**
 * Refuses a phase built as parts: when parts.json cannot be read, or holds parts of `phase`. A build with no parts.json is not refused here. Read-only.
 */
async function partsRefusalFor(repoDir: string, runId: string, phase: number): Promise<string | null> {
  let index: Awaited<ReturnType<typeof readPartsIndex>>;
  try {
    index = await readPartsIndex(repoDir, runId);
  } catch (err) {
    return `The parts index could not be read (${err instanceof Error ? err.message : String(err)}), so KStack cannot tell whether phase ${String(phase)} was built as parts. Nothing was changed.`;
  }
  const parts = (index?.entries ?? []).filter((e) => e.phase === phase);
  if (parts.length > 0) {
    return `Phase ${String(phase)} was built as parts (${parts.map((e) => e.name).join(", ")}), which cannot be carried on as one builder. Nothing was changed.`;
  }
  return null;
}

/** Whether the build stopped before its setup was committed: it is on record as started, no turn was ever begun, and the branch still holds the run's approved spec. Read-only. */
async function setupWasCutOff(repoDir: string, runId: string): Promise<boolean> {
  try {
    if (!(await readFile(eventsPath(repoDir, runId), "utf8")).includes('"event":"build_started"')) return false;
    if (((await readTurnLedger(repoDir, runId))?.entries.length ?? 0) > 0) return false;
    return (await findCommitByMessage(repoDir, specCommitMessage(runId))) !== null;
  } catch {
    return false;
  }
}

/**
 * Decides where an interrupted build carries on from, and puts the repository there. A refusal changes nothing. Soft-resets the repository to the commit
 * that closed the last finished phase when the interrupted phase left commits behind.
 */
export async function planBuildResume(input: BuildResumeInput): Promise<BuildResumePlan> {
  const { repoDir, runId, totalPhases } = input;
  const buildComplete = input.buildCompletePath ?? "BUILD_COMPLETE.md";
  const k = await lastFinishedPhase(repoDir, runId);

  // A pre-mortem fix phase (src/premortem) adds a phase after the last one: the spec of the phase after the last finished one is then in the repository
  // while the completion marker is not, and the build carries on with that phase.
  let startingSpecPath = input.specPath;
  for (let p = 1; p <= k; p++) startingSpecPath = nextPhaseSpecPath(startingSpecPath, p, false);
  const nextSpecPresent = await exists(repoRelToAbs(repoDir, startingSpecPath));

  if (k >= totalPhases) {
    // A run that finished keeps its marker with its own files. One in the project beside the spec of a further phase is the work of that phase's reviewer:
    // that fix phase was stopped before it was closed, so it is not finished.
    if ((!nextSpecPresent && (await exists(repoRelToAbs(repoDir, buildComplete)))) || (await exists(repoRelToAbs(repoDir, keptMarkerPath(runId))))) return { kind: "finished", lastFinishedPhase: k };
    if (!nextSpecPresent) return { kind: "refused", reason: `All ${String(totalPhases)} phases are recorded as finished, but ${buildComplete} is missing, so the build cannot be told apart from an unfinished one. Nothing was changed.` };
  }

  const partsReason = await partsRefusalFor(repoDir, runId, k + 1);
  if (partsReason !== null && input.partsAllowed !== true) return { kind: "refused", reason: partsReason };
  const partsPhase = partsReason !== null;

  const boundary = await findCommitByMessage(repoDir, phaseBoundaryMessage(runId, k));
  if (boundary === null) {
    if (k === 0 && !partsPhase && (await setupWasCutOff(repoDir, runId))) return { kind: "not_begun" };
    return { kind: "refused", reason: `The repository history no longer holds the commit that closed ${k === 0 ? "the setup before phase 1" : `phase ${String(k)}`}, so the build cannot be carried on safely. Nothing was changed.` };
  }
  const head = await revParse(repoDir, "HEAD");
  if (!(await isAncestor(repoDir, boundary, head))) {
    return { kind: "refused", reason: `The current branch no longer contains the commit that closed ${k === 0 ? "the setup before phase 1" : `phase ${String(k)}`} (it was reset or switched), so the build cannot be carried on safely. Nothing was changed.` };
  }

  if (!nextSpecPresent) {
    return { kind: "refused", reason: `Phase ${String(k)} finished but the spec for phase ${String(k + 1)} (${startingSpecPath}) is not in the repository, so there is nothing to carry on from. Nothing was changed.` };
  }

  // A phase built as parts is never planned from the turn ledger, whose entries for it belong to the parts: the parts path resumes them one by one.
  if (partsPhase) return { kind: "drive", lastFinishedPhase: k, startingPhase: k + 1, startingSpecPath, foldedCommits: 0 };

  if (input.plan !== undefined) {
    let turnPlan: Awaited<ReturnType<typeof planTurnResumeFromLedger>>;
    try {
      turnPlan = await planTurnResumeFromLedger({ repoDir, osaRunId: runId, phase: k + 1, plan: input.plan, ...(input.modelOverrides !== undefined ? { modelOverrides: input.modelOverrides } : {}) });
    } catch (err) {
      return { kind: "refused", reason: `The build-turn ledger could not be read (${err instanceof Error ? err.message : String(err)}), so KStack cannot tell where to carry on. Nothing was changed.` };
    }
    // No ledger entry for the phase: a run recorded before the ledger existed may still show its finished turns in its hand-over records.
    if (turnPlan === null) {
      try {
        turnPlan = await planTurnResumeFromRecords({ repoDir, phase: k + 1, specPath: startingSpecPath, boundary, plan: input.plan });
      } catch (err) {
        return { kind: "refused", reason: `The hand-over records of phase ${String(k + 1)} could not be read (${err instanceof Error ? err.message : String(err)}), so KStack cannot tell where to carry on. Nothing was changed.` };
      }
    }
    if (turnPlan !== null) {
      if ("refused" in turnPlan) return { kind: "refused", reason: turnPlan.refused };
      const required = [boundary, turnPlan.firstSlotHeadBefore, ...turnPlan.completed.map((c) => c.record.repo.head_after)];
      if (turnPlan.unfinished?.lastAttempt !== null && turnPlan.unfinished?.lastAttempt !== undefined) required.push(turnPlan.unfinished.lastAttempt.head_before);
      const safety = await checkResumeSafety({ repoDir, requiredAncestors: [...new Set(required)] });
      if (!safety.ok) {
        return { kind: "refused", reason: `The build cannot be resumed safely: ${safety.reasons.join("; ")}. Nothing was changed.` };
      }
      let resume: TurnResumeStart = turnPlan;
      if (input.sessionId !== undefined && turnPlan.unfinished !== null) {
        const applied = applyOperatorSession(turnPlan.unfinished, input.plan[turnPlan.unfinished.slotIndex], input.sessionId, input.modelOverrides);
        if ("refused" in applied) return { kind: "refused", reason: applied.refused };
        resume = { ...resume, unfinished: applied.unfinished };
      }
      const work = turnPlan.unfinished !== null ? turnPlan.cutOff : undefined;
      if (work !== undefined && work.unproven.length > 0) {
        if (input.acceptCutOffHead !== work.head) {
          return { kind: "refused", reason: await cutOffRefusal(repoDir, work, turnPlan.unfinished?.slotIndex ?? 0, k + 1, input.acceptCutOffHead) };
        }
        resume = { ...resume, cutOff: { ...work, acceptedByPerson: true } };
      }
      return { kind: "drive", lastFinishedPhase: k, startingPhase: k + 1, startingSpecPath, foldedCommits: 0, turnResume: resume };
    }
  }

  // With a commit of a person among them the branch stays as it is, and the phase is built on top.
  const folded = (await foreignCommits(repoDir, boundary)).length > 0 ? 0 : (await commitsBetween(repoDir, boundary, head)).length;
  if (folded > 0) await resetSoft(repoDir, boundary);
  return { kind: "drive", lastFinishedPhase: k, startingPhase: k + 1, startingSpecPath, foldedCommits: folded };
}
