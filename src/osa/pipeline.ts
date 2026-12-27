// The `osa "<prompt>"` pipeline. Stages run in a fixed order; the lock is the only human touchpoint:
//
//   intake -> [lock] -> commit locked artifacts -> (spec -> build -> verify -> summarise: later workstreams)
//
// Every collaborator that touches the outside world (model calls, terminal, clock) is injected, so the
// whole pipeline is testable with fakes and no provider CLI.

import { aboutOwnWork } from "./for-a-person.ts";
import { howToTry } from "./how-to-try.ts";
import { finalTests, type FinalTests } from "./tests-passed.ts";
import { isRecordedTestCommand, recordNamedTestCommand, specNamedTestCommand } from "./spec-test-command.ts";
import { saidOnce } from "./plain-warnings.ts";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { ExitCode, PrdLockViolationError, StageError, UsageError, RunHaltedError } from "../domain/errors.ts";
import type { BabyPrd, ProcessAssessment, TaskGrade, TaskGradeReply } from "../domain/intake.ts";
import { OsaConfig, resolvePool } from "../domain/osa-config.ts";
import type { SeatChoice } from "../domain/osa-config.ts";
import { createScheduler } from "../dispatch/scheduler.ts";
import type { Scheduler } from "../dispatch/scheduler.ts";
import { testEvidenceFor } from "./test-evidence.ts";
import { RunTokenLedger, capRefusal, damagedTotalsMessage } from "./token-totals.ts";
import { buildProcessLevelRecord, capLightResearch, classifyProcessLevel, countTask, decideProcessLevel, keptDiscussionChoice, processLevelTldrLines, readProcessLevel, settleTaskGrade, switchLevelAtGate, writeDiscussionChoice, writeProcessLevel } from "./process-level.ts";
import type { DiscussionChoice, LevelRequest, LevelDecision, ProcessLevel, ProcessLevelRecord } from "./process-level.ts";
import { buildLightRiskCheck, guardedRiskCheck, recordedRiskStop } from "./light-risk-check.ts";
import type { PhaseRiskCheck } from "../dispatch/risk-check-types.ts";
import type { TextCall } from "../ports/text-provider.ts";
import { makeTextCall } from "../dispatch/text-call.ts";
import { toolTrouble } from "../dispatch/failure-kind.ts";
import { blobContentAt, commitPaths, commitSummaries, gitRefusal, gitVersion, isAncestor, revParse, workingTreeChanges } from "../verify/git.ts";
import { packageRoot, type BuildStamp } from "../verify/build-stamp.ts";
import { cpus } from "node:os";
import { loadOsaConfig } from "../util/config-file.ts";
import { NO_EXPLICIT_KEYS, applyFeatureFlags, describeFeatures } from "../features/features.ts";
import type { FeatureFlags } from "../features/features.ts";
import { sha256String } from "../util/hash.ts";
import { agentTestReportPath, combinePath, repoRelToAbs } from "../util/paths.ts";
import { readTurnLedger } from "../dispatch/turn-ledger.ts";
import { readRoleSettings, writeRoleSettings } from "./role-settings.ts";
import type { RoleSettings } from "./role-settings.ts";
import { resumingModelOf } from "../dispatch/turn-resume.ts";
import { readPartsIndex } from "../dispatch/parts-index.ts";
import { runDispatch } from "../dispatch/run-loop.ts";
import { enterLiveContext, withLiveContext } from "../dispatch/live-turn.ts";
import { liveSuite } from "./live-suite.ts";
import type { RunDispatchDeps, RunResult } from "../dispatch/run-loop.ts";
import { readHandoffRecord } from "../domain/relay.ts";
import { repositoryHasSubmodules, resolveWorktreeRoot, type RootResolution } from "../verify/worktree.ts";
import { GATE_NOT_PASSED, checkParallelGate, runningBuildStamp } from "./parallel-gate.ts";
import type { ParallelGateCheck } from "./parallel-gate.ts";
import { PART_LETTERS } from "../dispatch/parts-index.ts";
import { partTurnPlan } from "../dispatch/parts-run.ts";
import { decideParallel, oneAfterTheOther } from "./parallel-decision.ts";
import type { ParallelDecision } from "./parallel-decision.ts";
import { reviewAttemptRunIds, runParallelPhase } from "./parallel-phase.ts";
import type { TurnResumeStart } from "../dispatch/turn-resume.ts";
import type { TurnLedgerEntry } from "../dispatch/turn-ledger.ts";
import { MEASUREMENT_STAGES, MeasurementRecorder, readAgentTestReport } from "./measurements.ts";
import type { MeasurementDeps, MeasurementEnvironment, MeasurementSeats, MeasurementSessionKind } from "./measurements.ts";
import { parseBabyPrd, renderBabyPrd } from "./baby-prd.ts";
import { FileEventSink, eventsPath } from "./events.ts";
import type { EventSink } from "./events.ts";
import { InjectionTracker } from "./untrusted.ts";
import { checkClaudeSettings } from "../util/claude-settings.ts";
import { beforeApproval, giveApproval, runProcess } from "../util/exec.ts";
import { isRefusal } from "../util/program-path.ts";
import { TOKEN_CATEGORIES, TokenAccountant, accountedRunProcess, accountedTextCall } from "./tokens.ts";
import { osaDir } from "../util/paths.ts";
import { finalCheckOpen } from "./errored-build.ts";
import { limitGuardedTextCall, UsageLimitGate, usageLimitMessage, usageLimitTold, type UsageLimit } from "../dispatch/usage-limit.ts";
import { capGuardedTextCall, capStopFor, carryOnAfterCap, carryOnAfterLimit, limitStopFor } from "./text-cap.ts";
import { screenHits } from "../code-index/guard.ts";
import { runIntake } from "./intake.ts";
import type { IntakeFile } from "./intake.ts";
import { assertPrdUnchanged, autoLockBabyPrd, exitCodeForLockOutcome, gateIoFromLockIo, runGate, exitCodeForGateOutcome } from "./lock.ts";
import type { LockIO, LockOutcome, GateIO, GateMode } from "./lock.ts";
import { makeTerminalGateIO, makeTerminalNudgeIO, NUDGE_TEXT } from "./terminal.ts";
import type { NudgeIO } from "./terminal.ts";
import { changedApprovedSpecFiles, writeSpecGate, verifyApprovedSpecIntact, verifySpecGate } from "./spec-gate.ts";
import type { SpecGateRecord } from "./spec-gate.ts";
import { planBuildResume } from "./build-resume.ts";
import { archiveStaleBuildMarker, keepMarkerWithRun } from "./stale-marker.ts";
import { readResumeState, writeResumeState } from "./resume-state.ts";
import { readApprovedSpecAssumptions, specOnlyRisky, withSpecApprovalLines } from "./spec-risky.ts";
import type { ApprovedSpecRead } from "./spec-risky.ts";
import type { ResumeState } from "./resume-state.ts";
import { buildApprovalTldr } from "./tldr.ts";
import { writePlanRequest } from "./plan-request.ts";
import { buildPhaseRunConfig, runDrive } from "../dispatch/driver-loop.ts";
import type { TurnPlan, TurnPlanInput } from "../dispatch/plan.ts";
import { planTurnSequence } from "../dispatch/plan.ts";
import type { DriveDispatchDeps, DrivePhaseHooks, PhaseHookContext } from "../dispatch/driver-loop.ts";
import { DriveConfig } from "../domain/driver.ts";
import { trimText } from "../trim/handoff.ts";
import type { HandoffDeps } from "../trim/handoff.ts";
import { resolveTrimmerLazily } from "../trim/resolve.ts";
import type { ResolvedTrimmer } from "../trim/resolve.ts";
import { briefOf, runResearchStage } from "../research/stage.ts";
import { chooseLateralProvider, renderAlternatives, runLateralArchitectureAgent } from "../agents/lateral-architecture.ts";
import { runImplicationAgent } from "../agents/implication.ts";
import { dropCheck, earlierCheck, keepCheck, passedCheck, projectHash } from "../agents/application-record.ts";
import { applicationNotes, chooseApplicationProvider, collectCriteria, runApplicationAgent, seenFailing, writeApplicationReport } from "../agents/application.ts";
import type { ApplicationVerdict, Sandbox } from "../agents/application.ts";
import { ADAPTER_REGISTRY } from "../adapters/registry.ts";
import { isTextCapable } from "../ports/text-provider.ts";
import { ProviderIdSchema } from "../domain/run.ts";
import type { ProviderId, RolePin, RunConfig } from "../domain/run.ts";
import { z } from "zod";
import type { ResearchStageInput, ResearchStageResult } from "../research/stage.ts";
import { runArchitectureDecision, runSpecStage, specDirRel } from "./spec.ts";
import type { SpecStageInput } from "./spec.ts";
import { discussionMode, discussionOutcomeLine, heldDiscussionConfig, planDiscussion } from "./discussion-choice.ts";
import { appendDiscussionFindings, runSpecDiscussion } from "./spec-discussion.ts";
import { runSpecSwarmStage } from "./spec-swarm-stage.ts";
import { phaseShape } from "../dispatch/phase-shape.ts";
import { buildPhaseSpecCheck } from "./spec-mapping-check.ts";
import type { SpecStageResult } from "./spec.ts";
import { resolvePhaseTestScope } from "./test-scope.ts";
import { resolvePhaseReviewDuringSuite } from "./review-during-suite.ts";
import type { TestScope } from "../domain/run.ts";
import { assumptionCorrectionBlock, executorContextRel, initialExecutorContext, runStep14, step14DirRel } from "./step14.ts";
import type { CombineBase } from "./step14.ts";
import type { TestsMode } from "./step14.ts";
import { choicesPathOf, writeRunSummary } from "./summary.ts";
import { plainChoices } from "./plain-choices.ts";
import { caveatFor, createCodeSearcher } from "../code-index/searcher.ts";
import { rewriteSeatFor } from "../code-index/rewrite-seat.ts";
import type { CodeSearchEngine } from "../code-index/engine.ts";
import { writeRunMemory } from "../memory/derive.ts";
import type { PhaseRecord, RunRecord } from "../memory/derive.ts";
import { readMemoryForPrompt } from "../memory/store.ts";
import { renderIndexContext } from "../code-index/search.ts";
import { nextPhaseSpecPath } from "../dispatch/artifacts.ts";
import type { StageNote } from "./summary.ts";
import { applySeatPlan, discoverKiroModels, healthyProviders, liveProbe, modelFor, planSeats, plannerSeatOf, probeProviders, sameBuildSeats, seatKey } from "./seats.ts";
import type { BuildSeats, SeatPlan } from "./seats.ts";
import { KiroCliAdapter, type KiroListedModel } from "../adapters/kiro-cli.ts";
import { choosePremortemProvider, createPremortemStage, resumedPremortemState } from "../premortem/stage.ts";
import type { PremortemStage } from "../premortem/stage.ts";
import { hasAnyPremortemReport, readOpenFindings } from "../premortem/premortem.ts";
import type { SuiteOutcome } from "../premortem/premortem.ts";
import { DEFAULT_ROLE_PROBE, ROLE_NAMES, describeRoleSeats, resolveRoles } from "./roles.ts";
import type { ResolvedRoles, RoleName } from "./roles.ts";
import { loadRedTeamTemplate, runRedTeamAgent } from "../agents/red-team.ts";
import type { ProviderProbe } from "./seats.ts";
import { summarizePlan } from "../cli/harnessify/plan-summary.ts";
import { describeIndependence, independenceOf } from "../domain/independence.ts";
import type { Seat } from "../domain/independence.ts";
import { KIRO_EXCLUDED_MODELS, classifyModel, kiroExcludedWarning } from "../adapters/model-classes.ts";
import { runPreflight } from "../verify/preflight.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import { hasChoice, readChosenRoles, withChosenRoles, writeChosenRoles } from "./chosen-roles.ts";
import type { ChosenRoles } from "./chosen-roles.ts";
import { isReusableSpec, markProgress } from "./progress.ts";
import { describeSetByProject } from "../domain/setting-rules.ts";
import { limitNoteOf, researchToApprove } from "../research/limit.ts";
import { showControls } from "../util/hidden-meaning.ts";
import { approvePin, checkTestCommandDrift, createPin, describeInstallCommand, describeTestCommand, installCommandNotShown, readPin, resolveTestCommand, writePin } from "./test-command.ts";
import { lastKnownSuiteMs, phaseLimit, pinLimitIsExplicit, refreshPinLimit, suiteLimitWarning } from "./test-limit.ts";
import type { TestCommandPin } from "./test-command.ts";
import { readSuiteRuns, runTestSuite } from "./test-runner.ts";
import type { RunTestSuiteInput, TestSuiteOutcome } from "./test-runner.ts";
import { createSuiteGate } from "./suite-gate.ts";
import { describeRemoteTests, selectSuiteRunner, type RemoteSuiteOptions } from "./remote-suite.ts";
import type { SuiteGate } from "./suite-gate.ts";
import type { SuiteRunEntry, SuiteRunStore } from "./test-runner.ts";

/** Flags of `osa "<prompt>"`. */
export interface OsaCommandOptions {
  readonly prompt: string;
  /** `--file`: paths (absolute or relative to `repoDir`) inlined into intake. */
  readonly files: readonly string[];
  readonly repoDir: string;
  /** `--yes`: unattended; auto-lock only with zero risky assumptions. */
  readonly yes: boolean;
  readonly json: boolean;
  /** `false` (`--spec-only`) stops after the spec; default is to build. */
  readonly build?: boolean;
  /** Per-run overrides of the optional plug-ins (`--index-engine`, `--trim` / `--no-trim`, `--quote-stated-rules`); they win over `osa.config.json`. */
  readonly features?: FeatureFlags;
  /**
   * Stop right after intake: the draft plan is written to `runs/<id>/baby-prd.md` and the report says stage "intake", lock "not-reached". Nothing is
   * locked or run. This is the first half of the two-step flow the MCP tools use (`osa_plan`), where the person confirms in their own chat.
   */
  readonly stopAfterPlan?: boolean;
  /**
   * Continue from the draft plan already at `runs/<id>/baby-prd.md` (the run id comes from `deps.runId`) instead of running intake again, so the
   * plan that is locked is exactly the plan the person was shown. The second half of the two-step flow (`osa_build`).
   */
  readonly fromDraft?: boolean;
  /**
   * Stop right after the spec is written and spec-gate.json is committed. The report says stage "spec" with `spec_gate` populated.
   * No build, no gate. The deterministic TL;DR is assembled and returned in the report.
   */
  readonly stopAfterSpec?: boolean;
  /**
   * Skip intake/research/spec and carry on from the post-spec gate: verify the spec-gate hashes, load the state saved when the run reached the gate
   * (`.osa/runs/<id>/resume-state.json`), then gate and build as usual. Used with `fromDraft` and the run id in `deps.runId`, by `osa_build` for a
   * run whose server was restarted while it waited for approval. Requires `prd.lock.json`, `spec-gate.json` and `resume-state.json` for the run.
   */
  readonly fromSpec?: boolean;
  /**
   * With `fromSpec`: the sha256 of the approved spec file that `osa_build` read and checked before it released the run. The run refuses to build when
   * the file it reads after the yes is not that file.
   */
  readonly approvedSpecSha256?: string;
  /**
   * With `fromSpec`: the build had already begun when the run was lost. Carry it on from the phase after the last one that finished (see
   * build-resume.ts) instead of from phase 1: the phases already built are kept, and the interrupted phase is folded back and redone.
   */
  readonly resumeBuild?: boolean;
  /** With `resumeBuild`: a provider session id to reopen for the unfinished build turn (for a run recorded without one). Unused when the build is not carried on at a turn. */
  readonly resumeSessionId?: string;
  /**
   * With `resumeBuild`: the full HEAD commit id a person reviewed and accepts as the unfinished turn's own work, for commits OSA cannot show belong to
   * it (see `../dispatch/cut-off-work.ts`). Unused, and the warnings say so, when there is nothing to accept.
   */
  readonly resumeAcceptHead?: string;
  /**
   * For the post-spec gate: proceed only if zero risky assumptions (default --yes behaviour); with this flag, proceed regardless
   * of risky items and record them in the report/summary. `--accept-risky` without `--yes` is a usage error (exit 2).
   */
  readonly acceptRisky?: boolean;
  /** Answers to intake's recommended questions, keyed by the question text. */
  readonly answers?: Readonly<Record<string, string>>;
  readonly acceptedAssumptions?: readonly string[];
  readonly assumptionCorrections?: readonly { readonly assumption: string; readonly correction: string }[];
  readonly stopAfterPhase?: number;
  /** `--level light|full` (MCP `level`): overrides the classifier before research; wins over `process.level`. */
  readonly level?: ProcessLevel;
  /** `--accept-light-risk` (MCP `accept_light_risk`): acknowledges light for work flagged as risky. Only meaningful with `level: "light"`. */
  readonly acceptLightRisk?: boolean;
  /** Who gave the acknowledgement, recorded with it. Defaults to the command line. */
  readonly acceptLightRiskBy?: "flag" | "mcp";
  /** `--discussion auto|on|off` (MCP `discussion`): wins over `spec.discussion.enabled` for this run, and is kept with it. */
  readonly discussion?: DiscussionChoice;
  /** The token cap configured when osa_build approved a run waiting at the gate (`cap: null` = none). Absent: the cap the session started with. */
  readonly gateTokenCap?: { readonly cap: number | null };
  /** A level chosen at the approval gate (MCP osa_build); applied once the gate approves, before the build reads the level. */
  readonly gateLevel?: { readonly level: ProcessLevel; readonly acceptLightRisk: boolean };
}

/** Collaborators; every field defaults to the real thing. */
export interface OsaDeps {
  /**
   * Set by the ACP agent, where any message can stop a run at any moment: the run must be left in a state it can be carried on from. KStack's own commits are
   * finished once begun, and a completion marker that the cut-off turn itself wrote does not stop the build that carries that turn on. Absent = as before.
   */
  readonly stoppedAnywhere?: boolean;
  /**
   * Test seam: the build stamp the parallel-parts gate compares with (default: the running build's `dist/build-stamp.json`, see `runningBuildStamp`).
   * Null = no stamp, so the gate refuses.
   */
  readonly buildStamp?: BuildStamp | null;
  /** The roles chosen for this run in a chat. Absent = those recorded with the run, if any. */
  readonly chosenRoles?: ChosenRoles;
  /** A chat says who writes the first builder turn, so its runs record it among the roles (`firstBuilder`). */
  readonly firstBuilderInRoles?: boolean;
  /** Test seam: which providers are usable (default: a real preflight of every provider). Only consulted when the config file sets no `providers.pair`. */
  readonly preflightFn?: () => Promise<Pick<PreflightSummary, "providers">>;
  /**
   * Test seam: asks one provider a tiny question; null = it answered. When OSA chooses the providers itself it probes each candidate first (a provider can
   * be installed and signed in yet fail every call). Default: a real call; skipped when a fake `textCall` is injected and no probe is.
   */
  readonly probeProvider?: ProviderProbe;
  /** Replaces the raw text call behind the live probe (tests): what it sends and receives is counted like any call. */
  readonly probeTextCall?: TextCall;
  /** Test seam: Kiro's model listing (default: `kiro-cli chat --list-models`, run in an empty temporary folder). Only consulted when a seat may use Kiro. */
  readonly kiroModels?: () => Promise<readonly KiroListedModel[]>;
  readonly textCall?: TextCall;
  readonly io?: LockIO;
  readonly gateIo?: GateIO;
  readonly events?: EventSink;
  /** Whether a human can answer the lock prompt. Default: both stdin and stdout are TTYs. */
  readonly interactive?: boolean;
  /** The terminal side of the intake nudge (tests supply a fake). Absent = the real terminal when OSA itself decides the run is interactive. */
  readonly nudgeIo?: NudgeIO;
  /** Tells the person one line while the run works (the command line writes it to stderr). Absent = nothing is said. */
  readonly say?: (line: string) => void;
  readonly runId?: string;
  /** Project memory block for intake (WS8). */
  readonly readMemory?: (repoDir: string) => Promise<string | null>;
  /** Config override (tests); default: loaded from `osa.config.json`. */
  readonly config?: OsaConfig;
  /** Test seams for the research stage (fake HTTP, limiter, environment, capability table). */
  readonly research?: Partial<Pick<ResearchStageInput, "http" | "arxivLimiter" | "env" | "hasWebSearch" | "nowIso">>;
  /** Trimmer override (tests); default: resolved from `trim` config (trim-1 if installed, else no-op). */
  readonly trimmer?: ResolvedTrimmer;
  /** Test seams for the build driver (fake dispatch, adapters, preflight). */
  readonly drive?: Omit<DriveDispatchDeps, "hooks">;
  /** Whether a provider can run commands in a text call (default: the adapter registry's declared capability). */
  readonly canExecute?: (p: ProviderId) => boolean;
  /** Test seam: replaces the git-clone sandbox of the application check. */
  readonly sandboxFactory?: (repoDir: string) => Promise<Sandbox>;
  /** Test seam: replaces opening the codebase-memory-mcp engine (only ever called when `index.engine` is "cbm"). */
  readonly openCbm?: () => Promise<CodeSearchEngine>;
  /** Test seam: the process runner trim-1 is probed and run with (only ever called when `trim.enabled` is true). */
  readonly trimSpawn?: typeof runProcess;
  /** Test seam for the measurement record's file access (`src/osa/measurements.ts`); production uses the real file. `flushWaitMs` bounds the final flush. */
  readonly measurements?: MeasurementDeps & { readonly flushWaitMs?: number };
  /** Test seam: replaces `runTestSuite` for the baseline run and the per-phase gate. Production runs the approved command itself. */
  readonly runTestSuiteFn?: (input: RunTestSuiteInput) => Promise<TestSuiteOutcome>;
  /** Test seam for `tests.runner: "github-actions"`: which `gh` program to run and how fast to poll. Production leaves it unset. */
  readonly remoteSuite?: Omit<RemoteSuiteOptions, "remote" | "onWarning">;
  /** Test seam: the run's dispatch scheduler. Default: created once per run from the seat plan and `providers.pool`. */
  readonly scheduler?: Scheduler;
  /** Where the start-of-run plan summary is written (default: stderr). Tests capture it. */
  readonly planOut?: { write(chunk: string): void };
  /** Where a run says what its research reads and leaves out, before the first look-up. Default: stderr. */
  readonly researchOut?: { write(chunk: string): void };
}

/** Shown to the person when the locked PRD changed mid-build; the raw message (path, hashes) goes under "For engineers" via the run's problems. */
const PRD_CHANGED_PLAIN = "The locked PRD file changed after it was locked, so the build was stopped to protect what you approved.";

function defaultCanExecute(p: ProviderId): boolean {
  const a = ADAPTER_REGISTRY[p];
  return isTextCapable(a) && a.textCapabilities.execute;
}

/** How far the pipeline got. */
export type OsaStage = "intake" | "lock" | "research" | "spec" | "build" | "verify" | "done";

/** The result of {@link runOsaCommand}. */
export interface OsaRunReport {
  readonly schema_version: 1;
  readonly generated_at: string;
  readonly run_id: string;
  readonly ok: boolean;
  readonly exit_code: number;
  readonly stage: OsaStage;
  readonly lock: "locked" | "cancelled" | "refused" | "not-reached";
  readonly prd_path: string | null;
  readonly prd_sha256: string | null;
  readonly assumptions: { readonly risky: number; readonly safe: number; readonly defaulted: number };
  readonly acceptedAssumptions?: readonly string[];
  readonly assumptionCorrections?: readonly { readonly assumption: string; readonly correction: string }[];
  /** Research summary, `null` until the research stage has run. */
  readonly research: { readonly skipped: boolean; readonly items: number; readonly docSources: number; readonly papers: number; readonly repos: number; readonly crossChecked: boolean } | null;
  /** Spec artifacts, `null` until the spec stage has run. */
  readonly spec: { readonly spec_path: string; readonly context_path: string; readonly total_phases: number; readonly assumptions: number } | null;
  /** Spec gate record: holds prd_sha256 and spec_gate_sha256, null until the spec gate is written. */
  readonly spec_gate: { readonly spec_gate_sha256: string; readonly prd_sha256: string } | null;
  /** Set when the run stopped because an AI provider answered that the account's usage limit is reached: which one, and when it lifts, if it said so. */
  readonly usage_limit?: UsageLimit;
  /** Set only on a run with a token cap: about how many tokens all its sessions have used, and the cap. */
  readonly tokens?: { readonly used: number; readonly cap: number };
  /** Deterministic TL;DR assembled for the post-spec approval gate, null until assembled. */
  readonly tldr: readonly string[] | null;
  /** Build summary, `null` until the build stage has run (or when `--spec-only`). */
  readonly build: { readonly ok: boolean; readonly exit_code: number; readonly phases_run: number; readonly final_state: string } | null;
  readonly paused_after_phase?: number | null;
  /** What the agents between spec and build, and the application check, did; `null` until they have run. */
  readonly agents: {
    readonly architecture: { readonly chosen: string; readonly why: string; readonly provider: string } | null;
    readonly implications: { readonly acceptanceAdded: number; readonly outOfScopeAdded: number } | null;
    readonly application: { readonly passed: boolean; readonly met: number; readonly unmet: number; readonly could_not_run: string | null } | null;
  } | null;
  /** Who wrote and who reviewed, and how independent the review was (the person can act on a weak one). */
  readonly review?: { readonly author: string; readonly reviewer: string; readonly level: string; readonly text: string };
  /**
   * Set when light was asked for and refused (the hard list, or `level.lightRisk: "refuse"`). The plan is kept; confirming once with the acknowledgement
   * (`--accept-light-risk`, or `accept_light_risk` with level light at the approval gate) continues it as light, or it continues as full.
   */
  readonly light_risk?: { readonly refused: true; readonly hard: boolean; readonly message: string; readonly reasons: readonly string[] };
  /** Whether the tests passed on the finished files (see tests-passed.ts): the one answer every message reads. Absent until a build has ended. */
  readonly tests?: FinalTests;
  /** Only on a run that stops at its plan: the task's grade, whether the spec discussion will be held, and the one line for the person. Absent when there is nothing to say. */
  readonly task_size?: { readonly grade: TaskGrade | null; readonly discussion: boolean; readonly line: string; readonly change: "on" | "off" | null };
  /** Repo-relative path of the plain-language run summary, or `null`. */
  readonly summary_path: string | null;
  readonly warnings: readonly string[];
  readonly problems: readonly string[];
}

/** The warnings for phases whose pre-mortem the token cap or a usage limit skipped and that no later session ran, leaving out those `said` already holds. */
async function skippedPremortems(repoDir: string, runId: string, said: readonly string[]): Promise<string[]> {
  const log = await readFile(`${osaDir(repoDir)}/runs/${runId}/events.jsonl`, "utf8").catch(() => "");
  const skipped = new Map<number, string>();
  for (const line of log.split("\n")) {
    try {
      const e = JSON.parse(line) as { event?: unknown; data?: { phase?: unknown; reason?: unknown } };
      if (typeof e.data?.phase !== "number") continue;
      if (e.event === "premortem_skipped" && e.data.reason === "token_cap") skipped.set(e.data.phase, "the run's token cap (providers.maxRunTokens)");
      else if (e.event === "premortem_skipped" && e.data.reason === "usage_limit") skipped.set(e.data.phase, "the AI provider's usage limit");
      else if (e.event === "premortem_check") skipped.delete(e.data.phase);
    } catch {
      // a damaged or empty line says nothing
    }
  }
  return [...skipped]
    .filter(([phase]) => !said.some((w) => w.startsWith(`The pre-mortem of stage ${String(phase)} was not run`)))
    .map(([phase, what]) => `The pre-mortem of stage ${String(phase)} was not run: ${what} had been reached in an earlier session, and it has not been run since.`);
}

/** Repo-relative directory holding one run's tracked artifacts. */
export function runDirRel(runId: string): string {
  return `runs/${runId}`;
}

/** Repo-relative path of the baby PRD for `runId`. */
export function babyPrdRelPath(runId: string): string {
  return `${runDirRel(runId)}/baby-prd.md`;
}

async function readAttachments(repoDir: string, files: readonly string[]): Promise<IntakeFile[]> {
  const out: IntakeFile[] = [];
  for (const f of files) {
    const abs = /^([a-zA-Z]:[\\/]|\/)/.test(f) ? f : `${repoDir}/${f}`;
    try {
      out.push({ path: f, content: await readFile(abs, "utf8") });
    } catch (err) {
      throw new UsageError(`Cannot read --file "${f}": ${err instanceof Error ? err.message : String(err)}`, { file: f });
    }
  }
  return out;
}

function counts(prd: BabyPrd): { risky: number; safe: number; defaulted: number } {
  const risky = prd.assumptions.filter((a) => a.risk === "risky").length;
  const defaulted = prd.assumptions.filter((a) => a.risk === "defaulted").length;
  const safe = prd.assumptions.length - risky - defaulted;
  return { risky, safe, defaulted };
}

function lockLabel(outcome: LockOutcome): OsaRunReport["lock"] {
  return outcome.kind;
}

/**
 * Runs intake and the lock (and, in later workstreams, everything after). Returns a report; a modelled
 * stop (cancel, refused auto-lock) is a normal return with a non-zero `exit_code`, while a broken
 * invariant (provider failure at intake, PRD tampering) throws a `OsaError`.
 */
export async function runOsaCommand(opts: OsaCommandOptions, deps: OsaDeps = {}): Promise<OsaRunReport> {
  const track: StopTracker = {
    config: null,
    events: null,
    runId: null,
    prdGenerated: null,
    prdLocked: null,
    stage: "research",
    recorded: false,
    measurements: null,
    warnings: null,
    flushWaitMs: deps.measurements?.flushWaitMs ?? MEASUREMENT_FLUSH_WAIT_MS,
    capMessage: null,
    limitGate: null,
    tokenUse: null,
  };
  try {
    const report = await beforeApproval(() => runOsaCommandInner(opts, deps, track));
    await closeMeasurements(track);
    const use = track.tokenUse === null ? null : await track.tokenUse();
    return use === null ? report : { ...report, tokens: use };
  } catch (err) {
    await track.tokenUse?.().catch(() => null);
    // A run that stops by an exception after the lock (a tampered PRD, a failed research or spec stage) is the most useful thing to remember,
    // so it is captured too -- fail-soft, and the original error is what the caller sees.
    await captureThrownStop(opts.repoDir, track, err).catch(() => undefined);
    await closeMeasurements(track);
    const carryOn = track.prdLocked !== null && track.stage !== "build" ? track.runId : null;
    const limit = track.limitGate?.hit ?? (err instanceof Error && usageLimitTold(err.message) !== null ? (track.limitGate?.met ?? null) : null);
    const stop = limitStopFor(err, limit, carryOn);
    throw stop === err ? capStopFor(err, track.capMessage?.() ?? null, carryOn) : stop;
  }
}

/** What the wrapper needs to remember a run that ended by exception: filled in as the run passes each point. */
interface StopTracker {
  config: OsaConfig | null;
  events: EventSink | null;
  runId: string | null;
  prdGenerated: BabyPrd | null;
  prdLocked: BabyPrd | null;
  stage: "research" | "spec" | "build";
  /** True once the normal end-of-run memory write has been reached (so the wrapper never records the same run twice). */
  recorded: boolean;
  measurements: MeasurementRecorder | null;
  /** The run's warnings array, shared with the report, so a warning pushed while flushing still reaches the caller. */
  warnings: string[] | null;
  flushWaitMs: number;
  /** Set when the run has a token cap: the sentence a stage that failed because the cap refused its calls stops the run with, or null. */
  capMessage: (() => string | null) | null;
  /** Whether a provider answered with the account's usage limit in this session. */
  limitGate: UsageLimitGate | null;
  /** Saves this session's token estimate one last time (every way out calls it) and, with a cap, gives the run's use for the report. */
  tokenUse: (() => Promise<NonNullable<OsaRunReport["tokens"]> | null>) | null;
}

const MEASUREMENT_FLUSH_WAIT_MS = 5_000;
const MEASUREMENT_FLUSH_TIMEOUT_WARNING = "KStack could not finish writing this run's measurement record in time; the build itself was not affected.";

/** Ends every stage still open as stopped, then waits a bounded time for pending measurement writes; a hung write never holds up the run. */
async function closeMeasurements(track: StopTracker): Promise<void> {
  const recorder = track.measurements;
  if (recorder === null) return;
  try {
    for (const stage of MEASUREMENT_STAGES) void recorder.endStage(stage, "stopped");
    // The timer stays referenced while the run waits on it: an unreferenced one lets the process exit mid-run when a hung write is all that is left.
    // It is cleared as soon as the flush settles, so a finished flush never holds the process for the rest of the bound.
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<"timed_out">((resolve) => {
      timer = setTimeout(() => resolve("timed_out"), track.flushWaitMs);
    });
    const flushed = recorder.flush().then(() => "flushed" as const);
    let outcome: "flushed" | "timed_out";
    try {
      outcome = await Promise.race([flushed, waited]);
    } finally {
      clearTimeout(timer);
    }
    const warnings = track.warnings;
    if (outcome === "timed_out" && warnings !== null && !warnings.some((w) => w.includes("measurement record"))) warnings.push(MEASUREMENT_FLUSH_TIMEOUT_WARNING);
  } catch {
    // Measurements are a side channel: they never change the report or the error the caller sees.
  }
}

async function reportTestCommandDrift(repoDir: string, pin: TestCommandPin, config: OsaConfig, events: EventSink, warnings: string[], phase: number): Promise<void> {
  try {
    for (const drift of await checkTestCommandDrift(repoDir, pin, config, phase)) {
      warnings.push(`The approved test command or the script it runs changed during the build (${drift.kind}, phase ${String(phase)}); KStack keeps using the approved command.`);
      await events.emit("test_command_changed", { kind: drift.kind, phase });
    }
  } catch {
    // A drift check never changes the build's control flow.
  }
}

async function pinTestCommand(repoDir: string, runId: string, config: OsaConfig, events: EventSink, named: string[] | null = null): Promise<TestCommandPin> {
  let resolution = await resolveTestCommand(repoDir, config);
  if (named !== null) resolution = { status: "detected", argv: named, source: "spec", script: null };
  const pin = createPin(runId, resolution, config, new Date());
  await writePin(repoDir, pin);
  await events.emit("test_command_pinned", { status: pin.status, source: pin.source });
  return pin;
}

/** The pin saved for a run carried on from its gate. Null (with one warning) when the run predates the pin or the pin cannot be read; never re-detected. */
async function loadSavedTestPin(repoDir: string, runId: string, warnings: string[], unreadable: { value: boolean }): Promise<TestCommandPin | null> {
  try {
    const pin = await readPin(repoDir, runId);
    // Whatever the saved file says about where its command comes from: once the spec named one, no other runs.
    if (pin !== null && pin.argv !== null && (pin.source === "spec" || (await specNamedTestCommand(repoDir, runId))) && !(await isRecordedTestCommand(repoDir, runId, pin.argv))) {
      unreadable.value = true;
      warnings.push("The saved test command is no longer the one the spec named and you were shown, so it is not run and the tests are unverified.");
      return null;
    }
    if (pin !== null) return pin;
  } catch {
    unreadable.value = true;
    warnings.push("The test command saved for this run could not be read, so its tests are unverified; the saved file was left unchanged.");
    return null;
  }
  warnings.push("This run was started by an earlier KStack version and has no saved test command, so its tests are unverified.");
  return null;
}

/** Carry-on: a tests.timeoutMs edited since the approval is re-read and used. The command pin and its approval are untouched. Silent when nothing changed. */
async function refreshSavedLimit(repoDir: string, pin: TestCommandPin, config: OsaConfig, events: EventSink, warnings: string[]): Promise<TestCommandPin> {
  try {
    const { pin: next, change } = await refreshPinLimit(repoDir, pin, config);
    if (change !== null) {
      await events.emit("test_limit_changed", { old_ms: change.old, new_ms: change.new });
      warnings.push(`The test-suite time limit was changed in the config since the plan was approved (${String(change.old)} ms to ${String(change.new)} ms); the new limit is used. The approved test command is unchanged.`);
    }
    return next;
  } catch {
    return pin;
  }
}

/** One line after the baseline: the phase limit that is in force when the user set none (the fallback is stated, not silent). */
async function noteScaledLimit(repoDir: string, runId: string, pin: TestCommandPin, warnings: string[]): Promise<void> {
  // A command the spec named has no baseline by design, so there is nothing to say about one.
  if (pinLimitIsExplicit(pin) || pin.source === "spec") return;
  try {
    const limit = phaseLimit(pin, (await readSuiteRuns(repoDir, runId))?.runs ?? null);
    if (limit.fallbackReason !== null) warnings.push(`The flat default test limit of ${String(Math.round(pin.timeout_ms / 60_000))} minutes applies to the phase runs: ${limit.fallbackReason}.`);
    else if (limit.scaled) warnings.push(`The phase test runs are limited to ${String(Math.round(limit.timeoutMs / 60_000))} minutes (twice the baseline's measured time); set tests.timeoutMs to use a flat limit.`);
  } catch {
    // A note that cannot be built is left out.
  }
}

function suiteLimitLines(lastMs: number | null, pin: TestCommandPin): string[] {
  const warning = suiteLimitWarning(lastMs, pin.timeout_ms);
  return warning === null ? [] : [warning];
}

function mirrorSuiteRun(measurements: MeasurementRecorder, entry: SuiteRunEntry): void {
  void measurements.recordSuiteRun({
    id: entry.id,
    kind: entry.kind,
    phase: entry.phase,
    phase_run_id: entry.phase_run_id,
    tested_commit: entry.tested_commit,
    result: entry.result,
    duration_ms: entry.duration_ms,
    started_at: entry.started_at,
    stale: false,
  });
}

/** The per-provider slot limits a run's scheduler is built with: each provider of the resolved pool with its `maxConcurrent`. A config error throws as `resolvePool` does. */
export function schedulerLimitsFor(config: OsaConfig, plan: SeatChoice): Partial<Record<ProviderId, number>> {
  const limits: Partial<Record<ProviderId, number>> = {};
  for (const seat of resolvePool(config, plan)) limits[seat.provider] = seat.maxConcurrent;
  return limits;
}

/** The model each tool of the pool takes a failed turn over with (`providers.fallback`): the one the pool or its seat names, never silently the tool's default. */
function backupModelsOf(config: OsaConfig, plan: SeatChoice): Partial<Record<ProviderId, string>> {
  return Object.fromEntries(resolvePool(config, plan).flatMap((s) => (s.model === null ? [] : [[s.provider, s.model]])));
}

/**
 * The slot limits of the turns that build a phase in parts. With `build.parallel.enabled` and no `providers.pool`, a provider that holds BOTH builder seats gets
 * two places, so that one provider is enough for two builders at once; never more than two builders in all. A pool the person set counts as written. Only for
 * the parts: the run's own scheduler keeps {@link schedulerLimitsFor}, and without a pool the research and spec swarms stay off.
 */
export function builderLimitsFor(config: OsaConfig, plan: SeatChoice): Partial<Record<ProviderId, number>> {
  const limits = schedulerLimitsFor(config, plan);
  if (!config.build.parallel.enabled || config.providers.pool !== undefined) return limits;
  const [first, second] = [0, 1].map(
    (letter_index) =>
      planTurnSequence({
        executor_providers: [plan.pair[0], plan.pair[1]],
        reviewer_provider: null,
        builder_only: true,
        part_plan: { letter_index, second_pass: "never" },
        ...(config.providers.rolePins !== undefined ? { role_pins: config.providers.rolePins } : {}),
      } as TurnPlanInput)[0]?.provider,
  );
  return first !== undefined && first === second ? { ...limits, [first]: 2 } : limits;
}

/**
 * Why no approved test command would run on the joined work of two builders, as the end of "... because"; null when one does. It must be known, approved, and
 * not one that already failed to start in the test run before the build.
 */
export async function testsWouldNotRun(repoDir: string, runId: string, pin: TestCommandPin | null): Promise<string | null> {
  if (pin === null || pin.argv === null) return "this project has no known test command";
  if (!pin.approved) return "the project's test command was not approved";
  const runs = (await readSuiteRuns(repoDir, runId).catch(() => null))?.runs ?? [];
  const before = runs.filter((r) => r.kind === "baseline" && r.command_sha256 === pin.command_sha256).at(-1);
  return before?.result === "could_not_start" ? "the project's test command could not be started before the build" : null;
}

/** The run id the combine record of a phase built in parts carries, or null when the phase has no combine record. */
async function combineRunIdOf(repoDir: string, osaRunId: string, phase: number): Promise<string | null> {
  try {
    return (await readHandoffRecord(combinePath(repoDir, osaRunId, phase))).run_id;
  } catch {
    return null;
  }
}

/**
 * The commit a phase starts from, found in the run's history: the initial phase context commit for phase 1 (the phase starts at it), and the step 14
 * handoff commit of the phase before for a later phase. Null when the history does not show it.
 */
async function phaseStartCommit(repoDir: string, osaRunId: string, phase: number): Promise<string | null> {
  const subject = phase === 1 ? `chore: initial phase context for OSA run ${osaRunId}` : `chore: step 14 handoff for phase ${String(phase - 1)} of OSA run ${osaRunId}`;
  const found = await runProcess({ command: "git", args: ["log", "-1", "--format=%H", "--fixed-strings", `--grep=${subject}`, "HEAD"], cwd: repoDir, timeoutMs: 60_000 });
  const sha = found.stdout.trim();
  return found.exitCode === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

/**
 * Whether a phase already started building one part at a time. It counts as started when ANY of these holds: a ledger entry of the phase that is not
 * part-owned (a part's, or a combined review attempt's, turn is not sequential); its turn-level resume is defined for it; HEAD is past the commit the
 * phase started from (a run from before the ledger existed shows this in its history). An unreadable ledger or index counts as started, so the phase
 * stays sequential rather than being guessed at.
 */
export async function phaseStartedSequentially(repoDir: string, osaRunId: string, phase: number, turnResume: TurnResumeStart | undefined): Promise<boolean> {
  try {
    if (turnResume !== undefined && turnResume.phase === phase) return true;
    const entries = (await readTurnLedger(repoDir, osaRunId))?.entries ?? [];
    const owned = new Set((await readPartsIndex(repoDir, osaRunId))?.entries.map((e) => e.phase_run_id) ?? []);
    const combined = await combineRunIdOf(repoDir, osaRunId, phase);
    if (combined !== null) owned.add(combined);
    for (const id of await reviewAttemptRunIds(repoDir, osaRunId, phase)) owned.add(id);
    if (entries.some((e) => e.phase === phase && e.part === undefined && !owned.has(e.phase_run_id))) return true;
    const start = await phaseStartCommit(repoDir, osaRunId, phase);
    const head = await revParse(repoDir, "HEAD");
    return start !== null && head !== start && (await isAncestor(repoDir, start, head));
  } catch {
    return true;
  }
}

/** Whether the parts index holds parts of this phase. Throws when the index cannot be read; the caller then treats the phase as built in parts. */
async function phaseIsInParts(repoDir: string, osaRunId: string, phase: number): Promise<boolean> {
  return ((await readPartsIndex(repoDir, osaRunId))?.entries ?? []).some((e) => e.phase === phase);
}

/** One baseline run on the starting commit, once per run. Never stops the build: a result that is not a pass becomes one warning. */
async function runBaseline(repoDir: string, runId: string, pin: TestCommandPin, config: OsaConfig, events: EventSink, measurements: MeasurementRecorder, warnings: string[], runSuite: (input: RunTestSuiteInput) => Promise<TestSuiteOutcome> = runTestSuite): Promise<void> {
  if (!pin.approved || pin.argv === null || !pin.baseline_enabled) return;
  let store: SuiteRunStore | null;
  try {
    store = await readSuiteRuns(repoDir, runId);
  } catch {
    warnings.push("The test-suite record for this run could not be read, so the baseline test run was skipped.");
    return;
  }
  if (store?.runs.some((r) => r.kind === "baseline") === true) return;

  await reportTestCommandDrift(repoDir, pin, config, events, warnings, 0);
  void measurements.startStage("baseline");
  try {
    const { entry, changedPaths } = await runSuite({ repoDir, osaRunId: runId, pin, kind: "baseline", phase: 0, phaseRunId: null });
    mirrorSuiteRun(measurements, entry);
    if (changedPaths > 0) warnings.push(`The test command changed ${String(changedPaths)} file(s) outside .osa/ while it ran; they were left in place.`);
    await events.emit("test_suite_run", { kind: "baseline", phase: 0, result: entry.result, duration_ms: entry.duration_ms });
    if (entry.result === "failed") {
      warnings.push(`The test suite was already failing before the build (baseline at ${(entry.tested_commit ?? "unknown").slice(0, 12)}).`);
    } else if (entry.result !== "passed") {
      warnings.push(`KStack could not tell whether tests were failing before the build (${entry.result}).`);
    }
    void measurements.endStage("baseline", "ok");
  } catch {
    void measurements.endStage("baseline", "stopped");
    warnings.push("The baseline test run could not be recorded, so the build continues without it.");
  }
}

function measurementSessionKind(opts: OsaCommandOptions): MeasurementSessionKind {
  if (opts.resumeBuild === true) return "resume_build";
  if (opts.fromSpec === true) return "from_spec";
  if (opts.fromDraft === true) return "from_draft";
  return "new";
}

async function measurementEnvironment(repoDir: string): Promise<MeasurementEnvironment> {
  const git = await gitVersion(repoDir).catch(() => null);
  let osaVersion: string | null = null;
  try {
    const pkg = JSON.parse(await readFile(`${packageRoot()}/package.json`, "utf8")) as { version?: unknown };
    osaVersion = typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    osaVersion = null;
  }
  return { platform: process.platform, arch: process.arch, node_version: process.version, git_version: git, osa_version: osaVersion, cpu_count: cpus().length };
}

async function openMeasurements(opts: OsaCommandOptions, runId: string, config: OsaConfig, warnings: string[], events: EventSink, mdeps: MeasurementDeps | undefined): Promise<MeasurementRecorder> {
  const recorder = await MeasurementRecorder.open(opts.repoDir, runId, measurementSessionKind(opts), {
    ...(mdeps ?? {}),
    onFailure: (message) => {
      warnings.push(`KStack could not write this run's measurement record (${message}); the build itself was not affected.`);
      void events.emit("measurements_write_failed", { reason: message });
    },
  });
  const [executorA, executorB] = config.providers.pair;
  const seats: MeasurementSeats = {
    executor_providers: [executorA, executorB],
    seat_models: [config.providers.seatModels[0] ?? null, config.providers.seatModels[1] ?? null],
    builder_model: config.providers.builderModel ?? null,
    reviewer_model: config.providers.reviewerModel ?? null,
  };
  void recorder.setEnvironment(await measurementEnvironment(opts.repoDir));
  void recorder.setSeats(seats);
  return recorder;
}

/** Reads the durable ledger into the measurement record. A ledger that cannot be read is simply not measured. */
async function syncMeasurementTurns(repoDir: string, runId: string, recorder: MeasurementRecorder): Promise<readonly TurnLedgerEntry[]> {
  try {
    const entries = (await readTurnLedger(repoDir, runId))?.entries ?? [];
    void recorder.syncTurns(entries);
    return entries;
  } catch {
    return [];
  }
}

async function closePhaseMeasurements(repoDir: string, runId: string, recorder: MeasurementRecorder, phase: number, phaseRunId: string): Promise<void> {
  const entries = await syncMeasurementTurns(repoDir, runId, recorder);
  for (const entry of entries.filter((e) => e.phase_run_id === phaseRunId && e.phase === phase)) {
    const report = await readAgentTestReport(agentTestReportPath(repoDir, phaseRunId, phase, entry.turn_index, entry.archetype, entry.provider));
    void recorder.recordAgentReport(phase, phaseRunId, entry.turn_index, report);
  }
  void recorder.endPhase(phase, phaseRunId);
}

/** Saves a run's record to the global store and reports it as one event. Fail-soft: a failure becomes `global_memory_failed` with a class, nothing else. */
async function captureGlobally(repoDir: string, record: RunRecord, events: EventSink): Promise<void> {
  let classify: (e: unknown) => string = () => "other";
  try {
    const capture = await import("../memory/global/capture.ts"); // dynamic: the feature-off static import graph never reaches node:sqlite
    classify = capture.classifyFailure;
    const res = await capture.captureRun(record, repoDir);
    await events.emit("global_memory_written", { saved: res.saved, deduped: res.deduped, refused: res.refused, redacted: res.redacted, reasons: res.reasons, truncated: res.truncated });
  } catch (err) {
    await events.emit("global_memory_failed", { reason: classify(err) });
  }
}

/** Records a run that ended by exception. Only the fixed words below ever describe why: no error message, so no user text or path reaches memory. */
async function captureThrownStop(repoDir: string, t: StopTracker, err: unknown): Promise<void> {
  if (t.recorded || t.prdLocked === null || t.config === null || t.events === null || t.runId === null) return;
  if (!t.config.memory.enabled || !t.config.memory.global.capture) return;
  const because = err instanceof PrdLockViolationError ? "The run was stopped because the locked PRD was changed after the lock." : `The run stopped during ${t.stage} (an error ended it before it finished).`;
  const record: RunRecord = {
    runId: t.runId,
    date: new Date().toISOString().slice(0, 10),
    prdGenerated: t.prdGenerated ?? t.prdLocked,
    prdLocked: t.prdLocked,
    outcome: "stopped",
    stoppedBecause: because,
    specAssumptions: [],
    architecture: null,
    flaggedClaims: [],
    failedResearchItems: [],
    phases: [],
    applicationUnmet: [],
    applicationCouldNotRun: null,
    built: false,
  };
  await captureGlobally(repoDir, record, t.events);
}

/** Why light was refused, kept with the finished plan (see {@link settleProcessLevel}). */
export interface LightRefusal {
  readonly message: string;
  /** True for the hard list (or `level.lightRisk: "refuse"`): it needs the explicit acknowledgement. */
  readonly hard: boolean;
  readonly riskNotes: readonly string[];
}

/**
 * The process level for this run. A fresh intake classifies, applies the flag, config and acknowledgement rules, and writes the record once;
 * a run carried on from its draft or gate reads the record back. No record means full (older runs). Throws UsageError to refuse light.
 */
async function settleProcessLevel(input: {
  readonly repoDir: string;
  readonly runId: string;
  readonly prd: BabyPrd;
  readonly assessment: ProcessAssessment | null;
  /** The model's grade of the task; null when it gave none. Absent when none was asked for, and then none is kept. */
  readonly taskGrade?: TaskGradeReply | null;
  readonly discussionChoice?: DiscussionChoice;
  readonly config: OsaConfig;
  readonly events: EventSink;
  readonly decide: boolean;
  readonly request: LevelRequest;
}): Promise<{ readonly record: ProcessLevelRecord | null; readonly carriedFrom: ProcessLevel | null; readonly refusal?: LightRefusal }> {
  if (!input.decide) {
    const read = await readProcessLevel(input.repoDir, input.runId);
    if (read.kind === "unreadable") throw new Error(`${read.path} exists but cannot be read (${read.message}); the run stops rather than guess its process level.`);
    return read.kind === "ok" ? carryOnProcessLevel(input, read.record) : { record: null, carriedFrom: null };
  }
  const declaredPaths = input.assessment?.declaredPaths ?? [];
  const classification = classifyProcessLevel({
    prd: input.prd,
    assessment: input.assessment,
    riskyPaths: input.config.process.riskyPaths,
    limits: input.config.process.light,
    hardPaths: input.config.level.hardPaths,
    hardKeywords: input.config.level.hardKeywords,
    testEvidence: await testEvidenceFor(input.repoDir, declaredPaths),
  });
  const decision = decideProcessLevel(classification, { ...input.request, lightRisk: input.config.level.lightRisk });
  // A refusal never throws the finished plan away: the record is written as full with the refusal, and the caller returns the plan with the risk note
  // so that one confirmation (switching to light with the acknowledgement) continues it.
  const refusal: LightRefusal | undefined = decision.ok ? undefined : { message: decision.message, hard: decision.hard, riskNotes: decision.riskNotes };
  const effective: Extract<LevelDecision, { ok: true }> = decision.ok ? decision : { ok: true, level: "full", source: "classifier", acknowledgement: null, riskNotes: [] };
  const record = buildProcessLevelRecord({
    runId: input.runId,
    classification,
    decision: effective,
    limits: input.config.process.light,
    declaredPaths,
    decidedAt: new Date().toISOString(),
    ...(refusal !== undefined ? { refusal } : {}),
    ...(input.taskGrade !== undefined ? { taskGrade: settleTaskGrade(input.taskGrade, countTask(input.prd, input.assessment)) } : {}),
    ...(input.discussionChoice !== undefined ? { discussionChoice: input.discussionChoice } : {}),
  });
  await writeProcessLevel(input.repoDir, record);
  await input.events.emit("process_level_decided", { level: record.level, classified: record.classified, source: record.source, signals: record.signals.map((s) => s.id) });
  return { record, carriedFrom: null, ...(refusal !== undefined ? { refusal } : {}) };
}

/**
 * A build carried on from a stop may switch its rest to full, never to light midway. Switching records `source: "gate"` and reports the level the
 * carried-on phase started under, so that phase keeps its own slot plan.
 */
async function carryOnProcessLevel(
  input: { readonly repoDir: string; readonly events: EventSink; readonly request: LevelRequest },
  record: ProcessLevelRecord,
): Promise<{ readonly record: ProcessLevelRecord; readonly carriedFrom: ProcessLevel | null }> {
  if (input.request.flag === null || input.request.flag === record.level) return { record, carriedFrom: null };
  if (input.request.flag === "light") {
    throw new UsageError("A build already under way cannot switch to light. Carry on with --level full, or start a new run for light.", { flag: "--level" });
  }
  const updated: ProcessLevelRecord = { ...record, level: "full", source: "gate" };
  await writeProcessLevel(input.repoDir, updated);
  await input.events.emit("process_level_decided", { level: updated.level, classified: updated.classified, source: updated.source, signals: updated.signals.map((s) => s.id) });
  return { record: updated, carriedFrom: record.level };
}

/** The seats a run uses, planned from a config: the plan, the config with it written in, the roles it gives and the Kiro listing warnings. */
export interface RunSeatChoice {
  readonly seatPlan: SeatPlan;
  readonly config: OsaConfig;
  readonly resolvedRoles: ResolvedRoles | null;
  readonly kiroWarnings: readonly string[];
  /** The tools Harnessify picked from by itself, when the config names no pair: a later job of the run is planned from these, not from what is installed then. */
  readonly pickedFrom?: readonly ProviderId[];
}

/** The tools a later job of a run may pick from, and those of them that the approved roles run on. */
interface KeptTools {
  readonly from: readonly ProviderId[];
  readonly needed: readonly ProviderId[];
}

/**
 * The seats a run would use with `config`, planned the way a run plans them (src/osa/seats.ts). When OSA chooses the providers itself (`pairSet` false)
 * the installed providers are checked and asked a tiny question first. Pass `pairSet` true to plan without asking any provider. `discover: false` also reads
 * no Kiro listing (a preview: the seats that depend on the listing are then not known). `keep`: the tools an earlier job of the run picked from; no
 * other is picked, and when one that has a role is gone the run stops instead of handing its work to another model. Writes nothing.
 */
export async function planRunSeats(repoDir: string, config: OsaConfig, pairSet: boolean, deps: OsaDeps, options: { readonly discover?: boolean; readonly keep?: KeptTools } = {}): Promise<RunSeatChoice> {
  const discover = options.discover !== false;
  const preflight = pairSet ? null : await (deps.preflightFn ?? (() => runPreflight(repoDir)))();
  const keep = pairSet ? undefined : options.keep;
  let healthy = preflight === null ? [] : healthyProviders(preflight).filter((p) => keep?.from.includes(p) !== false);
  const refusals = preflight?.providers.flatMap((p) => p.problems).filter(isRefusal) ?? [];
  let skipped: { provider: ProviderId; reason: string }[] = [];
  if (discover && healthy.includes("claude-code")) checkClaudeSettings(repoDir);
  if (!pairSet && healthy.length > 0 && discover) {
    const probe = deps.probeProvider ?? (deps.textCall === undefined ? liveProbe({ cwd: repoDir, ...(config.providers.modelOverrides !== undefined ? { modelOverrides: config.providers.modelOverrides } : {}) }) : null);
    if (probe !== null) {
      const probed = await probeProviders(healthy, probe);
      healthy = probed.live;
      skipped = probed.skipped;
    }
  }
  const gone = (keep?.needed ?? []).filter((p) => !healthy.includes(p));
  if (gone.length > 0) {
    const why = gone.map((p) => `${p} (${skipped.find((s) => s.provider === p)?.reason ?? preflight?.providers.find((q) => q.provider === p)?.problems.join("; ") ?? "not found"})`).join(" and ");
    throw new UsageError(`This run was planned with ${(keep?.needed ?? []).join(" and ")}, and now this does not answer: ${why}. The run stopped, and no other AI model took over the work. Make it work again and carry the run on; or name the AI tools you want in osa.config.json (providers.pair) and carry it on with those.`, { toolsGone: true });
  }
  // Kiro's models, when a seat may be on Kiro and the config names none: Kiro's own listing, or the built-in list when that fails (src/osa/seats.ts).
  const kiroSeat = pairSet ? config.providers.pair.includes("kiro-cli") : healthy.includes("kiro-cli");
  const kiroListing = discover && kiroSeat && config.providers.models?.["kiro-cli"] === undefined ? await discoverKiroModels(deps.kiroModels ?? (() => new KiroCliAdapter().listModels())) : null;
  const seatPlan = planSeats({ config, pairSet, healthy, skipped, refusals, ...(kiroListing !== null ? { discovered: { "kiro-cli": kiroListing.models }, kiroExcluded: kiroListing.kiroExcluded } : {}) });
  const applied = applySeatPlan(config, seatPlan);
  // Who does what, as it will really run. Reporting only: a failure here must never stop a run.
  let resolvedRoles: ResolvedRoles | null = null;
  try {
    resolvedRoles = resolveRoles(applied, seatPlan.candidates, { ...DEFAULT_ROLE_PROBE, ...(deps.canExecute !== undefined ? { canExecute: deps.canExecute } : {}) });
  } catch {
    resolvedRoles = null;
  }
  return { seatPlan, config: applied, resolvedRoles, kiroWarnings: kiroListing?.warnings ?? [], ...(pairSet ? {} : { pickedFrom: [...new Set(seatPlan.candidates.map((s) => s.provider))] }) };
}

/** {@link planRunSeats} for a run whose roles were chosen in a chat (src/osa/chosen-roles.ts): the others are planned as usual and stay where they were. */
export async function planChosenSeats(repoDir: string, config: OsaConfig, pairSet: boolean, deps: OsaDeps, chosen: ChosenRoles, options: { readonly discover?: boolean; readonly keep?: KeptTools } = {}): Promise<RunSeatChoice> {
  const usual = await planRunSeats(repoDir, config, pairSet, deps, options);
  if (!hasChoice(chosen)) return usual;
  if (usual.resolvedRoles === null) throw new UsageError("The models you named cannot be used: the roles of this setup cannot be worked out. Nothing was started.");
  const planned = { ...(await planRunSeats(repoDir, withChosenRoles(usual.config, usual.resolvedRoles, chosen), true, deps, options)), ...(usual.pickedFrom !== undefined ? { pickedFrom: usual.pickedFrom } : {}) };
  const review = planned.resolvedRoles?.review;
  if (review === undefined) return planned;
  // The notes about the review name the turns that will run; the two seats alone do not say which of them that is.
  return { ...planned, seatPlan: { ...planned.seatPlan, review, notes: [describeIndependence(review.level, review.author, review.reviewer)] } };
}

/** Refusal of a build that had begun when its saved seats cannot be read: nothing is changed and the run is not carried on. */
export const SAVED_SEATS_UNREADABLE = "This build's saved seats cannot be read, so it cannot be carried on safely; start a new run.";

const PAIR_ONLY_RECORD_WARNING = "The saved seats of this build give only its pair and models, so its roles are taken from osa.config.json as they are now.";

/** The seats and roles a run recorded last, as its `seats_resolved` event holds them, when every one of them is recorded. */
export interface SavedSeats {
  readonly pair: [ProviderId, ProviderId];
  readonly seatModels: [string | null, string | null];
  readonly auto: boolean;
  readonly notes: readonly string[];
  readonly roles: Readonly<Record<RoleName, Seat | null>>;
}

/** The pair and models a run recorded last, when the record does not hold every seat and role (it predates `roles`, or lacks a field). */
export interface SavedPair {
  readonly pair: [ProviderId, ProviderId];
  readonly seatModels: [string | null, string | null];
}

/** What a run whose tools Harnessify picked keeps to; null for a run whose config named them, or that did not record them. */
function keptToolsOf(record: SavedRecord | null): KeptTools | null {
  const from = record?.pickedFrom;
  if (record === null || from === undefined) return null;
  const inUse = record.kind === "full" ? [...record.seats.pair, ...Object.values(record.seats.roles).map((s) => s?.provider)] : record.saved.pair;
  return { from, needed: from.filter((p) => inUse.includes(p)) };
}

/** What a run recorded last: all of it (`full`), or the pair and models only (`pair`). */
export type SavedRecord = ({ readonly kind: "full"; readonly seats: SavedSeats } | { readonly kind: "pair"; readonly saved: SavedPair }) & { readonly pickedFrom?: readonly ProviderId[] };

const SavedPairShape = z.object({
  pair: z.tuple([ProviderIdSchema, ProviderIdSchema]),
  seatModels: z.tuple([z.string().min(1).nullable(), z.string().min(1).nullable()]),
});
const SavedRestShape = z.object({ auto: z.boolean(), notes: z.array(z.string()) });
const SavedRolesShape = z.record(z.string(), z.string().min(1).nullable());

/** A role as the event writes it: `provider` or `provider (model)` (see describeRoleSeats). Null when it is not that. */
function seatOfKey(key: string): Seat | null {
  const m = /^([a-z-]+)(?: \((.+)\))?$/.exec(key);
  if (m === null) return null;
  const provider = ProviderIdSchema.safeParse(m[1]);
  return provider.success ? { provider: provider.data, model: m[2] ?? null } : null;
}

/**
 * The seats a run recorded last (its latest `seats_resolved` event), read before the job writes its own. Null when there is no usable seat information: the
 * events file cannot be read, the run recorded no seats, or the pair or models or a recorded role does not have the shape a run writes. A record that has
 * the pair and models but not every role or field is `pair`; nothing else is planned from it.
 */
export async function savedSeatsOf(repoDir: string, runId: string): Promise<SavedRecord | null> {
  let lines: string[];
  try {
    lines = (await readFile(eventsPath(repoDir, runId), "utf8")).split("\n");
  } catch {
    return null;
  }
  let data: unknown = undefined;
  let recorded = false;
  for (const l of lines) {
    try {
      const e = JSON.parse(l) as { event?: unknown; data?: unknown };
      if (e.event === "seats_resolved") {
        data = e.data;
        recorded = true;
      }
    } catch {
      // a damaged line is skipped
    }
  }
  if (!recorded) return null;
  const pair = SavedPairShape.safeParse(data);
  if (!pair.success) return null;
  const rolesRaw = (data as { roles?: unknown }).roles;
  const checkedRoles = rolesRaw === undefined ? { success: true as const, data: {} as Record<string, string | null> } : SavedRolesShape.safeParse(rolesRaw);
  if (!checkedRoles.success) return null;
  const roles: Partial<Record<RoleName, Seat | null>> = {};
  for (const name of ROLE_NAMES) {
    const key = checkedRoles.data[name];
    if (key === undefined) continue;
    const seat = key === null ? null : seatOfKey(key);
    if (key !== null && seat === null) return null;
    roles[name] = seat;
  }
  const picked = z.array(ProviderIdSchema).min(1).safeParse((data as { pickedFrom?: unknown }).pickedFrom);
  const pickedFrom = picked.success ? { pickedFrom: picked.data } : {};
  const rest = SavedRestShape.safeParse(data);
  const allRoles = ROLE_NAMES.every((name) => roles[name] !== undefined);
  if (rest.success && allRoles && roles.builder != null && roles.reviewer != null) {
    return { kind: "full", seats: { pair: pair.data.pair, seatModels: pair.data.seatModels, auto: rest.data.auto, notes: rest.data.notes, roles: roles as Record<RoleName, Seat | null> }, ...pickedFrom };
  }
  return { kind: "pair", saved: pair.data, ...pickedFrom };
}

const PIN_CHOICES: readonly (RolePin | undefined)[] = [undefined, "executor", "reviewer"];
const sameSeat = (a: Seat, b: Seat): boolean => a.provider === b.provider && a.model === b.model;

/** Who wrote the first builder turn of a build, from its turn ledger (its earliest attempt; a backup's comes later); null when the ledger does not say. */
async function firstBuilderThatRan(repoDir: string, runId: string): Promise<{ readonly provider: ProviderId; readonly model: string | null | undefined } | null> {
  // A ledger that cannot be read stops the build where it is carried on (build-resume.ts), with its own words.
  const entries = (await readTurnLedger(repoDir, runId).catch(() => null))?.entries ?? [];
  const first = entries.find((e) => e.archetype === "executor" && e.slot_index === 0 && e.purpose === undefined && e.part === undefined);
  return first === undefined ? null : { provider: first.provider, model: first.model };
}

/**
 * The settings of a build recorded before they were kept: those under which the turn planner gives the saved builder (the turn that writes the diff under
 * review) and reviewer, and, where the turn ledger shows it, the model that wrote the first builder turn. Null when none does.
 *
 * Tried twice. The first time with the models the seats and roles agree on for each tool. A run that was given its models per tool
 * (providers.modelOverrides) has seats that name none and roles that name one, so they agree on nothing: the second time the builder's and reviewer's own
 * models are the ones for their tools, and the builder turns name none of their own.
 */
function settingsFromRecord(saved: SavedSeats, builder: Seat, reviewer: Seat, rolesChosen: boolean, firstRan: Awaited<ReturnType<typeof firstBuilderThatRan>>): RoleSettings | null {
  const [p0, p1] = saved.pair;
  // A builder chosen in a chat wrote every builder turn, so for such a build the pins that say so are tried first: without pins the builder and reviewer can
  // come out the same while the reviewer's tool writes the first builder turn.
  const options: readonly (RolePin | undefined)[] = p0 === p1 ? [undefined] : rolesChosen ? ["reviewer", "executor", undefined] : PIN_CHOICES;
  // builder_model applies to BOTH executor turns, so it is set only when the seats alone do not give the saved builder's model.
  const builderModels: readonly (string | undefined)[] = builder.model !== null ? [undefined, builder.model] : [undefined];
  const seats = [...saved.pair.map((provider, i) => ({ provider, model: saved.seatModels[i] ?? null })), ...ROLE_NAMES.map((n) => saved.roles[n]).filter((s): s is Seat => s !== null)];
  const agreed = pinnedOverrides(seats);
  const passes = [
    { overrides: agreed, models: builderModels, perTool: false },
    { overrides: { ...agreed, ...pinnedOverrides([builder, reviewer]) }, models: [undefined], perTool: true },
  ];
  for (const { overrides, models, perTool } of passes) for (const a of options) {
    for (const b of options) {
      for (const builderModel of models) {
        const pins: Partial<Record<ProviderId, RolePin>> = {};
        if (a !== undefined) pins[p0] = a;
        if (b !== undefined) pins[p1] = b;
        const roleModels = { ...(builderModel !== undefined ? { builder_model: builderModel } : {}), ...(reviewer.model !== null ? { reviewer_model: reviewer.model } : {}) };
        let turns: readonly TurnPlan[];
        try {
          turns = planTurnSequence({ executor_providers: saved.pair, seat_models: saved.seatModels, reviewer_provider: null, role_pins: pins, ...roleModels });
        } catch {
          continue;
        }
        const author = turns[1];
        const turnReviewer = turns[2];
        if (author === undefined || turnReviewer === undefined) continue;
        const authorModel = perTool ? resumingModelOf(author, overrides) : (author.model ?? null);
        if (!sameSeat({ provider: author.provider, model: authorModel }, builder) || !sameSeat({ provider: turnReviewer.provider, model: turnReviewer.model ?? null }, reviewer)) continue;
        let modelOverrides = overrides;
        const first = turns[0] as TurnPlan;
        // Per tool, a first turn on a tool that is neither the builder's nor the reviewer's has a model only the ledger can give.
        if (perTool && first.model === undefined && overrides?.[first.provider] === undefined && firstRan?.model === undefined) continue;
        if (firstRan !== null) {
          if (firstRan.provider !== first.provider) continue;
          // A seat that names no model ran on the model the settings gave for its tool.
          if (first.model === undefined && firstRan.model != null) modelOverrides = { ...modelOverrides, [first.provider]: firstRan.model };
          if (firstRan.model !== undefined && firstRan.model !== resumingModelOf(first, modelOverrides)) continue;
        }
        // A builder chosen in a chat wrote every builder turn (src/osa/chosen-roles.ts); the saved builder and reviewer alone do not show the first one.
        const model = rolesChosen && builder.model !== null ? builder.model : builderModel;
        return {
          ...(Object.keys(pins).length > 0 ? { rolePins: pins } : {}),
          ...(model !== undefined ? { builderModel: model } : {}),
          ...(reviewer.model !== null ? { reviewerModel: reviewer.model } : {}),
          ...(modelOverrides !== undefined ? { modelOverrides } : {}),
        };
      }
    }
  }
  return null;
}

/**
 * The seats of a build that had begun, as it was started: the pair, the models and every role, from its saved `seats_resolved`. Nothing is planned again
 * (no provider is asked, no listing is read). The config supplies only what is not a seat or a role. The build's turns are set up to give the saved
 * builder and reviewer, and the planner and application roles are checked against the config; a config that cannot give them is refused.
 */
async function pinnedSeatChoice(repoDir: string, runId: string, config: OsaConfig, saved: SavedSeats, deps: OsaDeps, rolesChosen: boolean): Promise<RunSeatChoice> {
  const { roles } = saved;
  const builder = roles.builder;
  const reviewer = roles.reviewer;
  if (builder === null || reviewer === null) throw new UsageError(SAVED_SEATS_UNREADABLE);
  // Kept with the run since its seats alone do not give them back; for a run from before that, they are worked out.
  const settings = (await readRoleSettings(repoDir, runId)) ?? settingsFromRecord(saved, builder, reviewer, rolesChosen, await firstBuilderThatRan(repoDir, runId));
  if (settings === null) throw new UsageError("This build's saved seats do not give the models its turns ran on, so it cannot be carried on safely: another model could take a turn. Start a new run.");
  const { premortem, ...roleSettings } = settings;
  const { rolePins: _rolePins, builderModel: _builderModel, reviewerModel: _reviewerModel, planner: _planner, modelOverrides: _overrides, ...rest } = config.providers;
  const { applicationModel: _applicationModel, ...restAgents } = config.agents;
  const { provider: _premortemProvider, model: _premortemModel, ...restPremortem } = config.premortem;
  const pinned: OsaConfig = {
    ...config,
    providers: {
      ...rest,
      pair: saved.pair,
      seatModels: saved.seatModels,
      ...roleSettings,
      ...(roles.planner !== null ? { planner: { provider: roles.planner.provider, ...(roles.planner.model !== null ? { model: roles.planner.model } : {}) } } : {}),
    },
    agents: { ...restAgents, ...(roles.application?.model ? { applicationModel: roles.application.model } : {}) },
    ...(premortem !== undefined ? { premortem: { ...restPremortem, ...premortem } } : {}),
  };
  const candidates = saved.pair.map((provider, i) => ({ provider, model: saved.seatModels[i] ?? null }));
  let derived: ResolvedRoles | null = null;
  try {
    derived = resolveRoles(pinned, candidates, { ...DEFAULT_ROLE_PROBE, ...(deps.canExecute !== undefined ? { canExecute: deps.canExecute } : {}) });
  } catch {
    derived = null;
  }
  for (const name of ["planner", "application"] as const) {
    const savedSeat = roles[name];
    const now = derived?.seats[name] ?? null;
    if (savedSeat !== null && now !== null && !sameSeat(now, savedSeat)) {
      throw new UsageError(`This build's saved seats cannot be carried on safely: osa.config.json now gives its ${name} as ${seatKey(now)}, but the build started with ${seatKey(savedSeat)}. Start a new run.`);
    }
  }
  const flagged = candidates.flatMap((s) => (s.provider === "kiro-cli" && s.model !== null && KIRO_EXCLUDED_MODELS.includes(s.model) ? [s.model] : []));
  const review = { author: builder, reviewer, level: independenceOf(builder, reviewer, classifyModel) };
  const seatPlan: SeatPlan = { pair: saved.pair, seatModels: saved.seatModels, candidates, review, auto: saved.auto, notes: saved.notes, warnings: [...new Set(flagged)].map((model) => kiroExcludedWarning(model)) };
  return { seatPlan, config: pinned, resolvedRoles: { seats: roles, review, ...(derived?.firstBuilder !== undefined ? { firstBuilder: derived.firstBuilder } : {}) }, kiroWarnings: [] };
}

/** Per-provider model overrides that give the same model to every seat and role that uses that provider; a provider with any other model gets none. */
function pinnedOverrides(seats: readonly Seat[]): Partial<Record<ProviderId, string>> | undefined {
  const out: Partial<Record<ProviderId, string>> = {};
  for (const provider of new Set(seats.map((s) => s.provider))) {
    const models = new Set(seats.filter((s) => s.provider === provider).map((s) => s.model));
    const [only] = [...models];
    if (models.size === 1 && only !== null && only !== undefined) out[provider] = only;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The two seats and the build's author and reviewer, as the comparison of seats reads them. */
function buildSeatsOf(pair: readonly ProviderId[], seatModels: readonly (string | null)[], author: Seat | null, reviewer: Seat | null): BuildSeats {
  const comparable = (s: Seat | null): { provider: string; model: string | null } | null => (s === null ? null : { provider: s.provider, model: s.model });
  return { seats: pair.map((provider, i) => ({ provider, model: seatModels[i] ?? null })), author: comparable(author), reviewer: comparable(reviewer) };
}

/** A build's roles as the `seats_resolved` event's `previous` and `now` record them. */
function seatsRecord(pair: readonly ProviderId[], seatModels: readonly (string | null)[], author: Seat | null, reviewer: Seat | null) {
  return { pair, seatModels, roles: { builder: author === null ? null : seatKey(author), reviewer: reviewer === null ? null : seatKey(reviewer) } };
}

/** The pair, models and the roles a saved record gives (no roles when the record does not hold them). */
function savedViewOf(saved: SavedRecord | null): { readonly pair: [ProviderId, ProviderId]; readonly seatModels: [string | null, string | null]; readonly author: Seat | null; readonly reviewer: Seat | null } | null {
  if (saved === null) return null;
  if (saved.kind === "full") return { pair: saved.seats.pair, seatModels: saved.seats.seatModels, author: saved.seats.roles.builder, reviewer: saved.seats.roles.reviewer };
  return { pair: saved.saved.pair, seatModels: saved.saved.seatModels, author: null, reviewer: null };
}

/** A build whose record gives only its pair and models: those are pinned, and everything else is planned from the config as a new run plans it. */
function pairPinnedSeatChoice(repoDir: string, config: OsaConfig, saved: SavedPair, deps: OsaDeps): Promise<RunSeatChoice> {
  return planRunSeats(repoDir, { ...config, providers: { ...config.providers, pair: saved.pair, seatModels: saved.seatModels } }, true, deps);
}

async function runOsaCommandInner(opts: OsaCommandOptions, deps: OsaDeps, track: StopTracker): Promise<OsaRunReport> {
  const runId = deps.runId ?? randomUUID();
  const loaded = deps.config === undefined ? await loadOsaConfig(opts.repoDir) : { config: deps.config, source: null, warnings: [] as string[], explicit: NO_EXPLICIT_KEYS, pairSet: true, setByProject: undefined };
  // The optional plug-ins (CBM, trim-1, quoted stated rules): config < flag. Each is off unless switched on; nothing of an off feature runs.
  const baseConfig = applyFeatureFlags(loaded.config, opts.features ?? {});
  const featureStates = describeFeatures(baseConfig, loaded.explicit, opts.features ?? {});
  // What earlier sessions of this run used (src/osa/token-totals.ts). A run with a cap that has used it up says so here, before anything is asked or written.
  const tokenLedger = await RunTokenLedger.open(opts.repoDir, runId);
  const tokenCap = baseConfig.providers.maxRunTokens;
  if (tokenCap !== undefined) {
    const refusal = capRefusal(opts.repoDir, runId, tokenLedger.saved, tokenCap);
    if (refusal !== null) throw new RunHaltedError(refusal, { tokenCap, tokenCapStop: true });
  }
  // Token accounting (Suite 7a): every text exchange and every provider process is recorded by category, per phase and per run.
  const acct = new TokenAccountant();
  // The live probe is a model call like any other, so it is counted. A test's fake probe or text call replaces it.
  const probeCall = deps.probeTextCall ?? (deps.textCall === undefined ? makeTextCall({ runProcessFn: accountedRunProcess(runProcess, acct), ...(baseConfig.providers.modelOverrides !== undefined ? { modelOverrides: baseConfig.providers.modelOverrides } : {}) }) : null);
  const seatDeps: OsaDeps =
    deps.probeProvider !== undefined || probeCall === null
      ? deps
      : { ...deps, probeProvider: liveProbe({ cwd: opts.repoDir, textCall: accountedTextCall(probeCall, acct), ...(baseConfig.providers.modelOverrides !== undefined ? { modelOverrides: baseConfig.providers.modelOverrides } : {}) }) };
  // Who sits where (src/osa/seats.ts, planRunSeats). A build carried on at a turn keeps the seats and roles it started with (recorded in events.jsonl). A
  // carry-on from osa_build refuses a build whose seats cannot be read at all (src/mcp/tools/osa.ts); here a record with no seats is planned as a new run.
  const saved = opts.resumeBuild === true ? await savedSeatsOf(opts.repoDir, runId) : null;
  // A run carried on before its build began reads the config again, but where Harnessify picked the AI tools itself it does not pick others.
  const earlier = saved ?? (opts.fromSpec === true || opts.fromDraft === true ? await savedSeatsOf(opts.repoDir, runId) : null);
  const keep = keptToolsOf(earlier);
  const chosen = deps.chosenRoles ?? (await readChosenRoles(opts.repoDir, runId));
  if (deps.chosenRoles !== undefined && hasChoice(chosen)) await writeChosenRoles(opts.repoDir, runId, chosen);
  // The short trial calls come before the run has an event log; who watches sees them all the same. Such a call writes no event of its own.
  const trying = { repoDir: opts.repoDir, osaRunId: runId, events: { emit: () => Promise.resolve() }, stallSeconds: baseConfig.monitor.stallSeconds };
  const choice =
    saved === null ? await withLiveContext(trying, () => planChosenSeats(opts.repoDir, baseConfig, loaded.pairSet, seatDeps, chosen, keep === null ? {} : { keep })) : saved.kind === "full" ? await pinnedSeatChoice(opts.repoDir, runId, baseConfig, saved.seats, deps, hasChoice(chosen)) : await pairPinnedSeatChoice(opts.repoDir, baseConfig, saved.saved, deps);

  const seatPlan: SeatPlan = choice.seatPlan;
  let config = choice.config;
  const usedProviders = [...config.providers.pair, ...(config.providers.pool ?? []).map((p) => p.provider), config.providers.planner?.provider, ...Object.values(choice.resolvedRoles?.seats ?? {}).map((s) => s?.provider)];
  if (usedProviders.includes("claude-code")) checkClaudeSettings(opts.repoDir);
  // One dispatch scheduler per run: every provider attempt takes a slot of its provider, and the test runs share one queue.
  const limits = schedulerLimitsFor(config, seatPlan);
  const builderLimits = builderLimitsFor(config, seatPlan);
  // Only `providers.fallback: "auto"` lets another provider go on when one has reached the account's usage limit; otherwise the run stops there.
  const limitGate = new UsageLimitGate(config.providers.fallback === "auto" && Object.keys(limits).length > 1);
  track.limitGate = limitGate;
  let scheduler = deps.scheduler ?? createScheduler({ limits, limitGate, ...(config.providers.maxRunTokens !== undefined ? { tokenCap: config.providers.maxRunTokens } : {}) });
  // The cap is over the whole run: what the earlier sessions used, and this session's probes, are already spent.
  scheduler.recordUsage(tokenLedger.earlier + acct.breakdown(null).total);
  const seatCandidates = seatPlan.candidates;
  const resolvedRoles = choice.resolvedRoles;
  const buildReview = resolvedRoles?.review ?? seatPlan.review;
  // Every stage logs through a tracker so planted-instruction evidence (`injection_flagged`) reaches the cross-check and the summary.
  const events: EventSink = new InjectionTracker(deps.events ?? new FileEventSink(opts.repoDir, runId));
  track.events = events;
  track.runId = runId;
  track.config = config;
  // Live view of running turns (read-only observation): the turns of this run report where watch/status can read them.
  enterLiveContext({ repoDir: opts.repoDir, osaRunId: runId, events, stallSeconds: config.monitor.stallSeconds });
  const warnings: string[] = [...loaded.warnings, ...choice.kiroWarnings, ...seatPlan.warnings, ...(saved?.kind === "pair" ? [PAIR_ONLY_RECORD_WARNING] : [])];
  // SW5: the parallel-parts gate is read once per run, here, and its answer is carried through every phase (never re-read). A refusal is named once,
  // here, when it applies to the whole run; a phase refused for its own reason is named by the phase check, and only if nothing was named yet.
  const parallelGate: ParallelGateCheck | null = config.build.parallel.enabled ? await checkParallelGate(undefined, deps.buildStamp !== undefined ? deps.buildStamp : runningBuildStamp()) : null;
  const parallelStartup = parallelGate !== null && !parallelGate.allowed ? parallelGate.reason : null;
  if (parallelStartup !== null) warnings.push(sequentialBuildWarning(parallelStartup));
  // `build.parallel.partReviewers` needs a provider with room for a second turn beside a running builder, or a part's review is skipped.
  const poolWarning = config.build.parallel.enabled ? partReviewersPoolWarning(config.build.parallel.partReviewers === true, builderLimits) : null;
  if (poolWarning !== null) warnings.push(poolWarning);
  const partsPoolWarning = config.build.parallel.enabled ? maxPartsPoolWarning(config.build.parallel.maxParts, config.providers.pair, builderLimits) : null;
  if (partsPoolWarning !== null) warnings.push(partsPoolWarning);
  track.warnings = warnings;
  if (config.spec?.discussion.push === true && config.spec.discussion.enabled === false && (opts.discussion ?? (opts.fromDraft === true ? await keptDiscussionChoice(opts.repoDir, runId) : undefined) ?? "off") === "off") warnings.push("spec.discussion.push is on but spec.discussion.enabled is not, so the ambition push does nothing: it only speaks to the debaters of the spec discussion.");
  const interactive = deps.interactive ?? (process.stdin.isTTY && process.stdout.isTTY);
  const measurements = await openMeasurements(opts, runId, config, warnings, events, deps.measurements);
  track.measurements = measurements;

  if (!opts.yes && !interactive) {
    throw new UsageError(
      "KStack needs an interactive terminal to confirm the lock. Re-run in a terminal, or pass --yes for an " +
        "unattended run (it locks automatically only when there are no risky assumptions).",
    );
  }
  let startingCommit: string;
  try {
    startingCommit = await revParse(opts.repoDir, "HEAD");
  } catch {
    const refusal = await gitRefusal(opts.repoDir);
    if (refusal !== null) throw new UsageError(refusal);
    throw new UsageError(
      `"${opts.repoDir}" is not a git repository with at least one commit. KStack builds inside git (it verifies every ` +
        "phase through git history): run `git init` and make an initial commit, then try again.",
      { repoDir: opts.repoDir },
    );
  }
  void measurements.setStartingCommit(startingCommit);

  // From here the total is saved after every model call and every provider process, and once more on every way out.
  if (tokenLedger.saved.kind === "damaged") warnings.push(`${damagedTotalsMessage(opts.repoDir, runId, tokenLedger.saved.reason)} It was left as it is, so this session's tokens are not added to it.`);
  acct.onRecorded = () => tokenLedger.save(acct.breakdown(null).categories);
  track.tokenUse = async () => {
    if (acct.breakdown(null).total > 0) await tokenLedger.save(acct.breakdown(null).categories);
    if (tokenLedger.writeFailed && !warnings.some((w) => w.includes("token total"))) warnings.push("The run's token total could not be saved, so a later session may count fewer tokens than were used.");
    const cap = config.providers.maxRunTokens;
    return cap === undefined ? null : { used: tokenLedger.earlier + acct.breakdown(null).total, cap };
  };
  if (acct.breakdown(null).total > 0) await acct.onRecorded();

  await events.emit("run_started", { prompt_chars: opts.prompt.length, files: opts.files.length, unattended: opts.yes, ...(opts.build === false && opts.stopAfterPlan !== true && opts.stopAfterSpec !== true ? { spec_only: true } : {}) });
  await events.emit("config_loaded", { source: loaded.source, warnings: loaded.warnings });
  // A build carried on from its gate that now has other seats or roles (the config changed since the spec was written) says so, with both sets.
  const before = savedViewOf(opts.fromSpec === true || saved !== null ? earlier : null);
  const reseated = before !== null && !sameBuildSeats(buildSeatsOf(before.pair, before.seatModels, before.author, before.reviewer), buildSeatsOf(seatPlan.pair, seatPlan.seatModels, buildReview.author, buildReview.reviewer));
  await writeRoleSettings(opts.repoDir, runId, config);
  await events.emit("seats_resolved", {
    pair: seatPlan.pair,
    seatModels: seatPlan.seatModels,
    auto: seatPlan.auto,
    notes: seatPlan.notes,
    ...(resolvedRoles !== null ? { roles: describeRoleSeats(resolvedRoles, deps.firstBuilderInRoles) } : {}),
    ...(choice.pickedFrom !== undefined ? { pickedFrom: choice.pickedFrom } : {}),
    // The roles named in a chat that this job was made with: a choice it was not made with is not held by it (src/mcp/tools/osa.ts).
    ...(hasChoice(chosen) ? { chosen } : {}),
    ...(reseated && before !== null ? { reseated: true, previous: seatsRecord(before.pair, before.seatModels, before.author, before.reviewer), now: seatsRecord(seatPlan.pair, seatPlan.seatModels, buildReview.author, buildReview.reviewer) } : {}),
  });
  // Start-of-run summary of the seats (stderr only), before the first stage call. No prompt, no waiting.
  const planOut = deps.planOut ?? process.stderr;
  const planRoles = resolvedRoles === null ? undefined : Object.entries(resolvedRoles.seats).flatMap(([name, s]) => (s === null ? [] : [{ seat: name, provider: s.provider, model: s.model }]));
  for (const line of summarizePlan(seatPlan.pair.map((provider, i) => ({ seat: String(i), provider, model: seatPlan.seatModels[i] ?? null })), planRoles)) planOut.write(line + "\n");
  await events.emit("review_independence", { role: "build", author: buildReview.author, reviewer: buildReview.reviewer, level: buildReview.level });
  // The red team's role prompt is read NOW, so a missing or oversized custom template fails in seconds, not after the research stage.
  const redTeamTemplate = config.agents.redTeam ? await loadRedTeamTemplate(opts.repoDir, config.agents.redTeamPrompt) : null;
  const reviewText = describeIndependence(buildReview.level, buildReview.author, buildReview.reviewer);
  if (buildReview.level === "same-model" || buildReview.level === "unverified" || seatPlan.auto) warnings.push(...seatPlan.notes);
  for (const f of featureStates) await events.emit("feature_state", { feature: f.id, state: f.enabled ? "enabled" : "disabled", value: f.value, source: f.source });

  const rawTextCall = deps.textCall ?? makeTextCall({ events, runProcessFn: accountedRunProcess(runProcess, acct), ...(config.providers.modelOverrides !== undefined ? { modelOverrides: config.providers.modelOverrides } : {}) });
  // With a run token cap, every text call counts toward it and none starts once it is reached (src/osa/text-cap.ts). Without one, nothing changes.
  let textGuard = config.providers.maxRunTokens !== undefined ? capGuardedTextCall(rawTextCall, acct, scheduler, config.providers.maxRunTokens, (m) => warnings.push(m)) : null;
  // Outermost, so that a call the usage limit keeps from starting counts nothing.
  let textCall = limitGuardedTextCall(textGuard?.textCall ?? accountedTextCall(rawTextCall, acct), limitGate);
  track.capMessage = textGuard === null ? null : textGuard.stopMessage;
  // The pre-mortem records its own usage from the run total (usageTotal below), so it gets the call that does not also record it.
  let premortemTextCall = textGuard === null ? textCall : limitGuardedTextCall(accountedTextCall(rawTextCall, acct), limitGate);
  const files = await readAttachments(opts.repoDir, opts.files);
  // Project memory (WS8): read at intake so assumptions follow what this project has already decided.
  const readMemory = deps.readMemory ?? ((dir: string) => readMemoryForPrompt(dir, config.memory.readBudgetChars));
  const memory = config.memory.enabled ? await readMemory(opts.repoDir) : null;

  // ---- intake (or, when continuing a confirmed plan, the draft the person was shown) ----
  const prdPath = babyPrdRelPath(runId);
  const prdAbs = repoRelToAbs(opts.repoDir, prdPath);
  void measurements.startStage("intake");
  let prd: BabyPrd;
  let assessment = null as ProcessAssessment | null;
  // Asked for in the same intake call, and only when it can matter: with the discussion off the call is exactly what it was.
  const askGrade = discussionMode(config, opts.discussion) !== "off";
  let taskGrade = null as TaskGradeReply | null;
  // The request-cut notice, kept for the gate text: the person must see it before approving the build, not only in the final report.
  let cutNoticeForGate: string | null = null;
  if (opts.fromDraft === true) {
    prd = parseBabyPrd(await readFile(prdAbs, "utf8"));
  } else {
    let cutAnnounced = false;
    const intakeWith = async (answers: Readonly<Record<string, string>> | undefined): Promise<BabyPrd> => {
      const intake = await runIntake(
        { prompt: opts.prompt, files, memory, maxItems: config.research.maxItems, quoteStatedRules: config.intake.quoteStatedRules, announceCut: !cutAnnounced, ...(askGrade ? { askGrade } : {}), ...(deps.chosenRoles !== undefined ? { noModelTalk: true } : {}), ...(answers !== undefined && Object.keys(answers).length > 0 ? { answers } : {}) },
        { textCall, provider: plannerSeatOf(config).provider, model: plannerSeatOf(config).model, cwd: opts.repoDir, timeoutMs: config.providers.textTimeoutMs, events },
      );
      assessment = intake.processAssessment;
      taskGrade = intake.taskGrade;
      // The cut request reaches the person in the report's warnings (the CLI prints them, osa_plan tells the agent to show them), once even when intake runs twice.
      if (intake.requestCutNotice !== null && !cutAnnounced) {
        warnings.push(intake.requestCutNotice);
        cutNoticeForGate = intake.requestCutNotice;
      }
      cutAnnounced = true;
      return intake.prd;
    };
    let finalAnswers: Readonly<Record<string, string>> | undefined = opts.answers;
    prd = await intakeWith(opts.answers);
    // The nudge (S-11): for a broad request in a real terminal, offer the recommended questions. Never blocking: Enter accepts the suggested answer, and
    // when nothing was answered the plan stands (the suggestions stay as `defaulted` assumptions). Answered questions cost one more intake call.
    const nudge = opts.yes ? undefined : (deps.nudgeIo ?? (deps.interactive === undefined && deps.io === undefined && deps.gateIo === undefined && interactive ? makeTerminalNudgeIO() : undefined)); // --yes never asks
    if (nudge !== undefined && opts.answers === undefined && opts.stopAfterPlan !== true && prd.scope === "broad" && prd.recommendedQuestions.length > 0) {
      nudge.show(NUDGE_TEXT);
      const answers: Record<string, string> = {};
      for (const q of prd.recommendedQuestions) {
        const answer = (await nudge.ask(q.question, q.default)).trim();
        if (answer !== "") answers[q.question] = answer;
      }
      if (Object.keys(answers).length > 0) {
        prd = await intakeWith(answers);
        finalAnswers = answers;
      }
    }
    await mkdir(dirname(prdAbs), { recursive: true });
    const planText = renderBabyPrd(prd);
    await writeFile(prdAbs, planText, "utf8");
    // A plan made from the terminal gets the same plan record the MCP tool writes, so the run can be carried on later (`harnessify resume`). osa_plan writes its own.
    if (opts.stopAfterPlan !== true) await writePlanRequest(opts.repoDir, runId, { prompt: opts.prompt, files: opts.files, answers: finalAnswers ?? {}, plan: planText });
  }
  track.prdGenerated = prd;
  void measurements.endStage("intake", "ok");
  const forGrade = { ...(askGrade ? { taskGrade } : {}), ...(opts.discussion !== undefined ? { discussionChoice: opts.discussion } : {}) };
  const settled = await settleProcessLevel({
    repoDir: opts.repoDir,
    runId,
    prd,
    assessment,
    ...forGrade,
    config,
    events,
    decide: opts.fromDraft !== true,
    request: { flag: opts.level ?? null, config: config.process.level, acceptLightRisk: opts.acceptLightRisk === true, acknowledgedBy: opts.acceptLightRiskBy ?? "flag" },
  });
  let processRecord = settled.record;
  const carriedFrom = settled.carriedFrom;
  // Light was asked for and refused. The plan is kept. In a terminal the person is asked once; otherwise the run stops here with the plan and the note.
  let refusal = settled.refusal;
  if (refusal !== undefined && opts.stopAfterPlan !== true && !opts.yes) {
    const confirm = deps.nudgeIo ?? (deps.interactive === undefined && deps.io === undefined && deps.gateIo === undefined && interactive ? makeTerminalNudgeIO() : undefined);
    if (confirm !== undefined) {
      confirm.show(`${refusal.message}\n${refusal.riskNotes.map((n) => `  - ${n}`).join("\n")}`);
      const answer = (await confirm.ask("Continue as a light run and accept this risk? (y/N)", "n")).trim().toLowerCase();
      if (answer === "y" || answer === "yes") {
        const accepted = await settleProcessLevel({ repoDir: opts.repoDir, runId, prd, assessment, ...forGrade, config, events, decide: true, request: { flag: "light", config: config.process.level, acceptLightRisk: true, acknowledgedBy: "plan" } });
        processRecord = accepted.record;
        refusal = undefined;
      }
    }
  }
  if (refusal !== undefined && opts.stopAfterPlan !== true) {
    // One-shot run without a confirmation: stop with the plan and the exact way to continue (nothing was thrown away).
    const lightRisk = { refused: true as const, hard: refusal.hard, message: refusal.message, reasons: refusal.riskNotes };
    return {
      schema_version: 1,
      generated_at: new Date().toISOString(),
      run_id: runId,
      ok: false,
      exit_code: ExitCode.USAGE,
      stage: "intake",
      lock: "not-reached",
      prd_path: prdPath,
      prd_sha256: null,
      assumptions: counts(prd),
      research: null,
      spec: null,
      spec_gate: null,
      tldr: prd.tldr,
      build: null,
      agents: null,
      light_risk: lightRisk,
      summary_path: null,
      warnings,
      problems: [`${refusal.message} The plan is saved at ${prdPath}; run again with --level light --accept-light-risk to continue it as light, or without --level for the full process.`],
    };
  }
  let processLevel: ProcessLevel = processRecord?.level ?? "full";
  if (processRecord !== null) void measurements.setProcessLevel({ level: processRecord.level, classified: processRecord.classified, source: processRecord.source });
  let discussionPlan = planDiscussion(config, processRecord);
  if (opts.stopAfterPlan === true) {
    const { line, grade, answer, change } = discussionPlan;
    return {
      schema_version: 1,
      generated_at: new Date().toISOString(),
      run_id: runId,
      ok: true,
      exit_code: ExitCode.OK,
      stage: "intake",
      lock: "not-reached",
      prd_path: prdPath,
      prd_sha256: null,
      assumptions: counts(prd),
      research: null,
      spec: null,
      spec_gate: null,
      tldr: null,
      build: null,
      agents: null,
      review: { author: seatKey(buildReview.author), reviewer: seatKey(buildReview.reviewer), level: buildReview.level, text: reviewText },
      ...(refusal !== undefined ? { light_risk: { refused: true as const, hard: refusal.hard, message: refusal.message, reasons: refusal.riskNotes } } : {}),
      ...(line !== null ? { task_size: { grade, discussion: answer === "held", line, change } } : {}),
      summary_path: null,
      warnings: refusal !== undefined ? [...warnings, refusal.message] : warnings,
      problems: [],
    };
  }

  // A run from the terminal has no stop between its plan and the spec, so the line about the debate is said here. Only a debate that KStack itself chose is
  // asked about: that is the one moment before it is paid for.
  if (opts.fromDraft !== true && discussionPlan.line !== null) {
    const terminal = opts.yes ? undefined : (deps.nudgeIo ?? (deps.interactive === undefined && deps.io === undefined && deps.gateIo === undefined && interactive ? makeTerminalNudgeIO() : undefined));
    const record = processRecord;
    const ask = terminal !== undefined && record !== null && discussionPlan.answer === "held" && discussionPlan.mode === "auto";
    const hint = ask || discussionPlan.change === null ? "" : ` (--discussion ${discussionPlan.change} changes that for a run.)`;
    (deps.say ?? ((text: string) => terminal?.show(text)))(`${discussionPlan.line}${hint}`);
    if (ask) {
      // Only a plain yes, or Enter, pays for it: "no thanks" must not, and neither must an answer that KStack does not understand.
      const answer = (await terminal.ask("Hold this debate? (Y/n)", "y")).trim().toLowerCase().replace(/[.!]+$/, "");
      if (!["", "y", "yes", "yes please", "yes, please", "ok", "okay", "sure", "on", "debate"].includes(answer)) {
        processRecord = { ...record, discussion_choice: "off" };
        await writeDiscussionChoice(opts.repoDir, runId, "off");
        discussionPlan = planDiscussion(config, processRecord);
        (deps.say ?? ((text: string) => terminal.show(text)))("The AIs will not debate the plan. One AI writes the spec.");
      }
    }
  }

  // ---- lock (now auto-lock before research, no prompt; risky gate moves to post-spec) ----
  // Auto-lock the PRD with no prompt; the gate moved the risky-refusal to the post-spec gate.
  const outcome = await autoLockBabyPrd({ repoDir: opts.repoDir, runId, prdPath, events, unattended: opts.yes });

  if (outcome.kind !== "locked") {
    // This should never happen in auto-lock mode (unattended always locks), but handle it for safety.
    return {
      schema_version: 1,
      generated_at: new Date().toISOString(),
      run_id: runId,
      ok: false,
      exit_code: exitCodeForLockOutcome(outcome),
      stage: "lock",
      lock: lockLabel(outcome),
      prd_path: prdPath,
      prd_sha256: null,
      assumptions: counts(prd),
      research: null,
      spec: null,
      spec_gate: null,
      tldr: null,
      build: null,
      agents: null,
      summary_path: null,
      warnings,
      problems: outcome.kind === "refused" ? [outcome.message] : ["Cancelled at the lock; nothing was run."],
    };
  }

  // Pin the locked hash in THIS process's memory. The on-disk lock record sits in the repository beside the PRD, so an agent that
  // rewrites the PRD could rewrite the record to match; only this copy is out of its reach (Suite 4).
  const pinned = { sha256: outcome.record.sha256, prd_path: outcome.record.prd_path };
  track.prdLocked = outcome.prd; // from here on a stop by exception is worth remembering

  // The harness hashes artifacts_read at head_before, so the locked PRD must be committed before dispatch.
  await commitPaths(opts.repoDir, `chore: lock baby PRD for OSA run ${runId}`, [prdPath]);

  // ---- trimming engine, resolved once: used for every handoff from here on ----
  const resolved = deps.trimmer ?? (await resolveTrimmerLazily(config.trim, { cwd: opts.repoDir, ...(deps.trimSpawn !== undefined ? { runProcessFn: deps.trimSpawn } : {}) }));
  const trimDeps: HandoffDeps = { trimmer: resolved.trimmer, events, defaultBudgetTokens: config.trim.budgetTokens, engineNote: resolved.note };

  // ---- research, spec and the agents between them -- or, for a run carried on from its gate, what was saved there ----
  const agentTimeout = config.providers.textTimeoutMs;
  const planner = plannerSeatOf(config).provider;
  const stoppedAtSpec = (problems: readonly string[]): OsaRunReport => ({
    schema_version: 1,
    generated_at: new Date().toISOString(),
    run_id: runId,
    ok: false,
    exit_code: ExitCode.STAGE_FAILED,
    stage: "spec",
    lock: "locked",
    prd_path: prdPath,
    prd_sha256: outcome.record.sha256,
    assumptions: counts(prd),
    research: null,
    spec: null,
    spec_gate: null,
    tldr: null,
    build: null,
    paused_after_phase: null,
    agents: null,
    review: { author: seatKey(buildReview.author), reviewer: seatKey(buildReview.reviewer), level: buildReview.level, text: reviewText },
    summary_path: null,
    warnings,
    problems,
  });
  /** A stage boundary: if the token cap refused a call in this stage, or the account's usage limit is reached, stop here (the stage is not marked complete, so a rerun redoes it). */
  const stoppedAtCap = (): OsaRunReport | null => {
    if (limitGate.hit !== null) return { ...stoppedAtSpec([`${usageLimitMessage(limitGate.hit)} ${carryOnAfterLimit(runId)}`]), exit_code: ExitCode.RUN_HALTED, usage_limit: limitGate.hit };
    const m = textGuard?.stopMessage() ?? null;
    return m === null ? null : { ...stoppedAtSpec([`${m} ${carryOnAfterCap(runId)}`]), exit_code: ExitCode.RUN_HALTED };
  };
  let carried: Pick<ResumeState, "spec" | "research" | "architecture" | "implications" | "tldr">;
  let specGateRecord: SpecGateRecord;
  // The spec's assumptions, read from the approved spec file (see spec-risky.ts), and the list the run saved them with: a rewrite keeps that list.
  let specRiskyRead: ApprovedSpecRead = { kind: "unreadable", reason: "the spec has not been written" };
  let approvedSaved: readonly string[] = [];
  const planRiskyTexts = outcome.prd.assumptions.filter((a) => a.risk === "risky").map((a) => a.text);
  const specOnlyOf = (read: ApprovedSpecRead): string[] => (read.kind === "ok" ? specOnlyRisky(planRiskyTexts, read.value.risky) : []);
  // A build that had already begun is not asked again about the spec's risky assumptions.
  const resumedBuildRun = opts.resumeBuild === true;
  let testPin: TestCommandPin | null = null;
  const savedPinUnreadable = { value: false };
  const reusable = opts.fromSpec === true ? null : await isReusableSpec(opts.repoDir, runId, outcome.record.sha256);
  if (opts.fromSpec === true || reusable?.reusable === true) {
    const saved = await readResumeState(opts.repoDir, runId);
    if (saved === null) {
      return stoppedAtSpec(["There is no saved state for this run to carry on from (resume-state.json is missing or unreadable), so it cannot continue without redoing the research and spec."]);
    }
    try {
      // A build that had begun has added later phases' specs beside the approved ones, so what must still hold is that the approved files are intact.
      specGateRecord = reusable?.reusable === true ? reusable.record : (opts.resumeBuild === true ? await verifyApprovedSpecIntact(opts.repoDir, runId, outcome.record.sha256) : await verifySpecGate(opts.repoDir, runId, outcome.record.sha256));
    } catch (err) {
      return stoppedAtSpec([err instanceof Error ? err.message : String(err)]);
    }
    carried = { spec: saved.spec, research: saved.research, architecture: saved.architecture, implications: saved.implications, tldr: saved.tldr };
    // The build reads the spec at the path the saved state names, which the spec-gate hashes do not cover: it must be the file the approval recorded.
    const recordedSpec = specGateRecord.spec_files.filter((f) => f.path === `runs/${runId}/spec/PHASE_1_SPEC.md`);
    if (recordedSpec.length !== 1 || recordedSpec[0]?.path !== saved.spec.specPath) {
      return stoppedAtSpec([`The spec path saved for this run (${saved.spec.specPath}) is not the path the spec-gate record approved, so nothing was built.`]);
    }
    specRiskyRead = await readApprovedSpecAssumptions(opts.repoDir, runId, saved.spec.specAssumptions);
    approvedSaved = saved.spec.specAssumptions;
    testPin = await loadSavedTestPin(opts.repoDir, runId, warnings, savedPinUnreadable);
    if (testPin !== null) testPin = await refreshSavedLimit(opts.repoDir, testPin, config, events, warnings);
    const notShown = installCommandNotShown(testPin, config);
    if (notShown !== null) warnings.push(notShown);
    track.stage = "spec";
    warnings.push("This run was carried on from its saved spec: intake, research and spec were not repeated.");
    await events.emit("run_resumed", { spec_gate_sha256: specGateRecord.spec_gate_sha256 });
    if (reusable?.reusable === true) await events.emit("spec_reused", { spec_gate_sha256: specGateRecord.spec_gate_sha256, totalPhases: saved.spec.totalPhases });
  } else {
    // ---- research (unattended from here on; the locked PRD is re-verified between every stage) ----
    await assertPrdUnchanged(opts.repoDir, runId, "before research", events, pinned);
    void measurements.startStage("research");
    const lightResearch = processLevel === "light" ? capLightResearch(outcome.prd, config.process.light) : null;
    // Said before the first look-up is paid for: in a terminal no approval comes before the research.
    for (const line of researchToApprove(outcome.prd, { enabled: config.research.enabled, maxItems: config.research.maxItems, light: processLevel === "light" ? config.process.light : null })) (deps.researchOut ?? process.stderr).write(`${showControls(line)}\n`);
    warnings.push(...(lightResearch?.warnings ?? []));
    const research: ResearchStageResult = await runResearchStage({
      repoDir: opts.repoDir,
      runId,
      prd: lightResearch?.prd ?? outcome.prd,
      config,
      textCall,
      events,
      scheduler,
      ...(processLevel === "light" ? { maxSourcesPerTarget: config.process.light.maxSourcesPerTarget } : {}),
      ...(deps.research ?? {}),
    });
    warnings.push(...research.warnings);
    void measurements.endStage("research", "ok");
    await assertPrdUnchanged(opts.repoDir, runId, "after research", events, pinned);
    { const capStop = stoppedAtCap(); if (capStop !== null) return capStop; }
    try { await markProgress(opts.repoDir, runId, "research", new Date().toISOString()); await events.emit("progress_marked", { stage: "research" }); } catch (err) { warnings.push(`Could not persist research progress: ${err instanceof Error ? err.message : String(err)}`); }

    // ---- spec (research output -> spec input is a trimmed handoff; the PRD itself is passed verbatim) ----
    track.stage = "spec";
    void measurements.startStage("spec");
    const prdMarkdown = await readFile(prdAbs, "utf8");
    const reportForSpec = await trimText("research-report", research.reportMd, briefOf(outcome.prd), trimDeps);
    const shape = phaseShape({ level: processLevel, parallelEnabled: config.build.parallel.enabled, maxParts: config.build.parallel.maxParts, balanced: config.build.parallel.similarSizedParts !== false, secondCut: true });
    // A project with no test command yet (a new one): the spec names it, and the person sees it before approving.
    const askTestCommand = config.tests.detect && config.tests.command === undefined && (await resolveTestCommand(opts.repoDir, config)).status === "none";
    const specInput: SpecStageInput = {
      ...(askTestCommand ? { askTestCommand } : {}),
      shape,
      repoDir: opts.repoDir,
      runId,
      prdMarkdown,
      acceptanceCriteria: outcome.prd.acceptanceCriteria,
      reportMarkdown: reportForSpec,
      docs: research.docs,
      flaggedClaims: (research.crosscheck?.flagged ?? []).map((c) => c.claim),
      ...(memory !== null ? { extraSections: [{ title: "Project memory (earlier runs on this project)", body: memory }] } : {}),
      ...(processLevel === "light" ? { maxPhases: config.process.light.maxPhases } : {}),
      config,
      textCall,
      events,
    };
    // The spec discussion (spec.discussion.enabled, by default on large tasks only; never on a light run): debaters settle how Phase 1 is built and one writer writes the spec
    // through the same spec stage. When it cannot give a spec, the one-agent spec is written below, exactly as with the setting off.
    const discussion =
      discussionPlan.answer === "held" || (discussionPlan.answer === "no_seats" && processRecord?.discussion_choice === undefined && config.spec?.discussion.enabled === true)
        ? await runSpecDiscussion({ ...specInput, config: heldDiscussionConfig(config), researchKey: sha256String(JSON.stringify(research.outcomes.map((o) => [o.slug, o.result]))), scheduler, limitGate, usageTotal: () => tokenLedger.earlier + acct.breakdown(null).total, limits })
        : null;
    // With no second model nothing was tried, and the line about the task's size has said why: once is enough.
    if (discussion !== null && discussionPlan.answer === "held") warnings.push(...discussion.warnings);
    const spec: SpecStageResult = discussion?.kind === "written" ? discussion.spec : await runSpecStage(specInput);
    let architecture: { chosen: string; why: string; provider: string } | null = null;
    let implications: { acceptanceAdded: number; outOfScopeAdded: number } | null = null;
    let swarmNotesDir: string | null = null;
    let specAssumptions: readonly string[] = spec.specAssumptions;
    if (spec.untagged.length > 0) warnings.push(`The spec's assumptions had no risk tag after one retry, so each was tagged [risky]: ${spec.untagged.map((u) => `"${u}"`).join(", ")}.`);
    // ---- agents between spec and build (each config-gated; a failure of an ADVISORY agent is warned, never silent) ----
    const specAbs = repoRelToAbs(opts.repoDir, spec.specPath);
    const contextAbs = repoRelToAbs(opts.repoDir, spec.contextPath);
    const plannerSeat: Seat = plannerSeatOf(config);

    // SW4: with a provider pool, and not on a light run, the critics run at once and one final writer merges them; the three one-at-a-time reviews below then do not run.
    // With the run's token cap already reached, the swarm does not start and the one-at-a-time reviews run as they do without a pool.
    const swarmWanted = config.providers.pool !== undefined && processLevel !== "light";
    const swarmOn = swarmWanted && !scheduler.capReached();
    if (swarmWanted && !swarmOn) {
      await events.emit("spec_swarm_skipped", { reason: "token cap reached" });
      warnings.push("The spec swarm was skipped: the run's token cap was already reached before the reviewers started, so the reviews ran one at a time.");
    }
    if (swarmOn) {
      const swarm = await runSpecSwarmStage({ repoDir: opts.repoDir, runId, config, prdMarkdown, acceptanceCriteria: outcome.prd.acceptanceCriteria, researchDigest: reportForSpec, docs: research.docs, spec, shape, redTeamTemplate, scheduler, textCall, events });
      warnings.push(...swarm.warnings);
      architecture = swarm.architecture;
      implications = swarm.implications;
      swarmNotesDir = swarm.notesDir;
      specAssumptions = swarm.assumptions;
    }

    if (config.agents.lateralArchitecture && !swarmOn) {
      const choice = chooseLateralProvider(config.agents, plannerSeat, seatCandidates);
      if (choice.warning !== null) warnings.push(choice.warning);
      const lateral = await runLateralArchitectureAgent({
        prdMarkdown,
        contextMarkdown: await readFile(contextAbs, "utf8"),
        researchDigest: reportForSpec,
        choice,
        textCall,
        events,
        cwd: opts.repoDir,
        timeoutMs: agentTimeout,
        modelOverride: choice.model ?? config.providers.modelOverrides?.[choice.provider] ?? null,
      });
      if (lateral.report !== null) {
        const decision = await runArchitectureDecision({
          shape,
          repoDir: opts.repoDir,
          runId,
          prdMarkdown,
          contextMarkdown: await readFile(contextAbs, "utf8"),
          specMarkdown: await readFile(specAbs, "utf8"),
          alternativesText: renderAlternatives(lateral.report),
          alternativeNames: lateral.report.alternatives.map((a) => a.name),
          docs: research.docs,
          acceptanceCriteria: outcome.prd.acceptanceCriteria,
          totalPhases: spec.totalPhases,
          config,
          textCall,
          events,
          specPath: spec.specPath,
          contextPath: spec.contextPath,
          specAssumptions,
        });
        architecture = { chosen: decision.chosen, why: decision.why, provider: seatKey({ provider: choice.provider, model: choice.model }) };
        specAssumptions = decision.assumptions;
        if (decision.untagged.length > 0) warnings.push(`The architecture review's revised spec added assumption(s) with no risk tag after one retry, so each was tagged [risky]: ${decision.untagged.map((u) => `"${u}"`).join(", ")}.`);
      } else {
        warnings.push(`The independent architecture review (${choice.provider}) could not be completed (${lateral.failure ?? "unknown reason"}); ${planner}'s plan was not challenged.`);
      }
    }

    if (config.agents.implication && !swarmOn) {
      const provider = config.agents.implicationProvider ?? config.providers.pair[1];
      const implication = await runImplicationAgent({
        prdMarkdown,
        contextMarkdown: await readFile(contextAbs, "utf8"),
        specMarkdown: await readFile(specAbs, "utf8"),
        provider,
        textCall,
        events,
        cwd: opts.repoDir,
        timeoutMs: agentTimeout,
        modelOverride: config.agents.implicationModel ?? modelFor(config, provider, 1),
      });
      if (implication.ok) {
        await writeFile(specAbs, implication.specMarkdown, "utf8");
        implications = { acceptanceAdded: implication.acceptanceAdded, outOfScopeAdded: implication.outOfScopeAdded };
      } else {
        warnings.push(`The implication review (${provider}) could not be completed (${implication.failure ?? "unknown reason"}); the spec was built without it.`);
      }
    }

    if (config.agents.redTeam && redTeamTemplate !== null && !swarmOn) {
      const provider = config.agents.redTeamProvider ?? config.providers.pair[1];
      const redTeam = await runRedTeamAgent({
        prdMarkdown,
        contextMarkdown: await readFile(contextAbs, "utf8"),
        specMarkdown: await readFile(specAbs, "utf8"),
        template: redTeamTemplate,
        focus: config.agents.redTeamPrompt.focus,
        extraInstructions: config.agents.redTeamPrompt.extraInstructions,
        customTemplate: config.agents.redTeamPrompt.templateFile !== undefined,
        provider,
        textCall,
        events,
        cwd: opts.repoDir,
        timeoutMs: agentTimeout,
        modelOverride: config.agents.redTeamModel ?? modelFor(config, provider, 1),
      });
      if (redTeam.ok) {
        await writeFile(specAbs, redTeam.specMarkdown, "utf8");
      } else {
        warnings.push(`The red-team review (${provider}) could not be completed (${redTeam.failure ?? "unknown reason"}); the spec was built without it.`);
      }
    }

    if (discussion?.kind === "written") await appendDiscussionFindings(opts.repoDir, spec.specPath, discussion.criteriaLines);
    { const capStop = stoppedAtCap(); if (capStop !== null) return capStop; }
    const named = askTestCommand ? await recordNamedTestCommand(opts.repoDir, runId, spec.testCommand) : { argv: null, refused: null };
    await commitPaths(opts.repoDir, `chore: spec for OSA run ${runId}`, [specDirRel(runId), ...(swarmNotesDir !== null ? [swarmNotesDir] : []), ...(discussion?.notesDir != null ? [discussion.notesDir] : [])]);
    await assertPrdUnchanged(opts.repoDir, runId, "after spec", events, pinned);
    try { await markProgress(opts.repoDir, runId, "spec", new Date().toISOString()); await events.emit("progress_marked", { stage: "spec" }); } catch (err) { warnings.push(`Could not persist spec progress: ${err instanceof Error ? err.message : String(err)}`); }

    // Write spec-gate.json after the spec is finalized (not committed, per AC 15).
    specGateRecord = await writeSpecGate(opts.repoDir, runId, outcome.record.sha256);
    approvedSaved = specAssumptions;
    specRiskyRead = await readApprovedSpecAssumptions(opts.repoDir, runId, specAssumptions);
    void measurements.endStage("spec", "ok");
    try {
      void measurements.recordSpecSize(1, (await stat(repoRelToAbs(opts.repoDir, spec.specPath))).size);
    } catch {
      // A size that cannot be read is simply not measured; the build goes on.
    }
    const pin = await pinTestCommand(opts.repoDir, runId, config, events, named.argv);
    testPin = pin;

    const researchSummary: NonNullable<OsaRunReport["research"]> = {
      skipped: research.skipped,
      items: research.outcomes.length,
      docSources: research.docs.sources.length,
      papers: research.academic?.papers.length ?? 0,
      repos: research.priorArt?.repos.length ?? 0,
      crossChecked: research.crosscheck !== null,
    };
    const specSummary: NonNullable<OsaRunReport["spec"]> = {
      spec_path: spec.specPath,
      context_path: spec.contextPath,
      total_phases: spec.totalPhases,
      assumptions: specAssumptions.length,
    };

    // Build the deterministic approval TL;DR from existing artifacts.
    const sizeLine = discussionOutcomeLine(discussionPlan, processRecord, discussion?.kind ?? null, discussion?.kind === "fallback" ? discussion.reason : "");
    const tldrResult = buildApprovalTldr({
      prd: outcome.prd,
      specAssumptions,
      totalPhases: spec.totalPhases,
      risky: outcome.prd.assumptions.filter((a) => a.risk === "risky"),
      defaulted: outcome.prd.assumptions.filter((a) => a.risk === "defaulted"),
      researchSkipped: research.skipped,
      flaggedClaims: (research.crosscheck?.flagged ?? []).map((c) => c.claim),
      reviewText,
      testCommandLines: [...(named.refused !== null && pin.argv === null ? [named.refused] : describeTestCommand(pin)), ...(pin.argv !== null ? suiteLimitLines(await lastKnownSuiteMs(opts.repoDir, runId), pin) : []), ...(pin.argv !== null ? describeRemoteTests(config.tests) : []), ...describeInstallCommand(config), ...describeSetByProject(loaded.setByProject, [...(processRecord?.source === "config" ? [] : ["process.level"]), ...(processRecord?.discussion_choice !== undefined ? ["spec.discussion.enabled"] : [])])],
      processLevelLines: [...processLevelTldrLines(processRecord), ...(sizeLine !== null ? [sizeLine] : []), ...(parallelStartup !== null ? [sequentialBuildWarning(parallelStartup)] : []), ...(poolWarning !== null ? [poolWarning] : [])],
    });

    if ("stop" in tldrResult) {
      // Cannot assemble a readable TL;DR: report the failure and stop.
      // (recordMemory not called for this early failure; it's a critical pipeline error)
      return {
        schema_version: 1,
        generated_at: new Date().toISOString(),
        run_id: runId,
        ok: false,
        exit_code: ExitCode.STAGE_FAILED,
        stage: "spec",
        lock: "locked",
        prd_path: prdPath,
        prd_sha256: outcome.record.sha256,
        assumptions: counts(outcome.prd),
        research: researchSummary,
        spec: specSummary,
        spec_gate: { spec_gate_sha256: specGateRecord.spec_gate_sha256, prd_sha256: specGateRecord.prd_sha256 },
        tldr: null,
        build: null,
        agents: { architecture, implications, application: null },
        review: { author: seatKey(buildReview.author), reviewer: seatKey(buildReview.reviewer), level: buildReview.level, text: reviewText },
        summary_path: null,
        warnings,
        problems: [tldrResult.stop],
      };
    }

    const tldrLines = tldrResult.lines;

    { const capStop = stoppedAtCap(); if (capStop !== null) return capStop; }
    carried = {
      spec: { specPath: spec.specPath, contextPath: spec.contextPath, totalPhases: spec.totalPhases, specAssumptions: [...specAssumptions] },
      research: {
        ...researchSummary,
        degradedCheck: research.crosscheck?.degraded ?? false,
        flaggedClaims: (research.crosscheck?.flagged ?? []).map((c) => c.claim),
        ...(research.limited !== null ? { limited: research.limited } : {}),
        failedItems: research.outcomes.filter((o) => o.status === "failed").map((o) => ({ slug: o.slug, problem: o.problems[0] ?? "unknown" })),
      },
      architecture,
      implications,
      tldr: [...tldrLines],
    };
    // Saved now, at the gate, so a server restart while the person decides does not cost the research and spec (see resume-state.ts).
    await writeResumeState(opts.repoDir, {
      schema_version: 1,
      run_id: runId,
      ...carried,
      ...(processRecord !== null ? { process_level: { level: processRecord.level, classified: processRecord.classified, source: processRecord.source } } : {}),
      created_at: new Date().toISOString(),
    });
  }
  try { await markProgress(opts.repoDir, runId, "agents", new Date().toISOString()); await events.emit("progress_marked", { stage: "agents" }); } catch (err) { warnings.push(`Could not persist agents progress: ${err instanceof Error ? err.message : String(err)}`); }
  const { architecture, implications } = carried;
  const tldrLines = carried.tldr;
  const specAbs = repoRelToAbs(opts.repoDir, carried.spec.specPath);
  const researchSummary: NonNullable<OsaRunReport["research"]> = {
    skipped: carried.research.skipped,
    items: carried.research.items,
    docSources: carried.research.docSources,
    papers: carried.research.papers,
    repos: carried.research.repos,
    crossChecked: carried.research.crossChecked,
  };
  const specSummary: NonNullable<OsaRunReport["spec"]> = {
    spec_path: carried.spec.specPath,
    context_path: carried.spec.contextPath,
    total_phases: carried.spec.totalPhases,
    assumptions: carried.spec.specAssumptions.length,
  };

  const base = {
    review: { author: seatKey(buildReview.author), reviewer: seatKey(buildReview.reviewer), level: buildReview.level, text: reviewText },
    schema_version: 1 as const,
    run_id: runId,
    lock: "locked" as const,
    prd_path: prdPath,
    prd_sha256: outcome.record.sha256,
    assumptions: counts(outcome.prd),
    research: researchSummary,
    spec: specSummary,
  };

  // ---- project memory: written from the run's record (never mid-run chatter) at EVERY run end ----
  const phaseRecords: PhaseRecord[] = [];
  const recordMemory = async (end: { outcome: "finished" | "stopped"; stoppedBecause: string | null; application: ApplicationVerdict | null }): Promise<void> => {
    track.recorded = true;
    if (!config.memory.enabled) return;
    const record: RunRecord = {
      runId,
      date: new Date().toISOString().slice(0, 10),
      prdGenerated: prd,
      prdLocked: outcome.prd,
      outcome: end.outcome,
      stoppedBecause: end.stoppedBecause,
      specAssumptions: carried.spec.specAssumptions,
      architecture: architecture !== null ? { chosen: architecture.chosen, why: architecture.why } : null,
      flaggedClaims: carried.research.flaggedClaims,
      failedResearchItems: carried.research.failedItems,
      phases: phaseRecords,
      applicationUnmet: end.application?.unmet.filter(seenFailing).map((u) => ({ text: u.text, reason: u.reason })) ?? [],
      applicationCouldNotRun: end.application?.couldNotRun ?? null,
      built: opts.build !== false,
      applicationChecked: end.application !== null,
    };
    try {
      await writeRunMemory(opts.repoDir, record, { maxFacts: config.memory.maxFactsPerFile, events });
    } catch (err) {
      warnings.push(`Project memory could not be written (${err instanceof Error ? err.message : String(err)}); the run itself is unaffected.`);
    }
    // Global memory capture: dynamic import() only (so the feature-off static import graph never reaches node:sqlite),
    // and fail-soft -- an unreachable, locked or corrupt database becomes a single global_memory_failed event and nothing
    // else. It runs after the project write, sees the same record, and can never change the run's outcome or timing.
    if (config.memory.global.capture) await captureGlobally(opts.repoDir, record, events);
  };

  // The approval lines: the TL;DR, then the spec's risky items and the count of its safe and defaulted ones (the same lines osa_status shows).
  if (specRiskyRead.kind === "unreadable") warnings.push(`The spec's risky assumptions cannot be read (${specRiskyRead.reason}), so the carried-on build shows none.`);
  const specShown = specOnlyOf(specRiskyRead);
  const specApproval = specRiskyRead.kind === "ok" ? specRiskyRead.value : null;
  const gateLines = specApproval === null ? tldrLines : withSpecApprovalLines(tldrLines, { planCount: planRiskyTexts.length, specOnly: specShown, specPath: specApproval.specPath, safeOrDefaulted: specApproval.safeOrDefaulted });

  // stopAfterSpec returns early with the spec-gate written but no gate/build.
  if (opts.stopAfterSpec === true) {
    await recordMemory({ outcome: "finished", stoppedBecause: null, application: null });
    return {
      ...base,
      generated_at: new Date().toISOString(),
      ok: true,
      exit_code: ExitCode.OK,
      stage: "spec",
      spec_gate: { spec_gate_sha256: specGateRecord.spec_gate_sha256, prd_sha256: specGateRecord.prd_sha256 },
      tldr: gateLines,
      build: null,
      agents: { architecture, implications, application: null },
      summary_path: null,
      warnings,
      problems: [],
    };
  }

  if (opts.build === false) {
    await recordMemory({ outcome: "finished", stoppedBecause: null, application: null });
    return {
      ...base,
      generated_at: new Date().toISOString(),
      ok: true,
      exit_code: ExitCode.OK,
      stage: "spec",
      spec_gate: { spec_gate_sha256: specGateRecord.spec_gate_sha256, prd_sha256: specGateRecord.prd_sha256 },
      tldr: gateLines,
      build: null,
      agents: { architecture, implications, application: null },
      summary_path: null,
      warnings,
      problems: [],
    };
  }

  // ---- post-spec gate: confirm before build ----
  // Map CLI intent to GateMode.
  const gateMode: GateMode = opts.yes
    ? { kind: "unattended", acceptRisky: opts.acceptRisky ?? false }
    : { kind: "interactive" };

  // The spec's risky assumptions must be readable from the approved spec file: a build is never approved from a list that cannot be read. A build that had
  // already begun is carried on without a new decision, so a list that cannot be read there is only noted.
  if (specRiskyRead.kind === "unreadable" && !resumedBuildRun) {
    const message = `The spec's risky assumptions cannot be read, so the build cannot be approved: ${specRiskyRead.reason}. Nothing was built.`;
    await recordMemory({ outcome: "stopped", stoppedBecause: "Build not approved: the spec's risky assumptions cannot be read.", application: null });
    return {
      ...base,
      generated_at: new Date().toISOString(),
      ok: false,
      exit_code: ExitCode.PRD_LOCK_REFUSED,
      stage: "spec",
      spec_gate: { spec_gate_sha256: specGateRecord.spec_gate_sha256, prd_sha256: specGateRecord.prd_sha256 },
      tldr: tldrLines,
      build: null,
      agents: { architecture, implications, application: null },
      summary_path: null,
      warnings,
      problems: [message],
    };
  }
  // Prepare the gate IO (real terminal, or test fake injected via deps).
  // A caller that supplies only the older lock IO (tests, scripted runs): its "lock" choice is the approval, "cancel" the refusal.
  const gateIo: GateIO = deps.gateIo ?? (deps.io !== undefined ? gateIoFromLockIo(deps.io) : makeTerminalGateIO());

  // The approval holds only for the spec as shown: it is checked again after the yes, and again just before the build starts.
  const approvalChanged = async (): Promise<string | null> => {
    if (resumedBuildRun || specRiskyRead.kind !== "ok") return null;
    const shown = specRiskyRead.value;
    const again = await readApprovedSpecAssumptions(opts.repoDir, runId, approvedSaved);
    const changed = await changedApprovedSpecFiles(opts.repoDir, specGateRecord);
    const listNow = again.kind === "ok" ? again.value.risky : [];
    const verifiedDiffers = opts.approvedSpecSha256 !== undefined && shown.sha256 !== opts.approvedSpecSha256;
    if (!verifiedDiffers && again.kind === "ok" && again.value.sha256 === shown.sha256 && changed.length === 0 && listNow.length === shown.risky.length && listNow.every((t, k) => t === shown.risky[k])) return null;
    const now = verifiedDiffers
      ? "The spec file the build read is not the one osa_build checked."
      : again.kind === "ok" ? `Its risky assumptions now are:\n${listNow.map((t) => `- ${t}`).join("\n") || "- none"}` : `It cannot be read now: ${again.reason}.`;
    return `The spec changed after it was shown, so nothing was built. ${now} Show the person this list and approve again.`;
  };
  const stoppedBeforeBuild = async (message: string): Promise<OsaRunReport> => {
    await recordMemory({ outcome: "stopped", stoppedBecause: "Build not approved: the spec changed after it was shown.", application: null });
    return {
      ...base,
      generated_at: new Date().toISOString(),
      ok: false,
      exit_code: ExitCode.PRD_LOCK_REFUSED,
      stage: "spec",
      spec_gate: { spec_gate_sha256: specGateRecord.spec_gate_sha256, prd_sha256: specGateRecord.prd_sha256 },
      tldr: gateLines,
      build: null,
      agents: { architecture, implications, application: null },
      summary_path: null,
      warnings,
      problems: [message],
    };
  };
  void measurements.startStage("gate");
  // "Ready to build?" is a question: it is shown only when someone is asked. An unattended run asks nothing, so the same plan is headed as approved by the flag.
  // The cut notice comes first in what the person sees (it is also in the report's warnings and the request_cut event, never in the assumptions, so no cap can drop it).
  const shownLines = [...(cutNoticeForGate === null ? [] : ["## Your request was cut", cutNoticeForGate, ""]), ...(opts.yes ? gateLines.map((l) => (l === "## Ready to build?" ? "## Plan (approved automatically by --yes, nothing is asked)" : l)) : gateLines)];
  gateIo.show(shownLines.join("\n"));

  // Run the gate (confirms in interactive mode, or decides unattended). A carried-on build is not asked about the spec's items again.
  const gateOutcome = await runGate({
    repoDir: opts.repoDir,
    runId,
    artifactPath: prdPath,
    risky: outcome.prd.assumptions.filter((a) => a.risk === "risky"),
    specRisky: resumedBuildRun ? [] : specShown,
    io: gateIo,
    events,
    mode: gateMode,
  });

  void measurements.endStage("gate", gateOutcome.kind === "locked" ? "ok" : "stopped");
  if (gateOutcome.kind === "refused") {
    await recordMemory({ outcome: "stopped", stoppedBecause: "Build not approved: risky assumptions need a human decision.", application: null });
    return {
      ...base,
      generated_at: new Date().toISOString(),
      ok: false,
      exit_code: exitCodeForGateOutcome(gateOutcome),
      stage: "spec",
      spec_gate: { spec_gate_sha256: specGateRecord.spec_gate_sha256, prd_sha256: specGateRecord.prd_sha256 },
      tldr: gateLines,
      build: null,
      agents: { architecture, implications, application: null },
      summary_path: null,
      warnings,
      problems: [gateOutcome.message],
    };
  }

  if (gateOutcome.kind === "cancelled") {
    await recordMemory({ outcome: "stopped", stoppedBecause: "Build cancelled at approval.", application: null });
    const redirect = "To change direction, refine your prompt or supply answers to the recommended questions, then run again.";
    return {
      ...base,
      generated_at: new Date().toISOString(),
      ok: false,
      exit_code: exitCodeForGateOutcome(gateOutcome),
      stage: "spec",
      spec_gate: { spec_gate_sha256: specGateRecord.spec_gate_sha256, prd_sha256: specGateRecord.prd_sha256 },
      tldr: gateLines,
      build: null,
      agents: { architecture, implications, application: null },
      summary_path: null,
      warnings,
      problems: [redirect],
    };
  }

  const changedAfterYes = await approvalChanged();
  if (changedAfterYes !== null) return stoppedBeforeBuild(changedAfterYes);

  // A cap edited while the run waited at the gate (osa_build passes the one configured now) is the one the build runs under, added or removed included.
  if (opts.gateTokenCap !== undefined && (opts.gateTokenCap.cap ?? undefined) !== config.providers.maxRunTokens) {
    const cap = opts.gateTokenCap.cap ?? undefined;
    const { maxRunTokens: _old, ...providers } = config.providers;
    config = { ...config, providers: { ...providers, ...(cap !== undefined ? { maxRunTokens: cap } : {}) } };
    track.config = config;
    if (deps.scheduler === undefined) {
      scheduler = createScheduler({ limits, limitGate, ...(cap !== undefined ? { tokenCap: cap } : {}) });
      scheduler.recordUsage(tokenLedger.earlier + acct.breakdown(null).total);
    }
    textGuard = cap !== undefined ? capGuardedTextCall(rawTextCall, acct, scheduler, cap, (m) => warnings.push(m)) : null;
    textCall = limitGuardedTextCall(textGuard?.textCall ?? accountedTextCall(rawTextCall, acct), limitGate);
    premortemTextCall = textGuard === null ? textCall : limitGuardedTextCall(accountedTextCall(rawTextCall, acct), limitGate);
    track.capMessage = textGuard === null ? null : textGuard.stopMessage;
    warnings.push(`providers.maxRunTokens changed while the run waited for approval: the build ${cap === undefined ? "runs with no token cap" : `runs under a cap of ${String(cap)}`}.`);
  }

  // A level chosen at the gate applies to the build only: research and spec are not redone, and the slot plan and risk check read the new level.
  if (opts.gateLevel !== undefined && processRecord !== null && opts.gateLevel.level !== processRecord.level) {
    const switched = switchLevelAtGate(processRecord, { level: opts.gateLevel.level, acceptLightRisk: opts.gateLevel.acceptLightRisk, at: new Date().toISOString(), limits: config.process.light, lightRisk: config.level.lightRisk });
    if (!switched.ok) throw new UsageError(switched.message, { flag: "--level" });
    await writeProcessLevel(opts.repoDir, switched.record);
    await events.emit("process_level_decided", { level: switched.record.level, classified: switched.record.classified, source: switched.record.source, signals: switched.record.signals.map((s) => s.id) });
    processRecord = switched.record;
    processLevel = switched.record.level;
    void measurements.setProcessLevel({ level: switched.record.level, classified: switched.record.classified, source: switched.record.source });
    const specPhases = carried.spec.totalPhases;
    if (switched.record.level === "light" && specPhases > config.process.light.maxPhases) {
      warnings.push(`The spec has ${String(specPhases)} phases, more than the light limit of ${String(config.process.light.maxPhases)} (process.light.maxPhases). The spec is not redone, so all ${String(specPhases)} phases run light.`);
    }
  }
  if (processLevel === "light" && (processRecord?.declared_paths ?? []).length === 0) warnings.push(LIGHT_NO_PATHS_WARNING);

  // The person approved the spec, and with it the test command shown in the TL;DR. Nothing executes it before this point.
  giveApproval();
  if (testPin !== null && testPin.argv !== null && !testPin.approved) {
    testPin = await approvePin(opts.repoDir, testPin, new Date());
    await events.emit("test_command_approved", { status: testPin.status });
  }
  const runSuite = liveSuite(deps.runTestSuiteFn ?? selectSuiteRunner(config.tests, { onWarning: (message) => void warnings.push(message), ...(deps.remoteSuite !== undefined ? { overrides: deps.remoteSuite } : {}) }), config.tests.runner === "github-actions");
  if (testPin !== null && testPin.approved) {
    await runBaseline(opts.repoDir, runId, testPin, config, events, measurements, warnings, (suiteInput) => scheduler.runTests(() => runSuite(suiteInput), config.tests.queueWaitMs));
    await noteScaledLimit(opts.repoDir, runId, testPin, warnings);
  }

  // One test-suite run per code state for every phase, gated before the review. A run with no saved test command (an earlier OSA version, or a pin that
  // cannot be read) gets no gate and keeps its original process; a pin of `none` or `unknown` gets a gate that only reports the tests as unverified.
  const suiteGate: SuiteGate | null =
    testPin === null
      ? null
      : createSuiteGate({ repoDir: opts.repoDir, osaRunId: runId, pin: testPin, measurements: { recordSuiteRun: async (entry) => measurements.recordSuiteRun(entry) }, events, runTestSuiteFn: runSuite, testQueue: { runTests: scheduler.runTests }, testQueueWaitMs: config.tests.queueWaitMs });
  if (suiteGate !== null) void measurements.setPerPhaseFullSuite(true);
  const testsMode: TestsMode = suiteGate !== null ? "gate" : savedPinUnreadable.value ? "unreadable" : "legacy";
  const testLines: { phase: number; line: string }[] = [];
  const reviewLines: { phase: number; line: string }[] = [];

  // ---- build: the existing cross-provider driver, with PRD-integrity and step-14 hooks around every phase ----
  const changedAtBuild = await approvalChanged();
  if (changedAtBuild !== null) return stoppedBeforeBuild(changedAtBuild);
  await events.emit("build_started", {});
  void measurements.startStage("build");
  if (opts.acceptedAssumptions !== undefined) await events.emit("assumption_accepted", { count: opts.acceptedAssumptions.length, assumptions: [...opts.acceptedAssumptions] });
  if (opts.assumptionCorrections !== undefined) for (const c of opts.assumptionCorrections) await events.emit("assumption_corrected", { assumption: c.assumption, correction: c.correction });
  track.stage = "build";
  const stageNotes: StageNote[] = [];
  const oneLiners: string[] = [];
  const ctxRel = executorContextRel(runId);
  // `build.testScope`, kept per phase: a phase that already started keeps the value it started with, even when the setting has changed since.
  const testScopeFor = (phase: number): Promise<TestScope> => resolvePhaseTestScope(opts.repoDir, runId, phase, config.build.testScope, turnResume?.phase === phase);
  // `build.reviewDuringSuite`, kept per phase in the same way.
  const reviewDuringSuiteFor = (phase: number): Promise<boolean> => resolvePhaseReviewDuringSuite(opts.repoDir, runId, phase, config.build.reviewDuringSuite, turnResume?.phase === phase);
  await mkdir(repoRelToAbs(opts.repoDir, step14DirRel(runId)), { recursive: true });
  // The semantic code index (WS7): refresh it and hand the build agents a ranked "where to look first" list.
  const searcher = createCodeSearcher({ repoDir: opts.repoDir, index: config.index, events, rewriteSeat: rewriteSeatFor(config), textCall, ...(deps.openCbm !== undefined ? { openCbm: deps.openCbm } : {}) });
  const indexContextFor = async (queryText: string): Promise<string> => {
    if (!config.index.enabled) return "";
    try {
      const answer = await searcher.search(queryText.slice(0, 1500), { k: config.index.topK, purpose: "agent-context" });
      const hits = answer.hits;
      const screened = screenHits(hits);
      if (screened.flags.length > 0) {
        await events.emit("injection_flagged", {
          kind: "code snippet",
          source: "code index (auto-inserted agent context)",
          removedLines: screened.flags.length,
          hiddenItems: 0,
          scrubbed: [],
          rules: [...new Set(screened.flags.map((f) => f.rule))],
          flags: screened.flags.slice(0, 5),
        });
      }
      return renderIndexContext(hits, 4, caveatFor(answer));
    } catch (err) {
      warnings.push(`The code index could not be updated (${err instanceof Error ? err.message : String(err)}); agents fall back to grep.`);
      return "";
    }
  };
  // A build carried on after an interruption keeps the context the finished phases already handed on; only a new build starts it.
  // The settings every phase of the drive shares; the slot plan for a turn-level resume is built from exactly these.
  // The next phase spec the reviewer writes describes a phase built at the level of the rest of the build (not of a resumed phase).
  const nextShape = phaseShape({ level: processLevel, parallelEnabled: config.build.parallel.enabled, maxParts: config.build.parallel.maxParts, balanced: config.build.parallel.similarSizedParts !== false, secondCut: true });
  const sharedDriveSettings = {
    ...(nextShape.parts === 1 ? { next_phase_single_part: true as const } : {}),
    ...(nextShape.requireFiles ? { next_phase_files_required: true as const } : {}),
    ...(nextShape.maxParts !== undefined ? { next_phase_max_parts: nextShape.maxParts } : {}),
    ...(nextShape.balanced === true && nextShape.requireFiles ? { next_phase_balanced: true as const } : {}),
    ...(nextShape.secondCut === true ? { next_phase_second_cut: true as const } : {}),
    repo_dir: opts.repoDir,
    baby_prd_path: prdPath,
    context_path: carried.spec.contextPath,
    target_total_phases: carried.spec.totalPhases,
    executor_providers: config.providers.pair,
    seat_models: config.providers.seatModels,
    turn_timeout_ms: config.providers.turnTimeoutMs,
    turn_stall_ms: config.providers.turnStallMs,
    turn_busy_child_ms: config.providers.turnBusyChildMs,
    turn_churn_child_ms: config.providers.turnChildChurnMs,
    ledger_run_id: runId,
    executor_prompt_path: ctxRel,
    reviewer_prompt_path: ctxRel,
    ...(config.providers.rolePins !== undefined ? { role_pins: config.providers.rolePins } : {}),
    ...(config.providers.builderModel !== undefined ? { builder_model: config.providers.builderModel } : {}),
    ...(config.providers.reviewerModel !== undefined ? { reviewer_model: config.providers.reviewerModel } : {}),
    ...(config.providers.modelOverrides !== undefined ? { model_overrides: config.providers.modelOverrides } : {}),
    ...(config.providers.fallback === "auto" ? { backup_models: backupModelsOf(config, seatPlan) } : {}),
    ...(opts.stopAfterPhase !== undefined ? { stop_after_phase: opts.stopAfterPhase } : {}),
    ...(processLevel === "light" ? { process_level: "light" as const } : {}),
    reviewer_style: config.agents.reviewer.style,
  };
  const slotPlan = (): readonly TurnPlan[] =>
    planTurnSequence(
      buildPhaseRunConfig(
        DriveConfig.parse({
          ...sharedDriveSettings,
          ...(carriedFrom === "light" ? { process_level: "light" as const } : {}),
          driver_run_id: randomUUID(),
          starting_phase: 1,
          starting_spec_path: carried.spec.specPath,
        }),
        1,
        carried.spec.specPath,
        false,
      ),
    );
  const buildResume =
    opts.resumeBuild === true
      ? await planBuildResume({
          repoDir: opts.repoDir,
          runId,
          specPath: carried.spec.specPath,
          totalPhases: carried.spec.totalPhases,
          plan: slotPlan(),
          ...(config.providers.modelOverrides !== undefined ? { modelOverrides: config.providers.modelOverrides } : {}),
          ...(opts.resumeSessionId !== undefined ? { sessionId: opts.resumeSessionId } : {}),
          ...(opts.resumeAcceptHead !== undefined ? { acceptCutOffHead: opts.resumeAcceptHead } : {}),
          ...(config.build.parallel.enabled ? { partsAllowed: true } : {}),
        })
      : null;
  let turnResume = buildResume?.kind === "drive" ? buildResume.turnResume : undefined;
  if (opts.resumeSessionId !== undefined && buildResume !== null && buildResume.kind !== "refused" && (turnResume === undefined || turnResume.unfinished === null)) {
    warnings.push("The session id you gave was not used: the build was not carried on at an unfinished turn, so there was no conversation to reopen.");
  }
  if (opts.resumeAcceptHead !== undefined && buildResume !== null && buildResume.kind !== "refused" && turnResume?.cutOff?.acceptedByPerson !== true) {
    warnings.push("The commit id you accepted was not used: the build had no commits of an unfinished turn that KStack could not show were that turn's own.");
  }
  // ---- pre-mortem (src/premortem, ported from Harness Anything): after each finished phase it tries to prove the build fails; open findings go to the next phase ----
  // On by default, off for a light run (and for the one phase a build carried on from light still has to finish as light). Nothing it does stops the build.
  const resumedBuild = buildResume?.kind === "drive" || buildResume?.kind === "finished" ? buildResume : null;
  const premortemChoice = config.premortem.mode === "on" && processLevel !== "light" ? choosePremortemProvider(config.premortem, config.providers.pair, deps.canExecute ?? defaultCanExecute) : null;
  if (premortemChoice !== null && !premortemChoice.ok) warnings.push(premortemChoice.warning);
  const premortemProvider = premortemChoice !== null && premortemChoice.ok ? premortemChoice.provider : null;
  // The suite gate's answer for the code at HEAD (a finding closes only when it passes): a pass already recorded for the same code state is reused, any other
  // run waits in the shared test queue.
  const premortemSuite = async (ctx: PhaseHookContext): Promise<SuiteOutcome> => {
    if (suiteGate === null) return "could_not_run";
    const verdict = await suiteGate.verify({ phase: ctx.phase, phaseRunId: combinedPhases.get(ctx.phase)?.runId ?? ctx.runConfig.run_id, point: "before_review" });
    return verdict.kind === "passed" ? "passed" : verdict.kind === "not_passed" ? "failed" : "could_not_run";
  };
  // Fix phases already used = phases past the spec's last that were started (a drive resumes at the next one) or finished. A run that never ran the pre-mortem
  // (started with it off or light) has no report to read: it starts with no findings instead of refusing.
  const premortemPrior =
    premortemProvider !== null && resumedBuild !== null && resumedBuild.lastFinishedPhase > 0 && (await hasAnyPremortemReport(opts.repoDir, runId))
      ? resumedPremortemState(await readOpenFindings(opts.repoDir, runId, resumedBuild.lastFinishedPhase), Math.max(0, (resumedBuild.kind === "drive" ? resumedBuild.startingPhase : resumedBuild.lastFinishedPhase) - carried.spec.totalPhases))
      : {};
  const premortemStage: PremortemStage | null =
    premortemProvider === null
      ? null
      : createPremortemStage({
          repoDir: opts.repoDir,
          runId,
          prdPath,
          contextPath: carried.spec.contextPath,
          buildCompletePath: "BUILD_COMPLETE.md",
          premortem: config.premortem,
          provider: premortemProvider,
          modelOverride: config.premortem.model ?? modelFor(config, premortemProvider, premortemProvider === config.providers.pair[0] ? 0 : 1),
          textCall: premortemTextCall,
          events,
          scheduler,
          limitGate,
          usageTotal: () => acct.breakdown(null).total,
          testQueueWaitMs: config.tests.queueWaitMs,
          testScopeFor,
          ...(suiteGate !== null ? { suiteOutcome: premortemSuite } : {}),
          ...(deps.sandboxFactory !== undefined ? { sandboxFactory: deps.sandboxFactory } : {}),
          ...premortemPrior,
        });
  if (buildResume === null) {
    try {
      const firstQuery = `${outcome.prd.tldr.join(" ")} ${await readFile(specAbs, "utf8")}`;
      await writeFile(repoRelToAbs(opts.repoDir, ctxRel), initialExecutorContext(await indexContextFor(firstQuery), await testScopeFor(1)) + assumptionCorrectionBlock(opts.assumptionCorrections), "utf8");
      await commitPaths(opts.repoDir, `chore: initial phase context for OSA run ${runId}`, [step14DirRel(runId)]);
    } catch (err) {
      await searcher.close();
      throw err;
    }
  } else if (buildResume.kind === "refused") {
    await searcher.close();
    // Recorded so the run stays resumable: the person can fix what the refusal names, or accept the commits it lists, and call osa_build again.
    await events.emit("build_resume_refused", { reason: buildResume.reason });
    return {
      ...base,
      generated_at: new Date().toISOString(),
      ok: false,
      exit_code: ExitCode.STAGE_FAILED,
      stage: "build",
      spec_gate: { spec_gate_sha256: specGateRecord.spec_gate_sha256, prd_sha256: specGateRecord.prd_sha256 },
      tldr: tldrLines,
      build: null,
      agents: { architecture, implications, application: null },
      summary_path: null,
      warnings,
      problems: [buildResume.reason],
    };
  } else {
    // Corrections given now, when the build is carried on, must reach the phases still to be built: the context file the finished phases left was
    // written without them, so they are added to it (once) before the next phase is dispatched.
    const carriedCorrections = assumptionCorrectionBlock(opts.assumptionCorrections);
    if (carriedCorrections !== "" && buildResume.kind === "drive") {
      try {
        const existing = await readFile(repoRelToAbs(opts.repoDir, ctxRel), "utf8");
        if (!existing.includes(carriedCorrections.trim())) {
          await writeFile(repoRelToAbs(opts.repoDir, ctxRel), existing.trimEnd() + carriedCorrections, "utf8");
          const headBefore = await revParse(opts.repoDir, "HEAD");
          const headAfter = await commitPaths(opts.repoDir, `chore: assumption corrections added to the phase context for OSA run ${runId}`, [step14DirRel(runId)]);
          // OSA's own commit moved HEAD after the resume was planned; the plan follows it so the counted commits still end at HEAD.
          const planned = turnResume?.cutOff;
          if (turnResume !== undefined && planned !== undefined && planned.head === headBefore && headAfter !== headBefore) {
            turnResume = { ...turnResume, cutOff: { ...planned, head: headAfter, commits: [...planned.commits, headAfter] } };
          }
        }
      } catch (err) {
        warnings.push(`The assumption corrections could not be added to the phase context (${err instanceof Error ? err.message : String(err)}); the builder may not see them.`);
      }
    }
    // The phases already built: their notes feed the summary and the recap each later phase is given, and the project memory.
    for (let p = 1; p <= buildResume.lastFinishedPhase; p++) {
      let text = "";
      try {
        text = await readFile(repoRelToAbs(opts.repoDir, `${step14DirRel(runId)}/phase-${String(p)}-summary.md`), "utf8");
      } catch {
        text = "";
      }
      const summary = text.replace(/^# Stage[^\n]*\n+/, "").trim();
      const keptTestsLine = text.match(/^Tests: .+$/m)?.[0];
      if (keptTestsLine !== undefined) testLines.push({ phase: p, line: keptTestsLine });
      const keptReviewLine = text.match(/^Review: .+$/m)?.[0];
      if (keptReviewLine !== undefined) reviewLines.push({ phase: p, line: keptReviewLine });
      stageNotes.push({ phase: p, ok: true, summary: summary === "" ? "(this phase finished before the build was interrupted; its note was not kept)" : summary, ...(summary === "" ? {} : { file: `${step14DirRel(runId)}/phase-${String(p)}-summary.md` }) });
      oneLiners.push(`phase ${String(p)}: ${firstBullet(summary)}`);
      phaseRecords.push({ phase: p, ok: true, retriedTurns: 0, problems: [] });
    }
    if (turnResume !== undefined) {
      const k = buildResume.lastFinishedPhase;
      const kept = `phases 1 to ${String(k)} and ${String(turnResume.completed.length)} finished turn(s) of phase ${String(k + 1)} were kept, and nothing was reset.`;
      const unfinished = turnResume.unfinished;
      if (unfinished === null) {
        warnings.push(`The build was carried on after every turn of phase ${String(k + 1)} had finished: ${kept}`);
      } else {
        const reopened = unfinished.reopen !== null;
        const cutOff = turnResume.cutOff;
        const counted =
          cutOff === undefined
            ? ""
            : cutOff.acceptedByPerson
              ? ` ${String(cutOff.commits.length)} commit(s) since the turn first started are counted as its work.`
              : ` ${String(cutOff.commits.length)} commit(s) since the turn first started are counted as its work: by KStack's record they were made while it ran. A commit that a person made in that time is counted too.`;
        if (cutOff?.acceptedByPerson === true) {
          const accepted = await commitSummaries(opts.repoDir, cutOff.unproven);
          const list = accepted.map((c) => `${c.id} ${c.subject}`).join("; ");
          warnings.push(
            `A person accepted ${String(accepted.length)} commit(s) as the work of the cut-off turn ${String(unfinished.slotIndex + 1)} of phase ${String(k + 1)}, because KStack could not show they were its own (${cutOff.why ?? "unproven"}): ${list}. ` +
              `They were accepted by naming HEAD ${cutOff.unproven.at(-1) ?? cutOff.head}; the turn's record, checks and reviewer diff start at ${cutOff.base}.`,
          );
          await events.emit("build_turn_commits_accepted", { phase: k + 1, slot_index: unfinished.slotIndex, accepted_by: "person", head: cutOff.unproven.at(-1) ?? cutOff.head, base: cutOff.base, commits: [...cutOff.unproven], why: cutOff.why });
        }
        const reason = reopened ? unfinished.cutOffReason : (unfinished.notReopenedReason ?? "the turn had not started");
        warnings.push(
          `The build was carried on at turn ${String(unfinished.slotIndex + 1)} of phase ${String(k + 1)}: ${kept}${counted} ` +
            (reopened ? "The unfinished turn reopened its earlier conversation." : `The unfinished turn ran in a new session: ${reason}.`),
        );
        await events.emit("build_turn_resumed", { phase: k + 1, slot_index: unfinished.slotIndex, reopened, reason });
      }
    } else {
      warnings.push(
        buildResume.kind === "finished"
          ? `The build was carried on after it had finished all ${String(carried.spec.totalPhases)} phases: only the final check and the summary were still to do.`
          : `The build was carried on from phase ${String(buildResume.startingPhase)}: phases 1 to ${String(buildResume.lastFinishedPhase)} were already finished and kept.${buildResume.foldedCommits > 0 ? ` ${String(buildResume.foldedCommits)} commit(s) from the interrupted attempt were folded back into the working tree so the reviewer still sees that work.` : ""}`,
      );
    }
  }

  // A finished build's completion marker, already committed, would stop the driver before phase 1: before the first phase is dispatched (a new build, or one
  // carried on with no phase finished) it is moved aside and kept in docs/previous-builds. Once any phase has finished, a marker is not a leftover.
  // A turn-level resume already started this phase (the marker was dealt with then), and a marker its cut-off turn wrote must not be moved.
  // Nor has a marker that is there once builders of the phase had been started in parts: they are only started when there was none.
  const ownMarker =
    deps.stoppedAnywhere === true && buildResume?.kind === "drive"
      ? turnResume !== undefined
        ? (await blobContentAt(opts.repoDir, turnResume.cutOff?.base ?? "HEAD", "BUILD_COMPLETE.md")) === null
        : ((await readPartsIndex(opts.repoDir, runId))?.entries ?? []).some((e) => e.phase === buildResume.startingPhase)
      : false;
  if (!ownMarker && (buildResume === null || (buildResume.kind === "drive" && buildResume.lastFinishedPhase === 0 && turnResume === undefined))) {
    try {
      const marker = await archiveStaleBuildMarker({ repoDir: opts.repoDir, markerRel: "BUILD_COMPLETE.md", runId });
      if (marker.kind === "archived") {
        await events.emit("stale_build_marker_archived", { from: marker.from, to: marker.to });
        warnings.push(`An earlier build had left "${marker.from}" in the repository; it was moved to "${marker.to}" (and committed) so this build could start.`);
      }
    } catch (err) {
      warnings.push(`An earlier build's completion marker could not be moved aside (${err instanceof Error ? err.message : String(err)}); the build may stop at the start.`);
    }
  }

  const driveConfig = DriveConfig.parse({
    ...sharedDriveSettings,
    // A build carried on in a pre-mortem fix phase (a phase after the spec's last) still has that phase as its final one.
    target_total_phases: Math.max(carried.spec.totalPhases, buildResume?.kind === "drive" ? buildResume.startingPhase : 1),
    driver_run_id: randomUUID(),
    starting_phase: buildResume?.kind === "drive" ? buildResume.startingPhase : 1,
    starting_spec_path: buildResume?.kind === "drive" ? buildResume.startingSpecPath : carried.spec.specPath,
  });

  let specCheckedAtStart = false;
  const hooks: DrivePhaseHooks = {
    beforePhase: async (ctx) => {
      // The setup above takes a while. The first builder reads the spec from disk, so the approved files are compared once more right before it starts.
      if (!specCheckedAtStart) {
        const changed = await changedApprovedSpecFiles(opts.repoDir, specGateRecord);
        if (changed.length > 0) throw new StageError(`Spec file(s) the person approved changed since the approval: ${changed.join(", ")}. No builder was started. Undo the change to carry the build on.`, { runId, changed, field: "spec_files" });
        specCheckedAtStart = true;
      }
      acct.setPhase(ctx.phase);
      void measurements.startPhase(ctx.phase, ctx.runConfig.run_id, turnResume?.phase === ctx.phase);
      await assertPrdUnchanged(opts.repoDir, runId, `before phase ${String(ctx.phase)}`, events, pinned);
    },
    afterPhase: async (ctx, result) => {
      void measurements.phaseDispatchEnded(ctx.phase, ctx.runConfig.run_id, result.ok, result.exitCode);
      try {
        // A tampered PRD is a hard failure -- but step 14 still reports the phase first, so the person is told.
        let violation: unknown = null;
        try {
          await assertPrdUnchanged(opts.repoDir, runId, `after phase ${String(ctx.phase)}`, events, pinned);
        } catch (err) {
          violation = err;
        }
        if (testPin !== null) await reportTestCommandDrift(opts.repoDir, testPin, config, events, warnings, ctx.phase);
        // A phase built in parts that STOPPED is not finished: step 14 would commit a handoff and move HEAD past the base its parts were made from (or past
        // the merge), which blocks the carry-on. Nothing is lost: the handoff is for the next phase, and this phase is carried on first.
        if (!result.ok && stoppedInParts.has(ctx.phase)) {
          const why = result.stopReason ?? (result.problems.length > 0 ? result.problems.join(" ") : "it did not finish");
          stageNotes.push({ phase: ctx.phase, ok: false, summary: `Phase ${String(ctx.phase)} was built in parts and stopped: ${why} Its hand-over note was not written, because the phase is not finished; a build carried on from here picks the phase up again.` });
          phaseRecords.push({ phase: ctx.phase, ok: false, retriedTurns: result.turns.filter((t) => t.retried).length, problems: [...result.problems] });
          await acct.emit(events, ctx.phase);
          acct.setPhase(null);
          if (violation !== null) throw violation;
          return;
        }
        // The pre-mortem runs once the phase's own work (and its suite gate) is done. On the final phase it may add a fix phase, whose spec the index then reads.
        // Nothing it does stops the build; a phase that stopped, or the one light phase of a build carried on from light, is not checked.
        const premortemRuns = premortemStage !== null && violation === null && !(carriedFrom === "light" && resumedBuild?.kind === "drive" && ctx.phase === resumedBuild.startingPhase);
        const premortem = premortemRuns ? await premortemStage.afterPhase(ctx, result) : null;
        let nextSpecText = "";
        try {
          nextSpecText = await readFile(repoRelToAbs(opts.repoDir, nextPhaseSpecPath(ctx.specPath, ctx.phase, false)), "utf8");
        } catch {
          // final phase, or the reviewer wrote no next spec: query by the PRD alone
        }
        const indexContext = await indexContextFor(`${outcome.prd.tldr.join(" ")} ${nextSpecText}`);
        const combined = combinedPhases.get(ctx.phase);
        const s14 = await runStep14({
          indexContext,
          repoDir: opts.repoDir,
          runId,
          phaseRunId: combined?.runId ?? ctx.runConfig.run_id,
          ...(combined !== undefined ? { combine: combined.base } : {}),
          phase: ctx.phase,
          isFinalPhase: ctx.isFinalPhase,
          result,
          prd: outcome.prd,
          config,
          textCall,
          events,
          trim: trimDeps,
          earlier: oneLiners,
          ...(opts.assumptionCorrections !== undefined ? { assumptionCorrections: opts.assumptionCorrections } : {}),
          ...(violation !== null ? { extraProblems: [PRD_CHANGED_PLAIN] } : {}),
          testsMode,
          ...(premortem !== null && premortem.contextBlock !== "" ? { premortemBlock: premortem.contextBlock } : {}),
        });
        if (s14.testsLine !== null) testLines.push({ phase: ctx.phase, line: s14.testsLine });
        if (s14.reviewLine !== null) reviewLines.push({ phase: ctx.phase, line: s14.reviewLine });
        stageNotes.push({ phase: ctx.phase, ok: result.ok, summary: s14.summary, file: s14.summaryPath });
        phaseRecords.push({ phase: ctx.phase, ok: result.ok, retriedTurns: result.turns.filter((t) => t.retried).length, problems: [...result.problems] });
        oneLiners.push(`phase ${String(ctx.phase)}: ${firstBullet(s14.summary)}`);
        await acct.emit(events, ctx.phase);
        acct.setPhase(null);
        if (violation !== null) throw violation;
        return premortem?.outcome;
      } finally {
        await closePhaseMeasurements(opts.repoDir, runId, measurements, ctx.phase, ctx.runConfig.run_id);
      }
    },
  };

  const specCheck = await buildPhaseSpecCheck({
    repoDir: opts.repoDir,
    specPath: carried.spec.specPath,
    contextPath: carried.spec.contextPath,
    criteriaCount: outcome.prd.acceptanceCriteria.length,
    totalPhases: carried.spec.totalPhases,
    onSpecSize: (phase, bytes) => void measurements.recordSpecSize(phase, bytes),
  });
  if (specCheck === null) {
    warnings.push("This run's context has no acceptance-criteria mapping (it started before KStack checked it), so later phase specs are not checked.");
  }

  const carriedOn = opts.resumeBuild === true;
  const recordedStop = carriedOn ? await recordedRiskStop(opts.repoDir, runId) : null;
  if (carriedOn && opts.acceptLightRisk === true && recordedStop === null) {
    warnings.push("accept_light_risk was not used: no risky-area stop is recorded for this run, so nothing was acknowledged.");
  }
  // A check runs for every light phase; a carried-on build's resumed light phase is checked even when the rest of the build is full.
  const riskInner =
    (processLevel === "light" || carriedFrom === "light") && processRecord !== null
      ? buildLightRiskCheck({ repoDir: opts.repoDir, riskyPaths: config.process.riskyPaths, declaredPaths: processRecord.declared_paths ?? [], acknowledgedPaths: new Set() })
      : null;
  const riskCheck: PhaseRiskCheck | null =
    riskInner === null
      ? null
      : guardedRiskCheck({
          inner: riskInner,
          repoDir: opts.repoDir,
          runId,
          stop: recordedStop,
          accept: carriedOn && opts.acceptLightRisk === true,
          skipStopPhase: carriedFrom === "light",
          by: opts.acceptLightRiskBy ?? "flag",
        });

  // SW5 (step 10): with build.parallel.enabled, every phase is decided before it is dispatched. A phase the rules allow is built in parts; any other
  // phase runs exactly as before, and one warning gives the reason. With the setting off none of this is installed.
  const parallelEnabled = config.build.parallel.enabled;
  // `partReviewers` supersedes `overlapReview`: with both set, the reviewer per part is used and the run says so once.
  const partReviewers = parallelEnabled && config.build.parallel.partReviewers === true;
  if (partReviewers && config.build.parallel.overlapReview === true) {
    warnings.push("build.parallel.partReviewers and build.parallel.overlapReview are both set. partReviewers replaces overlapReview, so each part gets its own reviewer and the early review is not used.");
  }
  const combinedPhases = new Map<number, { readonly base: CombineBase; readonly runId: string }>();
  // The phases of this run decided to be built in parts, or already built so, that STOPPED: step 14 does not run for them (see afterPhase).
  const stoppedInParts = new Set<number>();
  const stopInParts = (phase: number, reason: string): RunResult => {
    stoppedInParts.add(phase);
    return { ok: false, exitCode: ExitCode.RUN_HALTED, turns: [], halt: null, problems: [reason], warnings: [], stopReason: reason };
  };
  // One warning per run for a refusal: the startup refusal already named it, otherwise the first refused phase does.
  let parallelReasonWarned = parallelStartup !== null;
  const sequentialDispatch = deps.drive?.runDispatchFn ?? runDispatch;
  const gateForPhases: ParallelGateCheck = parallelGate ?? { allowed: false, reason: GATE_NOT_PASSED };
  const worktreeRootOf = (record: boolean): Promise<RootResolution> =>
    resolveWorktreeRoot({ repoDir: opts.repoDir, runId, ...(config.build.parallel.worktreeRoot !== undefined ? { configuredRoot: config.build.parallel.worktreeRoot } : {}), record }).catch((err: unknown) => ({
      ok: false as const,
      reason: err instanceof Error ? err.message : String(err),
    }));
  const dispatchPhase = async (runConfig: RunConfig, phaseDeps?: RunDispatchDeps): Promise<RunResult> => {
    const phase = runConfig.phase;
    const inParts = await phaseIsInParts(opts.repoDir, runId, phase).catch(() => true);
    const root = await worktreeRootOf(false);
    const decision: ParallelDecision = decideParallel({
      phase,
      setting: parallelEnabled,
      maxParts: config.build.parallel.maxParts,
      gate: gateForPhases,
      light: processLevel === "light" || carriedFrom === "light",
      startedSequentially: inParts ? false : await phaseStartedSequentially(opts.repoDir, runId, phase, phaseDeps?.turnResume),
      partProviders: PART_LETTERS.map((letter) => partTurnPlan(runConfig, letter, config.build.parallel.secondPass)[0]?.provider as ProviderId),
      limits: builderLimits,
      specMd: await readFile(repoRelToAbs(opts.repoDir, runConfig.spec_path), "utf8").catch(() => ""),
      submodules: await repositoryHasSubmodules(opts.repoDir).catch(() => true),
      worktreeRoot: root.ok ? { ok: true } : { ok: false, reason: root.reason },
      suiteGate: suiteGate !== null,
      testsWouldNotRun: await testsWouldNotRun(opts.repoDir, runId, testPin),
      tokenCap: config.providers.maxRunTokens !== undefined,
    });
    // A phase that is in parts already is not built one part after the other: the build stops, and the stop says why.
    await events.emit("parallel_decided", { phase, parallel: decision.parallel, reason: decision.parallel ? null : decision.reason, ...(decision.parallel || inParts ? {} : { to_person: oneAfterTheOther(phase, decision) }) });
    if (!decision.parallel) {
      if (inParts) return stopInParts(phase, `Phase ${String(phase)} was built in parts, so it cannot go on one part at a time: ${decision.reason}`);
      if (!parallelReasonWarned) {
        parallelReasonWarned = true;
        warnings.push(oneAfterTheOther(phase, decision));
      }
      return sequentialDispatch(runConfig, phaseDeps);
    }
    // A decision to build in parts already checked the worktree root and the suite gate: this can only stop a phase that is in parts, never send it
    // one part at a time.
    const recorded = await worktreeRootOf(true);
    if (!recorded.ok || suiteGate === null) {
      return stopInParts(phase, `Phase ${String(phase)} cannot be built in parts: the worktree root or the test-suite gate is not available, so the build stops with every part kept.`);
    }
    for (const w of recorded.warnings) if (!warnings.includes(w)) warnings.push(w);
    // More parts than the providers' slots let run together: the limit holds, the extra parts wait for a slot, and the person is told once per phase.
    if (decision.warning !== undefined) {
      if (!warnings.includes(decision.warning)) warnings.push(decision.warning);
      await events.emit("parallel_parts_queued", { phase, parts: decision.parts.length, message: decision.warning });
    }
    const base: RunDispatchDeps = phaseDeps ?? {};
    const { suiteGate: _suite, scheduler: _sched, maxRunTokens: _cap, fallback: _fallback, partLabel: _label, turnResume: _resume, combineSeed: _seed, extraWriterProviders: _writers, specCheck: _spec, riskCheck: _risk, ...partDeps } = base;
    const { suiteGate: _reviewSuite, combineSeed: _reviewSeed, extraWriterProviders: _reviewWriters, turnResume: _reviewResume, ...reviewDeps } = base;
    const built = await runParallelPhase(
      {
        repoDir: opts.repoDir,
        osaRunId: runId,
        runConfig,
        parts: decision.parts,
        worktreeRoot: recorded.root,
        limits: builderLimits,
        fallback: config.providers.fallback,
        secondPass: config.build.parallel.secondPass,
        ...(config.build.parallel.overlapReview && !partReviewers ? { overlapReview: true } : {}),
        ...(partReviewers ? { partReviewers: true } : {}),
        ...(partReviewers && config.build.parallel.seamCheck !== undefined ? { seamCheck: config.build.parallel.seamCheck } : {}),
        tailOverlap: config.build.parallel.tailOverlap !== false,
        handover: config.build.parallel.handover === "model" ? "model" : "code",
        concurrentWorktrees: config.build.parallel.concurrentWorktrees !== false,
        sharedInstall: config.build.parallel.sharedInstall !== false,
        ...(config.build.parallel.partSpecFocus === true ? { partSpecFocus: true } : {}),
        // The one the person saw, not the one the config names now.
        ...(testPin?.install_argv != null ? { installCommand: testPin.install_argv } : {}),
        partDeps,
        review: { suiteGate, dispatchDeps: reviewDeps },
        events,
      },
      { onCombined: (combine, combineRunId) => combinedPhases.set(phase, { base: combine, runId: combineRunId }) },
    );
    if (!built.ok) stoppedInParts.add(phase);
    return built;
  };

  let driven: Awaited<ReturnType<typeof runDrive>>;
  // A builder is about to change the project: what an earlier check found does not count any more, nor does anything a builder writes there.
  if (buildResume?.kind !== "finished") await dropCheck(opts.repoDir, runId);
  try {
    driven =
      buildResume?.kind === "finished"
        ? { ok: true, exitCode: ExitCode.OK, finalStateId: "D3_BUILD_COMPLETE_PRESENT", phases: [], problems: [], warnings: [], pausedAfterPhase: null }
        : await runDrive(driveConfig, {
            ...(deps.drive ?? {}),
            ...(parallelEnabled ? { runDispatchFn: dispatchPhase } : {}),
            ...(suiteGate !== null ? { suiteGate } : {}),
            ...(specCheck !== null ? { specCheck } : {}),
            ...(riskCheck !== null ? { riskCheck } : {}),
            scheduler,
            limitGate,
            fallback: config.providers.fallback,
            ...(config.providers.maxRunTokens !== undefined ? { maxRunTokens: config.providers.maxRunTokens } : {}),
            ...(carriedFrom === "light" ? { resumedPhaseProcessLevel: "light" as const } : {}),
            runProcessFn: accountedRunProcess(deps.drive?.runProcessFn ?? runProcess, acct),
            hooks,
            ...(turnResume !== undefined ? { turnResume } : {}),
            testScopeFor,
            reviewDuringSuiteFor,
            onReviewDuringSuite: (event, data) => events.emit(event, data),
            ...(ownMarker || (turnResume !== undefined && turnResume.unfinished === null) ? { startMarkerIsOwn: true } : {}),
          });
  } finally {
    // The semantic index (when index.engine is "cbm") holds a child process; it never outlives the build.
    await searcher.close();
    await syncMeasurementTurns(opts.repoDir, runId, measurements);
  }
  warnings.push(...driven.warnings);
  if (premortemStage !== null) warnings.push(...premortemStage.warnings());
  // A carried-on build also says which pre-mortems the cap skipped in an earlier session.
  if (opts.resumeBuild === true) warnings.push(...(await skippedPremortems(opts.repoDir, runId, warnings)));
  if (suiteGate !== null) warnings.push(...suiteGate.warnings);
  void measurements.endStage("build", driven.ok ? "ok" : "stopped");

  // ---- application check: only a build that finished can be exercised; unmet criteria FAIL the run ----
  let application: ApplicationVerdict | null = null;
  if (driven.pausedAfterPhase !== null) {
    await events.emit("build_paused", { phase: driven.pausedAfterPhase, totalPhases: carried.spec.totalPhases });
  }
  // Set when the token cap stopped that check: the run is then not ok, although the build itself is finished and kept.
  let finalCheckNotRun: string | null = null;
  const capStoppedCheck = (): string =>
    `The final application check did not run: the token cap of ${String(config.providers.maxRunTokens)} (providers.maxRunTokens) was reached (about ${String(tokenLedger.earlier + acct.breakdown(null).total)} tokens used), so nobody ran the finished project against the acceptance criteria. All the work is kept. To finish, raise or remove providers.maxRunTokens and carry the run on (\`harnessify resume ${runId}\`, or osa_build with decision "lock"); only the check and the summary are then run.`;
  const NO_ANSWERS = { criteria: [], notes: "" };
  const keepAnswers = async (report: Parameters<typeof keepCheck>[3], project: string | null): Promise<void> => {
    if (project !== null) await keepCheck(opts.repoDir, runId, checkCriteria, report, project);
  };
  const checkCriteria = config.agents.application && driven.ok && driven.pausedAfterPhase === null ? collectCriteria(outcome.prd, await readFile(specAbs, "utf8")) : [];
  // Only the check is left of this run. It is made of the project as it is now, so what is not as the run left it is told, and no earlier answer counts for it.
  const checkedProject = checkCriteria.length > 0 ? await projectHash(opts.repoDir).catch(() => null) : null;
  const checkBefore = buildResume?.kind === "finished" && checkCriteria.length > 0 ? await earlierCheck(opts.repoDir, runId, checkCriteria) : null;
  if (checkBefore !== null) {
    const loose = await workingTreeChanges(opts.repoDir, [".osa", "runs"]).catch(() => null);
    const told = [
      ...(checkBefore.kind === "changed" ? ["The project is not as this run left it: files were changed since the build ended. The final check and the tests are made whole, of the project as it is now. No AI reviewed those changes."] : []),
      ...(loose !== null && (loose.trackedModified || loose.staged || loose.untracked.length > 0) ? ["Some files in the project are not saved in git. The final check does not see them: it tries the project as it is saved."] : []),
    ];
    for (const line of told) {
      warnings.push(line);
      deps.say?.(line);
    }
  }
  const limitStoppedCheck = (l: UsageLimit): string => `${usageLimitMessage(l)} The build itself is finished; only the final check, trying the project against what you asked for, is left. ${carryOnAfterLimit(runId)}`;
  if (driven.ok && driven.pausedAfterPhase === null && config.agents.application && (limitGate.hit !== null || (scheduler.capReached() && config.providers.maxRunTokens !== undefined))) {
    finalCheckNotRun = limitGate.hit !== null ? limitStoppedCheck(limitGate.hit) : capStoppedCheck();
    // What the run leaves is noted, so that carrying it on can tell whether the project is still that.
    if (checkBefore?.kind !== "same") await keepAnswers(NO_ANSWERS, checkedProject).catch(() => undefined);
  } else if (driven.ok && driven.pausedAfterPhase === null && config.agents.application) {
    const canExecute = deps.canExecute ?? defaultCanExecute;
    const provider = chooseApplicationProvider(config.agents, config.providers.pair, canExecute);
    void measurements.startStage("application");
    const specMarkdown = await readFile(specAbs, "utf8");
    // Carried on after the last builder and after the check itself: its result is there, and nothing has changed.
    const earlier = checkBefore?.kind === "same" ? await passedCheck(opts.repoDir, runId, checkCriteria) : null;
    if (checkBefore?.kind !== "same") await keepAnswers(NO_ANSWERS, checkedProject).catch(() => dropCheck(opts.repoDir, runId));
    if (earlier !== null) await events.emit("application_check", { provider, criteria: earlier.results.length, met: earlier.results.length, unmet: 0, downgraded: [], passed: true, couldNotRun: null, from_earlier_session: true });
    application = earlier ?? await runApplicationAgent({
      repoDir: opts.repoDir,
      prd: outcome.prd,
      specMarkdown,
      ...(deps.say !== undefined ? { say: deps.say } : {}),
      ...(checkBefore?.kind === "same" ? { earlier: checkBefore.report } : {}),
      // Only a saving: a check that cannot be kept is made again after a cut-off.
      onReport: (_criteria, report) => keepAnswers(report, checkedProject).catch(() => undefined),
      prdPath,
      specPath: carried.spec.specPath,
      contextPath: carried.spec.contextPath,
      provider,
      textCall,
      events,
      timeoutMs: agentTimeout,
      modelOverride: config.agents.applicationModel ?? modelFor(config, provider, 1),
      ...(deps.sandboxFactory !== undefined ? { sandboxFactory: deps.sandboxFactory } : {}),
    });
    const appDir = await writeApplicationReport(opts.repoDir, runId, application);
    await commitPaths(opts.repoDir, `chore: application check for OSA run ${runId}`, [appDir]);
    void measurements.endStage("application", "ok");
    // The cap or the usage limit can also be reached inside the check. A requirement that was seen failing stays what the check found.
    const checkLimit = application.couldNotRun === null ? null : (limitGate.hit ?? (usageLimitTold(application.couldNotRun) !== null ? limitGate.met : null));
    if (checkLimit !== null) finalCheckNotRun = limitStoppedCheck(checkLimit);
    else if (application.couldNotRun !== null && (textGuard?.stopMessage() ?? null) !== null) finalCheckNotRun = capStoppedCheck();
  } else if (driven.ok && driven.pausedAfterPhase === null) {
    warnings.push("The application check is switched off (agents.application is false): nobody ran the finished project against the acceptance criteria.");
  }
  // Set when the account's usage limit is what kept the run from its end; the reason with the way on is the first thing the person reads.
  const limitStop = (!driven.ok && usageLimitTold(driven.stopReason ?? "") !== null) || (driven.ok && driven.pausedAfterPhase === null && finalCheckNotRun !== null && usageLimitTold(finalCheckNotRun) !== null) ? limitGate.met : null;
  const limitReason = limitStop !== null && !driven.ok ? `${usageLimitMessage(limitStop)} ${carryOnAfterLimit(runId)}` : null;
  const applicationFailed = application !== null && !application.passed && finalCheckNotRun === null;
  const completed = driven.ok && driven.pausedAfterPhase === null && !applicationFailed && finalCheckNotRun === null;

  // The spec's decisions are engineering text: rewrite the ones that matter to the person in plain words, and keep the raw
  // list for the file with all the choices only.
  const rawDecisions = [
    ...carried.spec.specAssumptions,
    ...(architecture !== null ? [`Architecture: ${architecture.chosen === "planned" ? "kept the original plan" : `switched to "${architecture.chosen}"`} after an independent review -- ${architecture.why}`] : []),
  ];
  void measurements.startStage("summary");
  const plain = await plainChoices({
    decisions: rawDecisions,
    textCall,
    provider: planner,
    cwd: opts.repoDir,
    timeoutMs: agentTimeout,
    modelOverride: plannerSeatOf(config).model,
  });

  await acct.emit(events, null);
  const tb = acct.breakdown(null);
  // The accountant only knows this session; a carried-on build adds to the earlier sessions' totals instead of replacing them.
  const runTokens = await tokenLedger.record(tb.categories);
  // The last thing before KStack writes its own files: nothing changes the project after this.
  const lastPhase = stageNotes.at(-1)?.phase;
  const tests: FinalTests | undefined =
    !driven.ok || driven.pausedAfterPhase !== null || lastPhase === undefined
      ? undefined
      : suiteGate === null || testPin === null
        ? { state: "not recorded", reason: savedPinUnreadable.value ? "the test command saved for this run could not be read" : "this run started before KStack ran test commands" }
        : await finalTests({ repoDir: opts.repoDir, pin: testPin, gate: suiteGate, ownRunner: config.tests.runner !== "github-actions", phase: lastPhase, phaseRunId: runId });
  const summaryPath = await writeRunSummary(opts.repoDir, runId, {
    prd: outcome.prd,
    outcome: completed ? "finished" : "stopped",
    stoppedBecause: driven.pausedAfterPhase !== null ? `The build paused after phase ${String(driven.pausedAfterPhase)}.` : !driven.ok ? (driven.problems.flatMap((p) => aboutOwnWork("stop", p) ?? [])[0] ?? plainStop(driven.problems, driven.exitCode, limitReason ?? driven.stopReason)) : applicationFailed ? (application?.couldNotRun != null ? checkGotNoAnswer(application.couldNotRun) : "The finished project did not pass the final check against the requirements.") : finalCheckNotRun,
    stages: stageNotes,
    testLines,
    ...(tests !== undefined ? { tests } : {}),
    reviewLines,
    howToTry: completed ? await howToTry(opts.repoDir) : null,
    tokens: { total: runTokens.total, sessions: runTokens.sessions, thisSession: runTokens.thisSession, cap: config.providers.maxRunTokens ?? null },
    ...(testsMode === "legacy" ? { testsLegacy: true } : {}),
    lockedRiskyAssumptions: outcome.prd.assumptions.filter((a) => a.risk === "risky").map((a) => a.text),
    lockedSpecRiskyAssumptions: specShown,
    ...(opts.yes ? { autoAcceptedBy: opts.acceptRisky === true ? "--yes --accept-risky" : "--yes" } : {}),
    ...(opts.acceptRisky === true ? { lockedDefaultedAssumptions: outcome.prd.assumptions.filter((a) => a.risk === "defaulted").map((a) => a.text) } : {}),
    specDecisions: plain.bullets,
    rawDecisions,
    research: { ...researchSummary, degradedCheck: carried.research.degradedCheck, limited: [limitNoteOf(outcome.prd), carried.research.limited].filter((t) => t != null) },
    warnings: saidOnce(warnings),
    technicalDetail: [...driven.problems, `tokens (estimated): ${String(runTokens.total)} total over ${String(runTokens.sessions)} session(s) (this session ${String(runTokens.thisSession)}) -- ${TOKEN_CATEGORIES.map((c) => `${c} ${String(Math.round(runTokens.shares[c] * 100))}%`).join(", ")}`],
    ...(application !== null ? { applicationNotes: applicationNotes(application) } : {}),
  }, stoppedInParts.size > 0 ? ".osa/runs" : "runs");
  // A build that stopped with a phase built in parts keeps its summary under .osa/ and commits nothing: a commit would move HEAD past the base or the merge
  // the carry-on looks for, and a loose file would count as work left behind. The carry-on writes and commits the summary in the usual place when it ends.
  if (stoppedInParts.size === 0) await commitPaths(opts.repoDir, `chore: run summary for OSA run ${runId}`, [summaryPath, ...(existsSync(repoRelToAbs(opts.repoDir, choicesPathOf(summaryPath))) ? [choicesPathOf(summaryPath)] : [])]);
  void measurements.endStage("summary", "ok");
  await assertPrdUnchanged(opts.repoDir, runId, "end of run", events, pinned);
  if (completed) {
    try {
      await keepMarkerWithRun({ repoDir: opts.repoDir, markerRel: "BUILD_COMPLETE.md", runId });
    } catch (err) {
      warnings.push(`BUILD_COMPLETE.md could not be moved to the run's folder and stays in the project: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // A deliberate pause is not an outcome: recording it as "stopped" would put a planned stop into the project and global memory as a failure.
  if (driven.pausedAfterPhase === null) await recordMemory({
    outcome: driven.ok && !applicationFailed && finalCheckNotRun === null ? "finished" : "stopped",
    stoppedBecause: driven.pausedAfterPhase !== null ? `The build paused after phase ${String(driven.pausedAfterPhase)}.` : !driven.ok ? plainStop(driven.problems, driven.exitCode, limitReason ?? driven.stopReason) : applicationFailed ? (application?.couldNotRun != null ? checkGotNoAnswer(application.couldNotRun) : "The finished project did not pass the final check.") : finalCheckNotRun,
    application,
  });

  // Said once from here on; the same array, because later steps still add to it.
  warnings.splice(0, warnings.length, ...saidOnce(warnings));
  const exitCode = !driven.ok ? driven.exitCode : applicationFailed ? ExitCode.APPLICATION_CHECK_FAILED : finalCheckNotRun !== null ? ExitCode.RUN_HALTED : ExitCode.OK;
  return {
    ...base,
    generated_at: new Date().toISOString(),
    ok: completed,
    exit_code: exitCode,
    stage: !driven.ok || driven.pausedAfterPhase !== null ? "build" : applicationFailed || finalCheckNotRun !== null ? "verify" : "done",
    spec_gate: { spec_gate_sha256: specGateRecord.spec_gate_sha256, prd_sha256: specGateRecord.prd_sha256 },
    acceptedAssumptions: opts.acceptedAssumptions ?? [],
    assumptionCorrections: opts.assumptionCorrections ?? [],
    tldr: gateLines,
    build: { ok: driven.ok, exit_code: driven.exitCode, phases_run: new Set(driven.phases.map((p) => p.dispatched_run_id).filter((id): id is string => id !== null)).size, final_state: driven.finalStateId },
    paused_after_phase: driven.pausedAfterPhase,
    agents: {
      architecture,
      implications,
      application:
        application === null
          ? null
          : { passed: application.passed, met: application.results.filter((r) => r.status === "met").length, unmet: (application.couldNotRun === null ? application.unmet.filter(seenFailing) : application.unmet).length, could_not_run: application.couldNotRun },
    },
    ...(tests !== undefined ? { tests } : {}),
    ...(limitStop !== null ? { usage_limit: limitStop } : {}),
    summary_path: summaryPath,
    warnings,
    problems: !driven.ok ? [...(limitReason !== null ? [limitReason] : []), ...driven.problems] : applicationFailed ? (application?.couldNotRun != null ? [checkGotNoAnswer(application.couldNotRun)] : applicationNotes(application as ApplicationVerdict)) : finalCheckNotRun !== null ? [finalCheckNotRun] : [],
  };
}

/** Why a run whose final check gave no result is not finished. The project was not found wanting: nobody looked. */
const checkGotNoAnswer = (why: string): string =>
  `The build is finished and kept, but the final check, trying the project against what you asked for, could not be carried out${/^\d+ of \d+ requirements/.test(why) ? " in full" : ""} (${why.replace(/[.\s]+$/, "")}). Nothing was seen failing, but KStack does not call it finished before everything is checked. Carrying the run on makes only this check again${/^\d+ of \d+ requirements/.test(why) ? ", and asks only for what has no answer yet" : ""}. With a longer providers.textTimeoutMs in osa.config.json the check gets more time.`;

/** First bullet of a summary's "What was built" section, trimmed, for one-line phase recaps. Pure. */
export function firstBullet(summary: string): string {
  const m = summary.match(/^##\s+What was built\s*\r?\n+\s*(?:[-*]\s*)?(.+)$/m);
  return (m?.[1] ?? "see the stage summary").trim().slice(0, 200);
}

/**
 * The one line that says parallel parts are not used, and why. Given with `build.parallel.enabled` only when parallel parts are refused: never when they
 * are allowed for the run, so no line claims a feature is unavailable when it is in use.
 */
/**
 * With `build.parallel.partReviewers` on, a part's reviewer runs only on a provider that has a free slot beside a running turn. A provider whose
 * `providers.pool` limit is 1 (the default) has none while a builder runs, so that part's review is skipped (measured: every first part's review was).
 * Returns the warning, or null when partReviewers is off or every provider allows at least two turns at once. Pure.
 */
export function partReviewersPoolWarning(partReviewers: boolean, limits: Partial<Record<ProviderId, number>>): string | null {
  if (!partReviewers) return null;
  const tight = (Object.entries(limits) as [ProviderId, number][]).filter(([, n]) => n < 2).map(([provider]) => provider);
  if (tight.length === 0) return null;
  return `build.parallel.partReviewers is on, but ${tight.join(", ")} ${tight.length === 1 ? "allows" : "allow"} only 1 turn at a time (providers.pool maxConcurrent), so a part's review will be skipped whenever that provider is still building. Set providers.pool maxConcurrent to 2 for ${tight.length === 1 ? "it" : "them"} to let the part reviews run beside the builders.`;
}

/**
 * With `build.parallel.maxParts` above 2, the parts that can run at once are limited by the slots (`providers.pool` `maxConcurrent`) of the providers on the
 * two building seats. When `maxParts` is more than those slots, a phase with that many parts has parts that wait for a free slot; this says so at plan time.
 * Null when maxParts is 2 or less or the slots cover it. Pure.
 */
export function maxPartsPoolWarning(maxParts: number, pair: readonly ProviderId[], limits: Partial<Record<ProviderId, number>>): string | null {
  if (maxParts <= 2) return null;
  const providers = [...new Set(pair)];
  const slots = providers.reduce((sum, provider) => sum + (limits[provider] ?? 1), 0);
  if (slots >= maxParts) return null;
  const detail = providers.map((provider) => `${provider}: ${String(limits[provider] ?? 1)}`).join(", ");
  return `build.parallel.maxParts is ${String(maxParts)}, but the building providers allow only ${String(slots)} turn${slots === 1 ? "" : "s"} at once (providers.pool maxConcurrent: ${detail}). A phase with more parts than that builds the rest as slots free up, one after another. Raise maxConcurrent in providers.pool to run more parts together.`;
}

export function sequentialBuildWarning(reason: string): string {
  return `Parallel parts are not used in this build, so it runs one phase at a time: ${reason}.`;
}

/** The line for a build whose parallel-parts gate has not been passed (the common refusal, and the one the existing tests name). */
export const SEQUENTIAL_BUILD_WARNING = sequentialBuildWarning(GATE_NOT_PASSED);

const LIGHT_NO_PATHS_WARNING = "This light build declares no paths, so the first phase that changes any file will stop for the person at the risky-area check.";

/** Sentences of KStack's own (parallel-phase.ts, parts-combine.ts, combine-record.ts, parts-review.ts) about a stop while two builders' work is put together or reviewed: nobody chose it. */
const STOPPED_WHILE_JOINING =
  /[Cc]ombined[- ]review|[Cc]ombine record|[Tt]he parts (?:conflict in|are not (?:combined|merged)|must not share)|[Nn]othing was merged|The merge (?:abort failed|was aborted|at HEAD)|part records could not be copied|The merge's |The merged index|Every part is kept|with (?:the merge and )?every part kept|No merge is in progress in the main repository|The main repository(?:'s| is at| has )/;

/**
 * A plain-language reason for a stopped build, chosen by what KIND of failure it was (the exit code, or why an AI tool failed), never by pasting
 * the raw error: paths, JSON fragments and stack text belong in the summary's "For engineers" section. A stop that carries its own
 * `stopReason` (the token cap) is shown as that reason instead. Pure.
 */
export function plainStop(problems: readonly string[], exitCode: number, stopReason?: string): string {
  if (stopReason !== undefined) return stopReason;
  const trouble = toolTrouble(problems);
  if (trouble !== null) return trouble;
  switch (exitCode) {
    case ExitCode.PREFLIGHT_FAILED:
      return "One of the AI tools needed for the build was not ready (missing, out of date, or not signed in), so nothing could be built.";
    case ExitCode.RELAY_SCHEMA_INVALID:
      return "One AI tool's hand-over note to the next could not be read, so the build was stopped rather than carry on from a possibly wrong state.";
    case ExitCode.ISOLATION_LEAK:
      return "One AI tool passed along its private reasoning instead of just its results, which the build forbids, so it was stopped.";
    case ExitCode.TESTS_NOT_PASSED:
      return "The project's tests did not pass for a finished stage, even after one fix attempt, so the build stopped. All work is kept and the build can be carried on.";
    case ExitCode.LIGHT_RISK_STOP:
      return "This build runs light, and a file changed in a risky area or outside the paths its intake declared, so the stage was not accepted and the build stopped. All work is kept. Carry the build on from osa_build with level full, or with accept_light_risk to accept those paths.";
    case ExitCode.AC_MAPPING_INCOMPLETE:
      return "The next stage's plan did not cover every acceptance criterion, even after one corrective attempt, so the build stopped. All work is kept and the build can be carried on once the plan is fixed.";
    case ExitCode.CONTINUITY_FAILED:
      return "The second AI tool could not confirm that the first one's work had been carried on correctly, even after a second try.";
    case ExitCode.BOUNDARY_VIOLATION:
      return "A change broke one of the project's hard safety rules, so the build was stopped.";
    case ExitCode.LOCK_HELD:
      return "Another build was already running in this folder.";
    case ExitCode.TURN_TIMEOUT:
      return "An AI tool took too long on a step and was stopped.";
    case ExitCode.RUN_HALTED:
      // Only a part that stopped goes on later; one that failed does not, so nothing is promised then.
      if (problems.some((p) => p.includes("was built in parts and not every part finished"))) return `At least one builder could not finish its part, so nothing was put together. Every part is kept${problems.some((p) => p.includes("The unfinished part resumes from its own record")) ? ", and the build can be carried on" : ""}.`;
      if (problems.some((p) => p.includes("was built in parts, so it cannot go on one part at a time"))) return "Two builders had begun this phase at the same time, and KStack cannot use two builders now, so it stopped. Every part is kept.";
      if (problems.some((p) => STOPPED_WHILE_JOINING.test(p))) return "The work of the two builders could not be put together and checked, so the build stopped. Everything they built is kept.";
      return "One of the AI tools stopped the build on purpose and said it should not continue.";
    case ExitCode.LOOPR_ARTIFACT_BYPASSED:
      return "An AI tool did not actually read the plan it was given, or did not produce the next plan, so the stage was rejected.";
    case ExitCode.DRIVER_HALTED_AMBIGUOUS:
    case ExitCode.DRIVER_HALTED_INCOHERENT:
      return "After a stage finished, the project folder was in a state the build could not interpret, so it stopped instead of guessing.";
    case ExitCode.DRIVER_HALTED_MAX_PHASES:
      return "The build used up its allowed number of stages without finishing.";
    case ExitCode.DRIVER_START_INCOHERENT:
      return "This folder already looks like a finished build, so a new one was not started on top of it.";
    default:
      return "The build stopped before it was finished.";
  }
}

/** `at 3:10am`, for a line about a run the usage limit stopped. */
const whenLifted = (l: { readonly resets: string | null }): string => `when the usage limit has lifted${l.resets === null ? "" : ` (the provider says ${l.resets})`}`;

/** The end state of a run, as the terminal names it. Pure. */
export type OsaEndState = "finished" | "unverified" | "gate" | "cancelled" | "failed";

export function endStateOf(report: OsaRunReport): OsaEndState {
  if (report.exit_code === ExitCode.LOCK_CANCELLED || report.exit_code === ExitCode.RUN_CANCELLED) return "cancelled";
  if (!report.ok) return report.build === null && (report.exit_code === ExitCode.PRD_LOCK_REFUSED || report.exit_code === ExitCode.PRD_LOCK_VIOLATION) ? "gate" : "failed";
  return report.build !== null && report.tests?.state !== "passed" ? "unverified" : "finished";
}

function nextCommandFor(report: OsaRunReport, state: OsaEndState): string | null {
  if (state === "gate") return report.exit_code === ExitCode.PRD_LOCK_REFUSED ? "run again in a terminal to approve the risky items, or add --yes --accept-risky to accept them without being asked" : null;
  if (state === "cancelled") return report.build !== null || report.stage === "build" ? `harnessify resume ${report.run_id}` : "run harnessify again with your prompt";
  if (state !== "failed") return null;
  if (report.usage_limit !== undefined) return `${whenLifted(report.usage_limit)}: harnessify resume ${report.run_id}`;
  if (report.stage === "build") return `harnessify resume ${report.run_id}`;
  if ((report.stage === "verify" || report.stage === "spec") && report.exit_code === ExitCode.RUN_HALTED) return `raise or remove providers.maxRunTokens, then: harnessify resume ${report.run_id}`;
  if (finalCheckOpen(report)) return `harnessify resume ${report.run_id} (makes only the final check again)`;
  if (report.stage === "verify") return `read ${report.summary_path ?? "the run summary"}; the build is finished and kept, only the final check failed`;
  return "run harnessify again; this stage left nothing to carry on from";
}

/** Plain-language rendering of an {@link OsaRunReport}. */
export function renderOsaRunReport(report: OsaRunReport): string {
  const lines: string[] = [];
  const end = endStateOf(report);
  const where = report.stage === "verify" ? "at the final check" : report.stage === "build" || report.build !== null ? "while building" : `at the ${report.stage} stage`;
  const first = report.problems.find((p) => p.trim() !== "")?.split(/\r?\n/).find((l) => l.trim() !== "")?.trim();
  const head = {
    finished: `harnessify run -- FINISHED OK (run ${report.run_id})`,
    unverified: `harnessify run -- FINISHED, TESTS NOT VERIFIED (run ${report.run_id})`,
    gate: `harnessify run -- STOPPED AT THE APPROVAL GATE, nothing was built (exit ${String(report.exit_code)}, run ${report.run_id})`,
    cancelled: `harnessify run -- CANCELLED (exit ${String(report.exit_code)}, run ${report.run_id})`,
    failed: `harnessify run -- ${report.usage_limit !== undefined ? "STOPPED AT THE USAGE LIMIT OF THE AI PROVIDER" : finalCheckOpen(report) ? "BUILT, BUT THE FINAL CHECK COULD NOT BE CARRIED OUT" : `FAILED ${where}`} (exit ${String(report.exit_code)}, run ${report.run_id})`,
  }[end];
  lines.push(head);
  if (end === "failed" || end === "gate") lines.push(`${report.usage_limit !== undefined || finalCheckOpen(report) ? "Why" : "First problem"}: ${first ?? "none was recorded; see the summary"}`);
  if (end === "unverified") lines.push(`Tests: ${report.tests?.state === "failed" ? "did NOT pass" : "NOT verified"} (${report.tests?.reason ?? (report.tests?.state === "failed" ? "at least one test fails on the finished files" : "no test result was recorded for this run")}). Do not treat this build as tested; see the Tests section of ${report.summary_path ?? "the run summary"}.`);
  if (end === "finished" && report.tests?.skipped !== undefined) lines.push(`Tests: passed, but ${String(report.tests.skipped)} test(s) were skipped, so what they check is not tested.`);
  const next = nextCommandFor(report, end);
  if (next !== null && end !== "finished" && end !== "unverified") lines.push(`Next: ${next}`);
  if (end === "cancelled" && next !== null) lines.splice(1, 0, "Nothing further was started; work done so far is kept.");
  if (report.prd_path !== null) lines.push(`PRD: ${report.prd_path}${report.prd_sha256 !== null ? ` (sha256 ${report.prd_sha256.slice(0, 12)}...)` : ""}`);
  lines.push(`Assumptions: ${String(report.assumptions.risky)} risky, ${String(report.assumptions.safe)} safe${report.assumptions.defaulted > 0 ? `, ${String(report.assumptions.defaulted)} defaulted` : ""}`);
  if (report.research !== null) {
    const r = report.research;
    lines.push(
      r.skipped
        ? "Research: skipped (disabled in the configuration)"
        : `Research: ${String(r.items)} topic(s) investigated, ${String(r.docSources)} documentation source(s), ${String(r.papers)} academic paper(s), ${String(r.repos)} prior-art repo(s)${r.crossChecked ? ", independently checked by a second AI" : ", NOT independently checked"}`,
    );
  }
  if (report.review !== undefined) lines.push(`Review: ${report.review.text}`);
  if (report.spec !== null) lines.push(`Spec: ${report.spec.spec_path} (${String(report.spec.total_phases)} build phase(s) planned, ${String(report.spec.assumptions)} spec decision(s) logged)`);
  if (report.agents?.architecture != null) {
    const a = report.agents.architecture;
    lines.push(`Architecture: ${a.chosen === "planned" ? "kept the original plan" : `switched to "${a.chosen}"`} after an independent review by ${a.provider}`);
  }
  if (report.agents?.implications != null) {
    const m = report.agents.implications;
    lines.push(`Spec review: ${String(m.acceptanceAdded)} extra requirement(s) and ${String(m.outOfScopeAdded)} out-of-scope line(s) added to the spec`);
  }
  if (report.build !== null) lines.push(`Build: ${report.build.ok ? "finished" : "STOPPED"} after ${String(report.build.phases_run)} phase(s) (${report.build.final_state})`);
  if (report.agents?.application != null) {
    const a = report.agents.application;
    lines.push(a.could_not_run !== null ? `Final check: could not be carried out (${a.could_not_run})` : a.passed ? `Final check: passed (${String(a.met)} requirement(s) seen working)` : `Final check: FAILED (${String(a.unmet)} requirement(s) not met)`);
  }
  if (report.tokens !== undefined) lines.push(`Tokens: about ${String(report.tokens.used)} of the run's cap of ${String(report.tokens.cap)} (providers.maxRunTokens), an estimate over all its sessions`);
  if (report.summary_path !== null) lines.push(`Summary for you: ${report.summary_path}`);
  if (report.warnings.length > 0) lines.push("", "Warnings:", ...report.warnings.map((w) => `  - ${w}`));
  if (report.problems.length > 0) lines.push("", "Problems:", ...report.problems.map((p) => `  - ${p}`));
  return lines.join("\n") + "\n";
}
