// Carrying a phase on whose joint review had already ended when the build stopped, without a second review and without asking a person. Between the review and
// the commit that closes the phase lie the last test run, the pre-mortem (an AI call of up to 15 minutes) and the note of the phase, so a stop there is an
// ordinary one.
//
// It needs proof that what was reviewed is what is there now: every turn of the review attempt has its finished record, the records follow the joining one
// after another, the project is on the branch that was joined, every commit since the joining was made by KStack or by an AI tool it started (git's own log
// of the branch, `foreignCommits`), and since the review nothing changed but the notes that KStack itself writes while it closes a phase. Anything else is
// refused with the reason, and then a person decides. Everything here only reads.

import { nextPhaseSpecPath } from "../dispatch/artifacts.ts";
import { planTurnSequence } from "../dispatch/plan.ts";
import { readTurnLedger, type TurnLedgerEntry } from "../dispatch/turn-ledger.ts";
import { planTurnResumeFromRunEntries, type TurnResumeStart } from "../dispatch/turn-resume.ts";
import { readHandoffRecord, type HandoffRecord } from "../domain/relay.ts";
import type { RunConfig } from "../domain/run.ts";
import { fixPhaseMessage, premortemDirRel } from "../premortem/premortem.ts";
import { OSA_DIR_NAME, repoRelToAbs } from "../util/paths.ts";
import { verifyContinuation } from "../verify/continuity.ts";
import { branchOn, changedPathsNoRenames, commitsBetween, findCommitByMessage, foreignCommits, revParse, uncommittedPaths } from "../verify/git.ts";
import { checkResumeSafety } from "./resume-safety.ts";
import { step14DirRel } from "./step14.ts";

export interface ReviewCarryOnInput {
  readonly repoDir: string;
  readonly osaRunId: string;
  /** The phase's run config; `run_id` is not read. */
  readonly runConfig: RunConfig;
  /** The combine record: its `head_after` is the joining, its branch the one that was joined. */
  readonly record: HandoffRecord;
  /** The phase run id of the last review attempt. */
  readonly attemptRunId: string;
}

export type ReviewCarryOn =
  | { readonly kind: "carried"; readonly resume: TurnResumeStart }
  /** The attempt has a turn that did not finish, so there is no review to carry on from. */
  | { readonly kind: "not_finished" }
  | { readonly kind: "refused"; readonly why: string };

/** Whether the phase can be closed on the review that already ended. What git or a record cannot answer is a refusal. */
export async function carryOnReview(input: ReviewCarryOnInput): Promise<ReviewCarryOn> {
  try {
    return await prove(input);
  } catch (err) {
    return { kind: "refused", why: err instanceof Error ? err.message : String(err) };
  }
}

const few = (all: readonly string[]): string => `${all.slice(0, 5).join(", ")}${all.length > 5 ? ` and ${String(all.length - 5)} more` : ""}`;

async function prove(input: ReviewCarryOnInput): Promise<ReviewCarryOn> {
  const { repoDir, osaRunId, record, attemptRunId } = input;
  const phase = input.runConfig.phase;
  const refuse = (why: string): ReviewCarryOn => ({ kind: "refused", why });

  const entries = ((await readTurnLedger(repoDir, osaRunId))?.entries ?? []).filter((e) => e.phase_run_id === attemptRunId && e.phase === phase);
  if (entries.length === 0 || entries.some((e) => e.state === "started")) return { kind: "not_finished" };
  const plan = planTurnSequence({ ...input.runConfig, reviewer_only: true });
  const planned = await planTurnResumeFromRunEntries({ repoDir, phase, phaseRunId: attemptRunId, entries, plan });
  if ("refused" in planned) return refuse(planned.refused);
  const last = planned.completed.at(-1);
  if (planned.unfinished !== null || last === undefined) return { kind: "not_finished" };

  // The records follow each other from the joining on: the repair first, when there was one.
  const repair = await repairOf(repoDir, entries);
  let before = record;
  for (const next of [...(repair !== null ? [repair.record] : []), ...planned.completed.map((c) => c.record)]) {
    if ((await verifyContinuation(repoDir, before, next)).verdict !== "CONTINUED") return refuse("the records of its turns do not follow one another");
    before = next;
  }

  const joinedOn = record.repo.branch;
  const branch = await branchOn(repoDir);
  if (branch !== joinedOn) return refuse(`the project is on ${branch === null ? "no branch" : `branch ${branch}`} now, not on ${joinedOn}, where the parts were joined`);
  const reviewed = last.record.repo.head_after;
  const safety = await checkResumeSafety({ repoDir, requiredAncestors: [record.repo.head_after, reviewed] });
  if (!safety.ok) return refuse(safety.reasons.join("; "));
  const foreign = await foreignCommits(repoDir, record.repo.head_after);
  if (foreign.length > 0) return refuse(`${String(foreign.length)} commit(s) since the parts were joined were not made by this build: ${few(foreign.map((c) => c.slice(0, 12)))}`);

  const notes = [`${step14DirRel(osaRunId)}/`, `${premortemDirRel(osaRunId)}/`];
  const ownNote = (path: string): boolean => notes.some((dir) => path.startsWith(dir));
  const fixPhase = await fixPhaseFiles(input, reviewed);
  const changed = (await changedPathsNoRenames(repoDir, reviewed, await revParse(repoDir, "HEAD"))).filter((p) => !ownNote(p) && !fixPhase.includes(p));
  if (changed.length > 0) return refuse(`${few(changed)} changed after the review`);
  const loose = (await uncommittedPaths(repoDir, [OSA_DIR_NAME])).map((p) => p.path).filter((p) => !ownNote(p));
  if (loose.length > 0) return refuse(`the project has changes that are not committed: ${few(loose)}`);
  return { kind: "carried", resume: { ...planned, ...(repair !== null ? { repair } : {}) } };
}

/** The finished repair turn of the attempt, or null when there was none. */
async function repairOf(repoDir: string, entries: readonly TurnLedgerEntry[]): Promise<{ readonly turnIndex: number; readonly record: HandoffRecord } | null> {
  const fix = entries.filter((e) => e.purpose === "fix" && e.state === "completed").sort((a, b) => a.turn_index - b.turn_index).at(-1);
  return fix === undefined ? null : { turnIndex: fix.turn_index, record: await readHandoffRecord(repoRelToAbs(repoDir, fix.handoff_path)) };
}

/** What the pre-mortem changes outside its own folder when it adds a fix phase: the spec of that phase, and the completion file. Empty when it added none. */
async function fixPhaseFiles(input: ReviewCarryOnInput, reviewed: string): Promise<readonly string[]> {
  if (!input.runConfig.is_final_phase) return [];
  const { phase, spec_path } = input.runConfig;
  const added = await findCommitByMessage(input.repoDir, fixPhaseMessage(input.osaRunId, phase + 1));
  if (added === null || !(await commitsBetween(input.repoDir, reviewed, "HEAD")).includes(added)) return [];
  return [nextPhaseSpecPath(spec_path, phase, false), nextPhaseSpecPath(spec_path, phase, true)];
}
