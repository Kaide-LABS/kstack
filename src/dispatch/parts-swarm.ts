// Runs the parts of one phase at the same time (SW5 build plan, step 8): ONE scheduler (the per-provider limits and the queue apply across
// parts), ONE token cap (checked before every turn of every part by the run loop, against the total) and ONE cancel signal. Each part is one
// `runPart` (step 4) in its own worktree, with the per-slot limit fallback of its own run and a takeover note that names the part.
//
// This file shares those three things and collects what each part ended as. It never combines or merges parts (steps 5 to 7), never starts a
// second attempt of a whole part, and is not wired into the pipeline (step 10).
//
// The cap: the run loop checks it before a turn starts, and again once that turn has its provider slot, because a turn that waited for the slot
// may find the cap reached by then. A turn that was running when the cap was reached finishes, and is an overshoot when it ends (the turn that
// crossed the cap included). A turn refused after its slot is released as not run, so it is never counted as started.

import { ExitCode, InternalError, RunCancelledError } from "../domain/errors.ts";
import type { ProviderId, RunConfig, SecondPass } from "../domain/run.ts";
import { runCancelScope } from "../util/exec.ts";
import { MAX_PARTS, type PartLetter, partName, readPartsIndex, upsertPart } from "./parts-index.ts";
import { partTurnPlan, registryEntryOf, runPart, type PartRunInput, type PartRunResult, type PartState } from "./parts-run.ts";
import { runDispatch, type RunDispatchDeps, type RunResult } from "./run-loop.ts";
import { createInstallShare, type InstallShare } from "./install-share.ts";
import { noProgressCause, noProgressEventData, noProgressNote } from "./no-progress.ts";
import { createScheduler, type Lease, type ProviderHealth, type Scheduler } from "./scheduler.ts";
import type { EventSink } from "../osa/events.ts";
import { earlyReviewConflict, earlyReviewerProvider, runEarlyReview, type EarlyReviewOutcome } from "./part-early-review.ts";
import { pythonEnvironment, type PythonEnvironment } from "../util/python-env.ts";
import { choosePartReviewer, runPartReviewer, type PartReviewOutcome } from "./part-reviewer.ts";

const MIN_PARTS = 2;
const CANCEL_MESSAGE = "The run was cancelled: the turn was stopped and nothing further was started for this part.";
const NOT_STARTED_MESSAGE = "The run was cancelled before this part started; nothing was created for it.";

export interface PartsRunPart {
  readonly letter: PartLetter;
  /** This part's own phase run id, kept for the part's life (see `runPart`). */
  readonly phaseRunId: string;
  /** The files (or folders) the spec declares for this part: passed to the part's builder turns (see `PartRunInput.files`). Absent = not passed. */
  readonly files?: readonly string[];
  /** The part's `After joining:` test files (see `PartRunInput.afterJoining`). Absent = none. */
  readonly afterJoining?: readonly string[];
}

export interface PartsRunInput {
  readonly repoDir: string;
  readonly osaRunId: string;
  readonly phase: number;
  /** The commit every part's worktree starts from. */
  readonly baseSha: string;
  /** The phase's RunConfig template, as for `runPart`. */
  readonly baseConfig: RunConfig;
  readonly worktreeRoot: string;
  /** Two to four parts. Reported in this order. */
  readonly parts: readonly PartsRunPart[];
  /** `build.parallel.installCommand`, run once per part worktree before its builder (see `runPart`). Absent = no install step. */
  readonly installCommand?: readonly string[];
  /** Total time allowed for the install command. Absent = the default. */
  readonly installTimeoutMs?: number;
  /** `build.parallel.secondPass`, passed to every part (see `PartRunInput.secondPass`). Absent = "when-blocked". */
  readonly secondPass?: SecondPass;
  /**
   * `build.parallel.overlapReview`: a part that finishes while another part is still building is reviewed at once (see `runEarlyReview`). Absent or false
   * = no early review, as before. The outcomes are in `PartsRunResult.earlyReviews`.
   */
  readonly overlapReview?: boolean;
  /**
   * `build.parallel.partReviewers`: each part is reviewed by its own reviewer as soon as its builder finishes (see `runPartReviewer`). Absent or false = no
   * part reviewer. Wins over `overlapReview` when both are set. The outcomes are in `PartsRunResult.partReviews`.
   */
  readonly partReviewers?: boolean;
  /**
   * `build.parallel.concurrentWorktrees`: the parts' worktrees are made at the same time, with only the registry reads and writes one at a time (see
   * `PartRunInput.concurrentWorktrees`). Absent or false = one whole creation at a time, as before.
   */
  readonly concurrentWorktrees?: boolean;
  /**
   * `build.parallel.sharedInstall`: with an `installCommand` of a Node package manager, the first part runs it and the others copy its `node_modules`
   * (see `install-share.ts`). Absent or false = every part runs the command, as before.
   */
  readonly sharedInstall?: boolean;
  /** `build.parallel.partSpecFocus`: see `PartRunInput.specFocus`. Absent or false = every builder is told to read the whole spec, as before. */
  readonly partSpecFocus?: boolean;
}

export interface PartsRunDeps {
  /** Concurrent turns allowed per provider, for all parts together. A provider not listed gets 1. */
  readonly limits: Partial<Record<ProviderId, number>>;
  /** `providers.maxRunTokens`: one cap over the total of every part's turns. Absent = no cap. */
  readonly maxRunTokens?: number;
  /** The run's one cancel signal. Absent = the run cannot be cancelled. */
  readonly signal?: AbortSignal;
  /** `providers.fallback`, applied inside each part's run. Absent or "off" = no fallback, as today. */
  readonly fallback?: "off" | "auto";
  /** Passed to every part's runDispatch. The suite gate, the scheduler, the cap, the fallback and the part label are set here, not by the caller. */
  readonly dispatchDeps?: Omit<RunDispatchDeps, "suiteGate" | "scheduler" | "maxRunTokens" | "fallback" | "partLabel">;
  /** Tests only: passed to every part's worktree creation (see `runPart`). */
  readonly worktreeHooks?: { readonly afterIntent?: () => Promise<void> };
  /** Tests only: wraps the run's scheduler before the parts share it (to record the order of slot requests and grants). Absent = the scheduler as it is. */
  readonly wrapScheduler?: (inner: Scheduler) => Scheduler;
  /** Receives each part's install_step event (see `runPart`). Absent = no event. */
  readonly events?: EventSink;
}

export interface PartOutcome {
  readonly letter: PartLetter;
  readonly name: string;
  readonly state: PartState;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly runResult: RunResult | null;
  readonly reason: string | null;
  /** Set when the part failed once for a cause worth another go and was run again in its kept worktree (once, never more). */
  readonly retry?: { readonly cause: string; readonly firstFailure: string; readonly recovered: boolean };
  /** Epoch ms when this process started the part (before its worktree was made) and when its builder run ended. Absent when the part was not run here. */
  readonly startedAt?: number;
  readonly endedAt?: number;
  /** Epoch ms of the part's first builder dispatch; null when none was made in this process (a part built earlier, or one that never got that far). */
  readonly builderStartedAt?: number | null;
}

export interface PartsTokenReport {
  /** The cap the run was given, or null. */
  readonly cap: number | null;
  /** Tokens recorded for every part's finished turns. */
  readonly used: number;
  readonly capReached: boolean;
  /** Turns that ended after the cap was reached, the turn that crossed it included. */
  readonly overshootTurns: number;
  /** Tokens recorded beyond the cap (0 when there is none). */
  readonly overshootTokens: number;
  /** Turns that took a provider slot after the cap was reached and ran. The check after the slot makes this 0; a non-zero value is reported. */
  readonly startedAfterCap: number;
}

export interface PartsRunResult {
  /** One per part, in the order given. A part that failed does not undo another part. */
  readonly parts: readonly PartOutcome[];
  /** True when some part is not built. */
  readonly halted: boolean;
  /** True when the halt can be resumed: no part failed, so every unfinished part is stopped and can run again. */
  readonly resumable: boolean;
  /** Plain reasons for the halt, or null when every part is built. */
  readonly reason: string | null;
  readonly tokens: PartsTokenReport;
  /** `build.parallel.overlapReview` only: what each early review ended as (a skipped one carries its reason). Absent when the setting is off. */
  readonly earlyReviews?: readonly EarlyReviewOutcome[];
  /**
   * `build.parallel.overlapReview` only: an ESTIMATE, in ms, of review time that ran while another part was still building (the part of each early review
   * that lies before the last other part's end). It is what was moved off the end of the build if the combined review then takes as long as it would have
   * anyway; it is not a measured saving.
   */
  readonly earlyOverlapMs?: number;
  /** `build.parallel.partReviewers` only: what each part's reviewer ended as, in the order of the parts (a skipped one carries its reason). Absent when the setting is off. */
  readonly partReviews?: readonly PartReviewOutcome[];
}

function checkInput(input: PartsRunInput): void {
  if (input.parts.length < MIN_PARTS || input.parts.length > MAX_PARTS) {
    throw new InternalError(`A parts run takes ${String(MIN_PARTS)} to ${String(MAX_PARTS)} parts; got ${String(input.parts.length)}. Nothing was run.`, { phase: input.phase });
  }
  if (new Set(input.parts.map((p) => p.letter)).size !== input.parts.length) {
    throw new InternalError("Each part of a parts run needs its own letter. Nothing was run.", { phase: input.phase });
  }
  if (new Set(input.parts.map((p) => p.phaseRunId)).size !== input.parts.length) {
    throw new InternalError("Each part of a parts run needs its own phase run id. Nothing was run.", { phase: input.phase });
  }
  if (input.baseConfig.phase !== input.phase) {
    throw new InternalError(`The parts run is for phase ${String(input.phase)} but its run config template is for phase ${String(input.baseConfig.phase)}. Nothing was run.`, { phase: input.phase });
  }
}

/** Runs each call one after another, in the order given. Used for worktree creation, which reads and writes one registry without a lock. */
function inOrder(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn);
    tail = run.catch(() => undefined);
    return run;
  };
}

interface Counts {
  used: number;
  overshootTurns: number;
  startedAfterCap: number;
}

/**
 * The run's one scheduler: the same pool, limits and cap as `inner`, with what the parts need added. A queued turn released by the cancel signal
 * fails with `RunCancelledError` (the error a cancelled run gives), not the scheduler's own abort error. Every turn's usage is recorded here, and a
 * recording made once the cap is reached is an overshoot; a lease released with `notRun` (refused after its grant) is not a started turn.
 */
function metered(inner: Scheduler, signal: AbortSignal): { readonly scheduler: Scheduler; readonly counts: Counts } {
  const counts: Counts = { used: 0, overshootTurns: 0, startedAfterCap: 0 };
  const scheduler: Scheduler = {
    async acquire(provider: ProviderId, opts?: { signal?: AbortSignal }): Promise<Lease> {
      let lease: Lease;
      try {
        lease = await inner.acquire(provider, opts);
      } catch (err) {
        if (signal.aborted) throw new RunCancelledError(CANCEL_MESSAGE);
        throw err;
      }
      const late = inner.capReached();
      let released = false;
      return {
        release: (notRun?: boolean) => {
          if (released) return;
          released = true;
          if (late && notRun !== true) counts.startedAfterCap += 1;
          lease.release(notRun);
        },
      };
    },
    runTests<T>(fn: () => Promise<T>, waitMs: number, opts?: { signal?: AbortSignal }): Promise<T> {
      return inner.runTests(fn, waitMs, opts);
    },
    recordUsage(tokens: number): void {
      inner.recordUsage(tokens);
      counts.used += tokens;
      if (inner.capReached()) counts.overshootTurns += 1;
    },
    capReached(): boolean {
      return inner.capReached();
    },
    pickBackup(failed: ProviderId, kind: string | null, health: ProviderHealth): ProviderId | null {
      return inner.pickBackup(failed, kind, health);
    },
  };
  return { scheduler, counts };
}

/** The worktree the registry records for a part of this run, when one was created and kept. */
async function worktreeOf(input: PartsRunInput, name: string): Promise<{ readonly path: string; readonly branch: string } | null> {
  try {
    const entry = await registryEntryOf(input.repoDir, input.osaRunId, name);
    return entry !== undefined && (entry.state === "created" || entry.state === "kept") ? { path: entry.path, branch: entry.branch } : null;
  } catch {
    return null;
  }
}

/**
 * The plain cause of a failed part that is worth one more go, or null when it is not: only a failure of the executor's own turn (a hand-over record
 * that was missing or invalid, a provider error or a timeout/stall) qualifies. A part whose tests or acceptance did not pass, whose work failed
 * the continuity or boundary checks, or that never got a worktree goes through the normal review and fix flow instead, never a blind retry.
 */
export function retryableCause(outcome: { readonly state: PartState; readonly worktreePath: string | null; readonly runResult: RunResult | null }): string | null {
  if (outcome.state !== "failed" || outcome.worktreePath === null || outcome.runResult === null) return null;
  // A turn stopped because its children were the only sign of life for a whole window (providers.turnBusyChildMs): the same retry, with its own cause.
  if (outcome.runResult.exitCode === ExitCode.TURN_TIMEOUT && outcome.runResult.noProgress !== undefined) return noProgressCause(outcome.runResult.noProgress);
  switch (outcome.runResult.exitCode) {
    case ExitCode.RELAY_SCHEMA_INVALID:
      return "its hand-over record was missing or invalid";
    case ExitCode.TURN_TIMEOUT:
      return "its provider timed out or stalled";
    case ExitCode.INTERNAL:
      return "its provider failed";
    default:
      return null;
  }
}

/** A part's copy holds only what git holds, so it has no .venv: its builder is told where the project's libraries are, or its tests would fail for none of its doing. */
function copyPythonNote(python: PythonEnvironment): string {
  return (
    `This folder is a copy of the project without its Python environment. The project's libraries are installed in "${python.folder}". To run tests, use the ` +
    `programs in "${python.bin}" (its python, not the computer's), with this copy as the working folder. Do not make another environment here, and do not ` +
    "install this copy into that one (`pip install -e`): the other builders and the project itself use it."
  );
}

/** A reason as a sentence inside another: without its final full stop. */
function clause(text: string): string {
  return text.replace(/\.$/, "");
}

/**
 * Runs the parts at the same time and returns what each ended as. Nothing is removed, merged or retried: built worktrees, branches and ledgers
 * stay where they are. A part whose run ends with a failure is failed; a part stopped by the cap or the cancel signal is stopped and can run again.
 */
export async function runParts(input: PartsRunInput, deps: PartsRunDeps): Promise<PartsRunResult> {
  checkInput(input);
  const signal = deps.signal ?? new AbortController().signal;
  const limitGate = deps.dispatchDeps?.limitGate;
  const created = createScheduler({ limits: deps.limits, ...(deps.maxRunTokens !== undefined ? { tokenCap: deps.maxRunTokens } : {}), ...(limitGate !== undefined ? { limitGate } : {}), signal });
  const inner = deps.wrapScheduler !== undefined ? deps.wrapScheduler(created) : created;
  const { scheduler, counts } = metered(inner, signal);
  const serialize = inOrder();
  const installShare: InstallShare | null =
    input.sharedInstall === true && input.installCommand !== undefined ? createInstallShare({ installCommand: input.installCommand, root: input.worktreeRoot, baseSha: input.baseSha }) : null;
  // The epoch ms of each part's first builder dispatch in this process: the end of its setup (worktree, install). The wait for a slot
  // comes after this; the moment a slot was granted is `slot_granted_at` in the part's turn ledger.
  const firstDispatch = new Map<string, number>();
  // The note a part's retry turn gets after a no-progress stop (see `no-progress.ts`); removed once that retry has run.
  const retryNote = new Map<string, string>();
  // Which parts hold a slot of a provider now, and which parts had a turn that shared its provider with another part's turn.
  const holding = new Map<ProviderId, Set<string>>();
  const shared = new Set<string>();
  const schedulerFor = (name: string): Scheduler => ({
    ...scheduler,
    acquire: async (provider, opts) => {
      const lease = await scheduler.acquire(provider, opts);
      const others = holding.get(provider) ?? new Set<string>();
      holding.set(provider, others);
      for (const other of others) if (other !== name) [other, name].forEach((n) => shared.add(n));
      others.add(name);
      return {
        release: (notRun?: boolean) => {
          others.delete(name);
          lease.release(notRun);
        },
      };
    },
  });

  const dispatchPart = async (config: RunConfig, name: string, extra: RunDispatchDeps | undefined): Promise<RunResult> => {
    if (!firstDispatch.has(name)) firstDispatch.set(name, Date.now());
    const python = (await pythonEnvironment(config.repo_dir)) === null ? await pythonEnvironment(input.repoDir) : null;
    const partDeps: RunDispatchDeps = {
      ...(python !== null ? { projectNote: copyPythonNote(python) } : {}),
      ...(deps.dispatchDeps ?? {}),
      ...(extra ?? {}),
      ...(retryNote.has(name) ? { turnNote: retryNote.get(name) as string } : {}),
      scheduler: schedulerFor(name),
      ...(deps.maxRunTokens !== undefined ? { maxRunTokens: deps.maxRunTokens } : {}),
      ...(deps.fallback !== undefined ? { fallback: deps.fallback } : {}),
      partLabel: { ...(extra?.partLabel ?? {}), name, worktree: config.repo_dir },
    };
    try {
      const result = await runDispatch(config, partDeps);
      if (!signal.aborted || result.ok) return result;
      return { ...result, problems: [...result.problems, CANCEL_MESSAGE], stopReason: CANCEL_MESSAGE };
    } catch (err) {
      if (!signal.aborted) throw err;
      return { ok: false, exitCode: ExitCode.RUN_CANCELLED, turns: [], halt: null, problems: [CANCEL_MESSAGE], warnings: [], stopReason: CANCEL_MESSAGE };
    }
  };

  const partInput = (part: PartsRunPart): PartRunInput => ({
    repoDir: input.repoDir,
    osaRunId: input.osaRunId,
    phaseRunId: part.phaseRunId,
    phase: input.phase,
    letter: part.letter,
    baseSha: input.baseSha,
    baseConfig: input.baseConfig,
    worktreeRoot: input.worktreeRoot,
    ...(input.installCommand !== undefined ? { installCommand: input.installCommand } : {}),
    ...(input.installTimeoutMs !== undefined ? { installTimeoutMs: input.installTimeoutMs } : {}),
    ...(part.files !== undefined ? { files: part.files } : {}),
    ...(part.afterJoining !== undefined ? { afterJoining: part.afterJoining } : {}),
    ...(input.secondPass !== undefined ? { secondPass: input.secondPass } : {}),
    ...(input.concurrentWorktrees === true ? { concurrentWorktrees: true } : {}),
    ...(installShare !== null ? { installShare } : {}),
    ...(input.partSpecFocus === true ? { specFocus: true } : {}),
  });

  const runOnce = async (part: PartsRunPart, name: string): Promise<PartOutcome> => {
    if (signal.aborted) return { letter: part.letter, name, state: "stopped", worktreePath: null, branch: null, runResult: null, reason: NOT_STARTED_MESSAGE };
    try {
      const out: PartRunResult = await runCancelScope(signal, () =>
        runPart(partInput(part), {
          runDispatchFn: (config, extra) => dispatchPart(config, name, extra),
          serializeWorktrees: serialize,
          ...(deps.worktreeHooks !== undefined ? { worktreeHooks: deps.worktreeHooks } : {}),
          ...(deps.events !== undefined ? { events: deps.events } : {}),
        }),
      );
      const reason = out.reason ?? (out.state === "built" ? null : (out.runResult?.problems.join("; ") ?? null));
      return { letter: part.letter, name, state: out.state, worktreePath: out.worktreePath, branch: out.branch, runResult: out.runResult, reason };
    } catch (err) {
      const made = await worktreeOf(input, name);
      if (signal.aborted) return { letter: part.letter, name, state: "stopped", worktreePath: made?.path ?? null, branch: made?.branch ?? null, runResult: null, reason: CANCEL_MESSAGE };
      return { letter: part.letter, name, state: "failed", worktreePath: made?.path ?? null, branch: made?.branch ?? null, runResult: null, reason: err instanceof Error ? err.message : String(err) };
    }
  };

  /** Records a failed part as stopped, so that it goes on from its own ledger. False when it could not be recorded. */
  const reopen = async (name: string): Promise<boolean> => {
    try {
      const recorded = (await readPartsIndex(input.repoDir, input.osaRunId))?.entries.find((e) => e.name === name);
      if (recorded === undefined) return false;
      await upsertPart(input.repoDir, input.osaRunId, { ...recorded, state: "stopped", updated_at: new Date().toISOString() });
      return true;
    } catch {
      return false;
    }
  };

  /**
   * {@link runOnce}, for a provider that does not let two sessions run at once. A turn that was refused while another part's turn ran on the same provider goes
   * back in line: from then on the provider gets one turn at a time, so the part starts again when the other builder has ended, and the person is told. This is
   * no retry of failed work. A part the provider still refuses has met a limit of its own: it is stopped, not failed, so the build can be carried on later.
   */
  const runInTurn = async (part: PartsRunPart, name: string): Promise<PartOutcome> => {
    shared.delete(name);
    let outcome = await runOnce(part, name);
    const refused = (o: PartOutcome): boolean => o.state === "failed" && o.worktreePath !== null && o.runResult?.providerRefused !== undefined && !signal.aborted;
    if (!refused(outcome)) return outcome;
    const provider = outcome.runResult?.turns.at(-1)?.provider;
    if (shared.has(name) && provider !== undefined && !inner.capReached() && (await reopen(name))) {
      created.oneAtATime(provider);
      const limited = outcome.runResult?.providerRefused === "limit";
      const told = limited
        ? `${provider} was limiting requests (a usage limit, or it was busy), so ${name} waited until the other builder had ended and then tried again. Nothing was lost.`
        : `${provider} did not let two builders work at the same time, so ${name} waited until the other builder had ended and then went on. Nothing was lost.`;
      await deps.events?.emit("part_waits_for_provider", { phase: input.phase, part: name, provider, limited, reason: clause(outcome.reason ?? "no reason was recorded") });
      const again = await runOnce(part, name);
      outcome = again.runResult === null ? again : { ...again, runResult: { ...again.runResult, warnings: [told, ...again.runResult.warnings] } };
    }
    return refused(outcome) && (await reopen(name)) ? { ...outcome, state: "stopped" } : outcome;
  };

  /** One part, with at most ONE retry of a failed part in its kept worktree (it resumes from its own ledger, the machinery a stopped part uses). */
  const runOne = async (part: PartsRunPart): Promise<PartOutcome> => {
    const name = partName(input.phase, part.letter);
    const startedAt = Date.now();
    const timed = (outcome: PartOutcome): PartOutcome => ({ ...outcome, startedAt, endedAt: Date.now(), builderStartedAt: firstDispatch.get(name) ?? null });
    const first = await runInTurn(part, name);
    const cause = retryableCause(first);
    if (cause === null || signal.aborted || inner.capReached()) return timed(first);
    const firstFailure = clause(first.reason ?? "no reason was recorded");
    try {
      const recorded = (await readPartsIndex(input.repoDir, input.osaRunId))?.entries.find((e) => e.name === name);
      if (recorded === undefined) return timed(first);
      await upsertPart(input.repoDir, input.osaRunId, { ...recorded, state: "stopped", updated_at: new Date().toISOString() });
      const stopped = first.runResult?.noProgress;
      if (stopped !== undefined) retryNote.set(name, noProgressNote(stopped));
      await deps.events?.emit("part_retried", { part: name, cause, reason: firstFailure, ...(stopped !== undefined ? { no_progress: noProgressEventData(stopped) } : {}) });
    } catch {
      return timed(first);
    }
    const second = await runInTurn(part, name);
    retryNote.delete(name);
    const retry = { cause, firstFailure, recovered: second.state === "built" };
    if (second.state === "built") return timed({ ...second, retry });
    if (second.state === "stopped") return timed({ ...second, retry });
    return timed({ ...second, reason: `${clause(second.reason ?? "no reason was recorded")} (it had already failed once and was run again: ${firstFailure})`, retry });
  };

  // `build.parallel.overlapReview`: a part built while another is still running is reviewed at once, beside that other part's builder. Every started
  // review is waited for below, so none outlives the run.
  const building = new Set<PartLetter>(input.parts.map((p) => p.letter));
  const finishedAt = new Map<PartLetter, number>();
  const earlyRuns: Promise<EarlyReviewOutcome>[] = [];
  const startEarlyReview = async (outcome: PartOutcome, others: readonly PartLetter[]): Promise<EarlyReviewOutcome> => {
    const skip = async (reason: string): Promise<EarlyReviewOutcome> => {
      await deps.events?.emit("overlap_review_skipped", { phase: input.phase, part: outcome.name, reason });
      return { kind: "skipped", letter: outcome.letter, part: outcome.name, reason };
    };
    const own = input.parts.find((p) => p.letter === outcome.letter);
    if (own === undefined || outcome.worktreePath === null) return skip("the part has no worktree");
    if (signal.aborted) return skip("the run was cancelled");
    if (inner.capReached()) return skip(limitGate !== undefined && limitGate.hit !== null ? "the AI provider's usage limit was reached" : "the token cap was reached");
    const secondPass = input.secondPass ?? "when-blocked";
    const buildingNow = others.flatMap((letter) => partTurnPlan(input.baseConfig, letter, secondPass).filter((slot) => slot.onlyWhenBlocked !== true).map((slot) => slot.provider));
    const conflict = earlyReviewConflict(earlyReviewerProvider(input.baseConfig), buildingNow, deps.limits);
    if (conflict !== null) return skip(conflict);
    return runEarlyReview(
      {
        repoDir: input.repoDir,
        osaRunId: input.osaRunId,
        phase: input.phase,
        letter: outcome.letter,
        name: outcome.name,
        phaseRunId: own.phaseRunId,
        worktreePath: outcome.worktreePath,
        baseSha: input.baseSha,
        baseConfig: input.baseConfig,
        otherParts: others.map((l) => partName(input.phase, l)),
        ...(own.afterJoining !== undefined ? { afterJoining: own.afterJoining } : {}),
      },
      { dispatch: (config, extra) => dispatchPart(config, outcome.name, extra), ...(deps.events !== undefined ? { events: deps.events } : {}) },
    );
  };
  // `build.parallel.partReviewers`: a part that is built gets its own reviewer at once, whether or not the other part is still building. A provider is
  // chosen only if it can run beside what is running now (`choosePartReviewer`); otherwise the review is skipped with the reason and that part gets the
  // full combined review. Every started review is waited for below.
  const reviewing = new Map<PartLetter, ProviderId>();
  const partRuns = new Map<PartLetter, Promise<PartReviewOutcome>>();
  const startPartReviewer = (outcome: PartOutcome): Promise<PartReviewOutcome> => {
    const skip = async (reason: string): Promise<PartReviewOutcome> => {
      await deps.events?.emit("part_reviewer_skipped", { phase: input.phase, part: outcome.name, reason });
      return { kind: "skipped", letter: outcome.letter, part: outcome.name, reason };
    };
    const own = input.parts.find((p) => p.letter === outcome.letter);
    if (own === undefined || outcome.worktreePath === null) return skip("the part has no worktree");
    if (own.files === undefined || own.files.length === 0) return skip("the part's declared files are not known");
    if (signal.aborted) return skip("the run was cancelled");
    if (inner.capReached()) return skip(limitGate !== undefined && limitGate.hit !== null ? "the AI provider's usage limit was reached" : "the token cap was reached");
    const secondPass = input.secondPass ?? "when-blocked";
    const wrote = (outcome.runResult?.turns ?? []).filter((t) => t.archetype === "executor").map((t) => t.provider);
    const builders = wrote.length > 0 ? wrote : partTurnPlan(input.baseConfig, outcome.letter, secondPass).filter((slot) => slot.onlyWhenBlocked !== true).map((slot) => slot.provider);
    const buildingNow = [...building].flatMap((letter) => partTurnPlan(input.baseConfig, letter, secondPass).filter((slot) => slot.onlyWhenBlocked !== true).map((slot) => slot.provider));
    const choice = choosePartReviewer({ baseConfig: input.baseConfig, builders, busy: [...buildingNow, ...reviewing.values()], limits: deps.limits });
    if (!choice.ok) return skip(choice.reason);
    reviewing.set(outcome.letter, choice.provider);
    const worktreePath = outcome.worktreePath;
    return runPartReviewer(
      {
        repoDir: input.repoDir,
        osaRunId: input.osaRunId,
        phase: input.phase,
        letter: outcome.letter,
        name: outcome.name,
        phaseRunId: own.phaseRunId,
        worktreePath,
        baseSha: input.baseSha,
        baseConfig: input.baseConfig,
        files: own.files,
        ...(own.afterJoining !== undefined ? { afterJoining: own.afterJoining } : {}),
        reviewer: choice.provider,
      },
      { dispatch: (config, extra) => dispatchPart(config, outcome.name, extra), ...(deps.events !== undefined ? { events: deps.events } : {}) },
    ).finally(() => reviewing.delete(outcome.letter));
  };
  const runWithOverlap = async (part: PartsRunPart): Promise<PartOutcome> => {
    const outcome = await runOne(part);
    building.delete(part.letter);
    finishedAt.set(part.letter, Date.now());
    if (input.partReviewers === true) {
      if (outcome.state === "built") partRuns.set(part.letter, startPartReviewer(outcome));
    } else if (input.overlapReview === true && outcome.state === "built") {
      const others = [...building];
      earlyRuns.push(
        others.length > 0
          ? startEarlyReview(outcome, others)
          : Promise.resolve(deps.events?.emit("overlap_review_skipped", { phase: input.phase, part: outcome.name, reason: "no other part was still building" })).then(
              (): EarlyReviewOutcome => ({ kind: "skipped", letter: outcome.letter, part: outcome.name, reason: "no other part was still building" }),
            ),
      );
    }
    return outcome;
  };
  let parts: PartOutcome[];
  try {
    parts = await Promise.all(input.parts.map((part) => runWithOverlap(part)));
  } finally {
    // The side folder of the shared install is scratch: removed whether the parts built, stopped or threw.
    await installShare?.dispose();
  }
  const partReviews = input.partReviewers === true ? await Promise.all(input.parts.flatMap((part) => (partRuns.has(part.letter) ? [partRuns.get(part.letter) as Promise<PartReviewOutcome>] : []))) : undefined;
  const earlyReviews = input.overlapReview === true && input.partReviewers !== true ? await Promise.all(earlyRuns) : undefined;
  const earlyOverlapMs = earlyReviews?.reduce((sum, e) => {
    if (e.kind !== "done") return sum;
    const lastOther = Math.max(0, ...[...finishedAt].filter(([letter]) => letter !== e.letter).map(([, at]) => at));
    return sum + Math.max(0, Math.min(e.endedAt, lastOther) - e.startedAt);
  }, 0);
  const cap = deps.maxRunTokens ?? null;
  const capReached = cap !== null && counts.used >= cap;
  const tokens: PartsTokenReport = {
    cap,
    used: counts.used,
    capReached,
    overshootTurns: counts.overshootTurns,
    overshootTokens: cap === null ? 0 : Math.max(0, counts.used - cap),
    startedAfterCap: counts.startedAfterCap,
  };

  const halted = parts.some((p) => p.state !== "built");
  const failed = parts.filter((p) => p.state === "failed");
  const stopped = parts.filter((p) => p.state === "stopped");
  const capStopped = cap === null ? [] : stopped.filter((p) => (p.runResult?.stopReason ?? "").includes(`token cap of ${String(cap)} was reached`));
  const reasons: string[] = [];
  if (capStopped.length > 0) reasons.push(`The token cap of ${String(cap)} was reached, so the run is halted and can be resumed.`);
  if (stopped.length > 0 && signal.aborted) {
    reasons.push(`The run was cancelled and ${String(stopped.length)} part(s) stopped. Everything built so far is kept, so the run can be resumed.`);
  }
  for (const part of stopped) {
    if (capStopped.includes(part)) continue;
    const own = part.runResult?.stopReason ?? part.reason ?? "the run halted";
    if (own === CANCEL_MESSAGE || own === NOT_STARTED_MESSAGE) continue;
    reasons.push(`Part ${part.name} stopped: ${clause(own)}.`);
  }
  if (tokens.overshootTokens > 0) {
    reasons.push(`${String(tokens.overshootTurns)} turn(s) that were already running finished past the cap, by ${String(tokens.overshootTokens)} tokens.`);
  }
  if (tokens.startedAfterCap > 0) {
    reasons.push(`${String(tokens.startedAfterCap)} turn(s) started after the cap was reached (startedAfterCap: ${String(tokens.startedAfterCap)}), which the check before a provider slot should prevent.`);
  }
  for (const part of failed) {
    const where = part.worktreePath !== null ? `Its worktree ${part.worktreePath}${part.branch !== null ? ` (branch ${part.branch})` : ""} is kept` : "No worktree was created for it";
    reasons.push(`Part ${part.name} failed: ${clause(part.reason ?? "no reason was recorded")}. ${where}; the other parts were not undone and nothing was merged.`);
  }

  return {
    parts,
    halted,
    resumable: halted && failed.length === 0,
    reason: reasons.length > 0 ? reasons.join(" ") : null,
    tokens,
    ...(earlyReviews !== undefined ? { earlyReviews } : {}),
    ...(earlyOverlapMs !== undefined ? { earlyOverlapMs } : {}),
    ...(partReviews !== undefined ? { partReviews } : {}),
  };
}
