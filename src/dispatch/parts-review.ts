// The combined review of SW5's parts (SW5 build plan, step 7): one suite run and one review of the merged work, in the main folder. Nothing here is
// wired into the pipeline yet (step 10); the sequential path does not call it.
//
// The main repository must be at the merge commit of the combine record. This reads the record from its place under `.osa/` and seals it itself
// (`sealCombineSeed`), so a record changed after it was made is refused. Then one `runDispatch` runs the reviewer only (`reviewer_only`), seeded with
// the sealed record (`combineSeed`), so the reviewer is checked against the record and sees the diff from its base to the merge. The run loop does the
// rest in the order the sequential path uses: the suite gate runs once before the review; a failing suite gets the one fix turn, on the seat that wrote
// the combined work, and the suite runs once more; a suite that still fails stops the run with no review. The fix turn is checked against the combine
// record, and the review against the fix's record, exactly as the sequential path checks a fix. Acceptance reuses the suite's pass when the reviewer changed nothing but its own next-phase spec, and runs the suite
// again on the new HEAD when it changed anything else (see `acceptAndFinish` in run-loop.ts). Nothing is retried, and a provider or suite error is not caught here.

import type { HandoffRecord } from "../domain/relay.ts";
import { readHandoffRecord } from "../domain/relay.ts";
import type { NoProgressStop, ProviderId, RunConfig } from "../domain/run.ts";
import { combinePath } from "../util/paths.ts";
import { isAncestor, revParse } from "../verify/git.ts";
import { sealCombineSeed, type VerifiedCombineRecord } from "./combine-record.ts";
import { runDispatch, type RunDispatchDeps, type RunResult } from "./run-loop.ts";
import type { PhaseSuiteGate, SuiteVerdict } from "./suite-gate-types.ts";

export interface CombinedReviewInput {
  /** The main repository's run config for the phase: `repo_dir` is the main folder, `run_id` the run id the combine record carries. */
  readonly config: RunConfig;
  /** The OSA run whose `combine/` folder holds the record (`combinePath`). */
  readonly osaRunId: string;
  /** The commit every part started from: the record's `head_before` must be this. */
  readonly baseSha: string;
  /** The merge commit the record was made for. The main repository must be at it. */
  readonly mergeSha: string;
  /** The providers that wrote parts of this phase in their own worktrees (`RunDispatchDeps.extraWriterProviders`). Empty when there are none. */
  readonly extraWriterProviders: readonly ProviderId[];
  /**
   * The run ids of this combine's review attempts, when the caller runs a later attempt: `config.run_id` must be one of them (the first attempt's is the
   * record's own run id). Absent = `config.run_id` must be the record's run id, as before.
   */
  readonly attemptRunIds?: readonly string[];
}

export interface CombinedReviewDeps {
  /** The phase's suite gate, the same one the sequential path uses. */
  readonly suiteGate: PhaseSuiteGate;
  /** Tests only: replaces runDispatch. */
  readonly runDispatchFn?: typeof runDispatch;
  /** Passed to runDispatch. The suite gate, the combine record and the writer providers are set here, never by the caller. */
  readonly dispatchDeps?: Omit<RunDispatchDeps, "suiteGate" | "combineSeed" | "extraWriterProviders">;
}

export interface CombinedReviewResult {
  readonly ok: boolean;
  /** The last suite verdict the run saw; null when the run stopped before the suite ran. */
  readonly suite: SuiteVerdict | null;
  /** True when the one fix turn ran. */
  readonly fixTurnUsed: boolean;
  /** The reviewer's run; null when the run stopped before the reviewer turn. */
  readonly review: RunResult | null;
  /** Why the run did not pass, or null when it did. */
  readonly reason: string | null;
  /** Set when a turn of the review was stopped by a no-progress window (see `RunResult.noProgress`). */
  readonly noProgress?: NoProgressStop;
}

export async function runCombinedReview(input: CombinedReviewInput, deps: CombinedReviewDeps): Promise<CombinedReviewResult> {
  const { config, osaRunId, baseSha, mergeSha, extraWriterProviders } = input;
  const refused = (reason: string): CombinedReviewResult => ({ ok: false, suite: null, fixTurnUsed: false, review: null, reason });
  if (config.builder_only === true) {
    return refused("A combined review cannot be builder_only, since it plans the reviewer turn only. Nothing was run.");
  }
  let stored: HandoffRecord;
  try {
    stored = await readHandoffRecord(combinePath(config.repo_dir, osaRunId, config.phase));
  } catch (err) {
    return refused(`The combine record of phase ${String(config.phase)} could not be read: ${err instanceof Error ? err.message : String(err)}. Nothing was run.`);
  }
  const ownAttempt = input.attemptRunIds !== undefined ? input.attemptRunIds.includes(config.run_id) : config.run_id === stored.run_id;
  if (!ownAttempt || config.phase !== stored.phase) {
    return refused(`The combine record belongs to phase ${String(stored.phase)} (run ${stored.run_id}), not to this run. Nothing was run.`);
  }
  const sealed = await sealCombineSeed({ repoDir: config.repo_dir, osaRunId, record: stored, expectedRunId: stored.run_id, baseSha });
  if (!sealed.ok) return refused(`${sealed.reason} Nothing was run.`);
  const record: VerifiedCombineRecord = sealed.record;
  if (record.repo.head_after !== mergeSha) {
    return refused(`The combine record is for merge ${record.repo.head_after}, not ${mergeSha}. Nothing was run.`);
  }
  let head: string;
  try {
    head = await revParse(config.repo_dir, "HEAD");
  } catch (err) {
    return refused(`The main repository's HEAD could not be read: ${err instanceof Error ? err.message : String(err)}. Nothing was run.`);
  }
  // A review that already ended is only closed here, so the project is where that review left it or past it, not at the merge.
  const ended = deps.dispatchDeps?.turnResume?.unfinished === null ? deps.dispatchDeps.turnResume.completed.at(-1)?.record.repo.head_after : undefined;
  const inPlace = ended !== undefined ? await isAncestor(config.repo_dir, ended, head) : head === mergeSha;
  if (!inPlace) return refused(`The main repository is at ${head}, not the merge commit ${mergeSha}. Nothing was run.`);

  const verdicts: SuiteVerdict[] = [];
  const suiteGate: PhaseSuiteGate = {
    verify: async (gateInput) => {
      const verdict = await deps.suiteGate.verify(gateInput);
      verdicts.push(verdict);
      return verdict;
    },
  };
  const runFn = deps.runDispatchFn ?? runDispatch;
  const result = await runFn(
    { ...config, reviewer_only: true },
    { ...deps.dispatchDeps, suiteGate, combineSeed: record, extraWriterProviders },
  );
  return {
    ok: result.ok,
    suite: verdicts.at(-1) ?? null,
    fixTurnUsed: result.turns.some((turn) => turn.archetype === "executor"),
    review: result.turns.some((turn) => turn.archetype === "reviewer") ? result : null,
    reason: result.ok ? null : result.problems.join(" "),
    ...(result.noProgress !== undefined ? { noProgress: result.noProgress } : {}),
  };
}
