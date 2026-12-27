// Runs one part of a phase in its own worktree (SW5 build plan, step 4): one runDispatch per part, builder work only, the part's state recorded in
// parts.json. Nothing here is wired into the pipeline yet (step 10); the sequential path does not call it.
//
// A worktree that cannot be created is returned as a failed part with its reason, and nothing else is done; a creation the run cancelled is a
// stopped part, and leaves no entry that blocks a rerun. A stopped part is resumed (step 8): its worktree was created for this run, is on its own
// branch, and that branch descends from the phase base. Its turns are then planned from its own ledger (`./turn-resume-parts.ts`), so the run
// continues at the exact turn. A part that cannot be proven this way is refused, and nothing is changed. A part recorded built is not run again.
// A part recorded running or pending (its process was killed) resumes the same way once no live process holds its lock (`partLockPath`, with the
// run lock's stale-lock rules); a part whose lock a live process holds is refused with that reason.
// A run that ends normally is never thrown: it becomes built, stopped (cancelled, token cap or a halted turn) or failed. Any other error from
// runDispatch marks the part failed and is rethrown, so a part never stays recorded as running.

import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { ExitCode, InternalError, LockHeldError, RunCancelledError } from "../domain/errors.ts";
import { RunConfig, type SecondPass } from "../domain/run.ts";
import type { EventSink } from "../osa/events.ts";
import { acquireLockAt, reclaimIfStaleOrThrow, releaseLockAt } from "../util/lock.ts";
import { partLockPath, repoRelToAbs } from "../util/paths.ts";
import { currentBranch, isAncestor, projectIn, revParse } from "../verify/git.ts";
import { createPartWorktree } from "../verify/worktree.ts";
import { DEFAULT_INSTALL_TIMEOUT_MS, runInstallStep, type InstallStepResult } from "./install-command.ts";
import type { InstallHow, InstallShare } from "./install-share.ts";
import { planTurnSequence, type TurnPlan } from "./plan.ts";
import { PART_LETTERS, partName, readPartsIndex, upsertPart, type PartLetter, type PartsIndexEntry } from "./parts-index.ts";
import { specFocusFor, type SpecFocus } from "./spec-focus.ts";
import { planPartsResume } from "./turn-resume-parts.ts";
import { runDispatch, type RunDispatchDeps, type RunResult } from "./run-loop.ts";
import { ensureTurnLedger } from "./turn-ledger.ts";
import type { TurnResumeStart } from "./turn-resume.ts";
import { readWorktreeRegistry, type WorktreeEntry } from "./worktree-registry.ts";

export interface PartRunInput {
  /** The main repository. Its parts.json records the part. */
  readonly repoDir: string;
  /** The OSA run that owns the parts index, the worktree registry and (as ledger_run_id) the turn ledger. */
  readonly osaRunId: string;
  /** This part's own phase run id, kept for the part's life. */
  readonly phaseRunId: string;
  readonly phase: number;
  readonly letter: PartLetter;
  /** The commit the part's worktree starts from. */
  readonly baseSha: string;
  /** The phase's RunConfig template; repo_dir, run_id, ledger_run_id, reviewer_provider and builder_only are overridden for the part. */
  readonly baseConfig: RunConfig;
  readonly worktreeRoot: string;
  /** `build.parallel.installCommand` from the config (an argv). Absent = no install step: the builder starts at once, as before. */
  readonly installCommand?: readonly string[];
  /** Total time allowed for the install command. Absent = DEFAULT_INSTALL_TIMEOUT_MS. */
  readonly installTimeoutMs?: number;
  /**
   * The files (or folders) the spec declares for this part. With them, every builder turn of the part is told that this worktree builds this part
   * only and may change only these files (`partLabel.letter` / `partLabel.files`, read by the run loop). Absent = the turns are not told, as before.
   */
  readonly files?: readonly string[];
  /** The part's `After joining:` test files: its builder writes them and is told not to run them. Absent = none. */
  readonly afterJoining?: readonly string[];
  /** `build.parallel.secondPass` for a part not yet recorded; a recorded part keeps its own. Absent = "when-blocked". */
  readonly secondPass?: SecondPass;
  /**
   * `build.parallel.concurrentWorktrees`: only the registry reads and writes of the worktree creation go through `serializeWorktrees`, so this part's
   * `git worktree add` runs at the same time as another part's. Absent or false = the whole creation goes through the gate, as before.
   */
  readonly concurrentWorktrees?: boolean;
  /** `build.parallel.sharedInstall`: the parts of one run share this, so only the first part runs the install command (see `install-share.ts`). Absent = every part runs it, as before. */
  readonly installShare?: InstallShare;
  /** `build.parallel.partSpecFocus`: this part's builder turns are told which lines of the spec they do not need (`spec-focus.ts`). Absent or false = as before. */
  readonly specFocus?: boolean;
}

export interface PartRunDeps {
  /** Receives the install_step event when an install runs. Absent = no event. */
  readonly events?: EventSink;
  /** Tests only: replaces runDispatch. */
  readonly runDispatchFn?: typeof runDispatch;
  /** Passed to runDispatch. The suite gate is not accepted: a part has no verify command. */
  readonly dispatchDeps?: Omit<RunDispatchDeps, "suiteGate">;
  /**
   * Runs the worktree creation through the caller's gate (SW5 parts: the registry of worktrees is read and written without a lock, so parts
   * created at once are queued). Absent = the creation runs directly, as before.
   */
  readonly serializeWorktrees?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Tests only: `afterIntent` runs after the creation is recorded `intended` and before git runs. */
  readonly worktreeHooks?: { readonly afterIntent?: () => Promise<void> };
}

/** The spec as the part's worktree holds it, and what its builder may skip; null when the file cannot be read or no focus is safe. */
async function specFocusOf(worktreeDir: string, specPath: string, letter: PartLetter): Promise<SpecFocus | null> {
  try {
    return specFocusFor(await readFile(repoRelToAbs(worktreeDir, specPath), "utf8"), letter);
  } catch {
    return null;
  }
}

function runDirectly<T>(fn: () => Promise<T>): Promise<T> {
  return fn();
}

export type PartState = "built" | "stopped" | "failed";

export interface PartRunResult {
  readonly state: PartState;
  /** Null when no worktree was created or recorded for the part. */
  readonly worktreePath: string | null;
  readonly branch: string | null;
  /** Null when runDispatch was never called for this run. */
  readonly runResult: RunResult | null;
  /** Why the part is not built, or why it was refused; null otherwise. */
  readonly reason: string | null;
}

function stateFor(result: RunResult): PartState {
  if (result.ok) return "built";
  if (result.exitCode === ExitCode.RUN_CANCELLED || result.exitCode === ExitCode.RUN_HALTED || result.halt !== null || result.stopReason !== undefined) return "stopped";
  return "failed";
}

function cancelledResult(message: string): RunResult {
  return { ok: false, exitCode: ExitCode.RUN_CANCELLED, turns: [], halt: null, problems: [message], warnings: [] };
}

/**
 * The run config that decides one part's turns, from the phase's template. A light run keeps its one executor and takes no `part_plan`.
 */
function partPlanConfig(baseConfig: RunConfig, letter: PartLetter, secondPass: SecondPass): RunConfig {
  return {
    ...baseConfig,
    reviewer_provider: null,
    builder_only: true,
    ...(baseConfig.process_level === "light" ? {} : { part_plan: { letter_index: PART_LETTERS.indexOf(letter), second_pass: secondPass } }),
  };
}

/** The builder slots of one part. The runner, the parallel decision and the recorded turn plan all take them from here. */
export function partTurnPlan(baseConfig: RunConfig, letter: PartLetter, secondPass: SecondPass = "when-blocked"): readonly TurnPlan[] {
  return planTurnSequence(partPlanConfig(baseConfig, letter, secondPass));
}

/**
 * Why a stopped or interrupted part cannot follow the turn plan it was recorded with, or null when it can. A part with no recorded plan, or whose
 * recorded providers are not the ones planned now, is refused rather than guessed at.
 */
export function turnPlanProblem(entry: PartsIndexEntry, baseConfig: RunConfig): string | null {
  const recorded = entry.turn_plan;
  if (recorded === undefined) {
    return `Part ${entry.name} is recorded ${entry.state} with no turn plan (it may be from an older KStack version), so it cannot be carried on. Nothing was changed.`;
  }
  const now = partTurnPlan(baseConfig, entry.part, recorded.second_pass).map((slot) => slot.provider);
  if (now.join() === recorded.providers.join()) return null;
  return `Part ${entry.name} was planned on ${recorded.providers.join(", ")} but would now run on ${now.join(", ")}, so it cannot be carried on. Nothing was changed.`;
}

function partConfigFor(input: PartRunInput, worktreeDir: string, secondPass: SecondPass): RunConfig {
  return {
    ...partPlanConfig(input.baseConfig, input.letter, secondPass),
    repo_dir: worktreeDir,
    run_id: input.phaseRunId,
    ledger_run_id: input.osaRunId,
  };
}

/** What the registry records for a part, with `path` as the project's folder in its worktree ({@link projectIn}). */
export async function registryEntryOf(repoDir: string, osaRunId: string, name: string): Promise<WorktreeEntry | undefined> {
  const entry = (await readWorktreeRegistry(repoDir, osaRunId))?.entries.find((e) => e.part === name);
  return entry === undefined ? undefined : { ...entry, path: await projectIn(entry.path, repoDir) };
}

async function isAncestorSafe(dir: string, ancestor: string, descendant: string): Promise<boolean> {
  try {
    return await isAncestor(dir, ancestor, descendant);
  } catch {
    return false;
  }
}

/**
 * Proves a stopped part can continue in its own worktree, and plans its turns from its own ledger. The worktree must be recorded `created` for this
 * run, exist, be on its own branch, and that branch must descend from the phase base; `planPartsResume` then proves the ledger. Read-only: a refusal
 * changes nothing.
 */
async function resumeStoppedPart(
  input: PartRunInput,
  name: string,
  secondPass: SecondPass,
): Promise<{ readonly path: string; readonly branch: string; readonly turnResume: TurnResumeStart } | { readonly refused: string; readonly path: string | null; readonly branch: string | null }> {
  const recorded = await registryEntryOf(input.repoDir, input.osaRunId, name);
  const refuse = (why: string) => ({ refused: `${why}. Nothing was changed.`, path: recorded?.path ?? null, branch: recorded?.branch ?? null });
  if (recorded === undefined || recorded.state !== "created") return refuse(`Part ${name} is stopped, but its worktree is not recorded as created for this run`);
  if (!existsSync(recorded.path)) return refuse(`Part ${name} is stopped, but its worktree ${recorded.path} is missing`);
  let branch: string;
  let tip: string;
  try {
    branch = await currentBranch(recorded.path);
    tip = await revParse(recorded.path, "HEAD");
  } catch (err) {
    return refuse(`Part ${name}'s worktree ${recorded.path} could not be read (${err instanceof Error ? err.message : String(err)})`);
  }
  if (branch !== recorded.branch) return refuse(`Part ${name}'s worktree is on branch ${branch}, not its own branch ${recorded.branch}`);
  if (!(await isAncestorSafe(recorded.path, input.baseSha, tip))) return refuse(`Part ${name}'s branch does not descend from the phase base ${input.baseSha.slice(0, 10)}`);

  const planned = await planPartsResume({
    repoDir: input.repoDir,
    osaRunId: input.osaRunId,
    phase: input.phase,
    parts: [{ name, phaseRunId: input.phaseRunId, branch: recorded.branch, worktreeDir: recorded.path, boundary: input.baseSha, plan: planTurnSequence(partConfigFor(input, recorded.path, secondPass)) }],
  });
  if ("refused" in planned) return { refused: planned.refused, path: recorded.path, branch: recorded.branch };
  const only = planned.parts[0];
  if (only === undefined) return refuse(`Part ${name} has no resume plan`);
  return { path: recorded.path, branch: recorded.branch, turnResume: only.plan };
}

/**
 * Takes the part's lock for one builder run, the run lock's own way: a lock whose holder is gone is reclaimed, a lock held by a live process refuses.
 * Returns the refusal, or null when the lock is now held by this run.
 */
async function claimPartLock(osaRunId: string, name: string, lockPath: string): Promise<string | null> {
  await mkdir(dirname(lockPath), { recursive: true });
  try {
    await reclaimIfStaleOrThrow(lockPath);
    await acquireLockAt(lockPath, osaRunId);
    return null;
  } catch (err) {
    if (err instanceof LockHeldError) return `Part ${name} is not resumed: its lock is held by a live process. ${err.message} Nothing was changed.`;
    throw err;
  }
}

export async function runPart(input: PartRunInput, deps: PartRunDeps = {}): Promise<PartRunResult> {
  if (input.baseConfig.phase !== input.phase) {
    throw new InternalError(`The part's phase is ${String(input.phase)} but its run config template is for phase ${String(input.baseConfig.phase)}.`, { phase: input.phase });
  }
  const name = partName(input.phase, input.letter);
  const earlier = (await readPartsIndex(input.repoDir, input.osaRunId))?.entries.find((e) => e.name === name);
  if (earlier !== undefined && earlier.phase_run_id !== input.phaseRunId) {
    throw new InternalError(`Part ${name} keeps the phase run id it was given (${earlier.phase_run_id}); no worktree was created for it.`, { name });
  }
  if (earlier !== undefined && earlier.state !== "stopped" && earlier.state !== "running" && earlier.state !== "pending") {
    const recorded = await registryEntryOf(input.repoDir, input.osaRunId, name);
    const known = { worktreePath: recorded?.path ?? null, branch: recorded?.branch ?? null, runResult: null };
    if (earlier.state === "built") return { ...known, state: "built", reason: null };
    return { ...known, state: "failed", reason: `Part ${name} is recorded ${earlier.state}; only a part that stopped or was interrupted is resumed, so it is not run again. Nothing was changed.` };
  }

  if (earlier !== undefined) {
    const problem = turnPlanProblem(earlier, input.baseConfig);
    if (problem !== null) {
      const recorded = await registryEntryOf(input.repoDir, input.osaRunId, name);
      return { state: "failed", worktreePath: recorded?.path ?? null, branch: recorded?.branch ?? null, runResult: null, reason: problem };
    }
  }

  const lockPath = partLockPath(input.repoDir, input.osaRunId, name);
  const held = { value: false };
  try {
    return await runPartLocked(input, deps, earlier, name, lockPath, held);
  } finally {
    if (held.value) await releaseLockAt(lockPath);
  }
}

/**
 * The part's run under its lock. A resumed part takes the lock before its position is read, so a live holder refuses before anything is looked at; a
 * fresh part takes it once its worktree exists (the worktree creation is queued in order, and the lock must not reorder it).
 */
async function runPartLocked(input: PartRunInput, deps: PartRunDeps, earlier: PartsIndexEntry | undefined, name: string, lockPath: string, held: { value: boolean }): Promise<PartRunResult> {
  const gate = deps.serializeWorktrees ?? runDirectly;
  const setupStartedAt = Date.now();
  let worktreeMs: number | null = null;
  // A recorded part follows the mode it was recorded with, never the current config.
  const secondPass = earlier?.turn_plan?.second_pass ?? input.secondPass ?? "when-blocked";
  const takeLock = async (): Promise<string | null> => {
    const refused = await claimPartLock(input.osaRunId, name, lockPath);
    if (refused === null) held.value = true;
    return refused;
  };
  let worktree: { readonly path: string; readonly branch: string };
  let turnResume: TurnResumeStart | undefined;
  if (earlier === undefined) {
    const createInput = { repoDir: input.repoDir, root: input.worktreeRoot, runId: input.osaRunId, part: name, baseSha: input.baseSha };
    const created =
      input.concurrentWorktrees === true && deps.serializeWorktrees !== undefined
        ? await createPartWorktree(createInput, { ...(deps.worktreeHooks ?? {}), serialize: deps.serializeWorktrees })
        : await gate(() => createPartWorktree(createInput, deps.worktreeHooks ?? {}));
    worktreeMs = Date.now() - setupStartedAt;
    if (!created.created) {
      return { state: created.cancelled === true ? "stopped" : "failed", worktreePath: null, branch: null, runResult: null, reason: created.reason };
    }
    const refusedLock = await takeLock();
    const path = await projectIn(created.path, input.repoDir);
    if (refusedLock !== null) return { state: "failed", worktreePath: path, branch: created.branch, runResult: null, reason: refusedLock };
    worktree = { path, branch: created.branch };
  } else {
    const recorded = await registryEntryOf(input.repoDir, input.osaRunId, name);
    const refusedLock = await takeLock();
    if (refusedLock !== null) return { state: "failed", worktreePath: recorded?.path ?? null, branch: recorded?.branch ?? null, runResult: null, reason: refusedLock };
    const resumed = await resumeStoppedPart(input, name, secondPass);
    if ("refused" in resumed) return { state: "failed", worktreePath: resumed.path, branch: resumed.branch, runResult: null, reason: resumed.refused };
    worktree = resumed;
    turnResume = resumed.turnResume;
  }

  const entry = { phase: input.phase, part: input.letter, name, phase_run_id: input.phaseRunId };
  if (earlier === undefined) await upsertPart(input.repoDir, input.osaRunId, { ...entry, state: "pending", updated_at: new Date().toISOString(), turn_plan: { second_pass: secondPass, providers: partTurnPlan(input.baseConfig, input.letter, secondPass).map((slot) => slot.provider) } });
  // The list of its turns comes first: a kill between the two then leaves a part that has not started, never a started one that nothing is known about.
  if (earlier === undefined || earlier.state === "pending") await ensureTurnLedger(worktree.path, input.osaRunId);
  await upsertPart(input.repoDir, input.osaRunId, { ...entry, state: "running", updated_at: new Date().toISOString() });

  // A part interrupted before any of its turns finished may have stopped in the install step, so the install runs again for it.
  const interrupted = earlier !== undefined && (earlier.state === "running" || earlier.state === "pending") && (turnResume?.completed.length ?? 0) === 0;
  let installHow: InstallHow | "none" = "none";
  let installReason: string | null = null;
  let installMs: number | null = null;
  let copyMs: number | null = null;
  if ((earlier === undefined || interrupted) && input.installCommand !== undefined) {
    const command = input.installCommand;
    const installStartedAt = Date.now();
    const realInstall = (): Promise<InstallStepResult> =>
      runInstallStep(
        { worktreeDir: worktree.path, partName: name, installCommand: command, timeoutMs: input.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS },
        deps.events !== undefined ? { events: deps.events } : {},
      );
    // A part that is resumed runs the command itself: the warm copy belongs to the process that made it.
    const shared = earlier === undefined && input.installShare !== undefined ? await input.installShare.run({ partName: name, worktreeDir: worktree.path, install: realInstall }) : null;
    const install = shared === null ? await realInstall() : shared.result;
    installHow = shared === null ? "ran" : shared.how;
    installReason = shared?.reason ?? null;
    copyMs = shared?.copyMs ?? null;
    installMs = Date.now() - installStartedAt;
    if (!install.ok) {
      await upsertPart(input.repoDir, input.osaRunId, { ...entry, state: "failed", updated_at: new Date().toISOString() });
      return { state: "failed", worktreePath: worktree.path, branch: worktree.branch, runResult: null, reason: install.reason };
    }
  }
  // What this part's start cost, for a benchmark: the worktree, the install (ran, copied from the first part's, or the command run after a copy was
  // refused) and the time until its builder is about to start.
  await deps.events?.emit("part_setup", {
    part: name,
    resumed: earlier !== undefined,
    worktree_ms: worktreeMs,
    install: installHow,
    install_ms: installMs,
    install_copy_ms: copyMs,
    install_reason: installReason,
    concurrent_worktrees: input.concurrentWorktrees === true,
    setup_ms: Date.now() - setupStartedAt,
  });

  const partConfig = partConfigFor(input, worktree.path, secondPass);
  const runDispatchFn = deps.runDispatchFn ?? runDispatch;
  const focus = input.specFocus === true && input.files !== undefined ? await specFocusOf(worktree.path, input.baseConfig.spec_path, input.letter) : null;
  if (focus !== null) {
    await deps.events?.emit("part_spec_focus", {
      part: name,
      spec_bytes: focus.totalBytes,
      shown_bytes: focus.totalBytes - focus.skippedBytes,
      skipped_bytes: focus.skippedBytes,
      skipped_parts: focus.otherParts,
      skipped_ranges: focus.skipped.length,
    });
  }
  const partLabel = input.files !== undefined ? { name, worktree: worktree.path, letter: input.letter, files: input.files, ...(input.afterJoining !== undefined ? { afterJoining: input.afterJoining } : {}), ...(focus !== null ? { specFocus: focus } : {}) } : undefined;
  const withLabel = partLabel === undefined ? deps.dispatchDeps : { ...(deps.dispatchDeps ?? {}), partLabel };
  const dispatchDeps = turnResume === undefined ? withLabel : { ...(withLabel ?? {}), turnResume };
  let runResult: RunResult;
  try {
    runResult = await runDispatchFn(partConfig, dispatchDeps);
  } catch (err) {
    if (!(err instanceof RunCancelledError)) {
      await upsertPart(input.repoDir, input.osaRunId, { ...entry, state: "failed", updated_at: new Date().toISOString() });
      throw err;
    }
    runResult = cancelledResult(err.message);
  }
  const state = stateFor(runResult);
  await upsertPart(input.repoDir, input.osaRunId, { ...entry, state, updated_at: new Date().toISOString() });
  return { state, worktreePath: worktree.path, branch: worktree.branch, runResult, reason: null };
}
