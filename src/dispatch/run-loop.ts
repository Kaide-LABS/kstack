// Implements PHASE_3_SPEC.md §6.5
//
// `runDispatch()` -- the top-level orchestrator: preflight, lock, the turn loop, continuity gating
// with bounded retry, halt propagation. Never throws a `OsaError` for a modelled failure --
// mirrors `runDoctor`'s own established "returns the exit code, never calls `process.exit`, never
// throws for an expected condition" contract. An unexpected (non-modelled) throw -- including a
// `BoundaryViolationError` from `assertNeutralCommits` inside `runTurn`, which is deliberately
// never caught anywhere in this module (I4 is a hard invariant, never retried) -- is allowed to
// propagate normally, to be caught by `src/cli/run.ts`/`main.ts`'s existing generic catch, same as
// any other module in this codebase. Phase 4 (PHASE_4_SPEC.md §9 item 3) adds a second such
// uncaught-throw error class, `LooprArtifactBypassError`, raised from inside `runTurn` by
// `assertLooprArtifactsReferenced()`/`assertNextPhaseSpecProduced()` and treated identically --
// this module still never constructs `RunHaltedError`, and this phase gives no new reason to.
//
// This module is also the one place that deliberately *destroys* repository state: before a
// continuity retry is dispatched, `runTurnLoop` hard-resets `config.repo_dir` back to the last
// known-good turn's `repo.head_after`, discarding the failed attempt's commits. That is a
// correctness requirement rather than tidiness -- the retry's continuity verdict is computed
// against the last-good record, so the retry must actually *start* from that same commit, exactly
// as a normal turn does. The retry call site carries the full derivation.

import { UsageLimitGate, usageLimitMessage, type UsageLimit } from "./usage-limit.ts";
import type { AdapterRegistry, ProviderAdapter } from "../ports/provider-adapter.ts";
import { ADAPTER_REGISTRY } from "../adapters/registry.ts";
import type { FileRef, HaltSignal, HandoffRecord } from "../domain/relay.ts";
import { DEFAULT_REVIEWER_STYLE } from "../domain/run.ts";
import type { NoProgressStop, ProcessStop, ProviderId, ReviewerStyle, RunConfig, TestScope, TurnRequest } from "../domain/run.ts";
import { ExitCode, ForeignCommitsError, NotResetError, InternalError, LockHeldError, MissingHandoffError, RelaySchemaError, RunCancelledError, exitCodeFor } from "../domain/errors.ts";
import { getRole } from "../domain/roles.ts";
import type { ContinuityVerdict, ContinuityVerdictLabel } from "../verify/continuity.ts";
import { verifyContinuation } from "../verify/continuity.ts";
import { keptNote } from "../verify/kept.ts";
import { branchOn, changedPathsNoRenames, commitLeftovers, commitsBetween, diffText, mainFolder, resetHard, resetSoft, revParse, workingTreeChanges, workingTreeFingerprint } from "../verify/git.ts";
import type { ResumeSnapshot } from "./resume-snapshot.ts";
import { discardResumeSnapshot, restoreResumeSnapshot, takeResumeSnapshot } from "./resume-snapshot.ts";
import { cutOffWorkUsable } from "./cut-off-work.ts";
import type { TurnResumeStart } from "./turn-resume.ts";
import { buildResumeNote, reopenRefusedReason, resumeNoteKindFor } from "./turn-resume.ts";
import { sessionSupportFor } from "../adapters/session-support.ts";
import type { TurnSession } from "../domain/session.ts";
import { newSessionId } from "../domain/session.ts";
import type { TurnLedgerEntry, TurnState } from "./turn-ledger.ts";
import { readTurnLedger, upsertTurnLedgerEntry } from "./turn-ledger.ts";
import type { PhaseSuiteGate, SuiteVerdict, UnverifiedReason } from "./suite-gate-types.ts";
import type { Lease, ProviderHealth, Scheduler } from "./scheduler.ts";
import { FALLBACK_KINDS } from "./scheduler.ts";
import { buildTakeoverNote, takeoverFacts } from "./takeover-note.ts";
import type { PartLabel } from "./takeover-note.ts";
import { joinedRepairNote, missingTestsFixNote, repairedTests, repairedTestsNote, repairedTestsWarning } from "./repair-tests.ts";
import { refusedByProvider } from "./failure-kind.ts";
import type { ProviderRefusal } from "./failure-kind.ts";
import type { PhaseSpecCheck } from "./spec-check-types.ts";
import type { PhaseRiskCheck } from "./risk-check-types.ts";
import { runPreflight } from "../verify/preflight.ts";
import { acquireRunLock, releaseRunLock } from "../util/lock.ts";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { kiroRunWarnings } from "./provider-isolation.ts";
import { OSA_DIR_NAME, agentTestReportPath, buildTurnsPath, handoffPath, repoRelToAbs, toRepoRelPosix } from "../util/paths.ts";
import { sha256File } from "../util/hash.ts";
import { afterApproval, cancellableSleep, currentRunSignal, outsideCancelScope, runCancelScope, runProcess } from "../util/exec.ts";
import { ensureChatLogGitignore } from "./chat-log.ts";
import { nextPhaseSpecPath } from "./artifacts.ts";
import type { VerifiedCombineRecord } from "./combine-record.ts";
import type { VerifiedPartRecord } from "./part-seed.ts";
import type { TurnPlan } from "./plan.ts";
import { planTurnSequence } from "./plan.ts";
import type { BuilderAssignment, BuilderPart } from "./prompt.ts";
import { buildExecutorPrompt, buildHandoverSpecPrompt, buildReviewerPrompt, reviewerStyleSection, sanitizeProjectRolePrompt, specHasPartSplit, specPartCount as specPartCountOf, type ReviewedAssignment, type SeamCheck, type SuiteReview } from "./prompt.ts";
import type { PhaseShape } from "./phase-shape.ts";
import { noProgressSettings, resolveTurnLimits } from "../domain/turn-limits.ts";
import type { RunTurnDeps } from "./turn.ts";
import { firstLine, liveEmit } from "./live-turn.ts";
import { parseReviewFindings } from "./review-style.ts";
import { runTurn } from "./turn.ts";
import { HandoverFallbackError } from "./code-turn.ts";
import { codeTurnFor, renderFactsForPrompt, type CodeTurnHooks, type HandoverFacts, type HandoverMode, type HandoverPlan } from "./handover.ts";
import { TokenAccountant } from "../osa/tokens.ts";

/**
 * Builds a {@link RunTurnDeps} without ever explicitly assigning `undefined` to the optional
 * `runProcessFn` property -- required under `exactOptionalPropertyTypes` (a variable typed
 * `typeof runProcess | undefined` cannot be assigned directly to an optional property of type
 * `typeof runProcess`, even though simply omitting the property is fine).
 */
function buildTurnDeps(adapter: ProviderAdapter, runProcessFn: typeof runProcess | undefined): RunTurnDeps {
  return runProcessFn === undefined ? { adapter } : { adapter, runProcessFn };
}

/** One dispatched turn attempt's summary, as reported in {@link RunResult.turns}. */
export interface TurnAttemptSummary {
  readonly turnIndex: number;
  readonly archetype: "executor" | "reviewer";
  readonly provider: ProviderId;
  readonly status: "completed" | "blocked" | "halted" | "failed";
  readonly continuityVerdict: ContinuityVerdictLabel | null;
  readonly retried: boolean;
}

/** Per provider, every model it wrote with; null is the tool's own default. */
export type WriterModels = Readonly<Partial<Record<ProviderId, readonly (string | null)[]>>>;

/** The result of {@link runDispatch}. */
export interface RunResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly turns: readonly TurnAttemptSummary[];
  readonly halt: HaltSignal | null;
  readonly problems: readonly string[];
  /**
   * The plain reason this run stopped, when the stop carries one of its own (today: the token cap, `TokenCapStop`). Absent for every other stop,
   * so a caller falls back to the stop's exit code.
   */
  readonly stopReason?: string;
  /**
   * Non-empty iff some reviewer slot in this run's `planTurnSequence` output had
   * `reviewerReviewedOwnWork === true` -- surfaced here, not only in an internal log, per
   * `.claude/loopr-role-pinning/baby_prd.md` acceptance criterion 3. Always `[]` for a run whose
   * `RunConfig.role_pins` is absent or produces no such slot -- every pre-Phase-7 fixture is
   * unaffected. Implements PHASE_7_SPEC.md §6.2.
   */
  readonly warnings: readonly string[];
  /** Present only for a run with a test-suite gate (PHASE_3_SPEC.md, B1b). Absent for every other run. */
  readonly tests?: RunTests;
  /**
   * Present only when the run ended because a turn was stopped by a no-progress window (`providers.turnBusyChildMs`, `providers.turnChildChurnMs`): its
   * child processes were the only sign of life for that long. The turn's own ledger entry is `stopped`, so it can be run again.
   */
  readonly noProgress?: NoProgressStop;
  /** Only for a builder in a part's worktree: its turn ended because the provider limits requests or refuses a second session beside a running one. */
  readonly providerRefused?: ProviderRefusal;
}

/** The test-suite outcome of the phase as the run ended. `commit` is the commit the outcome belongs to. */
export interface RunTests {
  readonly state: "passed" | "flaky" | "unverified" | "not_passed";
  readonly commit: string | null;
  readonly reason: string | null;
  /** Tests the runner skipped in a run that passed. Absent when there were none. */
  readonly skipped?: number;
  /** `flaky` only: the whole suite passed when it was run once more, because running the failed tests alone gave no answer. */
  readonly wholeRerun?: true;
}

export const UNVERIFIED_SENTENCES: Record<UnverifiedReason, string> = {
  no_command: "no test command is configured or detected for this run",
  unknown_command: "the project's test command could not be identified",
  not_approved: "the test command was not approved",
  store_unreadable: "KStack could not read its own record of the test runs",
  queue_timeout: "the tests were not run: another test run held the shared test queue too long",
  no_tests: "the test command ran, but its output shows no test that ran",
  could_not_start: "the test command could not be started on this computer",
};

export function unverifiedSentence(verdict: Extract<SuiteVerdict, { kind: "unverified" }>): string {
  return verdict.note?.replace(/\.$/, "") ?? UNVERIFIED_SENTENCES[verdict.reason];
}

const BASELINE_WORDS = { pre_existing: "pre-existing", new: "new", cannot_compare: "could not compare", cannot_tell: "cannot tell" } as const;

type GateVerdictOtherThanFailure = Exclude<SuiteVerdict, { kind: "not_passed" }>;

function suiteReviewFor(verdict: GateVerdictOtherThanFailure): SuiteReview {
  if (verdict.kind === "passed") return { kind: "passed", commit: verdict.testedCommit, durationMs: verdict.durationMs };
  if (verdict.kind === "flaky") return { kind: "flaky", commit: verdict.testedCommit, flakyTests: verdict.flakyTests, ...(verdict.wholeRerun === true ? { wholeRerun: true } : {}) };
  return { kind: "unverified", reason: unverifiedSentence(verdict) };
}

/** What the reviewer is told about a suite that did not pass (SS1): which tests, how they compare with the baseline, and what the re-run did. */
function failedSuiteReview(verdict: Extract<SuiteVerdict, { kind: "not_passed" }>): SuiteReview {
  return {
    kind: "failed",
    commit: verdict.testedCommit,
    result: verdict.result === "timed_out" ? "timed_out" : "failed",
    failedTests: verdict.failedTests ?? null,
    baseline: BASELINE_WORDS[verdict.baseline],
    newFailures: verdict.newFailures ?? null,
    rerunNote: verdict.rerunNote ?? null,
  };
}

/** A failed or timed-out suite still goes to the reviewer; a cancelled one does not (there is nothing to tell the reviewer). */
function reviewableFailure(verdict: Extract<SuiteVerdict, { kind: "not_passed" }>): boolean {
  return verdict.result === "failed" || verdict.result === "timed_out";
}

function testsFor(verdict: GateVerdictOtherThanFailure): RunTests {
  if (verdict.kind === "passed") return { state: "passed", commit: verdict.testedCommit, reason: null, ...(verdict.skipped !== undefined ? { skipped: verdict.skipped } : {}) };
  if (verdict.kind === "flaky") return { state: "flaky", commit: verdict.testedCommit, reason: `flaky: ${verdict.flakyTests.join(", ") || "tests not named"}`, ...(verdict.wholeRerun === true ? { wholeRerun: true } : {}) };
  return { state: "unverified", commit: null, reason: unverifiedSentence(verdict) };
}

function notPassedTests(verdict: Extract<SuiteVerdict, { kind: "not_passed" }>): RunTests {
  const fresh = verdict.newFailures;
  const detail = fresh !== undefined && fresh !== null && fresh.length > 0 ? `; new: ${fresh.slice(0, 5).join(", ")}${fresh.length > 5 ? ` and ${String(fresh.length - 5)} more` : ""}` : "";
  return { state: "not_passed", commit: verdict.testedCommit, reason: `${verdict.result} (${BASELINE_WORDS[verdict.baseline]}${detail})` };
}

function notPassedProblem(phase: number, verdict: Extract<SuiteVerdict, { kind: "not_passed" }>, reviewed: boolean | "parallel" = false): string {
  const sha = verdict.testedCommit === null ? "an unknown commit" : verdict.testedCommit.slice(0, 12);
  const fresh = verdict.newFailures;
  const detail = fresh !== undefined && fresh !== null && fresh.length > 0 ? `; new failing test(s): ${fresh.slice(0, 5).join(", ")}${fresh.length > 5 ? ` and ${String(fresh.length - 5)} more` : ""}` : "";
  return (
    (verdict.waitedMissing !== undefined ? `Phase ${String(phase)} is not passed at ${sha}. ` : `Phase ${String(phase)}: the test command did not pass at ${sha} (${verdict.result}, ${BASELINE_WORDS[verdict.baseline]}${detail}). `) +
    (verdict.note !== undefined && verdict.note !== null && verdict.note !== "" ? `${verdict.note} ` : "") +
    (verdict.wholeRerun === true && verdict.rerunNote ? `${verdict.rerunNote} ` : "") +
    (reviewed === "parallel" ? "The reviewer reviewed the work while the tests ran; its verdict is recorded. " : reviewed ? "The reviewer still reviewed the work and was told the tests did not pass; its verdict is recorded. " : "") +
    "The run stopped as unverified; all work is kept and it can be carried on."
  );
}

export function buildFixNote(verdict: Extract<SuiteVerdict, { kind: "not_passed" }>, testScope?: TestScope): string {
  if (verdict.waitedMissing !== undefined) return missingTestsFixNote(verdict.waitedMissing, verdict.testedCommit);
  const sha = verdict.testedCommit ?? "(unknown commit)";
  const log = verdict.logPath ?? "(no output log was written)";
  return (
    `FIX NOTICE: OSA ran the project's test command at commit ${sha} and it ${verdict.result}. ` +
    `The last 16 KiB of its output is in ${log}. ` +
    (testScope === "touched"
      ? "Fix the cause, run only the test files that cover the files you change (never the whole suite: Harnessify runs the full suite again after your fix), and commit. "
      : "Fix the cause, run the relevant tests, and commit. ") +
    "Do not change the test command or package.json scripts.test."
  );
}

/**
 * Dependencies {@link runDispatch} needs beyond `RunConfig` itself.
 *
 * `preflightFn` is an AUTONOMOUS CRITIQUE addition beyond PHASE_3_SPEC.md §6.5's literal
 * two-field interface (`adapters`, `runProcessFn`) -- see the handoff notes for the full
 * rationale. In short: `runPreflight()` (Phase 1, unchanged) always shells out to the real
 * `claude`/`codex` binaries with no injection seam of its own, so without this field it is
 * structurally impossible for any test to reach `runDispatch`'s own turn-loop logic (lock,
 * planning, continuity retry, halt) without both provider CLIs being genuinely installed and
 * authenticated on the machine running the test -- directly contradicting §8 acceptance criterion
 * #30's explicit requirement that "no test in this phase spawns a real `claude` or `codex`
 * process." Defaults to the real {@link runPreflight} when omitted, so every call site that does
 * not pass `deps` (in particular `src/cli/run.ts`'s `runDispatch(config)`, which never passes
 * `deps` at all) is completely unaffected -- production behaviour is byte-identical to the spec as
 * literally written.
 */
export interface RunDispatchDeps {
  /** Test overrides may provide only adapters active in the fixture; production uses the total registry. */
  readonly adapters?: Readonly<Partial<AdapterRegistry>>;
  readonly runProcessFn?: typeof runProcess;
  readonly preflightFn?: typeof runPreflight;
  /** Waits before a network-outage re-run of a turn. Defaults to {@link cancellableSleep}; tests inject an instant one. */
  readonly sleepFn?: (ms: number) => Promise<void>;
  /** Overrides the back-off before each network-outage re-run (its length is the re-run count). Defaults to {@link NETWORK_RETRY_DELAYS_MS}. */
  readonly networkRetryDelaysMs?: readonly number[];
  /**
   * A note added to the first turn this run runs, whether it resumes a cut-off turn or starts one (see `no-progress.ts`: why the earlier attempt was
   * stopped). Absent = that turn's note is exactly what it was.
   */
  readonly turnNote?: string;
  /** A note added to the prompt of every turn: what a builder in a copy of the project must know (see parts-swarm.ts). */
  readonly projectNote?: string;
  /** Tests only: overrides the build-turn stall window, poll interval and hard ceiling resolved from the config. */
  readonly monitorOverride?: { readonly stallMs?: number; readonly pollMs?: number; readonly ceilingMs?: number; readonly busyChildMs?: number; readonly churnChildMs?: number };
  /** Tests only: generates build-turn session ids instead of {@link newSessionId}. Used only for providers whose support is caller-chosen. */
  readonly sessionIdFn?: (format: "uuid" | "opencode") => string;
  /**
   * Resume only: carry on this phase at its unfinished turn (`src/dispatch/turn-resume.ts`). Its finished slots are not dispatched again and
   * nothing before the resume point is reset. Absent = every slot is dispatched, exactly as before.
   */
  readonly turnResume?: TurnResumeStart;
  /**
   * The phase's test-suite gate (`src/osa/suite-gate.ts`). Absent means no suite runs and the prompts and results are exactly as before.
   */
  readonly suiteGate?: PhaseSuiteGate;
  /**
   * Told when a phase with `review_during_suite` starts its suite and review together, and when the suite result no longer applies after the
   * review and the suite runs again. Absent = nothing is reported.
   */
  readonly onReviewDuringSuite?: (
    event: "review_during_suite_started" | "review_during_suite_rerun" | "combined_review_suite_rerun" | "tail_overlap_started" | "tail_overlap_done" | "repair_changed_tests",
    data: Readonly<Record<string, unknown>>,
  ) => Promise<void>;
  /**
   * Checks the next phase spec against the locked acceptance criteria once the reviewer's record is CONTINUED. Absent means no check, as before.
   */
  readonly specCheck?: PhaseSpecCheck;
  /**
   * Checks a light phase's changed files once its reviewer record is CONTINUED and before its acceptance suite runs. Absent, or a full run, means no check.
   */
  readonly riskCheck?: PhaseRiskCheck;
  /**
   * The run's dispatch scheduler (`src/dispatch/scheduler.ts`): each provider attempt takes a slot of its provider and gives it back when the
   * provider call ends. Absent means no slot is taken, exactly as before.
   */
  readonly scheduler?: Scheduler;
  /**
   * `providers.fallback`. "auto": a turn that failed with cli_missing, auth or rate_limit is run once more on a backup provider from the scheduler's
   * pool, as a new attempt in the same slot, with a takeover note (`takeover-note.ts`). A builder or fix turn never moves onto a reviewer's
   * provider; a reviewer or spec-fix turn moves only to a provider that wrote no builder turn in the phase. At most once per slot and purpose.
   * Absent or "off" = no fallback, exactly as before. Has no effect without `scheduler`.
   */
  readonly fallback?: "off" | "auto";
  /**
   * `providers.maxRunTokens`: the same value the scheduler's `tokenCap` was built with. Names the cap in the stop message and switches on the
   * per-turn usage record (and its warning). Absent = no cap: nothing is recorded and nothing changes.
   */
  readonly maxRunTokens?: number;
  /**
   * The run's usage-limit gate. A turn that meets the limit of the account ends the run as the token cap does (RUN_HALTED, a reason of its own), and no new
   * turn starts once the gate has a limit. Absent = only this run's own turns are looked at.
   */
  readonly limitGate?: UsageLimitGate;
  /**
   * SW5 combine review (`RunConfig.reviewer_only`): the verified combine record of the merge commit. It is the reviewer's `prev` record (the
   * continuity checks run against it) and the base of the reviewer's diff. Required for a reviewer_only run, refused without it; ignored when
   * `reviewer_only` is not set. Only `sealCombineSeed` (`combine-record.ts`) makes one.
   */
  readonly combineSeed?: VerifiedCombineRecord;
  /** SW5 combined review: the paths of the parts' `After joining:` lines. A change of them by the repair turn is marked as expected for the reviewer. Absent = none. */
  readonly afterJoining?: readonly string[];
  /**
   * SW5 combined review: the providers that wrote parts of this phase in other run ids (their worktrees), which this run's ledger does not show. A
   * reviewer fallback never lands on one of them, and a reviewer on one of them is warned as reviewing its own work. Absent or empty = no change.
   */
  readonly extraWriterProviders?: readonly ProviderId[];
  /**
   * The models those providers wrote the parts with (null: the tool's own default). A reviewer on another model of the same provider does not review its own
   * work, so it is not warned. Absent, or absent for a provider: not known, and the warning stays.
   */
  readonly extraWriterModels?: WriterModels;
  /**
   * SW5 parts: the part this run builds and its worktree, named in the takeover note of a fallback (`takeover-note.ts`). Absent = the note is
   * exactly as before.
   */
  readonly partLabel?: PartLabel;
  /**
   * `build.parallel.overlapReview`: this run is the early review of ONE part, a reviewer-only run (`RunConfig.reviewer_only`) in the part's worktree. `seed`
   * is the part's last builder record (`sealPartSeed`), the reviewer's `prev` record, and `base` is the commit the part started from, where the reviewer's
   * diff starts. The reviewer is told it reads this part only, changes no file, and writes no next-phase spec. Absent = no change. Not with `combineSeed`.
   */
  readonly partReview?: { readonly seed: VerifiedPartRecord; readonly base: string; readonly letter: string; readonly files?: readonly string[] };
  /**
   * `build.parallel.partReviewers`, combined review only: every part had its own reviewer, so this review is the short seam check (see `SeamCheck`).
   * Absent = the full combined review.
   */
  readonly seamCheck?: SeamCheck;
  /**
   * `build.parallel.overlapReview`, combined review only: a paragraph added to the reviewer's prompt that says which parts were already reviewed early
   * and what the combined review must still cover. Absent = the prompt is as before.
   */
  readonly combinedReviewNote?: string;
  /**
   * `build.parallel.tailOverlap`, combined review only, with a `seamCheck` that is `verified` and `suiteDeferred`: the turn is the narrowed one (it writes
   * the next phase's spec and its hand-over record and reads no code), so the suite gate starts on the merge beside it and its result is applied once the
   * turn has ended, by the rules `build.reviewDuringSuite` uses. Absent = the suite runs before the turn, as before.
   */
  readonly tailOverlap?: boolean;
  /**
   * `build.parallel.handover: "code"`, combined review only, with a `seamCheck` that is `verified`: the facts Harnessify established before the turn
   * (`gatherHandoverFacts`). The hand-over record of the turn is then written in code. In the last phase the whole turn is done in code and no provider is
   * called; in any other phase the provider is asked for the next spec only. A fact or a commit that fails makes the turn run as it did before, and
   * `onHandover` says so. Absent = the turn writes its own record, as before.
   */
  readonly handover?: HandoverPlan;
  /** What a benchmark reads about the hand-over turn: `handover_fallback` (why the code gave up) and `handover_turn` (which kind of turn ran, how long, how long its prompt). Absent = nothing is reported. */
  readonly onHandover?: (event: "handover_fallback" | "handover_turn", data: Readonly<Record<string, unknown>>) => Promise<void>;
  /** Tests only: hooks inside the code-made turn (a kill before or after its commit). */
  readonly handoverHooks?: CodeTurnHooks;
}

/**
 * Thrown from inside `runTurnLoop` when the run's token cap is already reached before a NEW turn would start. `runDispatch` catches it and returns
 * `result`, which is the run's existing RUN_HALTED stop. The refused turn gets no ledger entry and never reaches its provider. A turn already
 * running is never stopped: its usage is only known after it ends (`src/osa/tokens.ts`), so the cap can refuse the next turn only.
 */
class TokenCapStop extends Error {
  readonly result: RunResult;
  readonly kind: "token_cap" | "usage_limit";
  constructor(message: string, result: RunResult, kind: "token_cap" | "usage_limit" = "token_cap") {
    super(message);
    this.result = result;
    this.kind = kind;
  }
}

function buildSpecFixNote(nextSpecPath: string, unmapped: readonly string[]): string {
  return (
    `SPEC MAPPING NOTICE: OSA checked ${nextSpecPath} against the locked PRD and these acceptance criteria are not mapped to any phase: ${unmapped.join(", ")}. ` +
    "Add them to the spec's 'Acceptance-criteria mapping' section, or to a later phase, and commit. Change nothing else."
  );
}

/**
 * The notice for the one bounded retry after a turn that ended without writing its hand-over
 * record (`MissingHandoffError`). The usual cause is the agent starting a long command in the
 * background and ending its turn to wait for it, so the note says to do the opposite. The failed
 * attempt's work is kept (see the soft rewind at the call site), and the note says so.
 */
function buildMissingHandoffNote(): string {
  return [
    "RETRY NOTICE: your prior attempt ended without writing its hand-over record, so OSA could not " +
      "continue. This session is headless: nobody will resume you after you stop.",
    "Do not start a command in the background and end your turn to wait for it. Run it in the " +
      "foreground, or run a narrower one. Write the hand-over record before you stop, even when the " +
      "work is only partly done.",
    "Whatever the failed attempt already wrote is still in the working tree, uncommitted; check it " +
      "and carry on from it rather than starting again.",
  ].join("\n");
}

/**
 * The notice for the one bounded repair re-ask after a turn wrote a hand-over record that failed validation. It names the exact problem
 * (the validator's own message, so the field is spelled out) and says to rewrite the record, not to redo the work.
 */
export function buildInvalidHandoffNote(problem: string): string {
  return [
    "RETRY NOTICE: your prior attempt wrote a hand-over record that OSA could not accept, so the turn was not finished. The work itself is kept.",
    `The record was rejected with: ${problem.trim()}`,
    "Write a complete, corrected hand-over record at the path above, with EVERY required field: " +
      'for example, "halt": null is required when the status is "completed" or "blocked" (omitting the key is an error). ' +
      "Do not redo the work: check what is in the working tree, fix only what is missing, commit, and write the record before you stop.",
  ].join("\n");
}

/**
 * How long to wait before each re-run of a turn that was cut off by a network drop or a provider-side outage (see
 * {@link isNetworkFailure}). The length is the number of re-runs. About five minutes in all: long enough to ride out a Wi-Fi blip or a gateway
 * hiccup, short enough that a real, lasting outage still stops the run with its plain message.
 */
const NETWORK_RETRY_DELAYS_MS: readonly number[] = [30_000, 90_000, 180_000];

/** True for a turn failure the classifier labelled `network`: the provider could not be reached, which says nothing about the work. */
function isNetworkFailure(failure: unknown): boolean {
  const details = (failure as { details?: Record<string, unknown> } | null | undefined)?.details;
  return details?.["failureKind"] === "network";
}

/**
 * The notice for a re-run after a network/provider outage cut a turn short. Whatever the cut-off attempt had already written is kept in the
 * working tree (see the soft rewind at the call site), so the agent is told to check it and carry on.
 */
function buildNetworkRetryNote(): string {
  return [
    "RETRY NOTICE: your prior attempt was cut off by a network or provider outage before it could finish; it was not a problem with your work.",
    "Whatever it already wrote is still in the working tree, uncommitted; check it and carry on from it rather than starting again. " +
      "Write the hand-over record before you stop.",
  ].join("\n");
}

function buildRetryNote(verdict: ContinuityVerdict, resumed = false): string {
  const lines: string[] = [
    `RETRY NOTICE: your prior attempt's output did not pass OSA's deterministic ` +
      `continuity checks (verdict: ${verdict.verdict}). Failing checks:`,
  ];
  for (const check of verdict.checks) {
    if (!check.passed) {
      lines.push(`  - ${check.id}: ${check.detail}`);
    }
  }
  lines.push("Address these specific issues in this attempt; do not repeat the same mistake.");
  // Told explicitly because the agent can otherwise observe it and draw the wrong conclusion. The
  // retry is dispatched only after `runTurnLoop` has hard-reset the repository to the last
  // known-good commit, so the failed attempt's commit is genuinely absent from `git log` by the
  // time this agent could look. Without this line, an agent that does inspect history sees a repo
  // with no trace of the work this very notice is critiquing -- and might "helpfully" try to revert
  // or fix up a commit that no longer exists, or conclude the notice is stale and ignore it.
  if (resumed) {
    lines.push(
      "The repository has already been reset to where the resumed turn started, so the failed attempt's own " +
        "changes and commits no longer exist -- do not try to revert or repair them. The work from before the " +
        "interruption is kept. Start from the current state and do the work again, correctly.",
    );
    return lines.join("\n");
  }
  lines.push(
    "The repository has already been reset to the last known-good commit, so the failed attempt's " +
      "changes and commits no longer exist -- do not try to revert or repair them. Start from the " +
      "current state and do the work again, correctly.",
  );
  return lines.join("\n");
}

interface BuildPromptInput {
  readonly slot: TurnPlan;
  readonly specRepoRelPath: string;
  readonly handoffAbsPath: string;
  /** Repo-relative path to loopr's `baby_prd.md` for this build (PHASE_4_SPEC.md §6.4, new). */
  readonly babyPrdRepoRelPath: string;
  /** Repo-relative path to loopr's `context.md` for this build (PHASE_4_SPEC.md §6.4, new). */
  readonly contextRepoRelPath: string;
  readonly prevRecord: HandoffRecord | null;
  readonly diff: string | null;
  /** The reviewer's expected next-artifact path; unused for an executor slot (PHASE_4_SPEC.md §6.4, new). */
  readonly nextArtifactPath: string;
  /** `RunConfig.is_final_phase`; unused for an executor slot (PHASE_4_SPEC.md §6.4, new). */
  readonly isFinalPhase: boolean;
  readonly retryNote: string | null;
  /**
   * This build's own customized loopr Step 11/12 prompt content for `slot.archetype`, already
   * sanitized via `sanitizeProjectRolePrompt` -- or `null` when the corresponding `RunConfig`
   * path (`executor_prompt_path`/`reviewer_prompt_path`) was not supplied for this run.
   */
  readonly roleTaskInstructions: string | null;
  /** An executor slot's place in the phase (which builder turn, and whether the spec is split); unused for the reviewer slot. */
  readonly builder: BuilderAssignment;
  /** Where this turn may write its optional self-report of test runs (`src/osa/measurements.ts`). */
  readonly testReportAbsPath: string;
  readonly suiteResult: SuiteReview | null;
  /** `build.testScope` of this phase (`RunConfig.test_scope`); absent = "full". */
  readonly testScope?: TestScope;
  /** True for a combined review (`reviewer_only`): the reviewer is told the diff is the combined work of several parts. */
  readonly combinedWork: boolean;
  /** `build.parallel.overlapReview`: the letter of the part this early review reads. Absent = not an early review. */
  readonly partReviewLetter?: string;
  /** `build.parallel.partReviewers`: set (with `partReviewLetter`) = this is the reviewer of that part, which may fix the declared files. */
  readonly partReviewerFiles?: readonly string[];
  /** `build.parallel.partReviewers`: this combined review is the short seam check. Absent = the full combined review. */
  readonly seamCheck?: SeamCheck;
  /** `build.parallel.overlapReview`: what the combined review is told about the parts already reviewed. Absent = nothing. */
  readonly combinedReviewNote?: string;
  /** The turn's own run id, named in a part's builder prompt only. */
  readonly runId: string;
  /** How the phase was assigned, for the reviewer; unused for an executor slot. */
  readonly assignment: ReviewedAssignment;
  /** The next phase's shape, for the reviewer's next-spec instructions; unused for an executor slot. */
  readonly nextPhaseShape: Pick<PhaseShape, "parts" | "requireFiles" | "maxParts" | "balanced" | "secondCut">;
  /** `agents.reviewer.style` of the phase; unused for an executor slot. */
  readonly reviewerStyle: ReviewerStyle;
}

/** The reviewer style of a phase: the one the run was given, else the default ("adversarial"). */
function reviewerStyleOf(config: RunConfig): ReviewerStyle {
  return config.reviewer_style ?? DEFAULT_REVIEWER_STYLE;
}

/**
 * Reads the `DEFECT:` lines and `NO DEFECTS FOUND` out of an adversarial reviewer's record and logs one `reviewer_defects` event. Counts, files and criterion
 * numbers only: the failing inputs stay in the record's own text (work_done, open_questions), which is unchanged. Never affects the run.
 */
function reportReviewerDefects(config: RunConfig, turnIndex: number, provider: ProviderId, record: HandoffRecord, partLetter: string | undefined): void {
  try {
    const found = parseReviewFindings([record.work_done, ...record.open_questions]);
    const clean = (text: string): string => text.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200);
    const unique = (values: readonly string[]): string[] => [...new Set(values.filter((v) => v !== "").map(clean))].slice(0, 20);
    const verdict = found.defects.length > 0 ? "defects" : found.noDefectsFound ? "none" : "unreported";
    liveEmit("reviewer_defects", {
      phase: config.phase,
      run_id: config.run_id,
      turn_index: turnIndex,
      provider,
      ...(partLetter !== undefined ? { part: partLetter } : {}),
      verdict,
      defects: found.defects.length,
      malformed: found.defects.filter((d) => !d.wellFormed).length,
      no_defects_found: found.noDefectsFound,
      // A field goes into the event only when the line had all four fields and the field looks like what it should be (a path without spaces, a short
      // criterion number such as `3` or `AC3`). A malformed line puts other text, perhaps the failing input, in these fields, so none of it is logged.
      files: unique(found.defects.filter((d) => d.wellFormed && /^[^\s|`"'<>*]{1,200}$/.test(d.file)).map((d) => d.file)),
      criteria: unique(found.defects.filter((d) => d.wellFormed && /^[A-Za-z]{0,3}-?\d{1,4}$/.test(d.criterion)).map((d) => d.criterion)),
    });
  } catch {
    // reading the reviewer's wording never breaks a run
  }
}

function buildPromptForSlot(input: BuildPromptInput): string {
  if (input.slot.archetype === "executor") {
    return buildExecutorPrompt({
      role: "executor",
      specRepoRelPath: input.specRepoRelPath,
      handoffAbsPath: input.handoffAbsPath,
      babyPrdRepoRelPath: input.babyPrdRepoRelPath,
      contextRepoRelPath: input.contextRepoRelPath,
      priorRecord: input.prevRecord,
      retryNote: input.retryNote,
      roleTaskInstructions: input.roleTaskInstructions,
      builder: input.builder,
      testReportAbsPath: input.testReportAbsPath,
      ...(input.testScope !== undefined ? { testScope: input.testScope } : {}),
      runId: input.runId,
    });
  }
  // The reviewer slot always has a non-null prevRecord and diff -- it is never the first slot in
  // planTurnSequence's fixed three-slot order (§6.1).
  return buildReviewerPrompt({
    specRepoRelPath: input.specRepoRelPath,
    handoffAbsPath: input.handoffAbsPath,
    babyPrdRepoRelPath: input.babyPrdRepoRelPath,
    contextRepoRelPath: input.contextRepoRelPath,
    priorRecord: input.prevRecord as HandoffRecord,
    diff: input.diff ?? "",
    expectedArtifactPath: input.nextArtifactPath,
    isFinalPhase: input.isFinalPhase,
    retryNote: input.retryNote,
    roleTaskInstructions: input.roleTaskInstructions,
    testReportAbsPath: input.testReportAbsPath,
    ...(input.testScope !== undefined ? { testScope: input.testScope } : {}),
    ...(input.suiteResult !== null ? { suiteResult: input.suiteResult } : {}),
    ...(input.combinedWork ? { combinedWork: true } : {}),
    ...(input.partReviewLetter !== undefined ? { partReviewLetter: input.partReviewLetter } : {}),
    ...(input.partReviewLetter !== undefined && input.partReviewerFiles !== undefined ? { partReviewer: { letter: input.partReviewLetter, files: input.partReviewerFiles } } : {}),
    ...(input.seamCheck !== undefined ? { seamCheck: input.seamCheck } : {}),
    ...(input.combinedReviewNote !== undefined ? { combinedReviewNote: input.combinedReviewNote } : {}),
    assignment: input.assignment,
    nextPhaseShape: input.nextPhaseShape,
    reviewerStyle: input.reviewerStyle,
  });
}

interface DispatchOneAttemptInput {
  readonly config: RunConfig;
  readonly deps: RunTurnDeps;
  readonly slot: TurnPlan;
  readonly turnIndex: number;
  readonly specRef: FileRef;
  readonly prevRecord: HandoffRecord | null;
  readonly diff: string | null;
  /** The reviewer's expected next-artifact path, computed once per run (PHASE_4_SPEC.md §6.4, new). */
  readonly nextArtifactPath: string;
  readonly retryNote: string | null;
  readonly projectNote?: string;
  /**
   * This build's own customized loopr Step 11/12 prompt content, sanitized and selected for
   * `slot.archetype` by the caller (`runTurnLoop` reads and sanitizes both paths at most once per
   * run, not once per attempt) -- or `null` when the run carries no such customization.
   */
  readonly roleTaskInstructions: string | null;
  /** {@link RunDispatchDeps.monitorOverride}, threaded through. */
  readonly monitorOverride?: RunDispatchDeps["monitorOverride"];
  /** The slot's position in `planTurnSequence(...)`; every retry of a slot reuses it. */
  readonly slotIndex: number;
  /** Whether the phase spec splits the work into a Part A and a Part B, read once per run. */
  readonly specPartSplit: boolean;
  /** How many parts the phase spec has, read once per run. Only used above 2, to hand every part to one of the two sequential builders. */
  readonly specPartCount: number;
  /** {@link RunDispatchDeps.sessionIdFn}, threaded through. */
  readonly sessionIdFn?: RunDispatchDeps["sessionIdFn"];
  /** Run this attempt without a provider session (the slot's provider rejected a caller-chosen id earlier). */
  readonly noSession?: boolean;
  /** Resume only: reopen this recorded session instead of creating one (mode is always "reopen"). */
  readonly reopenSession?: TurnSession;
  /** Resume only: where the turn first started, so the commits a cut-off attempt made are part of this attempt's record (`TurnRequest.reconcileFrom`). */
  readonly reconcileFrom?: string;
  /** The test-suite result the reviewer is told about (`buildReviewerPrompt`); null for an executor slot and for a run without a gate. */
  readonly suiteResult: SuiteReview | null;
  /** `"fix"` for the bounded fix turn after a failing suite run; written to the ledger entry. */
  readonly purpose?: "fix" | "spec_fix";
  /** {@link RunDispatchDeps.scheduler}, threaded through. */
  readonly scheduler?: Scheduler;
  /** Present only when the run has a token cap: this attempt's estimate is recorded on `scheduler`, and an estimate that cannot be measured is warned here. */
  readonly tokenWarnings?: string[];
  /** SW5 parts: the part's name, written to this attempt's ledger entry as `part`. Absent = no `part` field, as before. */
  readonly partName?: string;
  /** SW5 parts: the part this worktree builds (letter and declared files). Absent = the first/second-builder prompt wording, unchanged. */
  readonly part?: BuilderPart;
  /**
   * Called once the provider slot is granted, before the turn runs. It throws `TokenCapStop` when a usage limit stopped the run, or when the cap
   * was reached while the turn waited; the slot is then released as not run and the entry is written `stopped`. Absent = no check.
   */
  readonly refuseAfterAcquire?: () => void;
  /** `build.parallel.overlapReview`: this attempt is the early review of the part with this letter (see `RunDispatchDeps.partReview`). */
  readonly partReviewLetter?: string;
  /** `build.parallel.partReviewers`: the files the reviewer of this part may fix (see `RunDispatchDeps.partReview`). */
  readonly partReviewerFiles?: readonly string[];
  /** `build.parallel.partReviewers`: this attempt is the short seam check of a combined review (see `RunDispatchDeps.seamCheck`). */
  readonly seamCheck?: SeamCheck;
  /** `build.parallel.handover: "code"`: this attempt's hand-over record is written in code (see `RunDispatchDeps.handover`). */
  readonly handover?: { readonly mode: HandoverMode; readonly facts: HandoverFacts; readonly hooks?: CodeTurnHooks };
  /** `build.parallel.overlapReview`: the paragraph the combined review is told about the parts already reviewed (see `RunDispatchDeps.combinedReviewNote`). */
  readonly combinedReviewNote?: string;
}

/** The ledger state of a finished attempt: `stopped` for a watchdog stop, `completed` only for a completed record, else `failed`. */
function finishedTurnState(failureKind: unknown, completed: boolean): TurnState {
  if (completed) return "completed";
  return failureKind === "stalled" || failureKind === "ceiling" ? "stopped" : "failed";
}

/** The no-progress stop a failed turn ended with, as a field to spread into a failed {@link RunResult}; nothing for any other failure. */
function noProgressField(failure: unknown): { readonly noProgress?: NoProgressStop } {
  const stop = (failure as { readonly details?: Record<string, unknown> } | null | undefined)?.details?.["stop"] as ProcessStop | undefined;
  return stop?.noProgress !== undefined ? { noProgress: stop.noProgress } : {};
}

function lastExecutorBefore(plan: readonly TurnPlan[], slotIndex: number): number {
  for (let index = slotIndex - 1; index >= 0; index -= 1) {
    if (plan[index]?.archetype === "executor") return index;
  }
  return -1;
}

/**
 * The seat that writes a combined review's one fix turn: the last executor slot of the full sequential plan, which wrote the diff under review,
 * with its index in that plan. Null when the plan has no executor.
 */
function combinedFixSeat(config: RunConfig): { readonly slot: TurnPlan; readonly index: number } | null {
  const full = planTurnSequence({ ...config, reviewer_only: false });
  const index = full.map((slot) => slot.archetype).lastIndexOf("executor");
  const slot = full[index];
  return index === -1 || slot === undefined ? null : { slot, index };
}

/** The ledger fields the retry accounting reads. The fallback fields are optional so an older caller that passes only the first three still works. */
type LedgerAttempt = Pick<TurnLedgerEntry, "phase_run_id" | "slot_index" | "purpose"> & Partial<Pick<TurnLedgerEntry, "turn_index" | "provider" | "failure_kind">>;

/** The attempts of one phase run with the given `purpose` (none for an ordinary attempt), grouped by slot and oldest first. */
function attemptsBySlot(entries: readonly LedgerAttempt[], phaseRunId: string, purpose: "fix" | "spec_fix" | undefined): Map<number, LedgerAttempt[]> {
  const bySlot = new Map<number, LedgerAttempt[]>();
  for (const entry of entries) {
    if (entry.phase_run_id !== phaseRunId || entry.purpose !== purpose) continue;
    bySlot.set(entry.slot_index, [...(bySlot.get(entry.slot_index) ?? []), entry]);
  }
  for (const attempts of bySlot.values()) attempts.sort((a, b) => (a.turn_index ?? 0) - (b.turn_index ?? 0));
  return bySlot;
}

/**
 * True when `attempt` failed on a fallback kind and the next attempt of its slot ran on another provider: that next attempt is the fallback, so
 * `attempt` is the failed one it replaced. Neither is counted as a retry: the fallback is the slot's first real attempt.
 */
function isReplacedByFallback(attempt: LedgerAttempt | undefined, next: LedgerAttempt | undefined): boolean {
  if (attempt === undefined || next === undefined || typeof attempt.failure_kind !== "string") return false;
  return FALLBACK_KINDS.has(attempt.failure_kind) && next.provider !== attempt.provider;
}

/**
 * The slots whose continuity retry is already spent: a slot with more than one ordinary attempt (no `purpose`) for this phase run, not counting
 * an attempt that a fallback replaced. Derived from the ledger so a resumed phase cannot grant a second retry the budget no longer allows.
 */
export function slotsWithSpentRetry(entries: readonly LedgerAttempt[], phaseRunId: string): Set<number> {
  const spent = new Set<number>();
  for (const [slot, attempts] of attemptsBySlot(entries, phaseRunId, undefined)) {
    const counted = attempts.filter((attempt, i) => !isReplacedByFallback(attempt, attempts[i + 1])).length;
    if (counted > 1) spent.add(slot);
  }
  return spent;
}

async function continuityRetriesSpent(config: RunConfig): Promise<Set<number>> {
  const ledger = await readTurnLedger(config.repo_dir, config.ledger_run_id ?? config.run_id);
  return slotsWithSpentRetry(ledger?.entries ?? [], config.run_id);
}

/**
 * True when a fallback already ran for this slot and purpose in this phase run, in this process or an earlier one (the ledger is the record across
 * a resume).
 */
async function fallbackRanFor(config: RunConfig, slotIndex: number, purpose: "fix" | "spec_fix" | undefined): Promise<boolean> {
  const ledger = await readTurnLedger(config.repo_dir, config.ledger_run_id ?? config.run_id);
  const attempts = attemptsBySlot(ledger?.entries ?? [], config.run_id, purpose).get(slotIndex) ?? [];
  return attempts.some((attempt, i) => isReplacedByFallback(attempts[i - 1], attempt));
}

/**
 * The health a fallback picks from: the failed provider and the providers it must not move to (see `fallbackFor`) are not candidates.
 */
function fallbackHealth(failed: ProviderId, excluded: readonly ProviderId[]): ProviderHealth {
  const health: ProviderHealth = {};
  health[failed] = "unhealthy";
  for (const provider of excluded) health[provider] = "unhealthy";
  return health;
}

/** Notes that are present, joined into one retry note. */
function joinNotes(...notes: readonly (string | null)[]): string | null {
  const present = notes.filter((note): note is string => note !== null);
  return present.length > 0 ? present.join("\n\n") : null;
}

/** True when this phase already had its one fix turn, in this process or in an earlier one (the ledger is the record across a resume). */
async function fixTurnRan(config: RunConfig): Promise<boolean> {
  const ledger = await readTurnLedger(config.repo_dir, config.ledger_run_id ?? config.run_id);
  return (ledger?.entries ?? []).some((entry) => entry.phase_run_id === config.run_id && entry.purpose === "fix");
}

async function specFixRan(config: RunConfig): Promise<boolean> {
  const ledger = await readTurnLedger(config.repo_dir, config.ledger_run_id ?? config.run_id);
  return (ledger?.entries ?? []).some((entry) => entry.phase_run_id === config.run_id && entry.purpose === "spec_fix");
}

/** The part the builder prompt names: only when the label carries both the part's letter and its declared files (SW5 parts). Never set for a sequential run. */
function builderPartOf(label: PartLabel | undefined): BuilderPart | undefined {
  return label?.letter !== undefined && label.files !== undefined ? { letter: label.letter, files: label.files, ...(label.afterJoining !== undefined ? { afterJoining: label.afterJoining } : {}), ...(label.specFocus !== undefined ? { specFocus: label.specFocus } : {}) } : undefined;
}

function failureKindOf(err: unknown): string | null {
  if (err === null || err === undefined) return null;
  const kind = (err as { details?: Record<string, unknown> }).details?.["failureKind"];
  if (typeof kind === "string") return kind;
  return err instanceof Error ? err.name : "unknown";
}

/** `{ head_after: HEAD }` for a ledger entry that is being closed, or nothing when HEAD cannot be read (the entry then says nothing about it). */
function headAfterField(repoDir: string): Promise<{ head_after?: string }> {
  // Read outside the cancel scope: a run cancelled after its turn committed has an aborted scope, which refuses every process (git reads too), so
  // the entry would close without `head_after` and the resume could not prove the turn's commit. The child is already dead; this only reads.
  return outsideCancelScope(async () => {
    try {
      return { head_after: await revParse(repoDir, "HEAD") };
    } catch {
      return {};
    }
  });
}

/** The commits made since `headBefore`, read outside the cancel scope for the reason `headAfterField` gives. */
function commitsSince(repoDir: string, headBefore: string): Promise<string[]> {
  return outsideCancelScope(async () => {
    try {
      return [...(await commitsBetween(repoDir, headBefore, await revParse(repoDir, "HEAD")))];
    } catch {
      return [];
    }
  });
}

/**
 * True when the provider refused the session id it was given and the attempt left HEAD and the working tree exactly as they were before the
 * spawn. Compared with a fingerprint taken just before the spawn rather than with a clean tree: on resume the tree already holds the cut-off
 * turn's uncommitted files.
 */
async function rejectedSessionMadeNoWork(repoDir: string, headBefore: string, fingerprintBefore: string | null, failure: unknown): Promise<boolean> {
  const details = (failure as { details?: Record<string, unknown> } | null | undefined)?.details;
  if (details?.["sessionRejected"] !== true || fingerprintBefore === null) return false;
  return outsideCancelScope(async () => {
    try {
      return (await revParse(repoDir, "HEAD")) === headBefore && (await workingTreeFingerprint(repoDir, [OSA_DIR_NAME])) === fingerprintBefore;
    } catch {
      return false;
    }
  });
}

/** What the ledger-side request of a turn Harnessify does itself carries as its prompt: nothing is sent anywhere. */
const HANDOVER_CODE_TURN_PROMPT = "No provider is called for this turn: Harnessify writes BUILD_COMPLETE.md and the hand-over record itself, from the git history and the parts' own records (build.parallel.handover).";

/** The next phase's shape, for the reviewer's next-spec instructions, from the fields the run config carries. Pure. */
export function nextPhaseShapeOf(config: RunConfig): Pick<PhaseShape, "parts" | "requireFiles" | "maxParts" | "balanced" | "secondCut"> {
  return {
    parts: config.next_phase_single_part === true ? 1 : 2,
    requireFiles: config.next_phase_files_required === true,
    ...(config.next_phase_max_parts !== undefined && config.next_phase_single_part !== true ? { maxParts: config.next_phase_max_parts } : {}),
    ...(config.next_phase_balanced === true && config.next_phase_files_required === true && config.next_phase_single_part !== true ? { balanced: true } : {}),
    ...(config.next_phase_second_cut === true && config.next_phase_files_required === true && config.next_phase_single_part !== true ? { secondCut: true } : {}),
  };
}

/** The model a turn on this seat is started with; null is the tool's own default. */
const modelOfSlot = (config: RunConfig, slot: TurnPlan): string | null => slot.model ?? config.model_overrides?.[slot.provider] ?? null;

async function dispatchOneAttempt(input: DispatchOneAttemptInput) {
  const { config, slot, turnIndex } = input;
  const resolved = resolveTurnLimits({ timeoutMs: config.turn_timeout_ms, stallMs: config.turn_stall_ms });
  const o = input.monitorOverride;
  const limits = {
    ceilingMs: o?.ceilingMs ?? resolved.ceilingMs,
    stallMs: o?.stallMs ?? resolved.stallMs,
    pollMs: o?.pollMs ?? resolved.pollMs,
  };
  // Only a window the config (or a test) sets is passed on: absent, the turn resolves the default itself (see `resolveNoProgressWindows`).
  const noProgress = noProgressSettings(config, o);
  const tier = getRole(slot.archetype).tier;
  const modelOverride = modelOfSlot(config, slot);
  const handoffAbsPath = handoffPath(config.repo_dir, config.run_id, config.phase, turnIndex, slot.archetype, slot.provider);
  // A light phase has one builder turn (a part's worktree is never light), so that turn is assigned the whole phase, on retries and fixes too.
  const sole = config.process_level === "light" && input.part === undefined;
  const handoverCode = input.handover?.mode === "code";
  const nextPhaseShape = nextPhaseShapeOf(config);
  const handoverPrompt: string | null =
    input.handover?.mode === "code"
      ? HANDOVER_CODE_TURN_PROMPT
      : input.handover?.mode === "record" && input.seamCheck !== undefined
        ? buildHandoverSpecPrompt({
            specRepoRelPath: config.spec_path,
            babyPrdRepoRelPath: config.baby_prd_path,
            contextRepoRelPath: config.context_path,
            expectedArtifactPath: input.nextArtifactPath,
            nextPhaseShape,
            roleTaskInstructions: input.roleTaskInstructions,
            seamCheck: input.seamCheck,
            written: renderFactsForPrompt(input.handover.facts),
            retryNote: input.retryNote,
          })
        : null;
  const slotPrompt =
    handoverPrompt ??
    buildPromptForSlot({
    slot,
    specRepoRelPath: config.spec_path,
    handoffAbsPath,
    babyPrdRepoRelPath: config.baby_prd_path,
    contextRepoRelPath: config.context_path,
    prevRecord: input.prevRecord,
    diff: input.diff,
    nextArtifactPath: input.nextArtifactPath,
    isFinalPhase: config.is_final_phase,
    retryNote: input.retryNote,
    roleTaskInstructions: input.roleTaskInstructions,
    builder: {
      position: input.slotIndex === 0 ? "first" : "second",
      partSplit: input.specPartSplit,
      ...(input.specPartCount > 2 ? { partCount: input.specPartCount } : {}),
      ...(sole ? { sole: true } : {}),
      ...(input.part !== undefined
        ? { part: { ...input.part, ...(config.part_plan !== undefined ? { secondPass: config.part_plan.second_pass } : {}) } }
        : {}),
      ...(input.slotIndex > 0 && input.prevRecord?.status === "blocked" ? { carriedOver: unfinishedItemsOf(input.prevRecord) } : {}),
    },
    testReportAbsPath: agentTestReportPath(config.repo_dir, config.run_id, config.phase, turnIndex, slot.archetype, slot.provider),
    suiteResult: input.suiteResult,
    ...(config.test_scope !== undefined ? { testScope: config.test_scope } : {}),
    combinedWork: config.reviewer_only === true && input.partReviewLetter === undefined,
    ...(input.partReviewLetter !== undefined ? { partReviewLetter: input.partReviewLetter } : {}),
    ...(input.partReviewerFiles !== undefined ? { partReviewerFiles: input.partReviewerFiles } : {}),
    ...(input.seamCheck !== undefined ? { seamCheck: input.seamCheck } : {}),
    ...(input.combinedReviewNote !== undefined ? { combinedReviewNote: input.combinedReviewNote } : {}),
    runId: config.run_id,
    assignment: { sole, partSplit: input.specPartSplit, ...(input.specPartCount > 2 ? { partCount: input.specPartCount } : {}) },
    nextPhaseShape,
    reviewerStyle: reviewerStyleOf(config),
    });
  const prompt = input.projectNote === undefined ? slotPrompt : `${slotPrompt}\n\n${input.projectNote}`;
  const req: TurnRequest = {
    runId: config.run_id,
    phase: config.phase,
    turnIndex,
    archetype: slot.archetype,
    provider: slot.provider,
    tier,
    modelOverride,
    repoDir: config.repo_dir,
    specRef: input.specRef,
    priorRecord: input.prevRecord,
    prompt,
    timeoutMs: limits.ceilingMs,
    monitor: { stallMs: limits.stallMs, pollMs: limits.pollMs, ...noProgress },
    babyPrdPath: config.baby_prd_path,
    contextPath: config.context_path,
    // An early review of one part writes no next-phase spec: the combined review does.
    expectedArtifactPath: slot.archetype === "reviewer" && input.partReviewLetter === undefined ? input.nextArtifactPath : null,
    // [DET] PHASE_10_SPEC.md §6.2: `chat_log_id ?? run_id` under `run`; a `drive` unconditionally
    // sets `chat_log_id` to its own `driver_run_id` so a whole multi-phase drive lands in one file.
    chatLogId: config.chat_log_id ?? config.run_id,
    chatLogGitignored: config.chat_log_gitignored,
    ...(input.reconcileFrom !== undefined ? { reconcileFrom: input.reconcileFrom } : {}),
    ...(slot.archetype === "reviewer" && reviewerStyleOf(config) === "adversarial" ? { setAsideScratch: true } : {}),
  };

  // The turn is recorded, flushed to disk, BEFORE its provider is spawned, so a crash at any later point leaves its slot, session id and
  // starting commit behind for resume. A failed write is not swallowed: a turn must never run unrecorded.
  const support = sessionSupportFor(slot.provider);
  const session: TurnSession | undefined =
    input.reopenSession !== undefined
      ? { id: input.reopenSession.id, mode: "reopen" }
      : support.kind === "caller-chosen" && support.idFormat !== null && input.noSession !== true && !handoverCode
        ? { id: (input.sessionIdFn ?? newSessionId)(support.idFormat), mode: "create" }
        : undefined;
  const ledgerRunId = config.ledger_run_id ?? config.run_id;
  const headBefore = await revParse(config.repo_dir, "HEAD");
  // How many builders really ran at once is read from these two times, so they are Harnessify's own: never `started_at` (taken before the wait for a slot)
  // and never what the model writes in its record. Only a part's builder turn has them; every other entry is written as before.
  const builderClock: { slot_granted_at: string | null; process_ended_at: string | null } | null =
    input.partName !== undefined && slot.archetype === "executor" ? { slot_granted_at: null, process_ended_at: null } : null;
  const entry: TurnLedgerEntry = {
    phase: config.phase,
    phase_run_id: config.run_id,
    ...(input.partName !== undefined ? { part: input.partName } : {}),
    turn_index: turnIndex,
    slot_index: input.slotIndex,
    archetype: slot.archetype,
    provider: slot.provider,
    model: modelOverride,
    session: { support: support.kind, id: session?.id ?? null, mode: session?.mode ?? "none" },
    state: "started",
    head_before: headBefore,
    ...(input.reconcileFrom !== undefined ? { reconcile_from: input.reconcileFrom } : {}),
    ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
    commits: [],
    handoff_path: toRepoRelPosix(config.repo_dir, handoffAbsPath),
    failure_kind: null,
    started_at: new Date().toISOString(),
    ended_at: null,
    ...builderClock,
  };
  await upsertTurnLedgerEntry(config.repo_dir, ledgerRunId, entry);
  const sessionReq: TurnRequest = session !== undefined ? { ...req, session } : req;
  // Only an attempt whose refusal can be retried needs the "did it change anything" baseline: a reopen, or an OpenCode create.
  const retryableRefusal = session !== undefined && (session.mode === "reopen" || slot.provider === "opencode-cli");
  const fingerprintBefore = retryableRefusal ? await workingTreeFingerprint(config.repo_dir, [OSA_DIR_NAME]).catch(() => null) : null;

  // With a token cap, each provider process of this turn is recorded by the token estimate (`src/osa/tokens.ts`), read once the turn has ended.
  const turnTokens = new TokenAccountant();
  const meteredDeps: RunTurnDeps =
    input.tokenWarnings === undefined
      ? input.deps
      : {
          ...input.deps,
          runProcessFn: async (o) => {
            const raw = await (input.deps.runProcessFn ?? runProcess)(o);
            turnTokens.recordProcess(o.command, o.stdin, raw, "turn");
            return raw;
          },
        };
  const turnDeps: RunTurnDeps =
    builderClock === null
      ? meteredDeps
      : {
          ...meteredDeps,
          runProcessFn: async (o) => {
            try {
              return await (meteredDeps.runProcessFn ?? runProcess)(o);
            } finally {
              builderClock.process_ended_at = new Date().toISOString();
            }
          },
        };
  let result: Awaited<ReturnType<typeof runTurn>>;
  let lease: Lease | undefined;
  try {
    // A turn Harnessify does itself calls no provider, so it takes no provider slot.
    lease = input.scheduler === undefined || handoverCode ? undefined : await input.scheduler.acquire(slot.provider);
    if (builderClock !== null) builderClock.slot_granted_at = new Date().toISOString();
    if (lease !== undefined && input.refuseAfterAcquire !== undefined) {
      try {
        input.refuseAfterAcquire();
      } catch (capErr) {
        lease.release(true);
        lease = undefined;
        throw capErr;
      }
    }
    const codeTurn = input.handover !== undefined ? codeTurnFor(input.handover.facts, input.handover.mode, input.handover.hooks) : undefined;
    result = await runTurn(sessionReq, { ...turnDeps, ...(input.partName !== undefined ? { livePart: input.partName } : {}), ...(codeTurn !== undefined ? { codeTurn } : {}) });
  } catch (err) {
    try {
      // A turn refused after its slot was granted never ran: it is `stopped` with no session, so a resume starts it in a new one.
      const notRun = err instanceof TokenCapStop;
      const closing: Pick<TurnLedgerEntry, "state" | "failure_kind" | "session"> = notRun
        ? { state: "stopped", failure_kind: err.kind, session: { support: support.kind, id: null, mode: "none" } }
        : { state: "failed", failure_kind: failureKindOf(err), session: entry.session };
      await upsertTurnLedgerEntry(config.repo_dir, ledgerRunId, {
        ...entry,
        ...closing,
        ...(await headAfterField(config.repo_dir)),
        commits: await commitsSince(config.repo_dir, headBefore),
        ended_at: new Date().toISOString(),
        ...builderClock,
      });
    } catch {
      // The turn's own error is the one to report; the entry then stays `started`, which resume treats as unfinished.
    }
    throw err;
  } finally {
    lease?.release();
  }
  // The turn's usage is recorded once it has ended, whatever its outcome. An estimate that was not measured is never recorded as a number.
  if (input.tokenWarnings !== undefined && input.scheduler !== undefined && !handoverCode) {
    const measured = turnTokens.breakdown();
    if (measured.calls > 0) input.scheduler.recordUsage(measured.total);
    else input.tokenWarnings.push(`Token usage for turn ${String(turnIndex)} could not be measured, so the run token cap may not hold.`);
  }
  const completed = result.outcome.ok && result.record?.status === "completed";
  const rejectedWithoutWork = !result.outcome.ok && retryableRefusal && (await rejectedSessionMadeNoWork(config.repo_dir, headBefore, fingerprintBefore, result.outcome.failure));
  // An ok outcome whose record says blocked/halted is a failed attempt with no error object; its record status names it.
  const failureKind = completed ? null : rejectedWithoutWork ? "session_rejected" : result.outcome.ok ? (result.record?.status ?? null) : failureKindOf(result.outcome.failure);
  const stoppedForNoProgress = completed || result.outcome.ok ? undefined : noProgressField(result.outcome.failure).noProgress;
  if (stoppedForNoProgress !== undefined) {
    // The reason a turn was stopped although its children looked busy: logged on its own, with the window that ran out and the processes that were killed.
    liveEmit("turn_no_progress", {
      turn_index: turnIndex,
      role: slot.archetype,
      provider: slot.provider,
      part: input.partName ?? null,
      cause: stoppedForNoProgress.cause,
      setting: stoppedForNoProgress.setting,
      window_ms: stoppedForNoProgress.windowMs,
      since_ms: stoppedForNoProgress.sinceMs,
      killed_pids: stoppedForNoProgress.pids,
      last_progress: stoppedForNoProgress.lastProgress === null ? null : { kind: stoppedForNoProgress.lastProgress.kind, at: new Date(stoppedForNoProgress.lastProgress.at).toISOString(), detail: firstLine(stoppedForNoProgress.lastProgress.detail) },
      what: "the turn's process group and the descendants it had were killed; the turn is stopped and can be run again",
    });
  }
  if (!completed) liveEmit("turn_failed", { turn_index: turnIndex, role: slot.archetype, provider: slot.provider, reason: failureKind ?? "unknown", error: firstLine(result.outcome.failure?.message ?? `the turn's record said ${failureKind ?? "not completed"}`) });
  await upsertTurnLedgerEntry(config.repo_dir, ledgerRunId, {
    ...entry,
    state: finishedTurnState(failureKind, completed),
    ...(await headAfterField(config.repo_dir)),
    commits: result.record !== null ? [...result.record.repo.commits] : await commitsSince(config.repo_dir, headBefore),
    failure_kind: failureKind,
    ended_at: new Date().toISOString(),
    ...builderClock,
  });
  return { req: sessionReq, result, sessionRejected: rejectedWithoutWork, sessionMode: session?.mode ?? null, headBefore };
}

/** The unfinished items a blocked first builder hands to the second one: its next steps, else what it wrote about the item it could not do. */
function unfinishedItemsOf(prev: HandoffRecord): string {
  return prev.next_steps.length > 0 ? prev.next_steps.join("; ") : prev.work_done;
}

function nonCompleteSummary(
  turnIndex: number,
  slot: TurnPlan,
  status: "blocked" | "halted" | "failed",
  retried: boolean,
): TurnAttemptSummary {
  return { turnIndex, archetype: slot.archetype, provider: slot.provider, status, continuityVerdict: null, retried };
}

/**
 * [DET] The extended preflight check (§6.5 step 1; PHASE_4_SPEC.md §6.4 extends it with two more
 * checks of the identical shape): the ordinary `runPreflight()` (Phase 1, unchanged) plus
 * readability checks on `config.spec_path`, `config.baby_prd_path`, and `config.context_path`,
 * plus the same check on `config.executor_prompt_path`/`config.reviewer_prompt_path` whenever
 * either is supplied (both optional -- unset means "no check", not "must be absent"), all folded
 * into the same "is everything this run needs actually present and healthy" concept rather than a
 * new exit code.
 */
async function runExtendedPreflight(
  config: RunConfig,
  preflightFn: typeof runPreflight,
): Promise<{ ok: boolean; problems: readonly string[] }> {
  const summary = await preflightFn(config.repo_dir);
  const problems: string[] = [...summary.problems];
  let ok = summary.ok;

  // Implements PHASE_11_SPEC.md §6.5. Aggregate health permits an unused third identity to be
  // unhealthy; a run may still only dispatch providers that are healthy for its own two slots.
  for (const [index, provider] of config.executor_providers.entries()) {
    const report = summary.providers.find((candidate) => candidate.provider === provider);
    if (report === undefined || report.problems.length > 0) {
      ok = false;
      const detail = report === undefined ? "no preflight report was returned" : report.problems.join(" ");
      problems.push(`executor_providers[${String(index)}] names ${provider}, which is not healthy: ${detail}`);
    }
  }

  const readabilityChecks: [string, string][] = [
    ["spec_path", config.spec_path],
    ["baby_prd_path", config.baby_prd_path],
    ["context_path", config.context_path],
  ];
  if (config.executor_prompt_path !== undefined) {
    readabilityChecks.push(["executor_prompt_path", config.executor_prompt_path]);
  }
  if (config.reviewer_prompt_path !== undefined) {
    readabilityChecks.push(["reviewer_prompt_path", config.reviewer_prompt_path]);
  }
  for (const [label, path] of readabilityChecks) {
    try {
      await sha256File(repoRelToAbs(config.repo_dir, path));
    } catch {
      ok = false;
      problems.push(`${label} "${path}" does not resolve to a readable file in "${config.repo_dir}".`);
    }
  }

  return { ok, problems };
}

/**
 * The top-level orchestrator: extended preflight, run lock, then the fixed three-slot turn loop
 * (planning, prompt assembly, spawn, ground-truth reconciliation, neutrality assertion, continuity
 * gating with exactly one bounded retry scoped to a non-`CONTINUED` verdict -- preceded by a hard
 * reset of the repository to the last known-good commit, see `runTurnLoop`'s retry path -- and halt
 * propagation). Implements PHASE_3_SPEC.md §6.5.
 */
export async function runDispatch(config: RunConfig, deps?: RunDispatchDeps): Promise<RunResult> {
  return afterApproval(() => dispatch(config, deps));
}

async function dispatch(config: RunConfig, deps?: RunDispatchDeps): Promise<RunResult> {
  // A combined review (reviewer_only) is refused before preflight, the lock or any turn, unless it has its verified combine record. A resume goes
  // through here too, so a resumed combined review is refused the same way.
  if (config.reviewer_only === true) {
    if (config.builder_only === true) {
      return { ok: false, exitCode: ExitCode.USAGE, turns: [], halt: null, problems: ["A run cannot be reviewer_only and builder_only at once. Nothing was run."], warnings: [] };
    }
    if (deps?.combineSeed === undefined && deps?.partReview === undefined) {
      throw new InternalError(
        `Phase ${String(config.phase)} is a combined review (reviewer_only), but it has no verified combine record to review against. Nothing was run.`,
        { phase: config.phase, runId: config.run_id },
      );
    }
    // A combined review cut off after its fix turn cannot be resumed: the fix's slot and turn counts would mix with the reviewer's (see planTurnResumeFromRunEntries).
    if (await fixTurnRan(config)) {
      return {
        ok: false,
        exitCode: ExitCode.RUN_HALTED,
        turns: [],
        halt: null,
        problems: ["A combined review that was cut off after its fix turn cannot be resumed; start the review again from the merge commit. Nothing was run."],
        warnings: [],
      };
    }
  }
  const preflight = await runExtendedPreflight(config, deps?.preflightFn ?? runPreflight);
  const inactiveOverrideWarnings = Object.keys(config.model_overrides ?? {})
    .filter((provider) => !(config.executor_providers as readonly string[]).includes(provider))
    .map((provider) => `model_overrides.${provider} is inert because ${provider} is not active for this run.`);
  if (!preflight.ok) {
    return { ok: false, exitCode: ExitCode.PREFLIGHT_FAILED, turns: [], halt: null, problems: preflight.problems, warnings: inactiveOverrideWarnings };
  }

  try {
    await acquireRunLock(config.repo_dir, config.run_id);
  } catch (err) {
    if (err instanceof LockHeldError) {
      return { ok: false, exitCode: ExitCode.LOCK_HELD, turns: [], halt: null, problems: [err.message], warnings: inactiveOverrideWarnings };
    }
    throw err;
  }

  const parallel: ParallelSuiteHolder = { current: null };
  // What a redo took away stays told, also when the run then stops over something else.
  const keptNotes: string[] = [];
  try {
    return await runTurnLoop(config, deps, inactiveOverrideWarnings, parallel, keptNotes);
  } catch (err) {
    if (err instanceof TokenCapStop) return err.result;
    if (err instanceof ForeignCommitsError || err instanceof NotResetError) return { ok: false, exitCode: err.exitCode, turns: [], halt: null, problems: [err.message], warnings: [...inactiveOverrideWarnings, ...keptNotes] };
    throw err;
  } finally {
    // A suite still running beside a review that ended early (a failed turn, a cancel) is stopped and waited for, so nothing outlives the run lock.
    await parallel.current?.stop();
    parallel.current = null;
    await releaseRunLock(config.repo_dir, config.run_id);
  }
}

/**
 * Reads and sanitizes `config.executor_prompt_path`/`config.reviewer_prompt_path` (this build's
 * own customized loopr Step 11/12 prompts) at most once per run -- never once per attempt, since
 * neither file changes across a run's turns or a continuity retry. `null` for either path that was
 * not supplied for this run, mirroring `RunConfig`'s own optional treatment of the two fields.
 */
async function readRoleTaskInstructions(config: RunConfig): Promise<{ executor: string | null; reviewer: string | null }> {
  async function readAndSanitize(repoRelPath: string | undefined): Promise<string | null> {
    if (repoRelPath === undefined) {
      return null;
    }
    const raw = await readFile(repoRelToAbs(config.repo_dir, repoRelPath), "utf8");
    return sanitizeProjectRolePrompt(raw);
  }
  const [executor, reviewer] = await Promise.all([
    readAndSanitize(config.executor_prompt_path),
    readAndSanitize(config.reviewer_prompt_path),
  ]);
  return { executor, reviewer };
}

/** Commits what a combined review's reviewer left uncommitted (never `.osa/`), as the sequential turn does, and returns the paths it committed. */
async function commitReviewerLeftovers(repoDir: string): Promise<string[]> {
  const before = await revParse(repoDir, "HEAD");
  await commitLeftovers(repoDir, "chore: commit the reviewer's leftover changes", [OSA_DIR_NAME]);
  return [...(await changedPathsNoRenames(repoDir, before, await revParse(repoDir, "HEAD")))];
}

/** The suite gate started beside a review (`build.reviewDuringSuite`): its result once it ends, and a way to stop it and wait for it. */
interface ParallelSuite {
  readonly settled: Promise<
    | { readonly ok: true; readonly verdict: SuiteVerdict; readonly startedAt: number; readonly endedAt: number }
    | { readonly ok: false; readonly error: unknown; readonly startedAt: number; readonly endedAt: number }
  >;
  stop(): Promise<void>;
}
interface ParallelSuiteHolder {
  current: ParallelSuite | null;
}

/** Starts `verify` in a cancel scope of its own that follows the run's: stopping it never stops the run, and cancelling the run stops it. */
function startParallelSuite(verify: () => Promise<SuiteVerdict>): ParallelSuite {
  const own = new AbortController();
  const parent = currentRunSignal();
  const follow = (): void => own.abort();
  if (parent?.aborted === true) own.abort();
  else parent?.addEventListener("abort", follow, { once: true });
  const startedAt = Date.now();
  const settled = runCancelScope(own.signal, verify).then(
    (verdict) => ({ ok: true as const, verdict, startedAt, endedAt: Date.now() }),
    (error: unknown) => ({ ok: false as const, error, startedAt, endedAt: Date.now() }),
  );
  void settled.finally(() => parent?.removeEventListener("abort", follow));
  return {
    settled,
    stop: async () => {
      own.abort();
      await settled;
    },
  };
}

async function runTurnLoop(
  config: RunConfig,
  deps: RunDispatchDeps | undefined,
  initialWarnings: readonly string[],
  parallel: ParallelSuiteHolder,
  keptNotes: string[],
): Promise<RunResult> {
  const adapters = deps?.adapters ?? ADAPTER_REGISTRY;
  const runProcessFn = deps?.runProcessFn;
  // A turn that is done again resets this branch only.
  const startedOn = await branchOn(config.repo_dir);

  const specSha256 = await sha256File(repoRelToAbs(config.repo_dir, config.spec_path));
  const specRef: FileRef = { path: config.spec_path, sha256: specSha256 };
  const specText = await readFile(repoRelToAbs(config.repo_dir, config.spec_path), "utf8");
  const specPartSplit = specHasPartSplit(specText);
  const specPartCount = specPartSplit ? specPartCountOf(specText) : 0;
  const nextArtifactPath = nextPhaseSpecPath(config.spec_path, config.phase, config.is_final_phase);
  const roleTaskInstructions = await readRoleTaskInstructions(config);

  const plan = planTurnSequence(config);
  const turns: TurnAttemptSummary[] = [];
  const warnings: string[] = [...initialWarnings];
  warnings.push(...(await kiroRunWarnings(plan.map((t) => t.provider), config.repo_dir, homedir())));
  let attemptCounter = 0;
  // A combined review starts from its combine record: the reviewer's prev record, and the base its diff starts from. Null for every other run.
  // An early review of one part (`build.parallel.overlapReview`) starts the same way, from the part's last builder record, with the diff from the part's base.
  const combineSeed: VerifiedCombineRecord | VerifiedPartRecord | null = config.reviewer_only === true ? (deps?.combineSeed ?? deps?.partReview?.seed ?? null) : null;
  let prevRecord: HandoffRecord | null = combineSeed;
  let firstTurnHeadBefore: string | null = deps?.combineSeed === undefined && deps?.partReview !== undefined && combineSeed !== null ? deps.partReview.base : (combineSeed?.repo.head_before ?? null);
  const gate = deps?.suiteGate;
  const tokenCap = deps?.maxRunTokens;
  const scheduler = deps?.scheduler;
  const builderPart = builderPartOf(deps?.partLabel);
  // Checked before every NEW turn (a fix, a retry or a fallback included), before its ledger entry and its provider slot. Turns already running are never stopped.
  const limitGate = deps?.limitGate ?? new UsageLimitGate();
  const limitStop = (l: UsageLimit): TokenCapStop => {
    const message = usageLimitMessage(l);
    return new TokenCapStop(message, { ok: false, exitCode: ExitCode.RUN_HALTED, turns: [...turns], halt: null, problems: [message], stopReason: message, warnings: [...warnings] }, "usage_limit");
  };
  /** A turn that met the usage limit, and that nobody takes over: the run ends here. Its entry in the ledger and its work stay, so it goes on from there. */
  const stopAtUsageLimit = (failure: unknown, index: number, slot: TurnPlan): void => {
    const l = limitGate.note(failure, true);
    if (l === null) return;
    turns.push(nonCompleteSummary(index, slot, "failed", false));
    throw limitStop(l);
  };
  const refuseIfCapReached = (index: number): void => {
    if (limitGate.hit !== null) throw limitStop(limitGate.hit);
    if (tokenCap === undefined || scheduler === undefined || !scheduler.capReached()) return;
    const message = `The run stopped before turn ${String(index)}: the token cap of ${String(tokenCap)} was reached.`;
    throw new TokenCapStop(message, { ok: false, exitCode: ExitCode.RUN_HALTED, turns: [...turns], halt: null, problems: [message], stopReason: message, warnings: [...warnings] });
  };
  const continuityRetried = await continuityRetriesSpent(config);
  let reviewerSuiteReview: SuiteReview | null = null;
  let reviewedVerdict: GateVerdictOtherThanFailure | null = null;
  // `build.parallel.tailOverlap`: set while the suite runs beside the narrowed turn, for the timings `applyParallelSuite` reports.
  let tailOverlapRun: { readonly turnStartedAt: number } | null = null;
  // `build.parallel.handover: "code"`: set once the code-made turn could not be done, so the model turn runs as it did before.
  let handoverGaveUp = false;
  // Set once the repair turn on joined work ran: what it did to test files, as git shows it, for the reviewer (`repair-tests.ts`).
  let repairNote: string | null = null;
  const joinedWork = deps?.combineSeed !== undefined && combineSeed !== null;
  const noteRepairedTests = async (from: string, to: string): Promise<void> => {
    try {
      const changed = await repairedTests({ repoDir: config.repo_dir, from, to, expected: deps?.afterJoining ?? [] });
      repairNote = repairedTestsNote(changed);
      const warning = repairedTestsWarning(config.phase, changed);
      if (warning !== null) warnings.push(warning);
      await deps?.onReviewDuringSuite?.("repair_changed_tests", {
        phase: config.phase,
        from,
        to,
        tests: changed.tests.map(({ path, change, added, removed, skipMarks, expected }) => ({ path, change, added, removed, skip_marks: skipMarks, expected })),
        other_files: changed.others.length,
      });
    } catch (err) {
      if (err instanceof RunCancelledError) throw err;
      // The list is never silently missing: the reviewer is told to make it.
      repairNote = `REPAIR AFTER JOINING: one repair turn ran on the joined work, and KStack could not list the test files it changed (${err instanceof Error ? err.message : String(err)}). List them yourself first (git diff --stat ${from} ${to}) and check that no test was deleted, switched off or made weaker.`;
    }
  };
  const handoverFacts = deps?.handover?.facts;
  /** The kind of hand-over turn this slot gets, or null for the turn as it was: only the reviewer of a combined review after a seam check made in code. */
  const handoverModeFor = (slot: TurnPlan): HandoverMode | null =>
    handoverFacts !== undefined && !handoverGaveUp && slot.archetype === "reviewer" && combineSeed !== null && deps?.seamCheck?.verified !== undefined && handoverFacts.phase === config.phase && handoverFacts.isFinalPhase === config.is_final_phase
      ? config.is_final_phase
        ? "code"
        : "record"
      : null;

  const notPassedResult = (verdict: Extract<SuiteVerdict, { kind: "not_passed" }>): RunResult => ({
    ok: false,
    exitCode: ExitCode.TESTS_NOT_PASSED,
    turns,
    halt: null,
    problems: [notPassedProblem(config.phase, verdict, reviewerSuiteReview?.kind === "running_in_parallel" ? "parallel" : reviewerSuiteReview?.kind === "failed")],
    warnings: [...warnings],
    tests: notPassedTests(verdict),
  });

  const acceptAndFinish = async (): Promise<RunResult> => {
    if (gate === undefined) {
      return { ok: true, exitCode: ExitCode.OK, turns, halt: null, problems: [], warnings: [...warnings] };
    }
    // A combined review ran the suite once, before its review. When that run passed and the reviewer changed nothing but its own next-phase spec,
    // the tests ran on the code the reviewer reviewed and the pass stands. When the reviewer changed anything else (committed files or loose
    // leftovers), the pass does not apply to the new code: leftovers are committed as the sequential turn commits them, an event says the suite
    // runs again, and the acceptance gate below runs it on the new HEAD exactly as the sequential path does. Only that rerun can fail the phase.
    const reviewed = combineSeed !== null ? reviewedVerdict : null;
    if (reviewed !== null && (reviewed.kind === "passed" || reviewed.kind === "flaky")) {
      const leftovers = await workingTreeChanges(config.repo_dir, [OSA_DIR_NAME]);
      const leftoverPaths = leftovers.hasAny ? await commitReviewerLeftovers(config.repo_dir) : [];
      const changed = await changedPathsNoRenames(config.repo_dir, reviewed.testedCommit, await revParse(config.repo_dir, "HEAD"));
      const stray = changed.filter((path) => path !== nextArtifactPath);
      if (stray.length === 0 && leftoverPaths.length === 0) {
        return { ok: true, exitCode: ExitCode.OK, turns, halt: null, problems: [], warnings: [...warnings], tests: testsFor(reviewed) };
      }
      const paths = [...new Set([...stray, ...leftoverPaths])];
      warnings.push(`The reviewer changed ${paths.join(", ")} after the tests ran on ${reviewed.testedCommit}, so the tests run again on the new commit before the phase is accepted.`);
      await deps?.onReviewDuringSuite?.("combined_review_suite_rerun", { phase: config.phase, tested_commit: reviewed.testedCommit, head: await revParse(config.repo_dir, "HEAD"), changed: paths });
    }
    const verdict = await gate.verify({ phase: config.phase, phaseRunId: config.run_id, point: "acceptance" });
    if (verdict.kind === "not_passed") return notPassedResult(verdict);
    return { ok: true, exitCode: ExitCode.OK, turns, halt: null, problems: [], warnings: [...warnings], tests: testsFor(verdict) };
  };

  const dispatchAttempt = (args: {
    readonly index: number;
    readonly slotIndex: number;
    readonly slot: TurnPlan;
    readonly prev: HandoffRecord | null;
    readonly note: string | null;
    readonly purpose?: "fix" | "spec_fix";
    readonly diff?: string | null;
    readonly suiteResult?: SuiteReview | null;
  }) => {
    refuseIfCapReached(args.index);
    return dispatchOneAttempt({
      config,
      deps: buildTurnDeps(adapters[args.slot.provider] ?? ADAPTER_REGISTRY[args.slot.provider], runProcessFn),
      ...(deps?.monitorOverride !== undefined ? { monitorOverride: deps.monitorOverride } : {}),
      ...(deps?.sessionIdFn !== undefined ? { sessionIdFn: deps.sessionIdFn } : {}),
      ...(deps?.scheduler !== undefined ? { scheduler: deps.scheduler } : {}),
      ...(deps?.projectNote !== undefined ? { projectNote: deps.projectNote } : {}),
      ...(tokenCap !== undefined ? { tokenWarnings: warnings } : {}),
      refuseAfterAcquire: () => refuseIfCapReached(args.index),
      ...(deps?.partLabel !== undefined ? { partName: deps.partLabel.name } : {}),
      ...(builderPart !== undefined ? { part: builderPart } : {}),
      ...(args.purpose !== undefined ? { purpose: args.purpose } : {}),
      slotIndex: args.slotIndex,
      specPartSplit,
      specPartCount,
      slot: args.slot,
      turnIndex: args.index,
      specRef,
      prevRecord: args.prev,
      diff: args.diff ?? null,
      nextArtifactPath,
      retryNote: args.note,
      roleTaskInstructions: args.slot.archetype === "executor" ? roleTaskInstructions.executor : roleTaskInstructions.reviewer,
      suiteResult: args.suiteResult ?? null,
    });
  };

  const reviewerSlotIndex = plan.map((slot) => slot.archetype).lastIndexOf("reviewer");
  const fallbackScheduler = deps?.fallback === "auto" ? deps.scheduler : undefined;
  const ledgerRunId = config.ledger_run_id ?? config.run_id;

  /** The providers of this phase's turns of one archetype: the planned seats and every provider the ledger shows, so a fallback moving a seat counts. */
  const seatProviders = async (archetype: TurnPlan["archetype"]): Promise<ProviderId[]> => {
    const ledger = await readTurnLedger(config.repo_dir, ledgerRunId);
    const ran = (ledger?.entries ?? []).filter((entry) => entry.phase_run_id === config.run_id && entry.archetype === archetype).map((entry) => entry.provider);
    const extraWriters = archetype === "executor" ? (deps?.extraWriterProviders ?? []) : [];
    return [...plan.filter((slot) => slot.archetype === archetype).map((slot) => slot.provider), ...ran, ...extraWriters];
  };

  /**
   * The one backup a failed turn may move to, or null for no fallback. A builder or a fix turn never moves onto a reviewer's provider; a reviewer or
   * a spec fix moves only to a provider that wrote no builder turn in this phase. At most one fallback per slot and purpose (`fallbackRanFor`).
   */
  const fallbackFor = async (args: {
    readonly slotIndex: number;
    readonly archetype: TurnPlan["archetype"];
    readonly purpose: "fix" | "spec_fix" | undefined;
    readonly provider: ProviderId;
    readonly kind: string | null;
  }): Promise<ProviderId | null> => {
    if (fallbackScheduler === undefined || args.kind === null || !FALLBACK_KINDS.has(args.kind)) return null;
    if (await fallbackRanFor(config, args.slotIndex, args.purpose)) return null;
    const excluded = args.archetype === "reviewer" ? [...(await seatProviders("executor")), ...(await seatProviders("reviewer"))] : await seatProviders("reviewer");
    return fallbackScheduler.pickBackup(args.provider, args.kind, fallbackHealth(args.provider, excluded));
  };

  const backupSlot = (archetype: TurnPlan["archetype"], provider: ProviderId): TurnPlan => {
    const model = config.backup_models?.[provider];
    return { archetype, provider, ...(model !== undefined ? { model } : {}), reviewerReviewedOwnWork: false };
  };

  type AttemptArgs = Parameters<typeof dispatchAttempt>[0];
  /**
   * A fix or spec-fix turn with its one fallback. When the turn fails with a fallback kind and `fallbackFor` names a backup, the failed attempt is
   * rewound to where it started (its commits and changes stay in the working tree) and the backup runs the same turn as a new attempt, with the
   * takeover note. The failed attempt stays in the ledger as failed. Returns the final attempt, its turn index and its slot.
   */
  const dispatchWithFallback = async (
    args: AttemptArgs,
    purpose: "fix" | "spec_fix",
  ): Promise<{ readonly attempt: Awaited<ReturnType<typeof dispatchOneAttempt>>; readonly turnIndex: number; readonly slot: TurnPlan }> => {
    const first = await dispatchAttempt(args);
    const kind = first.result.outcome.ok ? null : failureKindOf(first.result.outcome.failure);
    const backup = await fallbackFor({ slotIndex: args.slotIndex, archetype: args.slot.archetype, purpose, provider: args.slot.provider, kind });
    if (backup === null) stopAtUsageLimit(first.result.outcome.failure, args.index, args.slot);
    if (backup === null) return { attempt: first, turnIndex: args.index, slot: args.slot };
    warnings.push(...first.result.chatLogWarnings);
    const failedProvider = args.slot.provider;
    turns.push(nonCompleteSummary(args.index, args.slot, "failed", false));
    const takeover = buildTakeoverNote({ provider: failedProvider, failureKind: kind ?? "unknown", facts: await takeoverFacts(config.repo_dir, first.headBefore), ...(deps?.partLabel !== undefined ? { partLabel: deps.partLabel } : {}) });
    refuseIfCapReached(attemptCounter);
    const index = attemptCounter;
    attemptCounter += 1;
    const slot = backupSlot(args.slot.archetype, backup);
    await resetSoft(config.repo_dir, first.headBefore, { branch: startedOn });
    const second = await dispatchAttempt({ ...args, index, slot, note: joinNotes(args.note, takeover) });
    stopAtUsageLimit(second.result.outcome.failure, index, slot);
    warnings.push(
      `Turn ${String(args.index)} (${args.slot.archetype}/${failedProvider}) failed (${kind ?? "unknown"}), so it was run again on ${backup}${slot.model !== undefined ? ` (${slot.model})` : ""} as turn ${String(index)}; the failed attempt is kept in the build-turn ledger.`,
    );
    return { attempt: second, turnIndex: index, slot };
  };

  /**
   * The providers that wrote the work the reviewer at `reviewerIndex` reviews: every executor slot before it, with its planned provider and the
   * provider of every builder attempt the ledger shows on it. That keeps an attempt a fallback replaced, and an earlier attempt that made commits.
   */
  const reviewedWriterProviders = async (reviewerIndex: number): Promise<Set<ProviderId>> => {
    const ledger = await readTurnLedger(config.repo_dir, ledgerRunId);
    const writerSlots = plan.flatMap((slot, index) => (slot.archetype === "executor" && index < reviewerIndex ? [index] : []));
    const providers = new Set<ProviderId>();
    for (const index of writerSlots) {
      const planned = plan[index];
      if (planned !== undefined) providers.add(planned.provider);
    }
    for (const entry of ledger?.entries ?? []) {
      if (entry.phase_run_id === config.run_id && entry.archetype === "executor" && writerSlots.includes(entry.slot_index)) providers.add(entry.provider);
    }
    for (const provider of deps?.extraWriterProviders ?? []) providers.add(provider);
    return providers;
  };

  const enforceNextSpecMapping = async (): Promise<RunResult | null> => {
    const check = deps?.specCheck;
    if (check === undefined || config.is_final_phase || reviewerSlotIndex < 0) return null;
    const first = await check.check({ phase: config.phase, nextSpecPath: nextArtifactPath });
    if (first.ok) return null;
    const mappingFailed = (problem: string): RunResult => ({
      ok: false,
      exitCode: ExitCode.AC_MAPPING_INCOMPLETE,
      turns,
      halt: null,
      problems: [problem],
      warnings: [...warnings],
    });
    const reviewerRecord = prevRecord as HandoffRecord;
    const budgetSpent = (await continuityRetriesSpent(config)).has(reviewerSlotIndex) || (await specFixRan(config));
    if (budgetSpent) return mappingFailed(first.problem);

    const reviewerSlot = plan[reviewerSlotIndex] as TurnPlan;
    const fixIndex = attemptCounter;
    attemptCounter += 1;
    const diff = await diffText(config.repo_dir, firstTurnHeadBefore ?? "", reviewerRecord.repo.head_before);
    const fixed = await dispatchWithFallback(
      {
        index: fixIndex,
        slotIndex: reviewerSlotIndex,
        slot: reviewerSlot,
        prev: reviewerRecord,
        note: buildSpecFixNote(nextArtifactPath, first.unmapped),
        purpose: "spec_fix",
        diff,
        suiteResult: reviewerSuiteReview,
      },
      "spec_fix",
    );
    const fix = fixed.attempt;
    const fixTurnIndex = fixed.turnIndex;
    const fixSlot = fixed.slot;
    warnings.push(...fix.result.chatLogWarnings);
    if (!fix.result.outcome.ok) {
      turns.push(nonCompleteSummary(fixTurnIndex, fixSlot, "failed", false));
      return {
        ok: false,
        exitCode: exitCodeFor(fix.result.outcome.failure),
        turns,
        halt: null,
        problems: [fix.result.outcome.failure?.message ?? "turn failed with no further detail"],
        warnings: [...warnings],
        ...noProgressField(fix.result.outcome.failure),
      };
    }
    const fixRecord = fix.result.record as HandoffRecord;
    if (fixRecord.status !== "completed") {
      turns.push(nonCompleteSummary(fixTurnIndex, fixSlot, fixRecord.status, false));
      return {
        ok: false,
        exitCode: ExitCode.RUN_HALTED,
        turns,
        halt: fixRecord.halt,
        problems: [fixRecord.halt?.message ?? `turn reported status "${fixRecord.status}"`],
        warnings: [...warnings],
      };
    }
    const fixVerdict = await verifyContinuation(config.repo_dir, reviewerRecord, fixRecord);
    turns.push({
      turnIndex: fixTurnIndex,
      archetype: fixSlot.archetype,
      provider: fixSlot.provider,
      status: "completed",
      continuityVerdict: fixVerdict.verdict,
      retried: false,
    });
    if (fixVerdict.verdict !== "CONTINUED") {
      return {
        ok: false,
        exitCode: ExitCode.CONTINUITY_FAILED,
        turns,
        halt: null,
        problems: [
          `continuity check failed after the spec mapping fix for ${fixSlot.archetype}/${fixSlot.provider}: verdict ` +
            `${fixVerdict.verdict} (failed: ${fixVerdict.failedCheckIds.join(", ") || "none"}).`,
        ],
        warnings: [...warnings],
      };
    }
    prevRecord = fixRecord;
    const again = await check.check({ phase: config.phase, nextSpecPath: nextArtifactPath });
    return again.ok ? null : mappingFailed(again.problem);
  };

  const enforceLightRisk = async (): Promise<RunResult | null> => {
    const check = deps?.riskCheck;
    if (check === undefined || config.process_level !== "light" || prevRecord === null) return null;
    const result = await check.check({ phase: config.phase, baseSha: firstTurnHeadBefore ?? prevRecord.repo.head_before, headSha: prevRecord.repo.head_after });
    if (result.ok) return null;
    return { ok: false, exitCode: ExitCode.LIGHT_RISK_STOP, turns, halt: null, problems: [result.problem], warnings: [...warnings] };
  };

  const finishPhase = async (): Promise<RunResult> => (await enforceNextSpecMapping()) ?? (await enforceLightRisk()) ?? (await acceptAndFinish());

  // PHASE_10_SPEC.md §6.1: exactly once per run, before any turn is dispatched and therefore
  // before any chat-log file can exist -- a log written before its directory is ignored would be
  // momentarily visible to `git status`, which confirmed acceptance criterion 4 says must not
  // occur. Idempotent; under `drive` this runs once per phase, which is correct and harmless.
  const gitignoreWarning = await ensureChatLogGitignore(config.repo_dir, config.chat_log_gitignored);
  if (gitignoreWarning !== null) {
    warnings.push(gitignoreWarning);
  }

  // Resume at the unfinished turn: the finished slots are not dispatched again; their reconciled records carry on as `prevRecord`.
  const turnResume = deps?.turnResume;
  if (turnResume !== undefined) {
    if (turnResume.phase !== config.phase || turnResume.phaseRunId !== config.run_id) {
      throw new InternalError(
        `The turn-level resume plan is for phase ${String(turnResume.phase)} (run ${turnResume.phaseRunId}), but this dispatch is phase ${String(config.phase)} (run ${config.run_id}).`,
        { planPhase: turnResume.phase, planRunId: turnResume.phaseRunId, phase: config.phase, runId: config.run_id },
      );
    }
    attemptCounter = turnResume.nextTurnIndex;
    // A combined review's diff starts at its combine record's base, never at the ledger's first entry (which is the merge for a reviewer-only run).
    if (combineSeed === null) firstTurnHeadBefore = turnResume.firstSlotHeadBefore;
    for (const done of turnResume.completed) {
      const doneSlot = plan[done.slotIndex];
      if (doneSlot === undefined) {
        throw new InternalError(`The turn-level resume plan names slot ${String(done.slotIndex)}, which this phase's plan does not have.`, { slotIndex: done.slotIndex });
      }
      // A finished turn read from disk must still continue the combine record: nothing else checks it on a combined review's resume.
      if (combineSeed !== null && (await verifyContinuation(config.repo_dir, prevRecord as HandoffRecord, done.record)).verdict !== "CONTINUED") {
        throw new InternalError(
          `The finished turn ${String(done.turnIndex)} of combined phase ${String(config.phase)} does not continue its combine record, so the resume was refused. Nothing was run.`,
          { turnIndex: done.turnIndex, phase: config.phase },
        );
      }
      turns.push({
        turnIndex: done.turnIndex,
        archetype: doneSlot.archetype,
        provider: doneSlot.provider,
        status: done.record.status,
        continuityVerdict: done.slotIndex === 0 ? null : "CONTINUED",
        retried: false,
      });
      prevRecord = done.record;
    }
    if (turnResume.unfinished === null) {
      return finishPhase();
    }
    // Commits the unfinished turn made since it first started are counted as its work only when they were shown to be its own or a person accepted
    // them (`./cut-off-work.ts`). A plan that says otherwise is refused here, before any provider is called, as a second line behind the resume
    // planner, so no caller can count unproven commits by leaving the acceptance out.
    const work = turnResume.cutOff;
    if (work !== undefined) {
      if (!cutOffWorkUsable(work)) {
        throw new InternalError(
          `The unfinished turn of phase ${String(config.phase)} has ${String(work.unproven.length)} commit(s) that KStack cannot show belong to it (${work.why ?? "unproven"}), and no person accepted them. Nothing was run.`,
          { base: work.base, unproven: work.unproven },
        );
      }
      const headNow = await revParse(config.repo_dir, "HEAD");
      if (headNow !== work.head) {
        throw new InternalError(
          `HEAD is ${headNow} but the resume was planned at ${work.head}, so the commits it counted as the cut-off turn's work are not the ones now on the branch. Nothing was run.`,
          { planned: work.head, head: headNow },
        );
      }
    }
  }
  const resumeSlotIndex = turnResume?.unfinished?.slotIndex ?? null;
  // The resumed slot's snapshot is kept until that slot has passed its checks; a run that stops inside the slot leaves it for a person.
  let openSnapshot: ResumeSnapshot | null = null;

  /**
   * A suite that did not pass: the one bounded fix turn (when one is allowed), then the suite again. Returns the result that ends the run, or what is
   * left to decide: the verdict after the fix, and the failure the reviewer is told about when no fix could be made. `fixRan` is true when a fix turn ran.
   * The same code serves a failed suite before the review and, with `build.reviewDuringSuite`, after it.
   */
  const fixAfterNotPassed = async (first: Extract<SuiteVerdict, { kind: "not_passed" }>, slotIndex: number): Promise<RunResult | { verdict: SuiteVerdict; carriedFailure: Extract<SuiteVerdict, { kind: "not_passed" }> | null; fixRan: boolean }> => {
    let verdict: SuiteVerdict = first;
    let carriedFailure: Extract<SuiteVerdict, { kind: "not_passed" }> | null = null;
    let fixRan = false;
    {
      const lastExecutor = lastExecutorBefore(plan, slotIndex);
      // A combined review's plan has no executor slot: its one fix turn goes to the seat that wrote the combined work (`combinedFixSeat`).
      const fixSeat = combineSeed !== null ? combinedFixSeat(config) : lastExecutor === -1 ? null : { slot: plan[lastExecutor] as TurnPlan, index: lastExecutor };
      const fixAllowed = (combineSeed !== null || (lastExecutor !== -1 && !continuityRetried.has(lastExecutor))) && !(await fixTurnRan(config));
      if (fixSeat === null || !fixAllowed) {
        if (!reviewableFailure(verdict)) return notPassedResult(verdict);
        carriedFailure = verdict;
      }
      else {
      const fixIndex = attemptCounter;
      attemptCounter += 1;
      const fixed = await dispatchWithFallback(
        { index: fixIndex, slotIndex: fixSeat.index, slot: fixSeat.slot, prev: prevRecord, note: joinNotes(buildFixNote(verdict, config.test_scope), joinedWork ? joinedRepairNote(deps?.afterJoining ?? []) : null), purpose: "fix" },
        "fix",
      );
      const fix = fixed.attempt;
      const fixTurnIndex = fixed.turnIndex;
      const fixSlot = fixed.slot;
      warnings.push(...fix.result.chatLogWarnings);
      if (!fix.result.outcome.ok) {
        turns.push(nonCompleteSummary(fixTurnIndex, fixSlot, "failed", false));
        return {
          ok: false,
          exitCode: exitCodeFor(fix.result.outcome.failure),
          turns,
          halt: null,
          problems: [fix.result.outcome.failure?.message ?? "turn failed with no further detail"],
          warnings: [...warnings],
          ...noProgressField(fix.result.outcome.failure),
        };
      }
      const fixRecord = fix.result.record as HandoffRecord;
      if (fixRecord.status !== "completed") {
        turns.push(nonCompleteSummary(fixTurnIndex, fixSlot, fixRecord.status, false));
        return {
          ok: false,
          exitCode: ExitCode.RUN_HALTED,
          turns,
          halt: fixRecord.halt,
          problems: [fixRecord.halt?.message ?? `turn reported status "${fixRecord.status}"`],
          warnings: [...warnings],
        };
      }
      const fixVerdict = await verifyContinuation(config.repo_dir, prevRecord as HandoffRecord, fixRecord);
      turns.push({
        turnIndex: fixTurnIndex,
        archetype: fixSlot.archetype,
        provider: fixSlot.provider,
        status: "completed",
        continuityVerdict: fixVerdict.verdict,
        retried: false,
      });
      if (fixVerdict.verdict !== "CONTINUED") {
        return {
          ok: false,
          exitCode: ExitCode.CONTINUITY_FAILED,
          turns,
          halt: null,
          problems: [
            `continuity check failed after the test fix turn for ${fixSlot.archetype}/${fixSlot.provider}: verdict ` +
              `${fixVerdict.verdict} (failed: ${fixVerdict.failedCheckIds.join(", ") || "none"}).`,
          ],
          warnings: [...warnings],
        };
      }
      fixRan = true;
      if (joinedWork) await noteRepairedTests((prevRecord as HandoffRecord).repo.head_after, fixRecord.repo.head_after);
      prevRecord = fixRecord;
      verdict = await (gate as PhaseSuiteGate).verify({ phase: config.phase, phaseRunId: config.run_id, point: "before_review" });
      if (verdict.kind === "not_passed") {
        if (!reviewableFailure(verdict)) return notPassedResult(verdict);
        carriedFailure = verdict;
      }
      }
    }
    return { verdict, carriedFailure, fixRan };
  };

  /**
   * `build.reviewDuringSuite`, once the review has ended: waits for the suite that ran beside it and applies its verdict. Null means carry on to the
   * phase's normal end (where the acceptance gate reuses a pass for the same code state, or runs the suite again for any other). A suite result is
   * never applied to code it did not test: when the review changed the code, the suite runs again on the new HEAD at acceptance, and an event says so.
   */
  const applyParallelSuite = async (): Promise<RunResult | null> => {
    const running = parallel.current;
    if (running === null || gate === undefined) return null;
    const turnEndedAt = Date.now();
    const outcome = await running.settled;
    parallel.current = null;
    if (!outcome.ok) throw outcome.error;
    const verdict = outcome.verdict;
    const overlap = tailOverlapRun;
    if (overlap !== null) {
      // `build.parallel.tailOverlap`: what ran side by side, for the run record. `rerun` says the suite will run again on the new HEAD (the turn changed
      // something other than its own artifact), in which case this overlap saved nothing.
      tailOverlapRun = null;
      const tested = verdict.kind === "passed" || verdict.kind === "flaky" ? verdict.testedCommit : verdict.kind === "not_passed" ? verdict.testedCommit : null;
      const headNow = await revParse(config.repo_dir, "HEAD");
      const stray = tested === null ? [] : (await changedPathsNoRenames(config.repo_dir, tested, headNow)).filter((path) => path !== nextArtifactPath);
      const overlapMs = Math.max(0, Math.min(turnEndedAt, outcome.endedAt) - Math.max(overlap.turnStartedAt, outcome.startedAt));
      await deps?.onReviewDuringSuite?.("tail_overlap_done", {
        phase: config.phase,
        suite_result: verdict.kind === "not_passed" ? verdict.result : verdict.kind,
        tested_commit: tested,
        suite_ms: outcome.endedAt - outcome.startedAt,
        turn_ms: turnEndedAt - overlap.turnStartedAt,
        overlap_ms: overlapMs,
        saved_ms: stray.length === 0 && (verdict.kind === "passed" || verdict.kind === "flaky") ? overlapMs : 0,
        rerun: (verdict.kind === "passed" || verdict.kind === "flaky") && stray.length > 0,
        suite_ended_after_turn: outcome.endedAt > turnEndedAt,
      });
    }
    if (combineSeed !== null && (verdict.kind === "passed" || verdict.kind === "flaky")) {
      // A combined review applies a pass the way a combined review that ran the suite first does: `acceptAndFinish` accepts it when the turn changed
      // nothing but its own next-phase spec, and runs the suite again on the new HEAD (with an event) for anything else.
      reviewedVerdict = verdict;
      return null;
    }
    if (verdict.kind === "passed" || verdict.kind === "flaky") {
      const head = await revParse(config.repo_dir, "HEAD");
      const same = verdict.testedCommit === head || (gate.sameCodeState !== undefined && (await gate.sameCodeState(verdict.testedCommit, head)));
      if (!same) {
        const note = `The reviewer changed the code while the tests ran on ${verdict.testedCommit}, so that result does not apply to ${head}; the tests run again on the new commit before the phase is accepted.`;
        warnings.push(note);
        await deps?.onReviewDuringSuite?.("review_during_suite_rerun", { phase: config.phase, tested_commit: verdict.testedCommit, head });
      }
      return null;
    }
    if (verdict.kind === "unverified") return null;
    // The suite did not pass: the same bounded fix turn as before the review, then the suite again. The phase is not accepted in this run either way,
    // because the reviewer read the code as it was before the fix. Its notes are kept; all work is kept and the phase can be carried on.
    const fixed = await fixAfterNotPassed(verdict, plan.length - 1);
    if ("exitCode" in fixed) return fixed;
    const after = fixed.verdict;
    if (after.kind === "not_passed") return notPassedResult(after);
    return {
      ok: false,
      exitCode: ExitCode.TESTS_NOT_PASSED,
      turns,
      halt: null,
      problems: [
        `Phase ${String(config.phase)}: the tests failed while the ${combineSeed !== null ? "turn that writes the next phase's spec was running" : "reviewer was reviewing"} (${verdict.result}${verdict.testedCommit !== null ? ` at ${verdict.testedCommit.slice(0, 12)}` : ""}). ` +
          `${fixed.fixRan ? `The fix turn ran, and the tests now pass on the fixed code, but ${combineSeed !== null ? "the next phase's spec was written before the fix" : "the reviewer read the code before the fix"}, so the phase was not accepted in this run. ` : ""}` +
          `${combineSeed !== null ? "The turn's record is kept." : "The reviewer's verdict is recorded."} All work is kept and the phase can be carried on.`,
      ],
      warnings: [...warnings],
      tests: notPassedTests(verdict),
    };
  };

  let turnNoteGiven = false;
  for (const [slotIndex, plannedSlot] of plan.entries()) {
    let slot: TurnPlan = plannedSlot;
    if (openSnapshot !== null) {
      await discardResumeSnapshot(openSnapshot);
      openSnapshot = null;
    }
    if (resumeSlotIndex !== null && slotIndex < resumeSlotIndex) {
      continue;
    }
    // A part's conditional second slot runs only after a "blocked" record. A skipped slot spawns nothing and leaves no ledger entry or summary.
    if (plannedSlot.onlyWhenBlocked === true && prevRecord?.status !== "blocked") {
      continue;
    }
    const resumedTurn = slotIndex === resumeSlotIndex ? (turnResume?.unfinished ?? null) : null;

    let adapter = adapters[slot.provider] ?? ADAPTER_REGISTRY[slot.provider];

    let suiteReview: SuiteReview | null = null;
    const reviewTogether = gate !== undefined && slot.archetype === "reviewer" && config.review_during_suite === true && combineSeed === null;
    // `build.parallel.tailOverlap`: the narrowed turn after a deterministic seam check reads no code, so the suite on the merge runs beside it.
    const overlapTail = gate !== undefined && slot.archetype === "reviewer" && combineSeed !== null && deps?.tailOverlap === true && deps.seamCheck?.verified !== undefined && deps.seamCheck.suiteDeferred === true;
    if (reviewTogether || overlapTail) {
      // `build.reviewDuringSuite`: the suite starts now, on the code the reviewer is about to read, and runs beside the review. Its verdict is applied
      // once the review has ended (`applyParallelSuite`). The reviewer is told the suite is running, not a result.
      suiteReview = { kind: "running_in_parallel" };
      reviewerSuiteReview = suiteReview;
      const startedAtHead = await revParse(config.repo_dir, "HEAD");
      if (overlapTail) {
        tailOverlapRun = { turnStartedAt: Date.now() };
        await deps?.onReviewDuringSuite?.("tail_overlap_started", { phase: config.phase, head: startedAtHead });
      } else {
        await deps?.onReviewDuringSuite?.("review_during_suite_started", { phase: config.phase, head: startedAtHead });
      }
      parallel.current = startParallelSuite(() => (gate as PhaseSuiteGate).verify({ phase: config.phase, phaseRunId: config.run_id, point: "before_review" }));
    } else if (gate !== undefined && slot.archetype === "reviewer") {
      let verdict: SuiteVerdict = await gate.verify({ phase: config.phase, phaseRunId: config.run_id, point: "before_review" });
      // SS1: a failed or timed-out suite is still reviewed. The reviewer is told which tests failed; the phase then ends as not passed.
      let carriedFailure: Extract<SuiteVerdict, { kind: "not_passed" }> | null = null;
      if (verdict.kind === "not_passed") {
        const fixed = await fixAfterNotPassed(verdict, slotIndex);
        if ("exitCode" in fixed) return fixed;
        verdict = fixed.verdict;
        carriedFailure = fixed.carriedFailure;
      }
      suiteReview = carriedFailure !== null ? failedSuiteReview(carriedFailure) : suiteReviewFor(verdict as GateVerdictOtherThanFailure);
      reviewerSuiteReview = suiteReview;
      reviewedVerdict = carriedFailure !== null ? null : (verdict as GateVerdictOtherThanFailure);
    }

    let diff: string | null = null;
    if (slot.archetype === "reviewer") {
      const reviewerBase = resumedTurn?.purpose === "spec_fix" ? (prevRecord as HandoffRecord).repo.head_before : (prevRecord as HandoffRecord).repo.head_after;
      diff = await diffText(config.repo_dir, firstTurnHeadBefore ?? "", reviewerBase);
    }

    // The first slot's baseline for the reviewer's diff. Read before the turn starts because a
    // retry after a missing hand-over record keeps the failed attempt's work, so the retry's own
    // `head_before` would no longer be where the slot began.
    const slotHeadBefore = slotIndex === 0 ? await revParse(config.repo_dir, "HEAD") : null;
    // The resumed slot never rewinds past where the resume began: the cut-off turn's commits and files stay on the branch and in the tree.
    const resumeBaseline = resumedTurn !== null ? await revParse(config.repo_dir, "HEAD") : null;
    // What the cut-off turn left uncommitted (tracked edits, deletions, loose files; never ignored files or .osa/) is copied byte for byte
    // under .osa/, without committing it, so the hard reset before a continuity retry can put it back as it was. Nothing in HEAD, the index
    // or the files changes here, so the records of the resumed attempts are reconciled exactly as before.
    const resumeSnapshot = resumedTurn !== null ? await takeResumeSnapshot(config.repo_dir, config.run_id, attemptCounter) : null;
    openSnapshot = resumeSnapshot;
    const rewindTarget = resumeBaseline ?? (prevRecord !== null ? prevRecord.repo.head_after : (slotHeadBefore as string));
    // Every attempt of the resumed slot is reconciled from where the turn FIRST started (its commits since then are the turn's), whereas the
    // rewinds below stop at `resumeBaseline`: the base moves the record's start, the reset target keeps the cut-off turn's commits.
    const reconcileFrom = resumedTurn !== null ? turnResume?.cutOff?.base : undefined;

    let turnIndex = attemptCounter;
    const firstTurnIndex = turnIndex;
    attemptCounter += 1;
    const roleInstructions = slot.archetype === "executor" ? roleTaskInstructions.executor : roleTaskInstructions.reviewer;
    let slotNoSession = false;
    const handoverMode = (): HandoverMode | null => handoverModeFor(slot);
    const attempt = (index: number, retryNote: string | null, reopenSession?: TurnSession) => {
      refuseIfCapReached(index);
      return dispatchOneAttempt({
        config,
        deps: buildTurnDeps(adapter, runProcessFn),
        ...(deps?.monitorOverride !== undefined ? { monitorOverride: deps.monitorOverride } : {}),
        ...(deps?.sessionIdFn !== undefined ? { sessionIdFn: deps.sessionIdFn } : {}),
        ...(deps?.scheduler !== undefined ? { scheduler: deps.scheduler } : {}),
        ...(deps?.projectNote !== undefined ? { projectNote: deps.projectNote } : {}),
        ...(tokenCap !== undefined ? { tokenWarnings: warnings } : {}),
        refuseAfterAcquire: () => refuseIfCapReached(index),
        ...(deps?.partLabel !== undefined ? { partName: deps.partLabel.name } : {}),
        ...(builderPart !== undefined ? { part: builderPart } : {}),
        ...(deps?.partReview !== undefined ? { partReviewLetter: deps.partReview.letter } : {}),
        ...(deps?.partReview?.files !== undefined ? { partReviewerFiles: deps.partReview.files } : {}),
        ...(deps?.seamCheck !== undefined && combineSeed !== null ? { seamCheck: deps.seamCheck } : {}),
        ...(handoverMode() !== null && handoverFacts !== undefined ? { handover: { mode: handoverMode() as HandoverMode, facts: handoverFacts, ...(deps?.handoverHooks !== undefined ? { hooks: deps.handoverHooks } : {}) } } : {}),
        ...(combineSeed !== null && (deps?.combinedReviewNote !== undefined || repairNote !== null) ? { combinedReviewNote: joinNotes(deps?.combinedReviewNote ?? null, repairNote) as string } : {}),
        ...(slotNoSession ? { noSession: true } : {}),
        ...(reopenSession !== undefined ? { reopenSession } : {}),
        ...(reconcileFrom !== undefined ? { reconcileFrom } : {}),
        ...(resumedTurn?.purpose !== undefined ? { purpose: resumedTurn.purpose } : {}),
        slotIndex,
        specPartSplit,
        specPartCount,
        slot,
        turnIndex: index,
        specRef,
        prevRecord,
        diff,
        nextArtifactPath,
        retryNote,
        roleTaskInstructions: roleInstructions,
        suiteResult: suiteReview,
      });
    };

    const resumeNoteKind = resumedTurn !== null ? resumeNoteKindFor(resumedTurn) : null;
    const firstTurnNote = turnNoteGiven ? null : (deps?.turnNote ?? null);
    turnNoteGiven = true;
    let slotNote = joinNotes(resumedTurn !== null && resumeNoteKind !== null ? buildResumeNote(resumeNoteKind, resumedTurn) : null, firstTurnNote);
    const handoverStartedAt = Date.now();
    let handoverUsed: HandoverMode | null = handoverMode();
    let { req: sentReq, result, sessionRejected, sessionMode } = await attempt(turnIndex, slotNote, resumedTurn?.reopen ?? undefined);
    warnings.push(...result.chatLogWarnings);

    // The turn Harnessify did itself could not be done (git refused its commit): nothing it did is left, so the turn runs as it did before, with the
    // model writing the artifact and the record. The code-made attempt stays in the ledger as failed.
    if (handoverMode() !== null && !result.outcome.ok && result.outcome.failure instanceof HandoverFallbackError) {
      turns.push(nonCompleteSummary(turnIndex, slot, "failed", false));
      handoverGaveUp = true;
      handoverUsed = null;
      await deps?.onHandover?.("handover_fallback", { phase: config.phase, stage: "write", reason: result.outcome.failure.message });
      refuseIfCapReached(attemptCounter);
      turnIndex = attemptCounter;
      attemptCounter += 1;
      ({ req: sentReq, result } = await attempt(turnIndex, slotNote));
      warnings.push(...result.chatLogWarnings);
    }

    // The provider could not find the recorded conversation and did nothing: only this turn runs again, in a new session, with a note saying so.
    // The refused id is named in the note and the warning, and stays in the ledger entry of the refused attempt (a person can give it again as session_id).
    if (sessionRejected && sessionMode === "reopen" && resumedTurn !== null) {
      const refusedId = sentReq.session?.id ?? resumedTurn.reopen?.id ?? "(unknown)";
      turns.push(nonCompleteSummary(turnIndex, slot, "failed", false));
      slotNote = joinNotes(buildResumeNote("cut_off_new_session", resumedTurn, reopenRefusedReason(refusedId)), firstTurnNote);
      const refusedTurnIndex = turnIndex;
      turnIndex = attemptCounter;
      attemptCounter += 1;
      ({ req: sentReq, result, sessionRejected, sessionMode } = await attempt(turnIndex, slotNote));
      warnings.push(...result.chatLogWarnings);
      const newId = sentReq.session?.id;
      warnings.push(
        `Turn ${String(slotIndex + 1)} of phase ${String(config.phase)} (${slot.archetype}/${slot.provider}): the provider could not find its earlier conversation ${refusedId}, so the turn ran again in a ` +
          `${newId !== undefined ? `new session (${newId})` : "new session"}. The old id is kept in the build-turn ledger (attempt ${String(refusedTurnIndex)} of ${toRepoRelPosix(config.repo_dir, buildTurnsPath(config.repo_dir, config.ledger_run_id ?? config.run_id))}); ` +
          "to try it again, call osa_build with it as session_id.",
      );
    }

    // OpenCode 1.x does not create a session under a caller-chosen id. A create that was refused before the provider did any work is run
    // once more for the same slot with no session; the refused attempt stays in the ledger as failed/session_rejected.
    if (sessionRejected && sessionMode === "create") {
      turns.push(nonCompleteSummary(turnIndex, slot, "failed", false));
      slotNoSession = true;
      turnIndex = attemptCounter;
      attemptCounter += 1;
      ({ result } = await attempt(turnIndex, slotNote));
      warnings.push(...result.chatLogWarnings);
    }

    // A network drop or provider outage (the provider could not be reached) is not a verdict on the work, so the SAME turn is run again after
    // a back-off instead of ending the run. Without this, a one-minute outage during the reviewer's turn stopped the whole phase and forced it to
    // be rebuilt from scratch. Bounded (see NETWORK_RETRY_DELAYS_MS); every other failure kind -- timeout, auth, rate limit, bad output -- is
    // untouched. The attempt's work is kept (soft rewind, as for a missing hand-over record) so the re-run's own commit covers it. The
    // wait is cancellable, so osa_cancel is not delayed by it.
    for (const delayMs of deps?.networkRetryDelaysMs ?? NETWORK_RETRY_DELAYS_MS) {
      if (result.outcome.ok || !isNetworkFailure(result.outcome.failure)) {
        break;
      }
      turns.push(nonCompleteSummary(turnIndex, slot, "failed", false));
      refuseIfCapReached(attemptCounter);
      warnings.push(
        `Turn ${String(turnIndex)} (${slot.archetype}/${slot.provider}) could not reach its provider (a network drop or a provider-side outage); ` +
          `waiting ${String(Math.round(delayMs / 1000))}s, then running it again.`,
      );
      await (deps?.sleepFn ?? cancellableSleep)(delayMs);
      await resetSoft(config.repo_dir, rewindTarget, { branch: startedOn });
      turnIndex = attemptCounter;
      attemptCounter += 1;
      liveEmit("turn_retried", { turn_index: turnIndex, slot_index: slotIndex, role: slot.archetype, provider: slot.provider, attempt: turnIndex - firstTurnIndex + 1, reason: "network" });
      ({ result } = await attempt(turnIndex, buildNetworkRetryNote()));
      warnings.push(...result.chatLogWarnings);
    }

    // One bounded re-prompt when the turn ended without its hand-over record (almost always a
    // command left running in the background). Any other failure -- timeout, schema, boundary --
    // is not recoverable by asking again and still ends the run below.
    let retriedForMissingHandoff = false;
    // A record that was written but failed validation (a missing `halt`, a bad id) gets the same single re-ask, with the validator's message in the note.
    // A record Harnessify wrote itself is never asked of the model again: a rejection of it is a fault of the code, and is reported as it is.
    const invalidRecord = !result.outcome.ok && result.outcome.failure instanceof RelaySchemaError && handoverUsed === null;
    if (!result.outcome.ok && handoverUsed === null && (result.outcome.failure instanceof MissingHandoffError || invalidRecord)) {
      const failureNote = result.outcome.failure instanceof RelaySchemaError ? buildInvalidHandoffNote(result.outcome.failure.message) : buildMissingHandoffNote();
      turns.push(nonCompleteSummary(turnIndex, slot, "failed", false));
      refuseIfCapReached(attemptCounter);
      // Soft-rewind to where the slot began (the last good commit, or the first slot's starting
      // commit): the failed attempt's work is kept, staged, so the retry's own commit covers it and
      // its `head_before` is the baseline the continuity checks expect. A retry that only finishes
      // what was already committed would otherwise report no commits and fail reconciliation.
      await resetSoft(config.repo_dir, rewindTarget, { branch: startedOn });
      turnIndex = attemptCounter;
      attemptCounter += 1;
      retriedForMissingHandoff = true;
      liveEmit("turn_retried", { turn_index: turnIndex, slot_index: slotIndex, role: slot.archetype, provider: slot.provider, attempt: turnIndex - firstTurnIndex + 1, reason: invalidRecord ? "invalid_handoff" : "missing_handoff" });
      // An invalid record is repaired in the agent's own session when the provider can re-open one (it still has the work in mind); a provider that
      // refuses the id without doing anything gets the same ask in a new session.
      const repairSession = invalidRecord && sentReq.session !== undefined ? sentReq.session : undefined;
      let repaired = await attempt(turnIndex, failureNote, repairSession);
      warnings.push(...repaired.result.chatLogWarnings);
      if (repaired.sessionRejected && repairSession !== undefined) {
        turns.push(nonCompleteSummary(turnIndex, slot, "failed", false));
        refuseIfCapReached(attemptCounter);
        turnIndex = attemptCounter;
        attemptCounter += 1;
        repaired = await attempt(turnIndex, failureNote);
        warnings.push(...repaired.result.chatLogWarnings);
      }
      ({ result } = repaired);
    }

    // A turn whose provider failed (not installed, not signed in, or rate-limited) is run once more on a backup provider, as a new attempt in the same
    // slot, with a note of what the failed attempt left (`takeover-note.ts`); the failed attempt stays in the ledger as failed. Only with
    // providers.fallback "auto" and a scheduler, and at most once per slot and purpose (`fallbackFor`).
    const failedKind = result.outcome.ok ? null : failureKindOf(result.outcome.failure);
    const backup = await fallbackFor({ slotIndex, archetype: slot.archetype, purpose: resumedTurn?.purpose, provider: slot.provider, kind: failedKind });
    if (backup !== null) {
      const failedProvider = slot.provider;
      const failedTurnIndex = turnIndex;
      turns.push(nonCompleteSummary(turnIndex, slot, "failed", retriedForMissingHandoff));
      refuseIfCapReached(attemptCounter);
      const takeover = buildTakeoverNote({ provider: failedProvider, failureKind: failedKind ?? "unknown", facts: await takeoverFacts(config.repo_dir, rewindTarget), ...(deps?.partLabel !== undefined ? { partLabel: deps.partLabel } : {}) });
      slot = backupSlot(slot.archetype, backup);
      adapter = adapters[backup] ?? ADAPTER_REGISTRY[backup];
      slotNoSession = false;
      turnIndex = attemptCounter;
      attemptCounter += 1;
      await resetSoft(config.repo_dir, rewindTarget, { branch: startedOn });
      liveEmit("turn_retried", { turn_index: turnIndex, slot_index: slotIndex, role: slot.archetype, provider: backup, attempt: turnIndex - firstTurnIndex + 1, reason: `fallback from ${failedProvider} (${failedKind ?? "unknown"})` });
      ({ result } = await attempt(turnIndex, joinNotes(slotNote, takeover)));
      warnings.push(...result.chatLogWarnings);
      warnings.push(
        `Turn ${String(failedTurnIndex)} (${slot.archetype}/${failedProvider}) failed (${failedKind ?? "unknown"}), so it was run again on ${backup}${slot.model !== undefined ? ` (${slot.model})` : ""} as turn ${String(turnIndex)}; the failed attempt is kept in the build-turn ledger.`,
      );
    }

    // Checked once the seats are known: a reviewer is warned when its provider wrote any builder attempt on a slot it reviews. A fallback does not
    // clear that: the attempt it replaced still wrote the work, so the warning covers every provider that ran there.
    // A combined review's reviewer also counts as reviewing its own work when its provider wrote a part (`extraWriterProviders`) with the same model.
    const partModels = deps?.extraWriterModels?.[slot.provider];
    const ownWorkSeat = partModels !== undefined ? partModels.includes(modelOfSlot(config, slot)) : slot.reviewerReviewedOwnWork || (deps?.extraWriterProviders ?? []).includes(slot.provider);
    if (slot.archetype === "reviewer" && ownWorkSeat && handoverUsed !== "code" && (await reviewedWriterProviders(slotIndex)).has(slot.provider)) {
      warnings.push(
        `Turn ${String(firstTurnIndex)} (reviewer/${slot.provider}) is reviewing its own prior work: ` +
          `the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second model was set).`,
      );
    }

    // What the hand-over turn was and cost, for a benchmark: a turn done in code, a model turn that wrote the next spec only, or the turn as it was.
    if (slot.archetype === "reviewer" && combineSeed !== null && deps?.seamCheck?.verified !== undefined) {
      await deps?.onHandover?.("handover_turn", {
        phase: config.phase,
        kind: handoverUsed === "code" ? "code" : handoverUsed === "record" ? "spec_only" : "model",
        model_turn: handoverUsed !== "code",
        turn_ms: Date.now() - handoverStartedAt,
        prompt_chars: handoverUsed === "code" ? 0 : sentReq.prompt.length,
        ok: result.outcome.ok,
      });
    }

    if (!result.outcome.ok) {
      stopAtUsageLimit(result.outcome.failure, turnIndex, slot);
      turns.push(nonCompleteSummary(turnIndex, slot, "failed", retriedForMissingHandoff));
      const refusal = deps?.partLabel !== undefined ? refusedByProvider(result.outcome.failure) : null;
      return {
        ok: false,
        exitCode: exitCodeFor(result.outcome.failure),
        turns,
        halt: null,
        problems: [result.outcome.failure?.message ?? "turn failed with no further detail"],
        warnings: [...warnings],
        ...noProgressField(result.outcome.failure),
        ...(refusal !== null ? { providerRefused: refusal } : {}),
      };
    }

    const record = result.record as HandoffRecord;
    // A first builder that ends "blocked" does not stop the phase: the second builder runs with its unfinished items. Halted, a blocked
    // second builder and a blocked reviewer still stop it.
    const blockedFirstBuilder = record.status === "blocked" && slotIndex === 0 && plan[1]?.archetype === "executor";
    if (record.status !== "completed" && !blockedFirstBuilder) {
      turns.push(nonCompleteSummary(turnIndex, slot, record.status, retriedForMissingHandoff));
      return {
        ok: false,
        exitCode: ExitCode.RUN_HALTED,
        turns,
        halt: record.halt,
        problems: [record.halt?.message ?? `turn reported status "${record.status}"`],
        warnings: [...warnings],
      };
    }

    // Only a reviewer that was asked for DEFECT lines is read for them. The turn after a seam check made in code (the narrowed turn, which may run beside the
    // suite) gets no adversarial section, and "unreported" for it would look like a reviewer that ignored the format.
    if (
      slot.archetype === "reviewer" &&
      reviewerStyleSection({
        reviewerStyle: reviewerStyleOf(config),
        ...(deps?.partReview !== undefined ? { partReviewLetter: deps.partReview.letter } : {}),
        ...(deps?.partReview?.files !== undefined ? { partReviewer: { letter: deps.partReview.letter, files: deps.partReview.files } } : {}),
        ...(deps?.seamCheck !== undefined && combineSeed !== null ? { seamCheck: deps.seamCheck } : {}),
      }) !== null
    ) {
      reportReviewerDefects(config, turnIndex, slot.provider, record, deps?.partReview?.letter);
    }

    if (slotIndex === 0 && combineSeed === null) {
      firstTurnHeadBefore = resumedTurn !== null && turnResume !== undefined ? turnResume.firstSlotHeadBefore : (slotHeadBefore ?? record.repo.head_before);
    }

    if (blockedFirstBuilder) {
      turns.push(nonCompleteSummary(turnIndex, slot, "blocked", retriedForMissingHandoff));
      prevRecord = record;
      continue;
    }

    if (prevRecord === null) {
      turns.push({
        turnIndex,
        archetype: slot.archetype,
        provider: slot.provider,
        status: "completed",
        continuityVerdict: null,
        retried: retriedForMissingHandoff,
      });
      prevRecord = record;
      continue;
    }

    const verdict = await verifyContinuation(config.repo_dir, prevRecord, record);
    if (verdict.verdict === "CONTINUED") {
      turns.push({
        turnIndex,
        archetype: slot.archetype,
        provider: slot.provider,
        status: "completed",
        continuityVerdict: "CONTINUED",
        retried: retriedForMissingHandoff,
      });
      prevRecord = record;
      const parallelStop = await applyParallelSuite();
      if (parallelStop !== null) return parallelStop;
      continue;
    }

    // [DECISION Phase 3] Exactly one bounded retry, scoped only to a non-CONTINUED verdict.
    turns.push({
      turnIndex,
      archetype: slot.archetype,
      provider: slot.provider,
      status: "completed",
      continuityVerdict: verdict.verdict,
      retried: false,
    });

    // [Live-run bug, fixed here.] Rewind the repository to the last known-good commit before the
    // retry is dispatched. This is required for correctness, not hygiene.
    //
    // The retry is dispatched with `prevRecord` unchanged -- still the last *genuinely good*
    // record, never the failed attempt's own -- and its verdict is computed against that same
    // record (`verifyContinuation(config.repo_dir, prevRecord, retryRecord)` below). But the failed
    // attempt's commits were real commits and, without this reset, remain the real HEAD. So
    // `captureGroundTruthBefore()` inside `runTurn` would capture the *failed* attempt's
    // `head_after` as the retry's `ground.headBefore`, and `reconcileHandoffRecord()`
    // (`src/dispatch/record.ts`) reconciles `artifacts_read` against exactly that commit. The retry
    // would therefore be hashed against the bad/reverted content while
    // `checkC5ArtifactAttestation` compared it to `prevRecord.artifacts_written` -- two different
    // baselines, so C5 could never pass for a retry, structurally, no matter what the retry agent
    // did. Resetting restores the invariant every normal turn already enjoys: `ground.headBefore`
    // equals the comparison record's `repo.head_after`.
    //
    // Discarding the failed attempt's commits is the correct semantic, not collateral damage: a
    // REDO/PARTIAL_REVERT/IGNORED/DIVERGED verdict is a deterministic judgement that this attempt's
    // work is invalid, and leaving it in history would only give the retry invalid work to build on
    // top of. `resetHard` leaves untracked files alone, so `.osa/`'s run bookkeeping --
    // including the failed attempt's own persisted record -- survives for the audit trail.
    //
    // `prevRecord` is necessarily non-null here (the `prevRecord === null` branch above `continue`s
    // before ever reaching a verdict), and every non-null `prevRecord` is a *reconciled* record
    // whose `repo.head_after` came from `revParse(repoDir, "HEAD")` -- so a first-record-with-no-
    // meaningful-`head_after` state is unreachable rather than merely unlikely, and no guard for it
    // could be exercised. A genuine reset failure (bad object, unwritable index, a file locked by
    // another process) throws `InternalError` and propagates uncaught, matching this module's
    // treatment of every other unexpected condition; `runDispatch`'s `finally` still releases the
    // run lock. Continuing with a half-rewound repository would be strictly worse -- it would
    // produce a misleading CONTINUITY_FAILED two turns later instead of naming the real fault.
    //
    // The resumed slot is the exception: it resets only to `resumeBaseline` (where the resume began), never further back, so the work the
    // cut-off turn did before the interruption is never discarded. The reset would still drop, or bring back, what it left uncommitted (a
    // loose file the failed attempt committed, an edit it overwrote, a file it had deleted), so that is written back from `resumeSnapshot`:
    // the retry starts from the files as they were when the resume began, without the failed attempt's own changes.
    //
    // The reset target and the retry's reconciliation base are deliberately different here. The reset stops at `resumeBaseline` (the HEAD when the
    // resume began, which holds the cut-off turn's commits); the retry's record is still reconciled from `reconcileFrom`, where the turn first
    // started, because that is the commit the previous record's artifacts were attested at. Resetting to the base would discard the cut-off turn's
    // commits, and reconciling from `resumeBaseline` would hash `artifacts_read` after them and fail C5 again.
    refuseIfCapReached(attemptCounter);
    continuityRetried.add(slotIndex);
    // A part's folder is gone when the build is done, so its line names the project.
    const kept = await resetHard(config.repo_dir, resumeBaseline ?? prevRecord.repo.head_after, {
      branch: startedOn,
      also: resumeSnapshot?.paths.filter((p) => !p.gitlink).map((p) => p.path) ?? [],
      ...(deps?.partLabel !== undefined ? { lineDir: await mainFolder(config.repo_dir) } : {}),
    });
    if (kept !== null) {
      const note = keptNote(kept);
      warnings.push(note);
      keptNotes.push(note);
    }
    if (parallel.current !== null && gate !== undefined) {
      // The reset changes the files the suite was testing: stop it, and start it again on the restored code beside the retry.
      await parallel.current.stop();
      parallel.current = startParallelSuite(() => gate.verify({ phase: config.phase, phaseRunId: config.run_id, point: "before_review" }));
    }
    if (resumeSnapshot !== null) {
      await restoreResumeSnapshot(config.repo_dir, resumeSnapshot);
    }

    const retryTurnIndex = attemptCounter;
    attemptCounter += 1;
    const { result: retryResult } = await attempt(retryTurnIndex, buildRetryNote(verdict, resumeBaseline !== null));
    warnings.push(...retryResult.chatLogWarnings);

    if (!retryResult.outcome.ok) {
      turns.push(nonCompleteSummary(retryTurnIndex, slot, "failed", true));
      return {
        ok: false,
        exitCode: exitCodeFor(retryResult.outcome.failure),
        turns,
        halt: null,
        problems: [retryResult.outcome.failure?.message ?? "turn failed with no further detail"],
        warnings: [...warnings],
        ...noProgressField(retryResult.outcome.failure),
      };
    }

    const retryRecord = retryResult.record as HandoffRecord;
    if (retryRecord.status !== "completed") {
      turns.push(nonCompleteSummary(retryTurnIndex, slot, retryRecord.status, true));
      return {
        ok: false,
        exitCode: ExitCode.RUN_HALTED,
        turns,
        halt: retryRecord.halt,
        problems: [retryRecord.halt?.message ?? `turn reported status "${retryRecord.status}"`],
        warnings: [...warnings],
      };
    }

    const retryVerdict = await verifyContinuation(config.repo_dir, prevRecord, retryRecord);
    if (retryVerdict.verdict !== "CONTINUED") {
      turns.push({
        turnIndex: retryTurnIndex,
        archetype: slot.archetype,
        provider: slot.provider,
        status: "completed",
        continuityVerdict: retryVerdict.verdict,
        retried: true,
      });
      return {
        ok: false,
        exitCode: ExitCode.CONTINUITY_FAILED,
        turns,
        halt: null,
        problems: [
          `continuity check failed twice for ${slot.archetype}/${slot.provider}: first verdict ` +
            `${verdict.verdict} (failed: ${verdict.failedCheckIds.join(", ") || "none"}), retry verdict ` +
            `${retryVerdict.verdict} (failed: ${retryVerdict.failedCheckIds.join(", ") || "none"}).`,
        ],
        warnings: [...warnings],
      };
    }

    turns.push({
      turnIndex: retryTurnIndex,
      archetype: slot.archetype,
      provider: slot.provider,
      status: "completed",
      continuityVerdict: "CONTINUED",
      retried: true,
    });
    prevRecord = retryRecord;
    const parallelStopAfterRetry = await applyParallelSuite();
    if (parallelStopAfterRetry !== null) return parallelStopAfterRetry;
  }
  if (openSnapshot !== null) {
    await discardResumeSnapshot(openSnapshot);
  }

  return finishPhase();
}
