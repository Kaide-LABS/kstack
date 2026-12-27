// Types for the per-phase test-suite gate. The run loop calls a gate it is given and never imports the code that implements it (`src/osa/suite-gate.ts`), so
// dispatch keeps importing only types from `src/osa/`.

/**
 * How a failed phase run relates to the baseline run on the starting commit. `pre_existing`: the baseline failed and every test failing now also failed
 * then. `new`: the baseline passed, or some failing test was not in the baseline's failures. `cannot_compare`: the baseline failed but the failing test
 * names could not be read on one side. `cannot_tell`: there is no usable baseline.
 */
export type BaselineLabel = "pre_existing" | "new" | "cannot_compare" | "cannot_tell";

export type SuiteVerdict =
  | { readonly kind: "passed"; readonly testedCommit: string; readonly reused: boolean; readonly entryId: string; readonly durationMs: number | null; /** Tests the runner skipped; absent when none. */ readonly skipped?: number }
  | {
      /** The suite failed, and the failed tests alone passed when run again. Not a pass: the build carries on with a warning naming these tests. */
      readonly kind: "flaky";
      readonly testedCommit: string;
      readonly flakyTests: readonly string[];
      readonly entryId: string;
      readonly durationMs: number | null;
      /** Running the failed tests alone gave no answer; the whole suite was run once more and passed. */
      readonly wholeRerun?: true;
    }
  | {
      readonly kind: "not_passed";
      readonly testedCommit: string | null;
      readonly result: "failed" | "timed_out" | "cancelled";
      readonly entryId: string;
      readonly logPath: string | null;
      readonly baseline: BaselineLabel;
      /** Names of the failing tests, or null when they could not be read from the output. */
      readonly failedTests?: readonly string[] | null;
      /** The failing tests that were not failing in the baseline; null when that could not be worked out. */
      readonly newFailures?: readonly string[] | null;
      /** What the re-run of the failed tests did, or why it was skipped; null when no re-run was considered (a timeout, for example). */
      readonly rerunNote?: string | null;
      /** Running the failed tests alone gave no answer, so the whole suite was run once more; `rerunNote` says how that ended. */
      readonly wholeRerun?: true;
      /** Failed tests that passed when run again alone, when only some of them did. */
      readonly flakyTests?: readonly string[];
      /** A plain-language note about the run (for a GitHub Actions run: the failed jobs, or why the tests are unverified); null for a local run. */
      readonly note?: string | null;
      /** Joined work of parts: the test command passed, but these tests that waited for the joining were never written (`gateWithWaitedTests`). Absent otherwise. */
      readonly waitedMissing?: readonly string[];
    }
  | {
      /** Nobody can say whether the tests pass. Never a failure, and never a reason to stop a build. `note`: what exactly stood in the way, for `could_not_start`. */
      readonly kind: "unverified";
      readonly reason: UnverifiedReason;
      readonly note?: string;
    };

export type UnverifiedReason = "no_command" | "unknown_command" | "not_approved" | "store_unreadable" | "queue_timeout" | "no_tests" | "could_not_start";

export interface SuiteGateInput {
  readonly phase: number;
  readonly phaseRunId: string;
  readonly point: "before_review" | "acceptance";
  /** Set for the finished project: only a run this gate made itself counts then, not a pass read from the saved record. */
  readonly ownRunOnly?: true;
}

export interface PhaseSuiteGate {
  verify(input: SuiteGateInput): Promise<SuiteVerdict>;
  /** True when two commits hold the same code (see `sameCodeState` in `src/osa/suite-gate.ts`). Used by `build.reviewDuringSuite` to tell whether a suite result still applies after the review. Absent: only equal commits count. */
  sameCodeState?(a: string, b: string): Promise<boolean>;
  /**
   * True when `verify` would run the suite (an approved test command is pinned) rather than answer "unverified". `build.parallel.tailOverlap` starts
   * the suite beside a turn only when this is true, so a phase with no runnable suite keeps its old order. Absent: not known, so no overlap.
   */
  willRun?(): boolean;
}
