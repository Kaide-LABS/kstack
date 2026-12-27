// The run token cap for model calls that are not build turns (backlog "Limit of SW2"). `providers.maxRunTokens` is one cap over a whole run, but the
// scheduler only heard about build turns and the pre-mortem. Every other call goes through the one shared TextCall (spec, research, agents, intake,
// swarm, step-14 notes, application check), so this wraps THAT: a call that ends records its tokens on the scheduler, and once the cap is reached no
// NEW call starts. A call already running is not stopped (the rule of the config comment on `providers.maxRunTokens`).
//
// A refused call comes back as a modelled failure (`TextCall` never throws), so a stage that tolerates a failed call would carry on as if the call had
// merely failed. That is why the guard also remembers that it refused something: the pipeline asks `stopMessage()` at each stage boundary and stops
// there instead of marking the stage complete.

import { ExitCode, IntakeError, InternalError, RunHaltedError, StageError } from "../domain/errors.ts";
import { usageLimitMessage, type UsageLimit } from "../dispatch/usage-limit.ts";
import type { Scheduler } from "../dispatch/scheduler.ts";
import type { TextCall, TextCallResult } from "../ports/text-provider.ts";
import { accountedTextCall } from "./tokens.ts";
import type { TokenAccountant } from "./tokens.ts";

export interface TextCapGuard {
  /** The text call to hand to every stage. */
  readonly textCall: TextCall;
  /** Non-null once a call was refused because the cap was reached: the plain sentence to stop the run with. */
  stopMessage(): string | null;
}

/**
 * The plain sentence about a call the cap refused. It says nothing about the run stopping or being carried on: after the build the run goes on (a stage
 * summary that was not written), and before it the stop adds how to carry on (see {@link carryOnAfterCap}).
 */
export function textCapMessage(cap: number, what: string): string {
  return `The token cap of ${String(cap)} (providers.maxRunTokens) was reached, so ${what} was not made.`;
}

/** What a run the cap stopped after its plan was locked and before its build says: the two ways that carry the same run on. */
export function carryOnAfterCap(runId: string): string {
  return `The run stopped before the build. To carry this run on, raise or remove providers.maxRunTokens in every config that sets it (yours, ~/.osa/config.json, and the project's: the lower one counts), then run \`harnessify resume ${runId}\` in a terminal, or call osa_spec again with run_id ${runId} and the same plan_sha256. The plan and the research items already finished are kept, and the tokens already used still count.`;
}

/** What a run stopped by the account's usage limit says at the end of its sentence: the one command that carries it on, wherever it was. */
export function carryOnAfterLimit(runId: string): string {
  return `When the limit has lifted, \`harnessify resume ${runId}\` in a terminal carries this run on from where it stopped.`;
}

/**
 * Whether a run ended because the cap (or the account's usage limit) stopped it before its build: the report of a stopped research or spec stage, or the thrown error of one (see
 * capStopFor and the refusal at the start of a session). The result files record it, so the run can be told apart from one that failed for another reason.
 */
export function stoppedByCapBeforeBuild(report: { readonly stage?: string | undefined; readonly exit_code?: number | undefined } | null | undefined, err?: unknown): boolean {
  if (err instanceof RunHaltedError) return err.details["tokenCapStop"] === true;
  return report?.stage === "spec" && report.exit_code === ExitCode.RUN_HALTED;
}

/**
 * Whether a carry-on of a cap-stopped run ended without doing anything, so the run must stay able to be carried on: it failed (not by a cancel, a "no" at
 * the gate or the cap again), its build had not begun, and no model answered in it (`repliesBefore` / `repliesAfter`: savedReplyTokens).
 */
export function endedBeforeAnyModelAnswer(end: { readonly report: { readonly ok?: boolean; readonly exit_code?: number } | null; readonly error: string | null; readonly cancelled: boolean; readonly buildStarted: boolean; readonly repliesBefore: number | null; readonly repliesAfter: number | null }): boolean {
  if (end.cancelled || end.buildStarted || end.repliesBefore === null || end.repliesAfter !== end.repliesBefore) return false;
  if (end.error !== null) return true;
  const declined: readonly (number | undefined)[] = [ExitCode.LOCK_CANCELLED, ExitCode.PRD_LOCK_REFUSED];
  return end.report !== null && end.report.ok !== true && !declined.includes(end.report.exit_code);
}

/** How the message of a run without a plan begins its last sentence; the status of the run is read from it. */
export const NO_PLAN_YET = "There is no plan yet";

/**
 * {@link capStopFor} for the account's usage limit: a stage that failed because of it did not fail on its own, and neither did the run. Before the plan is
 * locked there is no run to carry on yet.
 */
export function limitStopFor(err: unknown, limit: UsageLimit | null, carryOnRunId: string | null): unknown {
  if (limit === null || !(err instanceof StageError || err instanceof IntakeError)) return err;
  const next = carryOnRunId === null ? `${NO_PLAN_YET}, so nothing is lost: send the same request again then.` : carryOnAfterLimit(carryOnRunId);
  return new RunHaltedError(`${usageLimitMessage(limit)} ${next}`, { stageFailure: err.message, usageLimit: limit, ...(carryOnRunId === null ? {} : { tokenCapStop: true }) });
}

/** Whether a result carries a call that ran: a refusal made before anything was sent (no time spent, not ok) sent no prompt, so it counts nothing. */
function ran(r: TextCallResult): boolean {
  return r.outcome.ok || r.durationMs > 0;
}

/**
 * Wraps the raw text call. Only meant for a run WITH a cap: without one the pipeline must use `accountedTextCall` alone, so nothing changes.
 * Usage is the same estimate the summary's token total adds up (`TokenAccountant`), taken per call so concurrent calls are not counted twice.
 */
export function capGuardedTextCall(raw: TextCall, acct: TokenAccountant, scheduler: Pick<Scheduler, "recordUsage" | "capReached">, cap: number, notice: (text: string) => void): TextCapGuard {
  let refused: string | null = null;
  const counted = accountedTextCall(raw, acct, (tokens, result) => {
    if (ran(result)) scheduler.recordUsage(tokens);
  });
  const textCall: TextCall = async (provider, req, purpose) => {
    if (scheduler.capReached()) {
      if (refused === null) {
        refused = textCapMessage(cap, `the call "${purpose}"`);
        notice(refused);
      }
      const outcome = { ok: false, text: null, failure: new InternalError(`The token cap of ${String(cap)} (providers.maxRunTokens) was reached; the call "${purpose}" was not started.`, { provider }) };
      return { provider, outcome, durationMs: 0 };
    }
    return counted(provider, req, purpose);
  };
  return { textCall, stopMessage: () => refused };
}

/**
 * A stage that throws (research with every item failed, a spec that could not be written) because the cap refused its calls did not fail on its own:
 * it stops the run the way the build stage does (exit code RUN_HALTED, the cap named). Any other error, or no refusal, comes back unchanged.
 * `carryOnRunId` is set when the run had locked its plan and not begun its build, so it can be carried on.
 */
export function capStopFor(err: unknown, refusedMessage: string | null, carryOnRunId: string | null = null): unknown {
  if (refusedMessage === null || !(err instanceof StageError)) return err;
  const next = carryOnRunId === null ? "" : ` ${carryOnAfterCap(carryOnRunId)}`;
  return new RunHaltedError(`${refusedMessage}${next} (The stage reported: ${err.message})`, { stageFailure: err.message, ...(carryOnRunId === null ? {} : { tokenCapStop: true }) });
}
