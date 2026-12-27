// One phase built in parts (SW5 build plan, step 10): the parts run at once (parts-swarm.ts), are combined (parts-combine.ts), committed, recorded and
// sealed (combine-record.ts), and get one combined review (parts-review.ts). The result is an ordinary RunResult, so the driver and step 14 treat the
// phase like a sequential one; step 14's base comes from the combine record, reported through `onCombined`.
//
// Stops keep everything: a part that is not built, a combine that is refused (its merge is aborted, the parts kept), and a review that does not pass
// each return a stopped result, with no retry, no restart of a part and no removal of a worktree or branch. A resumed phase reuses the part run ids the
// parts index holds, runs built parts not again, resumes a stopped part through its own ledger (parts-run.ts), and re-seals the combine record before
// its review. Each combined-review attempt has its own phase run id, kept in the combine folder: an attempt that crashed before any commit is followed
// by a fresh attempt with a fresh ledger; a review whose attempt committed, or that passed without the phase being recorded, is never run again. The one
// exception: when only the repair turn's own commits lie on the merge, they are kept on a side branch and the phase goes back to the merge (repair-restart.ts).
// A merge committed but not yet recorded (a crash or cancel in between) is recorded on resume only when HEAD differs from the phase's base, the parts pass
// every check a combine makes, its parents are the base and the parts' tips, and its message is neutral. A combine record written without its sidecar (a
// crash between the two writes) gets its sidecar back when the record verifies against git. A phase that stops makes no step 14 commit (the pipeline does
// not run step 14 for it): its HEAD stays at the base or the merge, so the carry-on finds it where it was. Commits made only by step 14 on top of the
// base or the merge are looked past when HEAD is compared with the merge (skipHandoffCommits).

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { z } from "zod";
import { ExitCode, RunCancelledError } from "../domain/errors.ts";
import { readHandoffRecord, type HandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RunConfig, SecondPass } from "../domain/run.ts";
import type { EventSink } from "./events.ts";
import type { PhaseSuiteGate } from "../dispatch/suite-gate-types.ts";
import { abortMerge, checkParts, combineParts, mergeInProgress, takeBackCutOffMerge, type CombineDeps, type CombinePart } from "../dispatch/parts-combine.ts";
import { repairPartRecord, missingFieldOf, type RepairPartRecordInput, type RepairPartRecordResult } from "../dispatch/part-record-repair.ts";
import { commitCombine, copyPartRecords, neutralCommitProblem, restoreCombineSidecar, sealCombineSeed, writeCombineRecord, type CombineRecordPart } from "../dispatch/combine-record.ts";
import type { PartDeclaration } from "../dispatch/part-split.ts";
import { balanceReport, builderTurnsOf, partSizeOf, type PartBalanceReport } from "../dispatch/part-balance.ts";
import { partName, readPartsIndex } from "../dispatch/parts-index.ts";
import type { EarlyReviewOutcome } from "../dispatch/part-early-review.ts";
import type { PartReviewOutcome } from "../dispatch/part-reviewer.ts";
import type { SeamCheck } from "../dispatch/prompt.ts";
import { runSeamChecks, type SeamChecksOutcome } from "../dispatch/seam-check.ts";
import { turnPlanProblem } from "../dispatch/parts-run.ts";
import { gatherHandoverFacts, type CodeTurnHooks, type HandoverFacts } from "../dispatch/handover.ts";
import { nextPhaseSpecPath } from "../dispatch/artifacts.ts";
import { runParts, type PartsRunPart, type PartsRunResult } from "../dispatch/parts-swarm.ts";
import { noProgressEventData, noProgressNote } from "../dispatch/no-progress.ts";
import { runCombinedReview } from "../dispatch/parts-review.ts";
import type { RunDispatchDeps, RunResult, TurnAttemptSummary } from "../dispatch/run-loop.ts";
import { readTurnLedger, writeDurably } from "../dispatch/turn-ledger.ts";
import type { TurnResumeStart } from "../dispatch/turn-resume.ts";
import { readWorktreeRegistry, type WorktreeEntry } from "../dispatch/worktree-registry.ts";
import { currentRunCancelled, currentRunSignal, runProcess } from "../util/exec.ts";
import { combinePath, combineReviewPath, partCopyDir, repoRelToAbs } from "../util/paths.ts";
import { isAncestor, projectNames, revParse } from "../verify/git.ts";
import { gateWithWaitedTests, switchedOffNote, waitedTests } from "../dispatch/repair-tests.ts";
import { restartFromJoin, type RepairRestart } from "./repair-restart.ts";
import { carryOnReview, type ReviewCarryOn } from "./review-carry-on.ts";
import { step14DirRel, type CombineBase } from "./step14.ts";
import { clearUnstartedParts, UnclearedPartError } from "./unstarted-parts.ts";

export interface ParallelPhaseInput {
  readonly repoDir: string;
  readonly osaRunId: string;
  /** The driver's RunConfig for the phase. On a fresh phase its run id is the first combined review attempt's run id. */
  readonly runConfig: RunConfig;
  /** The parts the spec declares, in order. */
  readonly parts: readonly PartDeclaration[];
  /** The worktree root the run uses (absolute, checked). */
  readonly worktreeRoot: string;
  /** The per-provider slot limits of the pool. */
  readonly limits: Partial<Record<ProviderId, number>>;
  readonly fallback?: "off" | "auto";
  /** `build.parallel.installCommand`, if set. */
  readonly installCommand?: readonly string[];
  /** `build.parallel.secondPass`. Absent = "when-blocked". A part already recorded keeps its own. */
  readonly secondPass?: SecondPass;
  /** `build.parallel.overlapReview`. Absent or false = no early review of a finished part, as before. */
  readonly overlapReview?: boolean;
  /** `build.parallel.partReviewers`. Absent or false = no reviewer per part. Wins over `overlapReview`. */
  readonly partReviewers?: boolean;
  /** `build.parallel.seamCheck`. Absent = "deterministic". Only used when every part had its own completed reviewer. */
  readonly seamCheck?: "deterministic" | "model";
  /**
   * `build.parallel.tailOverlap`. Absent = on. After a deterministic seam check whose cheap checks passed, the suite on the merge runs beside the narrowed
   * turn instead of before it (see `RunDispatchDeps.tailOverlap`). Only when the suite gate says it would run the suite (`willRun`). `false` = the suite
   * runs first, as before.
   */
  readonly tailOverlap?: boolean;
  /**
   * `build.parallel.handover`. Absent = "code". After a deterministic seam check whose checks passed, Harnessify writes the hand-over record of the turn that
   * follows from the facts it can prove (and, in the last phase, `BUILD_COMPLETE.md` too, with no model turn); any other phase's turn is asked for the next
   * spec only. A fact it cannot establish runs the turn as it is today, with an event. "model" = the turn writes its own record, as before.
   */
  readonly handover?: "code" | "model";
  /** `build.parallel.concurrentWorktrees`. Absent = on; the pipeline sets it from the config. `false` = one whole worktree creation at a time. */
  readonly concurrentWorktrees?: boolean;
  /** `build.parallel.sharedInstall`. Absent = on. With `installCommand` of a Node package manager, one install is copied to the other parts. */
  readonly sharedInstall?: boolean;
  /** `build.parallel.partSpecFocus`. Absent = off. */
  readonly partSpecFocus?: boolean;
  /** Dispatch deps for part turns. The parts runner sets the suite gate, scheduler, cap, fallback and label itself. */
  readonly partDeps: Omit<RunDispatchDeps, "suiteGate" | "scheduler" | "maxRunTokens" | "fallback" | "partLabel">;
  /** Dispatch deps for the combined review, with the phase's suite gate. */
  readonly review: {
    readonly suiteGate: PhaseSuiteGate;
    readonly dispatchDeps: Omit<RunDispatchDeps, "suiteGate" | "combineSeed" | "extraWriterProviders" | "turnResume">;
  };
  readonly events: EventSink;
}

export interface ParallelPhaseDeps {
  /** Tests only: replaces the parts run (see `runParts`), which then also makes the parts' folders. */
  readonly runPartsFn?: typeof runParts;
  /** Tests only: replaces the combined review (see `runCombinedReview`). */
  readonly runCombinedReviewFn?: typeof runCombinedReview;
  /**
   * Called once, when the combined review passed: the base step 14 reads from, and the run id of the review attempt that holds the verdict. Not called
   * when the phase stops for any reason (a part not built, a refused combine or attempt, a review that did not pass): step 14 does not run for it.
   */
  readonly onCombined?: (combine: CombineBase, runId: string) => void;
  /** Tests only: the parts-combine deps (see `combineParts`). */
  readonly combineDeps?: CombineDeps;
  /** Tests only: runs once the merge is ready and before it is committed. A cancel here leaves the merge in progress, which is then aborted. */
  readonly beforeCommit?: () => void | Promise<void>;
  /** Tests only: replaces the combine-time second ask for a part's unreadable record. */
  readonly repairPartRecordFn?: (input: RepairPartRecordInput, deps: ParallelPhaseInput["partDeps"]) => Promise<RepairPartRecordResult>;
  /** Tests only: runs once the merge is committed and before its combine record is written. */
  readonly afterCommit?: () => void | Promise<void>;
  /** Tests only: runs once the combine record is sealed and before the review attempt is started. */
  readonly afterSeal?: () => void | Promise<void>;
  /** Tests only: hooks inside the turn Harnessify does itself in the last phase (a kill before or after its commit). */
  readonly handoverHooks?: CodeTurnHooks;
}

const ReviewAttempts = z.strictObject({
  schema_version: z.literal(1),
  attempts: z.array(
    z.strictObject({
      run_id: z.string().min(1),
      state: z.enum(["started", "passed", "failed"]),
      started_at: z.iso.datetime(),
    }),
  ),
});
type ReviewAttempts = z.infer<typeof ReviewAttempts>;

const GIT_READ_TIMEOUT_MS = 60_000;

function stop(reason: string, exitCode: number, turns: readonly TurnAttemptSummary[], warnings: readonly string[] = []): RunResult {
  return { ok: false, exitCode, turns, halt: null, problems: [reason], warnings, stopReason: reason };
}

/** The exit code of a stop: a cancelled run reports the cancel, never the halt it would otherwise be. */
function haltCode(fallback: number): number {
  return currentRunCancelled() ? ExitCode.RUN_CANCELLED : fallback;
}

function combineBaseOf(record: HandoffRecord): CombineBase {
  return { headBefore: record.repo.head_before, headAfter: record.repo.head_after, commits: [...record.repo.commits] };
}

/** The part run ids of this phase: the ones the parts index holds, and a new one for any part it does not hold yet. `started`: the index holds a part of this phase. */
async function partRunIds(input: ParallelPhaseInput): Promise<{ readonly parts: PartsRunPart[]; readonly started: boolean } | string> {
  const index = (await readPartsIndex(input.repoDir, input.osaRunId))?.entries.filter((e) => e.phase === input.runConfig.phase) ?? [];
  const unknown = index.find((e) => !input.parts.some((p) => p.letter === e.part));
  if (unknown !== undefined) return `The parts index records ${unknown.name}, which the spec no longer declares, so the phase cannot be resumed as parts.`;
  return {
    parts: input.parts.map((declared) => ({ letter: declared.letter, files: declared.files, ...(declared.afterJoining !== undefined ? { afterJoining: declared.afterJoining } : {}), phaseRunId: index.find((e) => e.part === declared.letter)?.phase_run_id ?? randomUUID() })),
    started: index.length > 0,
  };
}

/**
 * `commit`, or the commit beneath it when `commit` was made only by step 14: one parent, step 14's own message for this run, and nothing changed outside
 * the run's step-14 folder. Walks back over every such commit. Any other commit (a merge, another message, another file) stops the walk, as does a git
 * error: nothing is skipped on a doubt. Reads only.
 */
export async function skipHandoffCommits(repoDir: string, osaRunId: string, commit: string): Promise<string> {
  const folder = `${step14DirRel(osaRunId)}/`;
  const message = new RegExp(`^chore: step 14 handoff for phase [0-9]+ of OSA run ${osaRunId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  let current = commit;
  for (let walked = 0; walked < 64; walked++) {
    const info = await runProcess({ command: "git", args: ["log", "-1", "--format=%P%x00%s", current], cwd: repoDir, timeoutMs: GIT_READ_TIMEOUT_MS });
    if (info.exitCode !== 0) return current;
    const [parentField = "", subject = ""] = info.stdout.replace(/\r?\n$/, "").split("\0");
    const parents = parentField.split(" ").filter((p) => p !== "");
    const parent = parents[0];
    if (parents.length !== 1 || parent === undefined || !message.test(subject)) return current;
    const changed = await runProcess({ command: "git", args: ["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", current], cwd: repoDir, timeoutMs: GIT_READ_TIMEOUT_MS });
    if (changed.exitCode !== 0) return current;
    const files = changed.stdout.split("\0").filter((p) => p !== "").map(await projectNames(repoDir));
    if (files.length === 0 || files.some((p) => !p.startsWith(folder))) return current;
    current = parent;
  }
  return current;
}

/** The stored combine record of the phase, null when there is none, or the reason it cannot be read. */
async function storedCombine(repoDir: string, osaRunId: string, phase: number): Promise<HandoffRecord | string | null> {
  const path = combinePath(repoDir, osaRunId, phase);
  if (!existsSync(path)) return null;
  try {
    return await readHandoffRecord(path);
  } catch (err) {
    return `The combine record of phase ${String(phase)} could not be read (${err instanceof Error ? err.message : String(err)}), so the phase is not carried on.`;
  }
}

/** The base every part started from, and where it was read: the stored combine record, the parts' registry entries, or (for a phase not started) HEAD. */
interface PhaseBase {
  readonly sha: string;
  readonly source: "record" | "registry" | "head";
}

/** The phase's base. A cancel is thrown (the caller reports it as a cancel); any other failure to read HEAD gives null. */
async function phaseBase(input: ParallelPhaseInput, stored: HandoffRecord | null, names: readonly string[], started: boolean): Promise<PhaseBase | null> {
  if (stored !== null) return { sha: stored.repo.head_before, source: "record" };
  const registry = await readWorktreeRegistry(input.repoDir, input.osaRunId);
  // With no part begun, what a removed worktree was made from binds nobody.
  const recorded = names.map((name) => registry?.entries.find((e) => e.part === name && (started || e.state !== "removed"))?.base_sha).find((b): b is string => b !== undefined);
  if (recorded !== undefined) return { sha: recorded, source: "registry" };
  const head = await revParse(input.repoDir, "HEAD").catch((err: unknown) => {
    if (err instanceof RunCancelledError) throw err;
    return null;
  });
  return head === null ? null : { sha: head, source: "head" };
}

/** The phase run ids of the combined review's attempts (`combine/phase-<N>-review.json`), so a ledger entry of one of them is never read as sequential. */
export async function reviewAttemptRunIds(repoDir: string, osaRunId: string, phase: number): Promise<readonly string[]> {
  const path = combineReviewPath(repoDir, osaRunId, phase);
  if (!existsSync(path)) return [];
  try {
    return ReviewAttempts.parse(JSON.parse(await readFile(path, "utf8"))).attempts.map((a) => a.run_id);
  } catch {
    return [];
  }
}

async function readReviewAttempts(repoDir: string, osaRunId: string, phase: number): Promise<ReviewAttempts | string> {
  const path = combineReviewPath(repoDir, osaRunId, phase);
  if (!existsSync(path)) return { schema_version: 1, attempts: [] };
  try {
    return ReviewAttempts.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (err) {
    return `The combined review attempts of phase ${String(phase)} could not be read (${err instanceof Error ? err.message : String(err)}).`;
  }
}

/** Whether the last review attempt had already ended and can be closed as it is; null when it is not known to have been under way or passed. Reads only. */
async function endedReview(input: ParallelPhaseInput, record: HandoffRecord, last: ReviewAttempts["attempts"][number]): Promise<ReviewCarryOn | null> {
  if (last.state !== "passed" && last.state !== "started") return null;
  return carryOnReview({ repoDir: input.repoDir, osaRunId: input.osaRunId, runConfig: input.runConfig, record, attemptRunId: last.run_id });
}

/** A started review attempt, or a refusal with the run id of the attempt that decided it (the record's own when there is none). */
type ReviewStart = { readonly runId: string; readonly runIds: readonly string[]; /** The attempt's review had already ended: it is only closed. */ readonly ended?: TurnResumeStart; readonly restarted?: Extract<RepairRestart, { kind: "restarted" }> } | { readonly refused: string; readonly runId: string };

/**
 * Starts the next combined-review attempt of the phase, or refuses. The first attempt keeps the combine record's run id. A later attempt gets a fresh
 * one, so its ledger never collides with an earlier attempt's entries. An attempt whose review had already ended is carried on to its end when nothing changed
 * since (`carryOnReview`). Refused, with nothing run, when that attempt had passed and it cannot be proven (the person decides), or when an attempt committed (main is no longer the merge: no second review over a changed branch), unless the only
 * commits are those of its cut-off repair turn, which are then set aside (`restartFromJoin`).
 */
async function startReviewAttempt(input: ParallelPhaseInput, record: HandoffRecord): Promise<ReviewStart> {
  const phase = input.runConfig.phase;
  const file = await readReviewAttempts(input.repoDir, input.osaRunId, phase);
  if (typeof file === "string") return { refused: `${file} Nothing was run.`, runId: record.run_id };
  const last = file.attempts.at(-1);
  const reported = last?.run_id ?? record.run_id;
  const ended = last === undefined ? null : await endedReview(input, record, last);
  if (ended?.kind === "carried") {
    await input.events.emit("review_carried_on", { phase, passed: last?.state === "passed" });
    return { runId: reported, runIds: file.attempts.map((a) => a.run_id), ended: ended.resume };
  }
  if (last?.state === "passed") {
    const why = ended?.kind === "refused" ? ended.why : "the records of its turns are not complete";
    return {
      refused: `The combined review of phase ${String(phase)} passed in an earlier attempt, but the run stopped before the phase was recorded as done, and KStack cannot show that nothing changed since: ${why}. KStack does not run a second review on its own, so nothing was run. The merge ${record.repo.head_after} is kept; check it with git show and decide whether it stands.`,
      runId: reported,
    };
  }
  let head: string;
  let settled: string;
  try {
    head = await revParse(input.repoDir, "HEAD");
    settled = await skipHandoffCommits(input.repoDir, input.osaRunId, head);
  } catch (err) {
    return { refused: `The main repository's HEAD could not be read (${err instanceof Error ? err.message : String(err)}). Nothing was run.`, runId: reported };
  }
  let restarted: Extract<RepairRestart, { kind: "restarted" }> | undefined;
  if (settled !== record.repo.head_after) {
    const back: RepairRestart =
      last === undefined ? { kind: "no_repair" } : await restartFromJoin({ repoDir: input.repoDir, osaRunId: input.osaRunId, phase, record, attemptRunId: last.run_id });
    if (back.kind === "restarted") {
      restarted = back;
      head = record.repo.head_after;
      await input.events.emit("review_restarted_from_join", { phase, join: head, branch: back.branch, commits: back.commits, cut_off: back.cutOff });
    } else {
      return {
        refused: `An earlier combined-review attempt of phase ${String(phase)} committed: main is at ${head}, not the merge ${record.repo.head_after}.${back.kind === "refused" ? ` KStack did not go back to the merge, because ${back.why}.` : ""} KStack does not run a second review over a changed main branch, so nothing was run. Check the commits with git log, then decide what stands.`,
        runId: reported,
      };
    }
  }
  if (head !== record.repo.head_after) {
    return {
      refused: `The main repository is at ${head}: only step 14's handoff commit(s) sit on top of the merge ${record.repo.head_after}, and no reviewer or fix turn committed. KStack reviews the merge itself and does not run a review over a moved main branch, so nothing was run. Check the commits with git log, then decide what stands.`,
      runId: reported,
    };
  }
  const runId = last === undefined ? record.run_id : randomUUID();
  const attempts = [...file.attempts, { run_id: runId, state: "started" as const, started_at: new Date().toISOString() }];
  await writeDurably(combineReviewPath(input.repoDir, input.osaRunId, phase), `${JSON.stringify({ schema_version: 1, attempts }, null, 2)}\n`);
  return { runId, runIds: attempts.map((a) => a.run_id), ...(restarted !== undefined ? { restarted } : {}) };
}

async function settleReviewAttempt(input: ParallelPhaseInput, runId: string, state: "passed" | "failed"): Promise<void> {
  const phase = input.runConfig.phase;
  const file = await readReviewAttempts(input.repoDir, input.osaRunId, phase);
  if (typeof file === "string") throw new Error(file);
  const attempts = file.attempts.map((a) => (a.run_id === runId ? { ...a, state } : a));
  await writeDurably(combineReviewPath(input.repoDir, input.osaRunId, phase), `${JSON.stringify({ schema_version: 1, attempts }, null, 2)}\n`);
}

/** Runs one phase built in parts, from the parts through the combined review. A build outcome is a result, never a throw. */
export async function runParallelPhase(input: ParallelPhaseInput, deps: ParallelPhaseDeps = {}): Promise<RunResult> {
  const phase = input.runConfig.phase;
  let known = await partRunIds(input);
  if (typeof known === "string") return stop(known, ExitCode.STAGE_FAILED, []);
  // Every unfinished part is checked against its recorded turn plan before ANY part starts, so a refusal changes nothing.
  // Every affected part is named, so one refusal tells the whole story.
  const planProblems: string[] = [];
  for (const entry of (await readPartsIndex(input.repoDir, input.osaRunId))?.entries ?? []) {
    if (entry.phase !== phase || (entry.state !== "stopped" && entry.state !== "running" && entry.state !== "pending")) continue;
    const problem = turnPlanProblem(entry, input.runConfig);
    if (problem !== null) planProblems.push(problem);
  }
  if (planProblems.length > 0) {
    const reasons = planProblems.map((p) => p.replace(/ Nothing was changed.$/, "")).join(" ");
    return stop(`${reasons} Nothing was changed.`, ExitCode.STAGE_FAILED, []);
  }
  const names = input.parts.map((p) => partName(phase, p.letter));
  const stored = await storedCombine(input.repoDir, input.osaRunId, phase);
  if (typeof stored === "string") return stop(stored, ExitCode.STAGE_FAILED, []);
  // A part that a kill caught while it was being set up, before anything says how far it was, is cleared away and made again like a new one.
  // (A test that replaces the parts run makes the parts' folders itself.)
  try {
    const cleared = stored === null && deps.runPartsFn === undefined && !currentRunCancelled() ? await clearUnstartedParts(input.repoDir, input.osaRunId, { onlyUnlisted: names }) : [];
    if (cleared.length > 0) {
      const now = await partRunIds(input);
      if (typeof now === "string") return stop(now, ExitCode.STAGE_FAILED, []);
      known = now;
    }
  } catch (err) {
    if (err instanceof RunCancelledError) return stop("The run was cancelled before the parts were started. Nothing was built.", ExitCode.RUN_CANCELLED, []);
    if (err instanceof UnclearedPartError) return stop(err.message, haltCode(ExitCode.STAGE_FAILED), []);
    throw err;
  }
  const ids = known.parts;
  let found: PhaseBase | null;
  try {
    found = await phaseBase(input, stored, names, known.started);
  } catch (err) {
    if (err instanceof RunCancelledError) return stop("The run was cancelled before the parts were started. Nothing was changed.", ExitCode.RUN_CANCELLED, []);
    throw err;
  }
  if (found === null) return stop("The repository's HEAD could not be read, so the parts cannot be started.", ExitCode.STAGE_FAILED, []);
  if (found.source === "head" && known.started) {
    return stop(
      `The parts of phase ${String(phase)} were started before, but the worktree registry records no base for them, so the base they were made from cannot be checked and the phase is not carried on. Nothing was changed. Every part is kept.`,
      ExitCode.STAGE_FAILED,
      [],
    );
  }
  const baseSha = found.sha;

  // A phase whose joint review had already ended is only closed: no reviewer of a part is started for work that is joined and reviewed.
  const attempts = stored === null ? null : await readReviewAttempts(input.repoDir, input.osaRunId, phase);
  const last = attempts === null || typeof attempts === "string" ? undefined : attempts.attempts.at(-1);
  const closing = stored !== null && last !== undefined && (await endedReview(input, stored, last))?.kind === "carried";

  await input.events.emit("parts_started", { phase, parts: names });
  const signal = currentRunSignal();
  const built: PartsRunResult = await (deps.runPartsFn ?? runParts)(
    {
      repoDir: input.repoDir,
      osaRunId: input.osaRunId,
      phase,
      baseSha,
      baseConfig: input.runConfig,
      worktreeRoot: input.worktreeRoot,
      parts: ids,
      ...(input.installCommand !== undefined ? { installCommand: input.installCommand } : {}),
      ...(input.secondPass !== undefined ? { secondPass: input.secondPass } : {}),
      ...(input.overlapReview === true && !closing ? { overlapReview: true } : {}),
      ...(input.partReviewers === true && !closing ? { partReviewers: true } : {}),
      ...(input.concurrentWorktrees !== false ? { concurrentWorktrees: true } : {}),
      ...(input.sharedInstall !== false ? { sharedInstall: true } : {}),
      ...(input.partSpecFocus === true ? { partSpecFocus: true } : {}),
    },
    {
      limits: input.limits,
      ...(input.fallback !== undefined ? { fallback: input.fallback } : {}),
      ...(signal !== undefined ? { signal } : {}),
      dispatchDeps: input.partDeps,
      events: input.events,
    },
  );
  const partsEndedAt = Date.now();
  const partTurns = built.parts.flatMap((p) => p.runResult?.turns ?? []);
  const partWarnings = built.parts.flatMap((p) => p.runResult?.warnings ?? []);
  const states: Record<string, string> = {};
  for (const p of built.parts) states[p.name] = p.state;
  await input.events.emit("parts_finished", {
    phase,
    states,
    overshoot: built.tokens.overshootTokens,
    ...(built.earlyReviews !== undefined ? { early_reviews: built.earlyReviews.map((e) => ({ part: e.part, state: e.kind === "skipped" ? "skipped" : e.complete ? "complete" : "incomplete" })), early_review_overlap_estimate_ms: built.earlyOverlapMs ?? 0 } : {}),
    ...(built.partReviews !== undefined ? { part_reviews: built.partReviews.map((r) => ({ part: r.part, state: r.kind === "skipped" ? "skipped" : r.complete ? "complete" : "incomplete", ...(r.kind === "done" ? { fixed: r.fixed.length } : {}) })) } : {}),
  });
  await emitPartsBalance(input, built, baseSha);
  if (built.halted) {
    const cancelled = signal?.aborted === true;
    const reason = `Phase ${String(phase)} was built in parts and not every part finished, so the build stopped with every part kept and nothing combined. ${built.reason ?? ""}${built.resumable ? " The unfinished part resumes from its own record when the build is carried on." : ""}`;
    return stop(reason.replace(/\s+/g, " ").trim(), cancelled ? ExitCode.RUN_CANCELLED : ExitCode.RUN_HALTED, partTurns, partWarnings);
  }

  let record: HandoffRecord;
  let combineMs: number | null = null;
  if (stored !== null) {
    record = stored;
  } else {
    const registry = (await readWorktreeRegistry(input.repoDir, input.osaRunId))?.entries ?? [];
    const combineStartedAt = Date.now();
    const combined = await combineAndRecord(input, built, baseSha, ids, registry, deps);
    combineMs = Date.now() - combineStartedAt;
    if ("stop" in combined) {
      await input.events.emit("combine_stopped", { phase, reason: combined.stop });
      return stop(combined.stop, haltCode(ExitCode.RUN_HALTED), partTurns, partWarnings);
    }
    record = combined.record;
    await input.events.emit("combine_done", { phase, mergeSha: record.repo.head_after, parts: ids.map((p) => p.letter), files: record.artifacts_written.length });
  }

  const verify = { repoDir: input.repoDir, osaRunId: input.osaRunId, record, expectedRunId: record.run_id, baseSha: record.repo.head_before };
  const restored = await restoreCombineSidecar(verify);
  const sealed = restored.ok ? await sealCombineSeed(verify) : restored;
  if (!sealed.ok) {
    await input.events.emit("combine_stopped", { phase, reason: sealed.reason });
    return stop(`The combine record of phase ${String(phase)} did not pass its check: ${sealed.reason}`, haltCode(ExitCode.RUN_HALTED), partTurns, partWarnings);
  }
  await deps.afterSeal?.();

  // A review that was stopped because its children were the only sign of life for a whole window (`providers.turnBusyChildMs`) gets ONE more attempt: a fresh
  // attempt of its own (`startReviewAttempt`, the one a carry-on would start), told why the last one was stopped. It is refused, and the run stops as it did
  // before, when the stopped turn committed (main is no longer the merge). The earlier attempts' turns and warnings stay in the result.
  let retryNote: string | null = null;
  let earlierStop: string | null = null;
  const earlierTurns: TurnAttemptSummary[] = [];
  const earlierWarnings: string[] = [];
  // A test that waits for the joining and that nobody wrote is no pass, whichever check asks.
  const waiting = input.parts.flatMap((p) => p.afterJoining ?? []);
  const reviewGate = gateWithWaitedTests(input.review.suiteGate, input.repoDir, waiting, (sentence) => earlierWarnings.push(sentence));
  const offNote = switchedOffNote(await waitedTests(input.repoDir, record.repo.head_after, waiting).then((w) => w.switchedOff, () => []));
  if (offNote !== null) earlierWarnings.push(`A builder wrote a test for the time after joining with a line that switches it off, so a green test run says nothing about it. The reviewer was told to look at it.`);
  for (let tries = 0; ; tries += 1) {
    const attempt = await startReviewAttempt(input, record);
    if ("refused" in attempt) {
      const why = earlierStop === null ? attempt.refused : `${earlierStop} The review was not run again: ${attempt.refused}`;
      return stop(why, haltCode(ExitCode.RUN_HALTED), [...partTurns, ...earlierTurns], [...partWarnings, ...earlierWarnings]);
    }
    if (attempt.restarted !== undefined) earlierWarnings.push(...attempt.restarted.told);
    const earlyNote = joinedNotes(combinedReviewNoteFor(built.earlyReviews ?? []), offNote);
    const { ended } = attempt;
    if (ended !== undefined) earlierWarnings.push(`Phase ${String(phase)}: the joint review had already ended when the build stopped, and nothing changed since, so it was not repeated.`);
    const perPart = ended === undefined && built.partReviews !== undefined ? partReviewersReviewFor(built.partReviews, ids) : null;
    let seamCheck = perPart?.seamCheck;
    // `build.parallel.tailOverlap`: the suite is left for the narrowed turn's side, only when it would really run (an approved test command is pinned).
    // Tests that wait for the joining may well be red at first: then the suite runs first, so that the repair and the review of it stay in this run.
    const afterJoining = waiting;
    const overlapSuite = afterJoining.length === 0 && input.tailOverlap !== false && input.review.suiteGate.willRun?.() === true;
    let overlapped = false;
    const seamStartedAt = Date.now();
    let seamCheapMs: number | null = null;
    if (seamCheck !== undefined && input.seamCheck !== "model") {
      const checked = await deterministicSeamChecks({ ...input, review: { ...input.review, suiteGate: reviewGate } }, built, baseSha, ids, record.repo.head_after, attempt.runId, overlapSuite);
      seamCheapMs = Date.now() - seamStartedAt;
      overlapped = checked.ok && overlapSuite;
      await input.events.emit("seam_check_deterministic", {
        phase,
        ok: checked.ok,
        failed: checked.failed,
        // A pass runs no review: the one model turn that follows only writes the next phase's artifact and the hand-over record. A failure runs the model seam check.
        model_turn: checked.ok ? "narrow" : "seam_check",
        total_ms: checked.checks.reduce((sum, c) => sum + c.ms, 0),
        ...(overlapSuite ? { suite_deferred: checked.ok } : {}),
        checks: checked.checks.map((c) => ({ name: c.name, result: c.result, ms: c.ms, detail: c.detail })),
      });
      if (checked.ok) {
        // With the suite deferred its line is not "passed": the turn is told the suite runs beside it (`suiteDeferred`), not that it already passed.
        const lines = checked.checks.filter((c) => !(overlapped && c.name === "suite")).map((c) => `${c.name}: ${c.result} - ${c.detail}`);
        seamCheck = { ...seamCheck, verified: lines, ...(overlapped ? { suiteDeferred: true } : {}) };
      }
    }
    if (seamCheck !== undefined && seamCheck.verified === undefined) await input.events.emit("seam_check_started", { phase, parts: ids.map((p) => p.letter) });

    // `build.parallel.handover`: after a seam check made in code, the turn that follows only writes the next artifact and the hand-over record. Harnessify
    // establishes the facts of the record now, before the turn; a fact it cannot establish leaves the turn as it was (and the event says why).
    const handoverSetting = input.handover ?? "code";
    const handoverApplies = seamCheck?.verified !== undefined;
    let handoverFacts: HandoverFacts | null = null;
    let handoverFactsMs: number | null = null;
    let handoverFallback: string | null = null;
    let handoverTurn: Readonly<Record<string, unknown>> | null = null;
    if (handoverApplies && handoverSetting === "code") {
      const factsStartedAt = Date.now();
      const gathered = await gatherHandoverFacts({
        repoDir: input.repoDir,
        osaRunId: input.osaRunId,
        phase,
        isFinalPhase: input.runConfig.is_final_phase,
        artifactPath: nextPhaseSpecPath(input.runConfig.spec_path, phase, input.runConfig.is_final_phase),
        specPath: input.runConfig.spec_path,
        babyPrdPath: input.runConfig.baby_prd_path,
        contextPath: input.runConfig.context_path,
        combine: record,
        parts: input.parts.map((declared) => {
          const outcome = built.parts.find((p) => p.letter === declared.letter);
          return {
            letter: declared.letter,
            files: declared.files,
            worktreePath: outcome?.worktreePath ?? null,
            phaseRunId: ids.find((p) => p.letter === declared.letter)?.phaseRunId ?? "",
            builders: (outcome?.runResult?.turns ?? []).filter((t) => t.archetype === "executor").map((t) => t.provider),
          };
        }),
        partReviews: built.partReviews ?? [],
        seam: { verified: seamCheck?.verified ?? [], suiteDeferred: overlapped },
      });
      handoverFactsMs = Date.now() - factsStartedAt;
      if (gathered.ok) {
        handoverFacts = gathered.facts;
        await input.events.emit("handover_facts", {
          phase,
          facts_ms: handoverFactsMs,
          mode: input.runConfig.is_final_phase ? "code" : "record",
          parts: gathered.facts.parts.length,
          commits: gathered.facts.commitCount,
          files: gathered.facts.changed.length,
          model_turn: !input.runConfig.is_final_phase,
        });
      } else {
        handoverFallback = gathered.reason;
        await input.events.emit("handover_fallback", { phase, stage: "facts", facts_ms: handoverFactsMs, reason: gathered.reason });
      }
    }
    const onHandover = async (event: "handover_fallback" | "handover_turn", data: Readonly<Record<string, unknown>>): Promise<void> => {
      if (event === "handover_turn") handoverTurn = data;
      else handoverFallback = typeof data["reason"] === "string" ? data["reason"] : "the code-made turn could not be done";
      await input.events.emit(event, data);
    };

    const givenDeps = { ...input.review.dispatchDeps, ...(afterJoining.length > 0 ? { afterJoining } : {}) };
    const baseReviewDeps =
      perPart !== null
        ? { ...givenDeps, combinedReviewNote: joinedNotes(perPart.note, offNote) as string, ...(seamCheck !== undefined ? { seamCheck } : {}), ...(overlapped ? { tailOverlap: true } : {}) }
        : earlyNote === null
          ? givenDeps
          : { ...givenDeps, combinedReviewNote: earlyNote };
    const reviewDeps = handoverApplies
      ? { ...baseReviewDeps, ...(retryNote !== null ? { turnNote: retryNote } : {}), onHandover, ...(handoverFacts !== null ? { handover: { facts: handoverFacts } } : {}), ...(deps.handoverHooks !== undefined ? { handoverHooks: deps.handoverHooks } : {}) }
      : { ...baseReviewDeps, ...(retryNote !== null ? { turnNote: retryNote } : {}) };
    const extraWriterProviders = await partWriterProviders(input.osaRunId, built, ids, partTurns);
    let review: Awaited<ReturnType<typeof runCombinedReview>>;
    const reviewStartedAt = Date.now();
    try {
      review = await (deps.runCombinedReviewFn ?? runCombinedReview)(
        { config: { ...input.runConfig, run_id: attempt.runId }, osaRunId: input.osaRunId, baseSha, mergeSha: record.repo.head_after, extraWriterProviders, attemptRunIds: attempt.runIds },
        { suiteGate: reviewGate, dispatchDeps: ended !== undefined ? { ...reviewDeps, turnResume: ended } : reviewDeps },
      );
    } catch (error) {
      // A build outcome is a result, never a throw: the attempt is marked failed, the merge and every part are kept, and the build halts.
      const why = error instanceof Error ? error.message : String(error);
      let settleNote = "";
      try {
        if (ended === undefined || !currentRunCancelled()) await settleReviewAttempt(input, attempt.runId, "failed");
      } catch (settleError) {
        settleNote = ` The attempt could not be marked failed: ${settleError instanceof Error ? settleError.message : String(settleError)}`;
      }
      return stop(`The combined review of phase ${String(phase)} stopped with an error (${why}), so the build stopped with the merge and every part kept.${settleNote}`, haltCode(ExitCode.RUN_HALTED), partTurns, [...partWarnings, ...earlierWarnings]);
    }
    const reviewEndedAt = Date.now();
    // Cancelled while an ended review was only being closed: it is still the same review, and the next carry-on closes it.
    if (ended === undefined || review.ok || !currentRunCancelled()) await settleReviewAttempt(input, attempt.runId, review.ok ? "passed" : "failed");
    if (!review.ok && review.noProgress !== undefined && tries === 0 && !currentRunCancelled()) {
      earlierStop = review.reason ?? "The combined review did not pass.";
      retryNote = noProgressNote(review.noProgress);
      earlierTurns.push(...(review.review?.turns ?? []));
      earlierWarnings.push(...(review.review?.warnings ?? []));
      await input.events.emit("combined_review_retried", { phase, reason: earlierStop, ...noProgressEventData(review.noProgress) });
      continue;
    }
    // The tail after the last part ended, split by stage, for a benchmark. `parts_end_to_review_end_ms` is the number the tail changes are meant to shorten.
    await input.events.emit("parallel_tail", {
      phase,
      overlap: overlapped,
      combine_ms: combineMs,
      seam_cheap_ms: seamCheapMs,
      review_ms: reviewEndedAt - reviewStartedAt,
      parts_end_to_review_end_ms: reviewEndedAt - partsEndedAt,
      last_part: lastPartOf(built),
      ok: review.ok,
    });
    // What the hand-over turn was: one line for a benchmark. `code_ms` is the time spent in the code path (the facts, and the whole turn when it was done
    // in code); `model_turn` and `turn_ms` say whether a provider was called and for how long; `prompt_chars` is the length of what it was sent.
    if (handoverApplies) {
      const turn = handoverTurn as Readonly<Record<string, unknown>> | null;
      const turnMs = typeof turn?.["turn_ms"] === "number" ? turn["turn_ms"] : null;
      await input.events.emit("handover_done", {
        phase,
        setting: handoverSetting,
        final_phase: input.runConfig.is_final_phase,
        kind: turn?.["kind"] ?? null,
        model_turn: turn?.["model_turn"] ?? null,
        turn_ms: turnMs,
        prompt_chars: turn?.["prompt_chars"] ?? null,
        facts_ms: handoverFactsMs,
        code_ms: (handoverFactsMs ?? 0) + (turn?.["kind"] === "code" && turnMs !== null ? turnMs : 0),
        fallback: handoverFallback,
        ok: review.ok,
      });
    }
    if (review.ok && review.review !== null) deps.onCombined?.(combineBaseOf(record), attempt.runId);
    await input.events.emit("combined_review_done", { phase, ok: review.ok, fixTurnUsed: review.fixTurnUsed });
    const turns = [...partTurns, ...earlierTurns, ...(review.review?.turns ?? [])];
    const warnings = [...partWarnings, ...earlierWarnings, ...(review.review?.warnings ?? [])];
    if (review.ok && review.review !== null) return { ...review.review, turns, warnings };
    return stop(review.reason ?? "The combined review did not pass.", haltCode(review.review?.exitCode ?? ExitCode.RUN_HALTED), turns, warnings);
  }
}

/** Two paragraphs for the reviewer as one, or null when there is neither. Pure. */
function joinedNotes(a: string | null, b: string | null): string | null {
  return a === null ? b : b === null ? a : `${a}\n\n${b}`;
}

/** The deterministic seam checks of a phase whose every part had a completed reviewer (see `src/dispatch/seam-check.ts`). Runs no model. */
async function deterministicSeamChecks(input: ParallelPhaseInput, built: PartsRunResult, baseSha: string, ids: readonly PartsRunPart[], mergeSha: string, reviewRunId: string, deferSuite: boolean): Promise<SeamChecksOutcome> {
  const phase = input.runConfig.phase;
  const parts: CombinePart[] = [];
  for (const declared of input.parts) {
    const outcome = built.parts.find((p) => p.letter === declared.letter);
    if (outcome?.branch == null || outcome.worktreePath === null) {
      return { ok: false, failed: "part_files", checks: [{ name: "part_files", result: "failed", ms: 0, detail: `Part ${declared.letter} has no worktree or branch to check` }] };
    }
    parts.push({ letter: declared.letter, branch: outcome.branch, worktreePath: outcome.worktreePath, declaredFiles: declared.files });
  }
  const registry = (await readWorktreeRegistry(input.repoDir, input.osaRunId))?.entries ?? [];
  const specMd = await readFile(repoRelToAbs(input.repoDir, input.runConfig.spec_path), "utf8").catch(() => "");
  return runSeamChecks({
    repoDir: input.repoDir,
    mergeSha,
    specMd,
    combine: { repoDir: input.repoDir, baseSha, parts, registry },
    partReviews: built.partReviews ?? [],
    verifySuite: () => input.review.suiteGate.verify({ phase, phaseRunId: reviewRunId, point: "before_review" }),
    ...(deferSuite ? { deferSuite: true } : {}),
  });
}

/** The part whose builder ended last (the one the tail waited for), or null when no part reports its timing. */
function lastPartOf(built: PartsRunResult): string | null {
  const ended = built.parts.flatMap((p) => (p.endedAt === undefined ? [] : [{ name: p.name, at: p.endedAt }]));
  return ended.length === 0 ? null : (ended.reduce((a, b) => (b.at >= a.at ? b : a)).name);
}

/**
 * The `parts_balance` event's data: how even the parts were (lines changed on each part's branch from the base, and each part's wall, setup and reviewer
 * time), and when each builder turn had a slot and a running process, by Harnessify's own clock, from the part's own turn ledger.
 */
export async function partsBalanceData(where: { readonly repoDir: string; readonly osaRunId: string; readonly phase: number; readonly baseSha: string }, built: PartsRunResult): Promise<{ readonly phase: number } & PartBalanceReport> {
  const rows = await Promise.all(
    built.parts.map(async (p) => {
      const review = built.partReviews?.find((r) => r.letter === p.letter);
      const ledger = p.worktreePath === null ? null : await readTurnLedger(p.worktreePath, where.osaRunId).catch(() => null);
      return {
        part: p.name,
        state: p.state,
        size: p.branch !== null && p.state === "built" ? await partSizeOf(where.repoDir, where.baseSha, p.branch) : null,
        startedAt: p.startedAt ?? null,
        endedAt: p.endedAt ?? null,
        builderStartedAt: p.builderStartedAt ?? null,
        reviewMs: review?.kind === "done" ? Math.max(0, review.endedAt - review.startedAt) : null,
        builderTurns: ledger === null ? null : builderTurnsOf(ledger.entries, p.name),
      };
    }),
  );
  return { phase: where.phase, ...balanceReport(rows) };
}

/** Records {@link partsBalanceData}. Never fails the phase. */
async function emitPartsBalance(input: ParallelPhaseInput, built: PartsRunResult, baseSha: string): Promise<void> {
  try {
    await input.events.emit("parts_balance", { ...(await partsBalanceData({ repoDir: input.repoDir, osaRunId: input.osaRunId, phase: input.runConfig.phase, baseSha }, built)) });
  } catch {
    // The record is a measurement: failing to take it never changes the build.
  }
}

/**
 * What the combined review is told when parts were reviewed early (`build.parallel.overlapReview`), or null when no early review ran (then the review's
 * prompt is exactly what it was). The combined review stays mandatory: it is told to check how the parts fit together, and to cover in full every part
 * whose early review did not complete.
 */
export function combinedReviewNoteFor(early: readonly EarlyReviewOutcome[]): string | null {
  const ran = early.filter((e) => e.kind === "done");
  if (ran.length === 0) return null;
  const lines: string[] = ["EARLY REVIEWS: some parts of this phase were reviewed on their own, in their own worktrees, while the other part was still being built."];
  for (const e of early) {
    if (e.kind === "skipped") {
      lines.push(`- ${e.part}: NOT reviewed early (${e.reason}). Review it in full.`);
    } else if (e.complete) {
      lines.push(`- ${e.part}: reviewed early${e.reviewer !== null ? ` by ${e.reviewer}` : ""}. ${e.findings.length === 0 ? "It reported no problems." : `It reported these problems; treat each one as a finding of your own review, check it on the merged code, and fix or report it as you would any finding: ${e.findings.map((f, i) => `(${String(i + 1)}) ${f}`).join(" ")}`} You may skip re-reading the inside of this part line by line.`);
    } else {
      lines.push(`- ${e.part}: its early review did NOT complete (${e.reason ?? "no reason was recorded"}).${e.findings.length > 0 ? ` What it had reported: ${e.findings.map((f, i) => `(${String(i + 1)}) ${f}`).join(" ")}` : ""} Review this part in full, as if it had not been reviewed.`);
    }
  }
  lines.push(
    "This combined review is mandatory and the early reviews do not replace it. Whatever was reviewed early, you MUST still check the integration of the parts: the interfaces and signatures they share, imports and exports between their files, naming, duplicated or conflicting definitions, and the combined tests.",
  );
  return lines.join("\n");
}

/**
 * What the review after the combine is told when each part had its own reviewer (`build.parallel.partReviewers`). When EVERY part's reviewer completed, the
 * review is the short seam check (`seamCheck` is set) and its note carries what the part reviewers reported and fixed. When any part's reviewer was skipped
 * or did not complete, the review stays the full combined review, and its note says which parts to review in full and which were already covered. Pure.
 */
export function partReviewersReviewFor(outcomes: readonly PartReviewOutcome[], parts: readonly PartsRunPart[]): { readonly note: string; readonly seamCheck?: SeamCheck } {
  const byLetter = new Map(outcomes.map((o) => [o.letter, o]));
  const covered = (o: PartReviewOutcome | undefined): boolean => o?.kind === "done" && o.complete;
  const all = parts.every((p) => covered(byLetter.get(p.letter)));
  const lines: string[] = ["PART REVIEWS: each part of this phase was built in its own worktree and was then reviewed there by its own reviewer."];
  for (const p of parts) {
    const o = byLetter.get(p.letter);
    if (o?.kind === "done" && o.complete) {
      const fixedNote = o.fixed.length > 0 ? ` It fixed and committed: ${o.fixed.join(", ")}.` : " It changed nothing.";
      const open = o.findings.length === 0 ? " It reported no open problems." : ` It reported these open problems: ${o.findings.map((f, i) => `(${String(i + 1)}) ${f}`).join(" ")}`;
      lines.push(`- Part ${p.letter}: reviewed${o.reviewer !== null ? ` by ${o.reviewer}` : ""}.${fixedNote}${open}`);
    } else if (o?.kind === "done") {
      lines.push(`- Part ${p.letter}: its reviewer did NOT complete (${o.reason ?? "no reason was recorded"}).${o.findings.length > 0 ? ` What it had reported: ${o.findings.map((f, i) => `(${String(i + 1)}) ${f}`).join(" ")}` : ""} Review this part in full, as if it had not been reviewed.`);
    } else {
      lines.push(`- Part ${p.letter}: NOT reviewed on its own (${o?.reason ?? "no reviewer was started"}). Review this part in full.`);
    }
  }
  if (all) {
    lines.push("Treat each open problem above as a finding of your own review: check it on the merged code, and fix or report it.");
    return { note: lines.join("\n"), seamCheck: { parts: parts.map((p) => ({ letter: p.letter, files: p.files ?? [] })) } };
  }
  lines.push("This review is the full combined review: cover in full every part marked above as not reviewed or not completed, and still check the seams between the parts (the spec's contract between parts, imports and exports, naming, duplicated or conflicting definitions, the combined tests).");
  return { note: lines.join("\n") };
}

/**
 * The providers that wrote the parts: this run's builder turns, and every builder attempt each part's own ledger holds. A part built in an earlier
 * run has no turns in this one, and with one turn per part its writer would otherwise be missed. An unreadable ledger adds nothing.
 */
async function partWriterProviders(osaRunId: string, built: PartsRunResult, ids: readonly PartsRunPart[], partTurns: readonly TurnAttemptSummary[]): Promise<ProviderId[]> {
  const writers = new Set<ProviderId>(partTurns.filter((t) => t.archetype === "executor").map((t) => t.provider));
  for (const part of built.parts) {
    if (part.worktreePath === null) continue;
    const phaseRunId = ids.find((p) => p.letter === part.letter)?.phaseRunId;
    const ledger = await readTurnLedger(part.worktreePath, osaRunId).catch(() => null);
    for (const entry of ledger?.entries ?? []) {
      if (entry.phase_run_id === phaseRunId && entry.archetype === "executor") writers.add(entry.provider);
    }
  }
  return [...writers];
}

type CombineOutcome = { readonly record: HandoffRecord } | { readonly stop: string };

/** The parents of `commit` in order, or null when git cannot read it. */
async function parentsOf(repoDir: string, commit: string): Promise<string[] | null> {
  const listed = await runProcess({ command: "git", args: ["rev-list", "--parents", "-n", "1", commit], cwd: repoDir, timeoutMs: GIT_READ_TIMEOUT_MS });
  return listed.exitCode === 0 ? listed.stdout.trim().split(/\s+/).slice(1) : null;
}

/**
 * The problem with a merge at HEAD that no combine record holds, or null when it is the merge OSA made from this phase: its first parent is the base,
 * and its other parents are exactly the parts' tips that moved off the base, each of which contains the base. Reads only.
 */
async function committedMergeProblem(input: ParallelPhaseInput, parts: readonly CombinePart[], head: string, parents: readonly string[], baseSha: string): Promise<string | null> {
  const first = parents[0] ?? head;
  if (baseSha !== first) {
    return `The merge at HEAD ${head} starts from ${first}, not the phase's base ${baseSha}, so nothing was changed. Every part is kept.`;
  }
  const others = parents.slice(1);
  const tips = new Set<string>();
  for (const part of parts) {
    const tip = await revParse(part.worktreePath, "HEAD");
    if (tip !== first) tips.add(tip);
  }
  if (new Set(others).size !== others.length || [...others].sort().join(" ") !== [...tips].sort().join(" ")) {
    return `The merge at HEAD ${head} was not made by KStack from this phase: its parents are not the base and the parts' tips, so nothing was changed. Every part is kept.`;
  }
  for (const tip of tips) {
    if (!(await isAncestor(input.repoDir, first, tip))) return `The part tip ${tip} does not contain the base ${first}, so nothing was changed. Every part is kept.`;
  }
  return null;
}

/**
 * Combines the parts in the main repository, commits the merge, copies the part records and writes the combine record. A HEAD that differs from the
 * phase's base (past any commits made only by step 14) and is a merge is one committed and then cut off before its record: it is recorded only when the
 * parts pass every check a combine makes, it is the merge OSA would have made (parents: the base, then the parts' tips) and its message is neutral. A
 * HEAD at the base is combined as a fresh phase, even when the base is itself a merge. Stops with a reason on any refusal. A merge left in progress
 * when the run is cancelled, or when anything throws, is aborted: the parts and their branches keep all the work.
 */
async function combineAndRecord(input: ParallelPhaseInput, built: PartsRunResult, baseSha: string, ids: readonly PartsRunPart[], registry: readonly WorktreeEntry[], deps: ParallelPhaseDeps): Promise<CombineOutcome> {
  const phase = input.runConfig.phase;
  const repoDir = input.repoDir;
  const toCombine: CombinePart[] = [];
  for (const declared of input.parts) {
    const outcome = built.parts.find((p) => p.letter === declared.letter);
    if (outcome === undefined || outcome.branch === null || outcome.worktreePath === null) return { stop: `Part ${declared.letter} has no worktree or branch to combine, so nothing was merged.` };
    toCombine.push({ letter: declared.letter, branch: outcome.branch, worktreePath: outcome.worktreePath, declaredFiles: declared.files });
  }
  try {
    const head = await revParse(repoDir, "HEAD");
    const settled = head === baseSha ? head : await skipHandoffCommits(repoDir, input.osaRunId, head);
    if (head !== baseSha && settled === baseSha) {
      return { stop: `The main repository is at ${head}: only step 14's handoff commit(s) sit on top of the base ${baseSha} the parts were made from, so KStack does not merge them over it. Nothing was merged. Every part is kept.` };
    }
    const parents = head === baseSha ? [] : await parentsOf(repoDir, settled);
    if (parents === null) return { stop: "The main repository's HEAD could not be read, so nothing was merged." };
    let mergeSha: string;
    if (parents.length > 1) {
      const checked = await checkParts({ repoDir, baseSha, parts: toCombine, registry });
      if (!checked.ok) return { stop: `The merge at HEAD ${settled} was not recorded, and nothing was changed. ${checked.reason}` };
      const problem = await committedMergeProblem(input, toCombine, settled, parents, baseSha);
      if (problem !== null) return { stop: problem };
      const notNeutral = await neutralCommitProblem(repoDir, settled);
      if (notNeutral !== null) return { stop: notNeutral };
      mergeSha = settled;
    } else {
      const inTheWay = await takeBackCutOffMerge(repoDir, baseSha, toCombine.map((p) => p.branch));
      if (inTheWay !== null) return { stop: `${inTheWay} Every part is kept, and the build stopped at this phase.` };
      const combined = await combineParts({ repoDir, baseSha, parts: toCombine, registry }, deps.combineDeps);
      if (!combined.ok) return { stop: `${combined.reason} Every part is kept, and the build stopped at this phase.` };
      await deps.beforeCommit?.();
      const commit = await commitCombine({ repoDir, phase, parts: ids.map((p) => p.letter), mergedFiles: combined.mergedFiles });
      if (!commit.ok) {
        const aborted = (await mergeInProgress(repoDir)) ? ` ${await abortMerge(repoDir)}` : "";
        return { stop: `${commit.reason}${aborted}` };
      }
      await deps.afterCommit?.();
      mergeSha = commit.commit;
    }

    const parts: CombineRecordPart[] = ids.map((p) => ({ letter: p.letter, phaseRunId: p.phaseRunId, worktreePath: built.parts.find((o) => o.letter === p.letter)?.worktreePath ?? "" }));
    const copied = await copyPartRecords({ repoDir, osaRunId: input.osaRunId, phase, parts });
    if (!copied.ok) return { stop: `The part records could not be copied: ${copied.reason} The merge ${mergeSha} is kept.` };

    const write = () => writeCombineRecord({ repoDir, osaRunId: input.osaRunId, runId: input.runConfig.run_id, phase, turnIndex: 0, baseSha, mergeSha, parts });
    let written = await write();
    if (!written.ok && written.unreadable !== undefined) {
      // Safety net: a part's record that fails the hand-over schema is asked for ONCE more from that part's executor, in its kept worktree. The
      // executor writes the missing field itself; a second failure stops the phase with both reasons.
      const bad = written.unreadable;
      const first = written.reason;
      const declared = input.parts.find((p) => p.letter === bad.letter);
      const worktreePath = parts.find((p) => p.letter === bad.letter)?.worktreePath ?? "";
      const phaseRunId = parts.find((p) => p.letter === bad.letter)?.phaseRunId ?? "";
      const repair = await (deps.repairPartRecordFn ?? repairPartRecord)(
        { worktreePath, phaseRunId, osaRunId: input.osaRunId, config: input.runConfig, phase, files: declared?.files ?? [], unreadable: bad },
        input.partDeps,
      );
      if (!repair.ok) return { stop: `The combine record could not be written: ${first} A second ask for it failed: ${repair.reason}. The merge ${mergeSha} is kept.` };
      await input.events.emit("part_record_repaired", { phase, part: bad.letter, file: bad.name, field: missingFieldOf(bad.problem) });
      // The copy of the unreadable record that was made above is ours: it is replaced by the repaired file, never the part's own files.
      await rm(`${partCopyDir(repoDir, input.osaRunId, partName(phase, bad.letter), phase)}/${bad.name}`, { force: true });
      const recopied = await copyPartRecords({ repoDir, osaRunId: input.osaRunId, phase, parts });
      if (!recopied.ok) return { stop: `The part records could not be copied: ${recopied.reason} The merge ${mergeSha} is kept.` };
      written = await write();
      if (!written.ok) return { stop: `The combine record could not be written: ${first} After a second ask: ${written.reason} The merge ${mergeSha} is kept.` };
    }
    if (!written.ok) return { stop: `The combine record could not be written: ${written.reason} The merge ${mergeSha} is kept.` };
    return { record: written.record };
  } catch (err) {
    if (!(await mergeInProgress(repoDir))) {
      if (err instanceof RunCancelledError) {
        return { stop: "The run was cancelled before the combine record was written. Nothing further was done: a resume records the merge at HEAD, or combines the parts again when no merge was made." };
      }
      throw err;
    }
    const aborted = await abortMerge(repoDir);
    if (err instanceof RunCancelledError) return { stop: `The run was cancelled while the parts were being combined. ${aborted}` };
    throw err;
  }
}
