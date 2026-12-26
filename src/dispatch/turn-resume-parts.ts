// Resume planning for a phase built as parts (SW5 build plan, step 3).
//
// Each part has its own phase run id, its own worktree and its own branch (`osa/<run8>/part-<name>`). Its turns are recorded in its own
// worktree's build-turn ledger, each entry tagged with its part (`TurnLedgerEntry.part`), and `.osa/runs/<run>/parts.json` says whether each part
// has started. Resume plans every part on its own, from its own entries, in its own worktree, with the planning a sequential phase gets
// (`./turn-resume.ts`): a finished part is reused, and a cut-off part reopens at its exact turn. A part never sees another part's entries or records.
//
// A part's position must be proven before anything is reused: its worktree is on the branch it was given, its first turn started at the phase
// boundary, every commit its ledger records is still on its branch, every commit on its branch is accounted for by the ledger, and the
// resume-safety check passes there. When any part cannot be proven, the whole run is refused and nothing is changed, so no part is resumed on its
// own. The main folder's ledger must hold none of the phase's turns. Nothing here runs a part; every read is read-only.
//
// A turn that was killed with the whole process left no word of where it stopped, so the ledger cannot vouch for what it had committed. In a part's worktree,
// where only this build works, git's own log of the branch can: a commit made by KStack or by an AI tool it started carries its mark (`foreignCommits`).
//
// Refused rather than accepted: commits a person would have to accept by hand (a part has no acceptance yet), any ledger entry of this phase
// that belongs to none of the parts given, and a part that parts.json says has started while its ledger is missing, unreadable or for another run.

import { resolve } from "node:path";
import { z } from "zod";
import type { ProviderId } from "../domain/run.ts";
import { checkResumeSafety } from "../osa/resume-safety.ts";
import { commitsBetween, currentBranch, foreignCommits, isAncestor, revParse } from "../verify/git.ts";
import type { PartsIndex } from "./parts-index.ts";
import { MAX_PARTS, readPartsIndex } from "./parts-index.ts";
import type { TurnPlan } from "./plan.ts";
import type { BuildTurnLedger, TurnLedgerEntry } from "./turn-ledger.ts";
import { readTurnLedger } from "./turn-ledger.ts";
import type { TurnResumeStart } from "./turn-resume.ts";
import { highestHandoffIndex, planTurnResumeFromRunEntries } from "./turn-resume.ts";

export interface PartResumeInput {
  /** The part's name, `p<phase>-<letter>` (`partName` in `./parts-index.ts`). */
  readonly name: string;
  /** The part's own phase run id: its ledger entries carry it, and its hand-over records sit under it in its worktree. */
  readonly phaseRunId: string;
  /** The branch the part's worktree must be on. */
  readonly branch: string;
  /** The part's worktree: its git history, HEAD, build-turn ledger and hand-over records are read there. */
  readonly worktreeDir: string;
  /** The commit every part of the phase was started from (the phase boundary). */
  readonly boundary: string;
  /** The part's builder slots, in order. */
  readonly plan: readonly TurnPlan[];
}

export interface PartsResumeInput {
  readonly repoDir: string;
  readonly osaRunId: string;
  readonly phase: number;
  readonly parts: readonly PartResumeInput[];
  /** The run's per-provider model overrides, as for `planTurnResumeFromLedger`. */
  readonly modelOverrides?: Partial<Record<ProviderId, string>>;
}

export interface PartResume {
  readonly name: string;
  readonly branch: string;
  readonly worktreeDir: string;
  /** Its `unfinished` is null for a finished part: it is reused and nothing runs for it. */
  readonly plan: TurnResumeStart;
}

export type PartsResumePlan = { readonly parts: readonly PartResume[] } | { readonly refused: string };

const OID = /^[0-9a-f]{40,64}$/;
const NOTE = /\s*Nothing was changed\.$/;

function refused(reason: string): { readonly refused: string } {
  return { refused: `${reason}. Nothing was changed.` };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function safeIsAncestor(repoDir: string, ancestor: string, descendant: string): Promise<boolean> {
  try {
    return await isAncestor(repoDir, ancestor, descendant);
  } catch {
    return false;
  }
}

/** A folder compared case-insensitively, as Windows does; this can only add refusals. */
function folderKey(dir: string): string {
  return resolve(dir).toLowerCase();
}

/** The shape of the request, or null when it is sound. Pure. */
function shapeProblem(input: PartsResumeInput): string | null {
  if (!Number.isInteger(input.phase) || input.phase < 1) return `A phase is numbered from 1; got ${String(input.phase)}`;
  if (input.parts.length < 1 || input.parts.length > MAX_PARTS) return `A phase has 1 to ${String(MAX_PARTS)} parts; ${String(input.parts.length)} were given`;
  const nameShape = new RegExp(`^p${String(input.phase)}-[a-e]$`);
  const names = new Set<string>();
  const runs = new Set<string>();
  const folders = new Set<string>();
  const branches = new Set<string>();
  const main = folderKey(input.repoDir);
  for (const part of input.parts) {
    if (!nameShape.test(part.name)) return `Part name ${part.name} is not p${String(input.phase)}-<letter>`;
    if (names.has(part.name) || runs.has(part.phaseRunId)) return `Part ${part.name} repeats another part's name or phase run id`;
    if (!z.uuid().safeParse(part.phaseRunId).success) return `Part ${part.name} has no valid phase run id`;
    if (!OID.test(part.boundary)) return `Part ${part.name} has no valid phase boundary commit`;
    if (part.branch.trim() === "") return `Part ${part.name} has no branch`;
    if (part.plan.length === 0) return `Part ${part.name} has no builder slots`;
    const folder = folderKey(part.worktreeDir);
    if (folder === main) return `Part ${part.name} points at the main folder, not a worktree of its own`;
    if (folders.has(folder)) return `Part ${part.name} shares its worktree folder with another part`;
    const branch = part.branch.toLowerCase();
    if (branches.has(branch)) return `Part ${part.name} shares its branch with another part`;
    names.add(part.name);
    runs.add(part.phaseRunId);
    folders.add(folder);
    branches.add(branch);
  }
  return null;
}

/**
 * Plans the resume of every part of one phase, or refuses the whole run. Each part is planned from its own ledger in its own worktree. A part
 * whose position cannot be proven refuses all of them, and nothing is changed. Read-only.
 */
export async function planPartsResume(input: PartsResumeInput): Promise<PartsResumePlan> {
  const { repoDir, osaRunId, phase, parts } = input;
  const problem = shapeProblem(input);
  if (problem !== null) return refused(problem);

  let index: PartsIndex | null;
  try {
    index = await readPartsIndex(repoDir, osaRunId);
  } catch (err) {
    return refused(`The parts index could not be read (${errorText(err)}), so Harnessify cannot tell where each part stands`);
  }

  let mainLedger: BuildTurnLedger | null;
  try {
    mainLedger = await readTurnLedger(repoDir, osaRunId);
  } catch (err) {
    return refused(`The build-turn ledger could not be read (${errorText(err)}), so Harnessify cannot tell where each part stands`);
  }
  const inMain = (mainLedger?.entries ?? []).filter((e) => e.phase === phase).length;
  if (inMain > 0) {
    return refused(
      `The build-turn ledger of the main folder has ${String(inMain)} turn(s) of phase ${String(phase)}, but a part's turns are recorded in its own worktree, so Harnessify cannot tell where each part stands`,
    );
  }

  const resumed: PartResume[] = [];
  for (const part of parts) {
    const result = await planOnePart({
      osaRunId,
      phase,
      part,
      index,
      ...(input.modelOverrides !== undefined ? { modelOverrides: input.modelOverrides } : {}),
    });
    if ("refused" in result) return result;
    resumed.push({ name: part.name, branch: part.branch, worktreeDir: part.worktreeDir, plan: result.plan });
  }
  return { parts: resumed };
}

async function planOnePart(input: {
  readonly osaRunId: string;
  readonly phase: number;
  readonly part: PartResumeInput;
  readonly index: PartsIndex | null;
  readonly modelOverrides?: Partial<Record<ProviderId, string>>;
}): Promise<{ readonly plan: TurnResumeStart } | { readonly refused: string }> {
  const { osaRunId, phase, part, index } = input;
  const dir = part.worktreeDir;
  const fail = (why: string): { readonly refused: string } => refused(`Part ${part.name} of phase ${String(phase)} cannot be carried on: ${why}`);
  const short = (oid: string): string => oid.slice(0, 10);

  const recorded = index?.entries.find((e) => e.name === part.name);
  if (recorded === undefined) return fail("parts.json has no entry for it, so Harnessify cannot tell whether it has started");
  if (recorded.phase_run_id !== part.phaseRunId) return fail(`parts.json records it under phase run ${recorded.phase_run_id}, not ${part.phaseRunId}`);
  const started = recorded.state !== "pending";

  let ledger: BuildTurnLedger | null = null;
  let problem: string | null = null;
  try {
    ledger = await readTurnLedger(dir, osaRunId);
    if (ledger === null) problem = "missing";
    else if (ledger.osa_run_id !== osaRunId) problem = `for another run (${ledger.osa_run_id})`;
  } catch (err) {
    problem = `unreadable (${errorText(err)})`;
  }
  if (problem !== null && started) return fail(`its build-turn ledger in its worktree is ${problem}, but parts.json says it has started`);
  const entries: readonly TurnLedgerEntry[] = problem === null && ledger !== null ? ledger.entries.filter((e) => e.phase === phase) : [];
  for (const entry of entries) {
    if (entry.part !== part.name || entry.phase_run_id !== part.phaseRunId) {
      return fail(
        `the build-turn ledger in its worktree has turn ${String(entry.turn_index)} of phase ${String(phase)} that does not match the parts being resumed (run ${entry.phase_run_id}, part ${entry.part ?? "none"})`,
      );
    }
  }
  if (entries.length > 0 && !started) return fail("parts.json says it has not started, but its build-turn ledger in its worktree has turns of this phase");

  let branch: string;
  let head: string;
  try {
    branch = await currentBranch(dir);
    head = await revParse(dir, "HEAD");
  } catch (err) {
    return fail(`its worktree ${dir} could not be read (${errorText(err)})`);
  }
  if (branch !== part.branch) return fail(`its worktree is on branch ${branch}, not its own branch ${part.branch}`);
  if (!(await safeIsAncestor(dir, part.boundary, head))) return fail(`its branch no longer contains the phase boundary ${short(part.boundary)}`);

  // A failed attempt's commits may have been rewound on purpose by the retry of its slot (a soft reset keeps its work in the retry's own commit), so only
  // the commits of attempts that were not failed must still be on the branch.
  const recordedCommits = new Set(entries.filter((e) => e.state !== "failed").flatMap((e) => (e.head_after !== undefined ? [...e.commits, e.head_after] : [...e.commits])));
  for (const oid of recordedCommits) {
    if (!(await safeIsAncestor(dir, oid, head))) {
      return fail(`its ledger records commit ${short(oid)} that is no longer on its branch (its worktree was reset or recreated), so it cannot be carried on from its start`);
    }
  }

  let resume: Awaited<ReturnType<typeof planTurnResumeFromRunEntries>>;
  try {
    resume = await planTurnResumeFromRunEntries({
      repoDir: dir,
      phase,
      phaseRunId: part.phaseRunId,
      entries,
      plan: part.plan,
      ...(input.modelOverrides !== undefined ? { modelOverrides: input.modelOverrides } : {}),
    });
  } catch (err) {
    return fail(`its turns could not be read (${errorText(err)})`);
  }
  if ("refused" in resume) return fail(resume.refused.replace(NOTE, ""));

  if (resume.firstSlotHeadBefore !== part.boundary) {
    return fail(`its first turn started at ${short(resume.firstSlotHeadBefore)}, not at the phase boundary ${short(part.boundary)}`);
  }
  if (entries.length === 0) {
    if (head !== part.boundary) return fail("its branch has commits that no turn of its own records");
    if ((await highestHandoffIndex(dir, part.phaseRunId, phase)) !== -1) return fail("it has hand-over records that no ledger entry records");
  }

  const lastFinished = resume.completed.at(-1);
  const base = lastFinished !== undefined ? lastFinished.record.repo.head_after : part.boundary;
  if (resume.unfinished === null && head !== base) {
    let later: readonly string[];
    try {
      later = await commitsBetween(dir, base, head);
    } catch (err) {
      return fail(`its commits after its last finished turn could not be read (${errorText(err)})`);
    }
    return fail(`${String(later.length)} commit(s) on its branch after its last finished turn are not in the ledger, so they cannot be shown to be its own work`);
  }
  const work = resume.cutOff;
  if (resume.unfinished !== null && work !== undefined && work.unproven.length > 0) {
    const foreign = await foreignCommits(dir, base).catch(() => null);
    if (foreign !== null && !work.unproven.some((c) => foreign.includes(c))) resume = { ...resume, cutOff: { ...work, unproven: [], why: null } };
  }
  if (resume.unfinished !== null && work !== undefined && (resume.cutOff?.unproven.length ?? 0) > 0) {
    return fail(
      `${String(work.unproven.length)} commit(s) on its branch since its unfinished turn started are not in the ledger, so they cannot be shown to be that turn's own work (${work.why ?? "unproven"}); the first of them is ${work.unproven[0] as string}`,
    );
  }

  const required = [part.boundary, resume.firstSlotHeadBefore, ...resume.completed.map((c) => c.record.repo.head_after)];
  const lastAttempt = resume.unfinished?.lastAttempt;
  if (lastAttempt) required.push(lastAttempt.head_before);
  const safety = await checkResumeSafety({ repoDir: dir, requiredAncestors: [...new Set(required)] });
  if (!safety.ok) return fail(`its worktree cannot be built on safely: ${safety.reasons.join("; ")}`);
  return { plan: resume };
}
