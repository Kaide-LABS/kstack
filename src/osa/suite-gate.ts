// The per-phase test-suite gate: decides, for the commit at HEAD, whether a passing result already exists for the same code state, and otherwise
// runs the pinned command once and records the attempt. The run loop only sees the `PhaseSuiteGate` interface; this module is its implementation.

import { pinForPhaseRun } from "./test-limit.ts";
import { readSuiteRuns, runTestSuite, SuiteRunStoreError, type RunTestSuiteInput, type SuiteRunEntry, type TestSuiteOutcome } from "./test-runner.ts";
import type { TestCommandPin } from "./test-command.ts";
import type { EventSink } from "./events.ts";
import type { SuiteRunResult } from "./suite-results.ts";
import type { BaselineLabel, PhaseSuiteGate, SuiteGateInput, SuiteVerdict } from "../dispatch/suite-gate-types.ts";
import { changedPaths, revParse } from "../verify/git.ts";
import { newFailures } from "./failed-tests.ts";

export interface SuiteGate extends PhaseSuiteGate {
  /** Warnings this gate produced, for the run record. */
  readonly warnings: readonly string[];
}

/** The measurement record as seen from decision code: it only receives entries, it never reads them back (Phase 1 rule R3). */
export interface SuiteRunMirror {
  recordSuiteRun(entry: {
    readonly id: string;
    readonly kind: "baseline" | "phase";
    readonly phase: number;
    readonly phase_run_id: string | null;
    readonly tested_commit: string | null;
    readonly result: SuiteRunResult;
    readonly duration_ms: number | null;
    readonly started_at: string;
    readonly stale: boolean;
  }): Promise<void>;
}

/** The shared test queue as this gate sees it: a structural type, so the scheduler is not imported here. */
export interface TestQueue {
  runTests<T>(fn: () => Promise<T>, waitMs: number): Promise<T>;
}

export interface CreateSuiteGateInput {
  readonly repoDir: string;
  readonly osaRunId: string;
  readonly pin: TestCommandPin;
  readonly measurements: SuiteRunMirror;
  readonly events: EventSink;
  readonly runTestSuiteFn?: (input: RunTestSuiteInput) => Promise<TestSuiteOutcome>;
  /** When set, each test-suite run waits its turn in this queue. Absent: the run starts at once, as before. */
  readonly testQueue?: TestQueue;
  /** How long a run waits for the queue before its tests are reported unverified. Default 30 minutes. */
  readonly testQueueWaitMs?: number;
}

const QUEUE_TIMEOUT_PREFIX = "Another test run held the test queue";

/** True when two commits hold the same code: the same commit, or a difference that is only under `runs/`. Any git error is false, which forces a run. */
export async function sameCodeState(repoDir: string, a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  try {
    const paths = await changedPaths(repoDir, a, b);
    return paths.every((path) => path.startsWith("runs/"));
  } catch {
    return false;
  }
}

/** Compares the failing test names of a failed phase run with the baseline's (SS3). Only names present in the baseline are "pre-existing". */
export function compareWithBaseline(
  runs: readonly SuiteRunEntry[],
  commandSha256: string | null,
  current: { readonly failedTests: readonly string[] | null | undefined },
): { readonly label: BaselineLabel; readonly newFailures: readonly string[] | null } {
  const baseline = runs.filter((run) => run.kind === "baseline" && run.command_sha256 === commandSha256).at(-1);
  if (baseline === undefined) return { label: "cannot_tell", newFailures: null };
  if (baseline.result === "passed" || baseline.result === "flaky") return { label: "new", newFailures: current.failedTests ?? null };
  if (baseline.result !== "failed") return { label: "cannot_tell", newFailures: null };
  const before = baseline.failed_tests;
  const now = current.failedTests;
  if (before === null || before === undefined || now === null || now === undefined) return { label: "cannot_compare", newFailures: null };
  const fresh = newFailures(now, before);
  return { label: fresh.length === 0 ? "pre_existing" : "new", newFailures: fresh };
}

const wholeRerunOf = (run: SuiteRunEntry): { readonly wholeRerun?: true } => (run.rerun?.whole_suite === true ? { wholeRerun: true } : {});

function notPassedVerdict(run: SuiteRunEntry, allRuns: readonly SuiteRunEntry[], commandSha256: string | null): Extract<SuiteVerdict, { kind: "not_passed" }> {
  const compared = compareWithBaseline(allRuns, commandSha256, { failedTests: run.failed_tests });
  return {
    kind: "not_passed",
    testedCommit: run.tested_commit,
    result: run.result as "failed" | "timed_out" | "cancelled",
    entryId: run.id,
    logPath: run.output_log,
    baseline: compared.label,
    failedTests: run.failed_tests ?? null,
    newFailures: compared.newFailures,
    rerunNote: run.rerun?.note ?? null,
    ...wholeRerunOf(run),
    flakyTests: run.flaky_tests ?? [],
    note: run.note ?? null,
  };
}

const skippedIn = (run: SuiteRunEntry): { readonly skipped?: number } => (run.skipped_tests !== undefined ? { skipped: run.skipped_tests } : {});

async function headOrNull(repoDir: string): Promise<string | null> {
  try {
    return await revParse(repoDir, "HEAD");
  } catch {
    return null;
  }
}

export function createSuiteGate(input: CreateSuiteGateInput): SuiteGate {
  const runFn = input.runTestSuiteFn ?? runTestSuite;
  const { repoDir, osaRunId, pin, measurements, events } = input;
  const testQueueWaitMs = input.testQueueWaitMs ?? 1_800_000;
  // Passes this gate saw itself, on a folder that held nothing but the commit: only these may stand for the finished project without a new run.
  const cleanPassIds = new Set<string>();
  const sessionNonPassIds = new Set<string>();
  const staleMarked = new Set<string>();
  const warnings: string[] = [];
  let changedPathsWarned = false;

  const mirror = (run: SuiteRunEntry, stale: boolean): Promise<void> =>
    measurements.recordSuiteRun({
      id: run.id,
      kind: run.kind,
      phase: run.phase,
      phase_run_id: run.phase_run_id,
      tested_commit: run.tested_commit,
      result: run.result,
      duration_ms: run.duration_ms,
      started_at: run.started_at,
      stale,
    });

  async function markStale(head: string, phaseRuns: readonly SuiteRunEntry[]): Promise<void> {
    for (const run of phaseRuns) {
      if (staleMarked.has(run.id)) continue;
      const current = run.tested_commit !== null && (await sameCodeState(repoDir, run.tested_commit, head));
      if (current) continue;
      staleMarked.add(run.id);
      await mirror(run, true);
    }
  }

  return {
    warnings,
    sameCodeState: (a: string, b: string) => sameCodeState(repoDir, a, b),
    willRun: () => pin.argv !== null && pin.approved,
    async verify(gateInput: SuiteGateInput): Promise<SuiteVerdict> {
      let store: Awaited<ReturnType<typeof readSuiteRuns>>;
      try {
        store = await readSuiteRuns(repoDir, osaRunId);
      } catch (err) {
        if (!(err instanceof SuiteRunStoreError)) throw err;
        return { kind: "unverified", reason: "store_unreadable" };
      }
      const allRuns = store?.runs ?? [];
      if (pin.argv === null) {
        return { kind: "unverified", reason: pin.status === "unknown" ? "unknown_command" : "no_command" };
      }
      if (!pin.approved) return { kind: "unverified", reason: "not_approved" };

      const phaseRuns = allRuns.filter((run) => run.kind === "phase" && run.phase === gateInput.phase);
      const head = await headOrNull(repoDir);

      if (head !== null) {
        const reusablePass = [...phaseRuns].reverse().find((run) => (run.result === "passed" || run.result === "flaky") && run.tested_commit !== null && (gateInput.ownRunOnly !== true || run.result === "flaky" || cleanPassIds.has(run.id)));
        if (reusablePass !== undefined && reusablePass.tested_commit !== null && (await sameCodeState(repoDir, reusablePass.tested_commit, head))) {
          await markStale(head, phaseRuns);
          if (reusablePass.result === "flaky") return { kind: "flaky", testedCommit: reusablePass.tested_commit, flakyTests: reusablePass.flaky_tests ?? [], entryId: reusablePass.id, durationMs: reusablePass.duration_ms, ...wholeRerunOf(reusablePass) };
          return {
            kind: "passed",
            testedCommit: reusablePass.tested_commit,
            reused: true,
            entryId: reusablePass.id,
            durationMs: reusablePass.duration_ms,
            ...skippedIn(reusablePass),
          };
        }
        const reusableFail = [...phaseRuns]
          .reverse()
          .find((run) => sessionNonPassIds.has(run.id) && run.tested_commit !== null && run.result !== "passed" && run.result !== "flaky");
        if (reusableFail !== undefined && reusableFail.tested_commit !== null && (await sameCodeState(repoDir, reusableFail.tested_commit, head))) {
          await markStale(head, phaseRuns);
          return notPassedVerdict(reusableFail, allRuns, pin.command_sha256);
        }
      }

      const runPhase = async (): Promise<TestSuiteOutcome> =>
        runFn({
          repoDir,
          osaRunId,
          pin: await pinForPhaseRun(repoDir, osaRunId, pin),
          kind: "phase",
          phase: gateInput.phase,
          phaseRunId: gateInput.phaseRunId,
          onRerun: (step, text) => events.emit("test_rerun", { phase: gateInput.phase, step, to_person: text }),
        });
      let outcome: TestSuiteOutcome;
      try {
        outcome = input.testQueue === undefined ? await runPhase() : await input.testQueue.runTests(runPhase, testQueueWaitMs);
      } catch (err) {
        if (err instanceof Error && err.message.startsWith(QUEUE_TIMEOUT_PREFIX)) return { kind: "unverified", reason: "queue_timeout" };
        if (!(err instanceof SuiteRunStoreError)) throw err;
        warnings.push("KStack could not record a test-suite run; the tests are treated as unverified for this phase.");
        return { kind: "unverified", reason: "store_unreadable" };
      }
      const run = outcome.entry;
      if (run.result === "no_command") return { kind: "unverified", reason: "no_command" };

      await mirror(run, false);
      await events.emit("test_suite_run", { kind: "phase", phase: gateInput.phase, result: run.result, duration_ms: run.duration_ms, ...(run.skipped_tests !== undefined ? { skipped: run.skipped_tests } : {}) });
      if (run.result === "passed" && outcome.clean === true) cleanPassIds.add(run.id);
      if (run.result !== "passed" && run.result !== "flaky" && run.result !== "no_tests" && run.result !== "could_not_start") sessionNonPassIds.add(run.id);
      if (outcome.changedPaths > 0 && !changedPathsWarned) {
        changedPathsWarned = true;
        warnings.push(`The test command changed ${String(outcome.changedPaths)} file(s) outside .osa/ while it ran; they were left in place.`);
      }
      const recorded = [...phaseRuns, run];
      const current = await headOrNull(repoDir);
      if (current !== null) await markStale(current, recorded);

      if (run.result === "passed" && run.tested_commit !== null) {
        return { kind: "passed", testedCommit: run.tested_commit, reused: false, entryId: run.id, durationMs: run.duration_ms, ...skippedIn(run) };
      }
      if (run.result === "passed") return { kind: "unverified", reason: "store_unreadable" };
      if (run.result === "no_tests") return { kind: "unverified", reason: "no_tests" };
      if (run.result === "could_not_start") return { kind: "unverified", reason: "could_not_start", ...(run.note !== undefined ? { note: run.note } : {}) };
      if (run.result === "flaky") {
        if (run.tested_commit === null) return { kind: "unverified", reason: "store_unreadable" };
        warnings.push(`Flaky tests in phase ${String(gateInput.phase)}: ${(run.flaky_tests ?? []).join(", ") || "(names not readable)"} failed once and passed when ${run.rerun?.whole_suite === true ? "the whole suite was run once more (running them alone gave no answer)" : "run again alone"}. They were not counted as a pass; the build carried on.`);
        return { kind: "flaky", testedCommit: run.tested_commit, flakyTests: run.flaky_tests ?? [], entryId: run.id, durationMs: run.duration_ms, ...wholeRerunOf(run) };
      }
      return notPassedVerdict(run, allRuns, pin.command_sha256);
    },
  };
}
