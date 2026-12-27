// The one-shot flow as MCP tools: osa_plan -> (the person confirms, in their own chat) -> osa_build -> osa_status.
//
// The CLI asks for the lock in a terminal. An MCP client has no terminal, so the lock becomes two tool calls with the person's yes in between:
//   osa_plan    runs intake only and returns the plan (TL;DR, criteria, tagged assumptions) plus a fingerprint of exactly that plan. Nothing is locked.
//   osa_build   locks THAT plan (the fingerprint must match the file on disk, so the plan locked is the plan shown) and runs the whole pipeline in the
//               background of the MCP server process; it returns at once, because a build takes tens of minutes and a tool call must not.
//   osa_status  reads the run's own files, so it also works after the server restarted (a job lost with the process is reported as "interrupted").
// The tool descriptions tell the calling assistant to show the plan and get an explicit yes; the server additionally refuses a plan whose risky
// assumptions were not explicitly accepted, and a fingerprint that does not match, so a confirmation cannot be applied to a different plan.

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ExitCode, OsaError, UsageError } from "../../domain/errors.ts";
import { parseBabyPrd } from "../../osa/baby-prd.ts";
import type { BabyPrd } from "../../domain/intake.ts";
import { researchToApprove } from "../../research/limit.ts";
import type { GateIO } from "../../osa/lock.ts";
import type { OsaCommandOptions, OsaDeps, OsaRunReport } from "../../osa/pipeline.ts";
import { capRefusal, readSavedTotals, savedReplyTokens } from "../../osa/token-totals.ts";
import { readFinalState, stoppedByCapState } from "../../cli/harnessify/run-store.ts";
import { endedBeforeAnyModelAnswer, stoppedByCapBeforeBuild } from "../../osa/text-cap.ts";
import { SAVED_SEATS_UNREADABLE, planChosenSeats, runOsaCommand, savedSeatsOf } from "../../osa/pipeline.ts";
import { describeRoleSeats } from "../../osa/roles.ts";
import { ChosenRoles, hasChoice, readChosenRoles } from "../../osa/chosen-roles.ts";
import { sameBuildSeats, seatKey } from "../../osa/seats.ts";
import type { BuildSeats } from "../../osa/seats.ts";
import type { OsaConfig } from "../../domain/osa-config.ts";
import type { Seat } from "../../domain/independence.ts";
import { readTurnLedger, writeDurably } from "../../dispatch/turn-ledger.ts";
import { lastFinishedPhase, phaseBoundaryMessage } from "../../osa/build-resume.ts";
import { readPartsIndex } from "../../dispatch/parts-index.ts";
import { clearUnstartedParts } from "../../osa/unstarted-parts.ts";
import { findCommitByMessage } from "../../verify/git.ts";
import { readResumeState } from "../../osa/resume-state.ts";
import type { ResumeState } from "../../osa/resume-state.ts";
import { PlanRequestFile } from "../../osa/plan-request.ts";
import { SOMEWHERE, forgetOwnedRuns, lookAtRun, takeRun } from "../../osa/run-owner.ts";
import type { RunLook, RunOwner } from "../../osa/run-owner.ts";
import { SpecGateRecord, buildSpecManifest, changedApprovedSpecFiles, specGateRecordPath } from "../../osa/spec-gate.ts";
import { sha256File, sha256String } from "../../util/hash.ts";
import { isReusableSpec } from "../../osa/progress.ts";
import { usageLimitMessage, usageLimitTold } from "../../dispatch/usage-limit.ts";
import { NOT_STARTED_FINAL_STATE, classifyErroredBuild, finalCheckOpen } from "../../osa/errored-build.ts";
import { resolveAssumptions } from "../../osa/assumptions.ts";
import { readApprovedSpecAssumptions, specOnlyRisky, withSpecApprovalLines, withoutSpecApprovalLines } from "../../osa/spec-risky.ts";
import { PrdLockRecord, prdLockRecordPath } from "../../osa/lock.ts";
import { TASK_GRADES } from "../../domain/intake.ts";
import { ProviderIdSchema } from "../../domain/run.ts";
import { DISCUSSION_CHOICES, readProcessLevel, switchLevelAtGate, writeDiscussionChoice } from "../../osa/process-level.ts";
import type { DiscussionChoice, ProcessLevel } from "../../osa/process-level.ts";
import { planDiscussion } from "../../osa/discussion-choice.ts";
import type { DiscussionPlan } from "../../osa/discussion-choice.ts";
import { finishedDebateCalls } from "../../osa/spec-discussion-store.ts";
import { loadOsaConfig } from "../../util/config-file.ts";
import { buildFreshnessWarning } from "../../verify/build-stamp.ts";
import { runCancelScope, runWithWholeCommits } from "../../util/exec.ts";
import { osaDir } from "../../util/paths.ts";
import { hidesMeaning, withoutMarks } from "../../util/hidden-meaning.ts";
import { redactJson, redactText } from "../../util/redact.ts";

// ---- schemas ---------------------------------------------------------------------------------------------------------------------

export const PlanInput = z.strictObject({
  /** The repository to build in: an existing git repository with at least one commit. */
  repo_dir: z.string().min(1),
  /** What the person wants built, in their own words. */
  prompt: z.string().trim().min(1).max(40_000),
  /** Optional files (repo-relative or absolute) whose content is given to the planner as context. */
  files: z.array(z.string().min(1)).max(20).default([]),
  /** Answers to intake's recommended questions, keyed by the question text. */
  answers: z.record(z.string(), z.string()).default({}),
  /** Process level override: `light` or `full`. Absent = OSA decides from the request. */
  level: z.enum(["light", "full"]).optional(),
  /** Acknowledges light for work flagged as risky. Only valid with `level: "light"`. */
  accept_light_risk: z.boolean().optional(),
  /** The debate between AIs before the spec: `on`, `off` or `auto` (only for a large task) for this run. Absent = what the config says. */
  discussion: z.enum(DISCUSSION_CHOICES).optional(),
});
export type PlanInput = z.infer<typeof PlanInput>;

/** One seat: which provider, and which model (null = the provider's own default model, whatever its CLI picks). */
const SeatShape = z.strictObject({ provider: z.string(), model: z.string().nullable() });

/**
 * Who OSA actually put in which seat, read back from the run's own `seats_resolved` / `review_independence` events. The config is read each time a
 * stage starts, so this is what the stage really used, not what the config file says now.
 */
export const ResolvedSeats = z.strictObject({
  /** Seat 0 then seat 1. Seat 0 plans. Who builds and who reviews is in `build_author` / `build_reviewer` and `roles` (role pins can change it). */
  seats: z.tuple([SeatShape, SeatShape]),
  build_author: SeatShape.nullable(),
  build_reviewer: SeatShape.nullable(),
  /** How independent the reviewer is from the author (e.g. different-family, same-model). */
  review_independence: z.string().nullable(),
  /** True when OSA chose the providers from what is installed; false when osa.config.json named them. */
  chosen_automatically: z.boolean(),
  /** The config file that was read, or null when there was none (defaults). */
  config_source: z.string().nullable(),
  /** Every role (planner, researcher, crossChecker, builder, reviewer, lateralArchitecture, implication, application) as `provider (model)`, or null when switched off. Null object when the run recorded none. */
  roles: z.record(z.string(), z.string().nullable()).nullable(),
  /** Set when a seat has no model named: it runs on the provider's own default, which may not be the model you expect. */
  model_note: z.string().nullable(),
  notes: z.array(z.string()),
});
export type ResolvedSeats = z.infer<typeof ResolvedSeats>;

export const PlanOutput = z.strictObject({
  run_id: z.uuid(),
  /** Fingerprint of exactly this plan; osa_build must echo it. */
  plan_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  tldr: z.string(),
  /** The whole plan as markdown: problem, scope, acceptance criteria, constraints, research plan, assumptions. */
  plan_markdown: z.string(),
  /** Scope of the prompt: 'narrow' (specific) or 'broad' (vague). */
  scope: z.enum(["narrow", "broad"]),
  /** Questions recommended to answer before proceeding; up to 3 when scope is 'broad', empty when 'narrow'. */
  recommended_questions: z.array(z.strictObject({ question: z.string(), default: z.string() })),
  /** Assumptions OSA made that would change scope, architecture, data handling, cost or security if wrong. Show these first. */
  risky_assumptions: z.array(z.string()),
  /** Assumptions derived from unanswered recommended questions (the defaults). */
  defaulted_assumptions: z.array(z.string()),
  /** Assumptions OSA made that are reversible or low-impact; excludes defaulted assumptions. */
  safe_assumptions: z.array(z.string()),
  warnings: z.array(z.string()),
  /** What the research of this plan reads, each topic a paid look-up, and what research.maxItems (or a light run) leaves out. Show it before asking for the go-ahead. */
  research: z.array(z.string()),
  next_step: z.string(),
  /**
   * Present when the plan was made with level light and the risk check had something to say. `refused: true` means light was not started (the hard list, or
   * level.lightRisk "refuse"): the plan is kept and ONE confirmation continues it, either osa_build with level "light" and accept_light_risk true (accept the
   * risk) or osa_build as usual (full). `refused: false` means light was kept and the reasons are shown here so approving the plan accepts them.
   */
  light_risk: z.strictObject({ refused: z.boolean(), hard: z.boolean(), message: z.string(), reasons: z.array(z.string()) }).optional(),
  /**
   * How big and difficult the task is, and whether several AIs will debate the plan before the spec is written, which costs more. `line` says it for the
   * person: show it before they approve the plan. osa_spec with `discussion` changes it. Absent when the debate is switched off in the config.
   */
  task_size: z.strictObject({ grade: z.enum(TASK_GRADES).nullable(), discussion: z.boolean(), line: z.string() }).optional(),
  /** The seats the planning stage resolved. They are resolved again when osa_spec starts, so editing osa.config.json before osa_spec still takes effect. */
  seats: ResolvedSeats.nullable(),
});
export type PlanOutput = z.infer<typeof PlanOutput>;

export const BuildInput = z.strictObject({
  repo_dir: z.string().min(1),
  run_id: z.uuid(),
  /** The spec_sha256 osa_status reported for the spec the person was shown. */
  spec_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** "lock" = the person approved this spec and the build may start; "cancel" = they did not. */
  decision: z.enum(["lock", "cancel"]),
  /** Required to be true when the plan or the spec lists risky assumptions: only after the person has read and accepted each one. */
  accept_risky_assumptions: z.boolean().default(false),
  accepted_assumptions: z.array(z.union([z.number().int().min(1), z.string().min(1)])).default([]),
  assumption_corrections: z.array(z.strictObject({ target: z.union([z.number().int().min(1), z.string().min(1)]), correction: z.string().trim().min(1) })).default([]),
  stop_after_phase: z.number().int().min(1).optional(),
  /** Reopen this provider session for the unfinished build turn when resuming a run recorded without one. Only used when the build is resumed at a turn; ignored otherwise. */
  session_id: z.string().trim().min(1).max(200).optional(),
  /**
   * Resuming only: the full HEAD commit id the person reviewed, accepting the commits since the cut-off turn started as that turn's own work. Needed only when OSA
   * refused the resume because it could not show those commits are the turn's (the refusal lists them and gives this id). Never set it without the person's review.
   */
  accept_cut_off_head: z.string().trim().regex(/^[0-9a-f]{40,64}$/, "must be the full commit id as git prints it (lower-case hex)").optional(),
  /**
   * At the approval gate: "light" or "full" switches the build's level (research and spec are not redone). Carrying on a build stopped at a light run's
   * risky-area check: "full" keeps the rest of the build full; "light" is refused, because a build under way never switches to light.
   */
  level: z.enum(["light", "full"]).optional(),
  /**
   * At the gate with level "light": acknowledges light for work flagged as risky. Carrying on a build stopped at a light run's risky-area check: accepts
   * exactly the paths that stopped it, for the phase that stopped.
   */
  accept_light_risk: z.boolean().optional(),
});
export type BuildInput = z.input<typeof BuildInput>;

export const BuildOutput = z.strictObject({
  run_id: z.uuid(),
  status: z.enum(["started", "cancelled"]),
  message: z.string(),
  /** The seats this run resolved when its research and spec started; the build uses these. Null when the run recorded none. */
  seats: ResolvedSeats.nullable(),
});
export type BuildOutput = z.infer<typeof BuildOutput>;

export const SpecInput = z.strictObject({
  repo_dir: z.string().min(1),
  run_id: z.uuid(),
  /** The plan_sha256 returned by osa_plan to verify the request file matches. */
  plan_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** "go" = start research and spec in the background; "cancel" = discard the plan. */
  decision: z.enum(["go", "cancel"]),
  /** With "go": the person's own word on the debate between AIs before the spec, for this run: `on`, `off` or `auto`. Absent = as the plan said. */
  discussion: z.enum(DISCUSSION_CHOICES).optional(),
});
export type SpecInput = z.infer<typeof SpecInput>;

export const SpecOutput = z.strictObject({
  run_id: z.uuid(),
  status: z.enum(["started", "cancelled"]),
  spec_reused: z.boolean(),
  message: z.string(),
});
export type SpecOutput = z.infer<typeof SpecOutput>;

export const CancelInput = z.strictObject({
  repo_dir: z.string().min(1),
  /** The run to stop. */
  run_id: z.uuid(),
});
export type CancelInput = z.infer<typeof CancelInput>;

export const CancelOutput = z.strictObject({
  run_id: z.uuid(),
  status: z.enum(["cancelled", "not_running"]),
  message: z.string(),
});
export type CancelOutput = z.infer<typeof CancelOutput>;

export const StatusInput = z.strictObject({
  repo_dir: z.string().min(1),
  /** Omit for the most recent run in this repository. */
  run_id: z.uuid().optional(),
});
export type StatusInput = z.infer<typeof StatusInput>;

export const RUN_STATES = ["awaiting_confirmation", "running", "finished", "stopped", "paused", "cancelled", "interrupted"] as const;

export const StatusOutput = z.strictObject({
  run_id: z.uuid(),
  state: z.enum(RUN_STATES),
  /** The pipeline stage the run is in (or reached): plan, research, spec, agents, build, verify, summary. */
  stage: z.string(),
  message: z.string(),
  recent_events: z.array(z.strictObject({ at: z.string(), event: z.string() })),
  /** The run report once the run has ended, else null. */
  report: z.unknown().nullable(),
  /** The plain-language summary the run wrote (first part), once it exists. */
  summary_markdown: z.string().nullable(),
  /** The deterministic TL;DR shown at the post-spec gate, null until the spec is complete. */
  tldr: z.array(z.string()).nullable(),
  /** The spec-gate hash (64 hex), null until the spec is complete. */
  spec_sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  /** Risky assumptions to decide, empty array when not applicable: the plan's (the locked PRD) first, then the spec's own (see spec_risky_assumptions). */
  risky_assumptions: z.array(z.string()),
  /** The part of risky_assumptions that comes from the approved spec, not the plan (the same texts, labelled as from the spec). Absent when not awaiting a decision. */
  spec_risky_assumptions: z.array(z.string()).optional(),
  /** Defaulted assumptions (from unanswered recommended questions), empty array when not applicable. */
  defaulted_assumptions: z.array(z.string()),
  /** The seats this run resolved (provider and model), null before any stage has started. */
  seats: ResolvedSeats.nullable(),
});
export type StatusOutput = z.infer<typeof StatusOutput>;

export const PLAN_TOOL_DESCRIPTION =
  "Step 1 of KStack's one-shot build. Turns a request into a plain-language plan (TL;DR, scope, acceptance criteria, tagged assumptions) and writes it " +
  "into the repository. Show the person the plan (risky assumptions first) before proceeding. The plan lists up to 3 recommended questions when scope is broad; " +
  "answering them (by calling osa_plan again with answers) saves a ~20 minute research and spec run. NOTHING is built or locked. Skipping answers is fine: " +
  "they become defaults listed as 'defaulted assumptions'. Show the person what `research` says will be read and what is left out: every topic costs money. Show the person any warnings; one saying KStack's compiled code is out of date means the running server is behind the source and needs a rebuild and restart. The result's seats say which provider and model will do the work (model null = that provider's own default): show them too. Only after the person has explicitly approved, call osa_spec to start research and spec. task_size says how big the task is and whether several AIs will debate the plan first, which costs more: show its line too; the person can change that in osa_spec. Takes about a minute.";
export const SPEC_TOOL_DESCRIPTION =
  "Step 2 of KStack's one-shot build: start research and spec in the background after the person has seen the plan from osa_plan. Returns immediately; the " +
  "run reaches the post-spec gate and stops there waiting for approval. Follow progress with osa_status. Never call this step without the person's explicit yes. " +
  "Typically takes 15 to 20 minutes. Once the spec is ready, osa_status shows awaiting_confirmation and the deterministic TL;DR; only then call osa_build. " +
  "Also carries on a run that was lost, stopped with osa_cancel, or stopped by the token cap (once providers.maxRunTokens is raised or removed), before any build turn ran (call it again with the same run_id and plan_sha256; research that " +
  "already finished is kept). osa_status says when a run can be carried on this way. " +
  "discussion \"on\" or \"off\" holds or skips the debate between AIs before the spec for this run; set it only when the person says so.";
export const BUILD_TOOL_DESCRIPTION =
  "Step 3 of KStack's one-shot build. Only after osa_status shows awaiting_confirmation at stage spec and the person has seen the TL;DR: lock the spec and " +
  "run the build in the background. Pass the spec_sha256 from osa_status; it must match the spec the person was shown. Show the person the TL;DR (risky " +
  "assumptions first) and call this only on their explicit yes. If risky assumptions are present, set accept_risky_assumptions to true only after the " +
  "person has read and accepted each one: never set accept_risky_assumptions yourself. decision \"cancel\" stops the run without building. Also works after the MCP server restarted, when osa_status still shows awaiting_confirmation at stage spec: the run is carried on from its saved spec. And it carries on a build that was interrupted part-way (osa_status says so and gives the spec_sha256): finished phases are kept. It also carries on a build that stopped with an error " +
  "after at least one phase finished, and one that is paused (osa_status says so and gives the spec_sha256; a run stopped with osa_cancel stays final once any build turn was started, a phase finished or its turn ledger cannot be read; one cancelled right after approval, before any build turn, is built from its saved spec). " +
  "The risky list is the plan's risky assumptions, then the spec's own risky ones (numbered after them and labelled from the spec); osa_status lists both, and accept_risky_assumptions covers both. " +
  "Risky assumptions can be decided one at a time instead of all at once: accepted_assumptions lists the ones the person accepted, each by its 1-based number in the " +
  "risky list or by its exact text, and assumption_corrections gives {target, correction} for ones the person corrects (the correction overrides the assumption for the " +
  "whole build and also counts as accepting it); a selector that matches nothing refuses the call and nothing is built. Set these only from what the person said. " +
  "stop_after_phase=N finishes phase N, with its review and notes, then pauses the build (state paused) until the person approves the next phase by calling osa_build again. " +
  "A build that stopped part-way through a phase carries on at the turn that did not finish, reopening that turn's recorded conversation; session_id gives the conversation to reopen " +
  "for a run recorded without one (claude-code: a UUID, opencode-cli: a ses_ id) and is ignored when the build is not carried on at a turn. If the cut-off turn had already " +
  "committed and KStack cannot show those commits are its own (a crash, HEAD moved after the stop, an older run), the call is refused with the commits listed and nothing is changed or run; only after the " +
  "person has reviewed them, call again with accept_cut_off_head set to the HEAD commit id the refusal gives (never set it yourself; a stale or wrong id is refused). " +
  "When the run is carried on from its gate (lost to a restart, or stopped or declined before its build began), its seats are re-read from osa.config.json, so a different provider or model can be chosen at the gate; a build already under way keeps its seats, and a config change applies to a new run. Typically " +
  "30 to 60 minutes. The result's seats echo the provider and model the build will use. Follow with osa_status.";
export const CANCEL_TOOL_DESCRIPTION =
  "Stop a run that is working in the background (research, spec or build) right now: the agent processes it started are killed and nothing further is " +
  "started. Use it when the person says to stop, or a run is stuck. Work already committed to the repository stays there (it is not undone); research and spec " +
  "files stay under runs/ for reference. If the build had not begun, the run is not lost: osa_spec on the same run carries it on and keeps the research that " +
  "finished (use this when a step was stuck, not when the person wants the run abandoned). A run that is only waiting for a decision can also be declined through osa_build or osa_spec with decision \"cancel\". " +
  "Only works on runs started by this server process; after a server restart a run shows as interrupted and has nothing left to stop.";
export const STATUS_TOOL_DESCRIPTION =
  "Progress and result of an KStack run: its state (awaiting_confirmation, running, finished, stopped, paused, cancelled, interrupted; paused means the build finished the phase it was asked to stop after and waits for osa_build to approve the next one), the stage, recent events, and, " +
  "when awaiting_confirmation at spec stage, the TL;DR, spec_sha256, and risky/defaulted assumptions. A run that is open in another window, terminal or AI tool is shown as running, and the message says where: tell the person, who must answer or close it there first; no call here can carry it on until then. Once the run has ended, the report and the " +
  "plain-language summary are attached. seats shows the provider and model each seat actually resolved to for this run. Poll it every few minutes while a run executes.";

// ---- files of one run --------------------------------------------------------------------------------------------------------------

const runDir = (repoDir: string, runId: string): string => `${osaDir(repoDir)}/runs/${runId}`;
const draftPath = (repoDir: string, runId: string): string => `${repoDir}/runs/${runId}/baby-prd.md`;

const ResultFile = z.strictObject({ finished_at: z.string(), report: z.unknown().nullable(), error: z.string().nullable(), cancelled: z.boolean().default(false), abandoned: z.boolean().default(false), cap_stopped: z.boolean().optional(), tools_gone: z.boolean().optional() });

async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    return schema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return null;
  }
}

const StoredCorrections = z.array(z.strictObject({ assumption: z.string(), correction: z.string() }));
type StoredCorrection = z.infer<typeof StoredCorrections>[number];
const correctionsPath = (repoDir: string, runId: string): string => `${runDir(repoDir, runId)}/assumption-corrections.json`;

/** The corrections the person gave in earlier osa_build calls for this run (none when there are none or the file is unreadable). */
async function readStoredCorrections(repoDir: string, runId: string): Promise<StoredCorrection[]> {
  return (await readJson(correctionsPath(repoDir, runId), StoredCorrections)) ?? [];
}

async function writeStoredCorrections(repoDir: string, runId: string, corrections: readonly StoredCorrection[]): Promise<void> {
  if (corrections.length === 0) return;
  await mkdir(runDir(repoDir, runId), { recursive: true });
  await writeFile(correctionsPath(repoDir, runId), JSON.stringify(corrections, null, 2) + "\n", "utf8");
}

/** Earlier corrections first, in their order; a new correction of an assumption that already has one replaces its text in place. Pure. */
function mergeCorrections(earlier: readonly StoredCorrection[], now: readonly StoredCorrection[]): StoredCorrection[] {
  const out = earlier.map((c) => ({ ...c }));
  for (const c of now) {
    const at = out.findIndex((e) => e.assumption === c.assumption);
    if (at >= 0) out[at] = { assumption: c.assumption, correction: c.correction };
    else out.push({ assumption: c.assumption, correction: c.correction });
  }
  return out;
}

/** The `roles` table from a `seats_resolved` event, or null when absent or malformed. */
function rolesFrom(v: unknown): Record<string, string | null> | null {
  const r = z.record(z.string(), z.string().nullable()).safeParse(v);
  return r.success ? r.data : null;
}

/** The seats the run last resolved, from its own events; null when it has not resolved any (or the file is unreadable). */
export async function readResolvedSeats(repoDir: string, runId: string): Promise<ResolvedSeats | null> {
  let lines: string[];
  try {
    lines = (await readFile(`${runDir(repoDir, runId)}/events.jsonl`, "utf8")).split("\n").filter((l) => l !== "");
  } catch {
    return null;
  }
  let resolved: Record<string, unknown> | null = null;
  let independence: Record<string, unknown> | null = null;
  let source: string | null = null;
  for (const l of lines) {
    try {
      const e = JSON.parse(l) as { event?: unknown; data?: Record<string, unknown> };
      if (e.data === undefined) continue;
      if (e.event === "seats_resolved") resolved = e.data;
      else if (e.event === "review_independence" && e.data["role"] === "build") independence = e.data;
      else if (e.event === "config_loaded") source = typeof e.data["source"] === "string" ? e.data["source"] : null;
    } catch {
      // skip a damaged line
    }
  }
  if (resolved === null) return null;
  const pair = z.tuple([z.string(), z.string()]).safeParse(resolved["pair"]);
  const models = z.tuple([z.string().nullable(), z.string().nullable()]).safeParse(resolved["seatModels"]);
  if (!pair.success || !models.success) return null;
  const seats: [z.infer<typeof SeatShape>, z.infer<typeof SeatShape>] = [
    { provider: pair.data[0], model: models.data[0] },
    { provider: pair.data[1], model: models.data[1] },
  ];
  const seat = (v: unknown): z.infer<typeof SeatShape> | null => {
    const r = SeatShape.safeParse(v);
    return r.success ? r.data : null;
  };
  return seatsView({
    seats,
    buildAuthor: seat(independence?.["author"]),
    buildReviewer: seat(independence?.["reviewer"]),
    reviewIndependence: typeof independence?.["level"] === "string" ? independence["level"] : null,
    chosenAutomatically: resolved["auto"] === true,
    configSource: source,
    roles: rolesFrom(resolved["roles"]),
    notes: Array.isArray(resolved["notes"]) ? resolved["notes"].filter((n): n is string => typeof n === "string") : [],
  });
}

/** The seats as osa_status and osa_build show them. Pure. */
function seatsView(v: {
  readonly seats: [z.infer<typeof SeatShape>, z.infer<typeof SeatShape>];
  readonly buildAuthor: z.infer<typeof SeatShape> | null;
  readonly buildReviewer: z.infer<typeof SeatShape> | null;
  readonly reviewIndependence: string | null;
  readonly chosenAutomatically: boolean;
  readonly configSource: string | null;
  readonly roles: Record<string, string | null> | null;
  readonly notes: readonly string[];
}): ResolvedSeats {
  const unnamed = v.seats.flatMap((s, i) => (s.model === null ? [`seat ${String(i)} (${s.provider})`] : []));
  return {
    seats: v.seats,
    build_author: v.buildAuthor,
    build_reviewer: v.buildReviewer,
    review_independence: v.reviewIndependence,
    chosen_automatically: v.chosenAutomatically,
    config_source: v.configSource,
    roles: v.roles,
    model_note: unnamed.length === 0 ? null : `No model is named for ${unnamed.join(" and ")}, so it runs on that provider's own default model. To pin one, set providers.seatModels in osa.config.json.`,
    notes: [...v.notes],
  };
}

type NowSeats =
  | { readonly kind: "exact"; readonly seats: ResolvedSeats; readonly build: BuildSeats }
  | { readonly kind: "pending"; readonly seats: ResolvedSeats; readonly build: BuildSeats; readonly providers: readonly string[] }
  | { readonly kind: "auto" }
  | { readonly kind: "invalid"; readonly reason: string };

/** The seats and roles of a saved view, as the comparison reads them. */
const buildOf = (v: ResolvedSeats): BuildSeats => ({ seats: v.seats, author: v.build_author, reviewer: v.build_reviewer });

/**
 * The seats a build would use NOW: osa.config.json as a build reads it, planned the way a run plans them, but WITHOUT asking any provider or reading
 * Kiro's listing (this is a preview). When the config names no pair OSA chooses the providers when the build starts ("auto"). A Kiro seat whose model the
 * config does not name gets its model from Kiro's listing when the build starts ("pending"): the preview shows the config's explicit seats, and the
 * comparison treats those models as unknown. A config that cannot be read or planned is "invalid". Never throws.
 */
async function nowSeats(repoDir: string, runId: string, deps: OsaToolDeps): Promise<NowSeats> {
  try {
    const pipeline: Partial<OsaDeps> = deps.pipeline ?? {};
    let config: OsaConfig;
    let source: string | null = null;
    if (pipeline.config !== undefined) {
      config = pipeline.config;
    } else {
      const loaded = await loadOsaConfig(repoDir);
      if (!loaded.pairSet) return { kind: "auto" };
      config = loaded.config;
      source = loaded.source;
    }
    const choice = await planChosenSeats(repoDir, config, true, pipeline, await readChosenRoles(repoDir, runId), { discover: false });
    const plan = choice.seatPlan;
    const review = choice.resolvedRoles?.review ?? plan.review;
    const named = new Set<string>([...config.providers.seatModels, config.providers.builderModel, config.providers.reviewerModel, ...Object.values(config.providers.modelOverrides ?? {})].filter((m): m is string => typeof m === "string"));
    const listed = config.providers.models?.["kiro-cli"] === undefined;
    const fromListing = (s: Seat): boolean => listed && s.provider === "kiro-cli" && !(s.model !== null && named.has(s.model));
    const cmp = (s: Seat): { provider: string; model: string | null; fromDiscovery: boolean } => ({ provider: s.provider, model: s.model, fromDiscovery: fromListing(s) });
    const planned = plan.pair.map((provider, i): Seat => ({ provider, model: plan.seatModels[i] ?? null }));
    const build: BuildSeats = { seats: planned.map(cmp), author: cmp(review.author), reviewer: cmp(review.reviewer) };
    const pending = listed && config.providers.pair.some((p, i) => p === "kiro-cli" && config.providers.seatModels[i] === null) ? ["kiro-cli"] : [];
    if (pending.length > 0) {
      const explicit = seatsView({
        seats: [
          { provider: config.providers.pair[0], model: config.providers.seatModels[0] },
          { provider: config.providers.pair[1], model: config.providers.seatModels[1] },
        ],
        buildAuthor: null,
        buildReviewer: null,
        reviewIndependence: null,
        chosenAutomatically: false,
        configSource: source,
        roles: null,
        notes: [],
      });
      return { kind: "pending", seats: { ...explicit, model_note: null }, build, providers: pending };
    }
    return {
      kind: "exact",
      seats: seatsView({
        seats: [
          { provider: plan.pair[0], model: plan.seatModels[0] },
          { provider: plan.pair[1], model: plan.seatModels[1] },
        ],
        buildAuthor: { provider: review.author.provider, model: review.author.model },
        buildReviewer: { provider: review.reviewer.provider, model: review.reviewer.model },
        reviewIndependence: review.level,
        chosenAutomatically: plan.auto,
        configSource: source,
        roles: choice.resolvedRoles === null ? null : describeRoleSeats(choice.resolvedRoles, pipeline.firstBuilderInRoles),
        notes: plan.notes,
      }),
      build,
    };
  } catch (err) {
    return { kind: "invalid", reason: err instanceof Error ? err.message : String(err) };
  }
}

/** The seat a role named in a chat runs as, written as the run records its roles: a tool named without a model uses the config's model for it, if it gives one. */
const chosenKey = (c: { readonly provider: Seat["provider"]; readonly model: string | null }, config: OsaConfig | null): string => seatKey({ provider: c.provider, model: c.model ?? config?.providers.modelOverrides?.[c.provider] ?? null });

/** Who does the jobs that have not been done yet, and the two seats of the build's review. */
export interface RolesAhead {
  readonly roles: Readonly<Record<string, string | null>>;
  readonly review: { readonly author: Seat; readonly reviewer: Seat } | null;
}

const asSeat = (s: { readonly provider: string; readonly model: string | null }): Seat => ({ provider: s.provider as Seat["provider"], model: s.model });

/**
 * Who does what from here on, made from what a job started now would use: the config, planned as a build plans it, with the roles named in the chat. Where
 * that cannot be worked out without asking the AI tools (they are picked automatically), it is what the run recorded, with the named roles put in, which is
 * how a job applies them. Null when neither gives it. Never throws.
 */
export async function rolesAhead(repoDir: string, runId: string, deps: OsaToolDeps): Promise<RolesAhead | null> {
  try {
    const now = await nowSeats(repoDir, runId, deps);
    if (now.kind === "exact" && now.seats.roles !== null) {
      const { build_author: author, build_reviewer: reviewer } = now.seats;
      return { roles: now.seats.roles, review: author === null || reviewer === null ? null : { author: asSeat(author), reviewer: asSeat(reviewer) } };
    }
    const recorded = await readResolvedSeats(repoDir, runId);
    if (recorded?.roles == null) return null;
    const chosen = await readChosenRoles(repoDir, runId);
    const config = deps.pipeline?.config ?? (await loadOsaConfig(repoDir).then((l) => l.config, () => null));
    const roles = { ...recorded.roles };
    for (const [role, c] of Object.entries(chosen)) if (c !== undefined) roles[role] = chosenKey(c, config);
    // With any role named, the builder writes every builder turn (src/osa/chosen-roles.ts).
    if (hasChoice(chosen)) delete roles["firstBuilder"];
    const seat = (named: (typeof chosen)["builder"], saved: { readonly provider: string; readonly model: string | null } | null): Seat | null =>
      named !== undefined ? { provider: named.provider, model: named.model ?? config?.providers.modelOverrides?.[named.provider] ?? null } : saved === null ? null : asSeat(saved);
    const [author, reviewer] = [seat(chosen.builder, recorded.build_author), seat(chosen.reviewer, recorded.build_reviewer)];
    return { roles, review: author === null || reviewer === null ? null : { author, reviewer } };
  } catch {
    return null;
  }
}

/** The roles named in a chat that the run's last job was made with, as it recorded them; none when it recorded none. */
async function chosenWhenMade(repoDir: string, runId: string): Promise<ChosenRoles> {
  let made: ChosenRoles = {};
  for (const l of (await readFile(`${runDir(repoDir, runId)}/events.jsonl`, "utf8").catch(() => "")).split("\n")) {
    try {
      const e = JSON.parse(l) as { event?: unknown; data?: { chosen?: unknown } };
      if (e.event !== "seats_resolved") continue;
      const read = ChosenRoles.safeParse(e.data?.chosen ?? {});
      made = read.success ? read.data : {};
    } catch {
      // a damaged or empty line is skipped
    }
  }
  return made;
}

/**
 * Whether a role named in the chat, for a job the build still has to do, is one the run waiting at the gate was not made with. The seats it shows do not
 * tell: a builder named there also writes the first builder turn, and a tool named only to review writes none, although both may equal what was shown.
 */
async function namedRoleNotHeld(repoDir: string, runId: string, deps: OsaToolDeps): Promise<boolean> {
  const chosen = await readChosenRoles(repoDir, runId);
  const made = await chosenWhenMade(repoDir, runId);
  const config = deps.pipeline?.config ?? (await loadOsaConfig(repoDir).then((l) => l.config, () => null));
  return (["planner", "builder", "reviewer"] as const).some((role) => {
    const [now, then] = [chosen[role], made[role]];
    return now !== undefined && (then === undefined || chosenKey(then, config) !== chosenKey(now, config));
  });
}

const seatLabel = (s: { readonly provider: string; readonly model: string | null }): string => (s.model === null ? s.provider : `${s.provider} (${s.model})`);
const seatPhrase = (s: ResolvedSeats): string => `${seatLabel(s.build_author ?? s.seats[1])} builds, ${seatLabel(s.build_reviewer ?? s.seats[0])} reviews`;
const pendingSeatsLine = (providers: readonly string[]): string => `${providers.join(" and ")} models are chosen when the build starts (from Kiro's own listing), so the seats shown are the ones named in osa.config.json.`;
const autoSeatsLine = (saved: ResolvedSeats | null): string =>
  `Seats are chosen automatically when the build starts (no providers.pair in osa.config.json); the spec was written with: ${saved === null ? "seats that were not recorded" : seatPhrase(saved)}.`;

/** Refusal of osa_build "lock" for a spec still waiting in this process whose seats the config no longer matches. */
const SEATS_CHANGED_AT_GATE = 'The seats changed after this spec was written. Call osa_build with decision "cancel" first (the spec is kept), then osa_build with decision "lock" again; the build then uses the seats in osa.config.json.';

// ---- background jobs of THIS server process -------------------------------------------------------------------------------------

interface Job {
  readonly runId: string;
  readonly repoDir: string;
  readonly startedAt: string;
  readonly promise: Promise<void>;
  /** Aborting it stops the run's child processes (see runCancelScope in util/exec.ts). */
  readonly abort: AbortController;
  /** Keeps other processes from working on the run (see osa/run-owner.ts). */
  readonly owner: RunOwner;
}
const jobs = new Map<string, Job>();
const normRepo = (d: string): string => d.split(String.fromCharCode(92)).join("/").replace(/\/+$/, "").toLowerCase();

// Waiting gates for osa_spec: map of runId to resolve function that settles when osa_build decides.
const pendingGates = new Map<string, { resolve(approved: boolean): void; late: LateBuildOptions }>();

/**
 * What osa_build decides AFTER osa_spec has already launched the waiting pipeline: the pipeline reads these through getters when it passes the gate,
 * so the accepted assumptions, corrections and stop_after_phase reach a build on the normal plan -> spec -> build path too.
 */
interface LateBuildOptions {
  acceptedAssumptions?: readonly string[];
  assumptionCorrections?: readonly { readonly assumption: string; readonly correction: string }[];
  stopAfterPhase?: number;
  gateLevel?: { readonly level: ProcessLevel; readonly acceptLightRisk: boolean };
  gateTokenCap?: { readonly cap: number | null };
}

/** The run ids this process is currently building. */
export function runningJobs(): string[] {
  return [...jobs.values()].map((j) => j.runId);
}

/** Jobs osa_cancel gave up on (see abandonJob) that have not settled yet: while one is alive it may still write into its run. */
const abandonedJobs = new Set<Promise<void>>();

/** True while the run is parked at the post-spec gate of this process, waiting for the person's decision. */
export function isWaitingAtGate(runId: string): boolean {
  return pendingGates.has(runId);
}

/**
 * Stops the child processes of a run WITHOUT recording a cancel, for the ACP server: its client is gone, or a build was stopped by a cancel, which there
 * may only mean that a message was typed. Nobody decided to end the run, so no result is written: its files read "interrupted", exactly as after a crash, and
 * it can be carried on. A run parked at the gate has no child process and its state is already on disk, so it is left alone. Waits up to `waitMs` for the job to unwind; false when there is no such job.
 */
export async function interruptOsaRun(runId: string, waitMs: number): Promise<boolean> {
  const job = jobs.get(runId);
  if (job === undefined) return false;
  if (pendingGates.has(runId)) return true;
  // Off the table first: launchRunJob ignores the late finish of a job that is no longer the live one, so no cancelled result is written.
  jobs.delete(runId);
  abandonedJobs.add(job.promise);
  const settled = (): void => {
    abandonedJobs.delete(job.promise);
    interruptedJobs.delete(job.promise);
  };
  void job.promise.then(settled, settled);
  interruptedJobs.set(job.promise, normRepo(job.repoDir));
  job.abort.abort();
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([job.promise.catch(() => undefined), new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs); })]);
  clearTimeout(timer);
  return true;
}

/** The jobs interruptOsaRun stopped that have not ended yet, with their folder. */
const interruptedJobs = new Map<Promise<void>, string>();

/** True while a run interrupted in this folder is still ending. Nothing may be started there until then: it could still write. (Used by the ACP agent.) */
export function isInterruptedRunEnding(repoDir: string): boolean {
  return [...interruptedJobs.values()].includes(normRepo(repoDir));
}

/** Forgets every job and pending gate of this process, as if the server had been restarted (tests). The run's files on disk are untouched. */
export function forgetJobsAsIfRestarted(): void {
  forgetOwnedRuns();
  jobs.clear();
  pendingGates.clear();
  abandonedJobs.clear();
  interruptedJobs.clear();
}

/** Resolves when every job osa_cancel abandoned has settled (tests). */
export async function waitForAbandonedJobs(): Promise<void> {
  await Promise.allSettled([...abandonedJobs]);
}

/** Resolves when every background job of this process has ended (tests; also lets a clean shutdown wait). */
export async function waitForJobs(): Promise<void> {
  await Promise.all([...jobs.values()].map((j) => j.promise));
}

// ---- dependencies ----------------------------------------------------------------------------------------------------------------

export interface OsaToolDeps {
  /** Replaces the pipeline (tests). */
  readonly run?: typeof runOsaCommand;
  /** Extra pipeline collaborators (tests: fake model, fake research HTTP, fake preflight ...). */
  readonly pipeline?: Partial<OsaDeps>;
  /** Replaces the check that this server's compiled code is not behind the source (tests). */
  readonly buildWarning?: () => string | null;
  /** Called once when it takes long to find out whether another process still works on a run (up to half a minute, see osa/run-owner.ts). */
  readonly onSlowLook?: () => void;
}

const NO_TERMINAL = { show: (): void => undefined, edit: (): Promise<void> => Promise.resolve() };

interface GateFile {
  readonly tldr?: string[];
  /** Whether something that can matter was taken out of the summary (src/util/hidden-meaning.ts). For the ACP agent, which shows no approval code then. */
  readonly hides_meaning?: boolean;
}

/** The summary a run waits with, or null when there is none that can be read. */
export function readGateFile(path: string): GateFile | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as GateFile;
  } catch {
    return null;
  }
}

/** Creates a GateIO that writes the first show() call's text as TL;DR to mcp-gate.json and returns a promise for confirm(). */
function makeWaitingGate(repoDir: string, runId: string, late: LateBuildOptions): GateIO {
  let tldrWritten = false;
  return {
    show(text: string): void {
      // Only the FIRST call is the TL;DR (the pipeline's gate shows the PRD again afterwards). Written synchronously, so by the time confirm() makes the
      // run visible as "waiting", the file osa_status reads already exists.
      if (tldrWritten) return;
      tldrWritten = true;
      const gateFile = `${osaDir(repoDir)}/runs/${runId}/mcp-gate.json`;
      mkdirSync(dirname(gateFile), { recursive: true });
      const tldr = redactText(text).split("\n");
      // A summary shown again comes from the run's saved state, partly without what was taken out of it: the first answer still holds for the marks in it. What
      // is taken out only now is judged by itself: a new spec can hide something else at the same place, and look the same.
      const before = readGateFile(gateFile);
      const hides = before?.hides_meaning === false && before.tldr?.join("\n") === tldr.join("\n") ? hidesMeaning(withoutMarks(text)) : hidesMeaning(text);
      writeFileSync(gateFile, JSON.stringify({ tldr, hides_meaning: hides, created_at: new Date().toISOString() }, null, 2) + "\n", "utf8");
    },
    confirm(): Promise<boolean> {
      return new Promise((resolve) => {
        // A decision removes the gate: a decided run is no longer "awaiting" anything.
        pendingGates.set(runId, {
          late,
          resolve: (approved) => {
            pendingGates.delete(runId);
            resolve(approved);
          },
        });
      });
    },
  };
}

function errorResult(err: unknown): CallToolResult {
  const text = err instanceof OsaError ? err.message : err instanceof Error ? (err.stack ?? err.message) : String(err);
  return { content: [{ type: "text", text }], isError: true };
}
function refuse(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}
function ok<T extends object>(value: T): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], structuredContent: value as Record<string, unknown> };
}

// ---- osa_plan --------------------------------------------------------------------------------------------------------------------

/** Runs intake and returns the plan. Pure of MCP types so a test can call it directly. */
export async function planOsaRun(input: PlanInput, deps: OsaToolDeps = {}): Promise<PlanOutput> {
  const run = deps.run ?? runOsaCommand;
  if (input.accept_light_risk === true && input.level !== "light") throw new UsageError("accept_light_risk is only valid with level \"light\".");
  const baseOpts: OsaCommandOptions = {
    prompt: input.prompt,
    files: input.files,
    repoDir: input.repo_dir,
    yes: false,
    json: true,
    build: false,
    stopAfterPlan: true,
    ...(input.level !== undefined ? { level: input.level } : {}),
    ...(input.accept_light_risk === true ? { acceptLightRisk: true, acceptLightRiskBy: "mcp" as const } : {}),
    ...(input.discussion !== undefined ? { discussion: input.discussion } : {}),
  };
  const opts = Object.keys(input.answers).length > 0 ? { ...baseOpts, answers: input.answers } : baseOpts;
  const report = await run(
    opts,
    { interactive: true, io: { ...NO_TERMINAL, choose: () => Promise.resolve("cancel" as const) }, ...(deps.pipeline ?? {}) },
  );
  if (!report.ok) throw new UsageError(report.problems.join(" ") || "KStack could not make a plan.");
  const lightRead = await readProcessLevel(input.repo_dir, report.run_id);
  const lightRisk = report.light_risk !== undefined
    ? { refused: true, hard: report.light_risk.hard, message: report.light_risk.message, reasons: [...report.light_risk.reasons] }
    : lightRead.kind === "ok" && lightRead.record.level === "light" && (lightRead.record.risk_notes ?? []).length > 0
      ? { refused: false, hard: false, message: "Light run kept. Approving this plan accepts the risk shown.", reasons: [...(lightRead.record.risk_notes ?? [])] }
      : undefined;
  const markdown = await readFile(draftPath(input.repo_dir, report.run_id), "utf8");
  const prd = parseBabyPrd(markdown);
  const sha = sha256String(markdown);
  await mkdir(runDir(input.repo_dir, report.run_id), { recursive: true });
  await writeFile(
    `${runDir(input.repo_dir, report.run_id)}/plan-request.json`,
    JSON.stringify({ prompt: input.prompt, files: input.files, answers: input.answers ?? {}, plan_sha256: sha, created_at: new Date().toISOString() }, null, 2) + "\n",
    "utf8",
  );
  const risky = prd.assumptions.filter((a) => a.risk === "risky").map((a) => a.text);
  const defaulted = prd.assumptions.filter((a) => a.risk === "defaulted").map((a) => a.text);
  const safe = prd.assumptions.filter((a) => a.risk === "safe").map((a) => a.text);
  const staleBuild = (deps.buildWarning ?? buildFreshnessWarning)();
  const nextStepMain = "Show the person this plan (risky assumptions first) and what its research reads and skips, then after their explicit yes, call osa_spec (or call osa_plan again to refine it).";
  const nextStep = prd.recommendedQuestions.length > 0
    ? `Highly recommended: answer these questions (saves redoing a ~20 minute research and spec run): ${prd.recommendedQuestions.map(q => q.question).join("; ")}. ` +
      `Answering means calling osa_plan again with answers. ${nextStepMain}`
    : nextStepMain;
  const size = report.task_size;
  const sizeStep = size === undefined ? "" : ` Show the person task_size.line as well${size.change === null ? "" : `, and that they can ${size.change === "off" ? "say no to the debate" : "ask for a debate"}; if they do, call osa_spec with discussion "${size.change}"`}.`;
  return {
    run_id: report.run_id,
    plan_sha256: sha,
    tldr: prd.tldr.join("\n"),
    plan_markdown: markdown,
    scope: prd.scope,
    recommended_questions: prd.recommendedQuestions,
    risky_assumptions: risky,
    defaulted_assumptions: defaulted,
    safe_assumptions: safe,
    // First, so it is seen: every flow starts with osa_plan, and a stale build means the fixes in the source are not what is running.
    warnings: [...(staleBuild === null ? [] : [staleBuild]), ...report.warnings],
    research: await researchOfPlan(input.repo_dir, prd, lightRead.kind === "ok" && lightRead.record.level === "light", deps),
    next_step: lightRisk?.refused === true ? `${lightRisk.message} Show this to the person; one confirmation continues the same plan: osa_build with level "light" and accept_light_risk true, or osa_build as usual for the full process. ${nextStep}${sizeStep}` : `${nextStep}${sizeStep}`,
    ...(lightRisk !== undefined ? { light_risk: lightRisk } : {}),
    ...(size !== undefined ? { task_size: { grade: size.grade, discussion: size.discussion, line: size.line } } : {}),
    seats: await readResolvedSeats(input.repo_dir, report.run_id),
  };
}

/** What the research of a plan will read and skip, with the limits as they are now (src/research/limit.ts). */
async function researchOfPlan(repoDir: string, prd: BabyPrd, light: boolean, deps: OsaToolDeps): Promise<string[]> {
  const { research, process } = deps.pipeline?.config ?? (await loadOsaConfig(repoDir)).config;
  return researchToApprove(prd, { enabled: research.enabled, maxItems: research.maxItems, light: light ? process.light : null });
}

/**
 * Whether a planned run will hold the debate before its spec, with the seats its plan resolved. Null when its record or the config cannot be read. Asks no provider.
 */
export async function discussionOfRun(repoDir: string, runId: string, deps: OsaToolDeps): Promise<DiscussionPlan | null> {
  const read = await readProcessLevel(repoDir, runId);
  const loaded = deps.pipeline?.config !== undefined ? { config: deps.pipeline.config, pairSet: true } : await loadOsaConfig(repoDir).catch(() => null);
  if (read.kind !== "ok" || loaded === null) return null;
  const { config } = loaded;
  return planDiscussion(await seatedConfig(repoDir, runId, config, loaded.pairSet, deps), read.record, await finishedDebateCalls(repoDir, runId));
}

/**
 * The config with the seats and MODELS the spec will be written with, so that the debaters named to the person are the ones that debate: planned as a run plans
 * them where the config names the providers, else as the plan recorded them; and with the roles named in the chat since. Asks no provider.
 */
async function seatedConfig(repoDir: string, runId: string, config: OsaConfig, pairSet: boolean, deps: OsaToolDeps): Promise<OsaConfig> {
  const recorded = (await readResolvedSeats(repoDir, runId))?.seats;
  const [first, second] = (recorded ?? []).map((s) => ProviderIdSchema.safeParse(s.provider).data);
  const { providers } = config;
  // Kiro's models come from its own listing, which is not read here.
  const listed = providers.models?.["kiro-cli"] === undefined && providers.pair.some((p, i) => p === "kiro-cli" && providers.seatModels[i] === null);
  const asRecorded: OsaConfig =
    recorded === undefined || first === undefined || second === undefined ? config : { ...config, providers: { ...providers, pair: [first, second], seatModels: [recorded[0].model, recorded[1].model] } };
  const base = pairSet && !listed ? config : asRecorded;
  try {
    return (await planChosenSeats(repoDir, base, true, deps.pipeline ?? {}, await readChosenRoles(repoDir, runId), { discover: false })).config;
  } catch {
    return asRecorded;
  }
}

/** Keeps the person's word on the debate with a planned run and returns what holds now, or null when the run has no readable record to keep it in. */
export async function chooseDiscussion(repoDir: string, runId: string, choice: DiscussionChoice, deps: OsaToolDeps): Promise<DiscussionPlan | null> {
  return (await writeDiscussionChoice(repoDir, runId, choice)) ? discussionOfRun(repoDir, runId, deps) : null;
}

type PlanRequest = z.infer<typeof PlanRequestFile>;

/**
 * Events that prove build work happened (a turn ran or a phase finished), with what each one says. `build_started` is not among them: it is written
 * the instant a build is approved, before any work.
 */
const BUILD_WORK_EVENTS: Readonly<Record<string, string>> = {
  step14_done: "step 14 had finished for a phase",
  application_check: "an application check had run",
  build_paused: "the build had paused after a finished phase",
  build_turn_resumed: "a build turn had been resumed",
  build_turn_commits_accepted: "commits of a cut-off build turn had been accepted",
  build_resume_refused: "an earlier attempt to carry a started build on had been refused",
};

/** The event names a run has recorded, oldest first; empty when there is no log. */
async function readEventNames(repoDir: string, runId: string): Promise<string[]> {
  try {
    return (await readFile(`${runDir(repoDir, runId)}/events.jsonl`, "utf8"))
      .split("\n")
      .filter((l) => l !== "")
      .flatMap((l) => {
        try {
          const e = JSON.parse(l) as { event?: unknown };
          return typeof e.event === "string" ? [e.event] : [];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

/**
 * True when the run's spec was declined at the post-spec gate (osa_build or osa_spec with decision "cancel" while the run was waiting there). The
 * pipeline then ends with a report, not a cancel (`result.cancelled` stays false), and records `prd_lock_cancelled`.
 */
function declinedAtGate(result: z.infer<typeof ResultFile>, eventNames: readonly string[]): boolean {
  return !result.cancelled && eventNames.includes("prd_lock_cancelled");
}

/**
 * Why a run's build is known to have done work, or null when nothing shows any: a phase event (BUILD_WORK_EVENTS), or a build-turn ledger that holds a
 * turn. A ledger entry is written before a turn is dispatched, so an absent or empty ledger proves no agent ever touched the repository for this run.
 * Fails closed: a ledger that cannot be read or parsed counts as work.
 */
async function buildWorkEvidence(repoDir: string, runId: string, eventNames: readonly string[]): Promise<string | null> {
  for (const [event, why] of Object.entries(BUILD_WORK_EVENTS)) if (eventNames.includes(event)) return why;
  try {
    const ledger = await readTurnLedger(repoDir, runId);
    if (ledger === null) return null;
    if (ledger.osa_run_id !== runId) return `its turn ledger belongs to another run (${ledger.osa_run_id}), so it cannot be shown that no build turn was started`;
    if (ledger.entries.length === 0) return null;
    return `a build turn had been started (its turn ledger holds ${String(ledger.entries.length)} ${ledger.entries.length === 1 ? "entry" : "entries"})`;
  } catch (err) {
    return `its turn ledger could not be read (${err instanceof Error ? err.message : String(err)}), so it cannot be shown that no build turn was started`;
  }
}

type StoppedRun = { readonly beforeBuild: true } | { readonly beforeBuild: false; readonly finalBecause: string | null; readonly settling?: true };

const STILL_SHUTTING_DOWN = "the cancelled job is still shutting down; try again in a moment";

/**
 * Whether a run was stopped after it had started work (its plan was locked) and before any build work, either with osa_cancel or by declining its spec
 * at the gate. Such a run is not final: osa_spec on the same run carries it on (keeping the research that finished, and reusing a spec that was already
 * written), and osa_build builds it straight from its saved spec. A discarded plan (never locked) is final. So is a run with build work (see
 * buildWorkEvidence), and the reason is returned. A run whose build was approved (`build_started`) and then stopped with osa_cancel before any work is
 * not final; a run that was not stopped with osa_cancel and has `build_started` keeps it. `finalBecause` is null when the run is not a stopped one at all.
 * A cancel that abandoned its job (osa_cancel timed out, see abandonJob) after the build was approved is final while that job is still alive in this
 * process, because it may still be about to start build work: `settling` is set, and once the job has settled the evidence rule above applies. An
 * abandoned cancel before the build was approved keeps being carried on at once (the old job's late finish is ignored, see launchRunJob).
 */
async function stoppedRun(repoDir: string, runId: string, result: z.infer<typeof ResultFile> | null, eventNames: readonly string[]): Promise<StoppedRun> {
  // A job that stopped because the run's AI tools were gone, or its planner could not be reached, began no build work, so the run can be carried on.
  const toolsGone = result?.tools_gone === true;
  if (result === null || (!toolsGone && (!eventNames.includes("prd_locked") || !(result.cancelled || declinedAtGate(result, eventNames))))) return { beforeBuild: false, finalBecause: null };
  const work = await buildWorkEvidence(repoDir, runId, eventNames);
  if (work !== null) return { beforeBuild: false, finalBecause: work };
  if (result.abandoned && abandonedJobs.size > 0 && eventNames.includes("build_started")) return { beforeBuild: false, finalBecause: STILL_SHUTTING_DOWN, settling: true };
  if (!result.cancelled && !toolsGone && eventNames.includes("build_started")) return { beforeBuild: false, finalBecause: "its build had begun and the run did not stop with osa_cancel" };
  return { beforeBuild: true };
}

/**
 * Whether a run's recorded stop is the token cap's, after its plan was locked and before any build work: the one recorded stop that is not final, apart
 * from a cancel or a decline. A run that was cancelled, failed for another reason or had its build approved is not.
 */
export async function stoppedByCap(repoDir: string, runId: string): Promise<boolean> {
  const result = await readJson(`${runDir(repoDir, runId)}/mcp-result.json`, ResultFile);
  if (result === null || result.cancelled) return false;
  if (result.cap_stopped !== true && !stoppedByCapBeforeBuild(result.report as Partial<OsaRunReport> | null)) return false;
  const events = await readEventNames(repoDir, runId);
  return events.includes("prd_locked") && !events.includes("build_started") && (await buildWorkEvidence(repoDir, runId, events)) === null;
}

/** What to do next with a run that was stopped or declined before its build began; the exact arguments osa_spec needs. */
function carryOnAdvice(runId: string, request: PlanRequest, buildDirectly: boolean): string {
  const base = `It can be carried on instead of redone: with the person's go-ahead, call osa_spec again with run_id ${runId} and plan_sha256 ${request.plan_sha256}. Research items that already finished are not repeated; the rest of research and the spec are run again (a spec that was already written is reused).`;
  return buildDirectly
    ? `${base} If its spec was already shown, osa_build with decision "lock" and that spec_sha256 builds it directly. Or call osa_plan to start from scratch.`
    : `${base} The saved resume state is missing or unreadable, so osa_build cannot carry it on from its saved spec. Or call osa_plan to start from scratch.`;
}

const NO_RESUME_STATE = "the saved resume state is missing or unreadable, so this run cannot be carried on; start again with osa_plan";

/**
 * What can be done with a run that was stopped (osa_cancel) or declined at the gate, decided once for osa_status, osa_build and osa_cancel. `spec_only`:
 * stopped before build work and its spec was never gated, so only osa_spec carries it on. `no_resume_state`: its spec was gated but the saved resume state
 * is missing or unreadable, so osa_build cannot build it. `buildable`: osa_build builds it from its saved spec.
 */
type CarryOn =
  | { readonly kind: "none" }
  | { readonly kind: "final"; readonly because: string; readonly settling: boolean }
  | { readonly kind: "spec_only" }
  | { readonly kind: "no_resume_state" }
  | { readonly kind: "buildable"; readonly state: ResumeState; readonly specSha256: string };

async function carryOnVerdict(repoDir: string, runId: string, result: z.infer<typeof ResultFile> | null, eventNames: readonly string[]): Promise<CarryOn> {
  const stopped = await stoppedRun(repoDir, runId, result, eventNames);
  if (!stopped.beforeBuild) return stopped.finalBecause === null ? { kind: "none" } : { kind: "final", because: stopped.finalBecause, settling: stopped.settling === true };
  const record = await readJson(specGateRecordPath(repoDir, runId), SpecGateRecord);
  if (record === null) return { kind: "spec_only" };
  const state = await readResumeState(repoDir, runId);
  return state === null ? { kind: "no_resume_state" } : { kind: "buildable", state, specSha256: record.spec_gate_sha256 };
}

/** carryOnVerdict for a run that is not alive in this process, reading its result and events from disk. */
async function cancelledCarryOn(repoDir: string, runId: string): Promise<CarryOn> {
  if (pendingGates.has(runId) || jobs.has(runId)) return { kind: "none" };
  const result = await readJson(`${runDir(repoDir, runId)}/mcp-result.json`, ResultFile);
  return carryOnVerdict(repoDir, runId, result, await readEventNames(repoDir, runId));
}

/** Calls that are carrying a run on right now in this process, so a second call for the same run is refused instead of racing the first. */
const carryingOnNow = new Set<string>();
const ANOTHER_CALL_CARRYING_ON = "Nothing was changed by this call: another call is already carrying this run on. Use osa_status to follow it.";
/** Whether the run waits for the yes to its spec: the spec is ready and its build has not begun. */
const waitsForApproval = async (repoDir: string, runId: string): Promise<boolean> => (await savedRunState(repoDir, runId, false)) !== null;

/**
 * What the person is told about a run that another process has: where it is open and what to do there. It names no call, because every call that would carry
 * the run on is refused until the run is answered or closed there.
 */
export function openElsewhere(runId: string, look: RunLook, waits: boolean): string {
  const there = waits
    ? "It waits there for your answer: may this spec be built? Give the answer there."
    : "It is being worked on there, or asks you something there. Look there, and let it finish.";
  if (look.silent !== undefined) return silentElsewhere(runId, look.openIn ?? SOMEWHERE, look.silent);
  return `Run ${runId} is open in ${look.openIn ?? SOMEWHERE}. ${there} Nothing here can carry it on while it is open there. To go on from here instead, close that window or program completely first. (It is already being carried on by ${look.heldBy ?? "another process"}.)`;
}

/** The same for a process that exists but gives no sign of life: Ctrl+Z pauses one, and on Windows text marked in its console. */
function silentElsewhere(runId: string, openIn: string, { pid, file }: NonNullable<RunLook["silent"]>): string {
  const win = process.platform === "win32";
  const wake = openIn.startsWith("a terminal") ? (win ? "Go back to that window and press Esc: text that is marked there pauses the program." : "Go back to that window and type `fg`.") : "Go back to it, so that it can go on.";
  const end = file === undefined
    ? `If you cannot find it, end process ${String(pid)} by its number: \`${win ? `taskkill /PID ${String(pid)} /T /F` : `kill -9 ${String(pid)}`}\`.`
    : `If it is closed already, another program may have its number ${String(pid)} now, and this computer does not tell. Then delete the file ${file} and try again.`;
  return `Run ${runId} is open in ${openIn}, but its process ${String(pid)} has given no sign of life for half a minute. It may be paused. ${wake} Then the run goes on, and nothing is lost. To go on from here instead, close that window or program completely first. ${end}`;
}

/** Refusal of a call for a run that another process, or a job of this one that is still ending, has. */
export async function ownedElsewhere(repoDir: string, runId: string, look: RunLook): Promise<string> {
  if (look.openIn === undefined) return `Run ${runId} is already being carried on by this process, or is still being stopped here. Nothing was changed. Try again in a moment.`;
  return `${openElsewhere(runId, look, await waitsForApproval(repoDir, runId))} Nothing was changed.`;
}

/** The report of a run that a terminal finished (it writes cli-result.json, not mcp-result.json), or null. */
async function finishedInTerminal(repoDir: string, runId: string): Promise<Partial<OsaRunReport> | null> {
  const dir = runDir(repoDir, runId);
  const [last, mcp] = [await readFinalState(dir), await readJson(`${dir}/mcp-result.json`, ResultFile)];
  const report = last?.["report"] as Partial<OsaRunReport> | null | undefined;
  return report?.ok === true && report.stage === "done" && last?.["finished_at"] !== mcp?.finished_at ? report : null;
}
const alreadyFinished = (runId: string): string => `Run ${runId} is finished. Nothing was started. Use osa_status to see its result, or osa_plan for a new plan.`;

/**
 * Moves the result of a stopped run aside as `mcp-result.<kind>.json` (`.<n>.json` from the second on, so an earlier record is never replaced) because
 * the run is live again. The new path of the record, or null when the result is already gone: another call took it.
 */
export async function archiveResult(repoDir: string, runId: string, kind: "cancelled" | "errored" | "paused" | "capped"): Promise<string | null> {
  const dir = runDir(repoDir, runId);
  const claimed = `${dir}/mcp-result.claim-${randomUUID()}.json`;
  try {
    await rename(`${dir}/mcp-result.json`, claimed);
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return null;
    throw err;
  }
  for (let n = 1; ; n++) {
    const target = `${dir}/mcp-result.${kind}${n === 1 ? "" : `.${String(n)}`}.json`;
    try {
      await stat(target);
    } catch (err) {
      if ((err as { code?: unknown }).code !== "ENOENT") throw err;
      await rename(claimed, target);
      return target;
    }
  }
}

/** Takes the run for this process and moves the result of its stop aside (`kind` null = there is none). Null, with nothing changed, when another call was first. */
async function takeAndArchive(repoDir: string, runId: string, look: RunLook, kind: Parameters<typeof archiveResult>[2] | null): Promise<RunOwner | null> {
  const owner = await takeRun(runDir(repoDir, runId), look);
  if (owner === null || kind === null) return owner;
  const archived = await archiveResult(repoDir, runId, kind).catch(async (err: unknown) => {
    await owner.release();
    throw err;
  });
  if (archived !== null) return owner;
  await owner.release();
  return null;
}

/**
 * Starts the pipeline for a run as a background job of this process and records its result when it ends. With `resume`, the pipeline skips intake,
 * research and spec and carries on from the post-spec gate using the state saved there (see osa/resume-state.ts).
 */
function launchRunJob(a: { readonly repoDir: string; readonly runId: string; readonly request: PlanRequest; readonly resume: boolean; readonly resumeBuild?: boolean; readonly acceptedAssumptions?: readonly string[]; readonly assumptionCorrections?: readonly { readonly assumption: string; readonly correction: string }[]; readonly stopAfterPhase?: number; readonly resumeSessionId?: string; readonly resumeAcceptHead?: string; readonly approvedSpecSha256?: string; readonly level?: "full"; readonly acceptLightRisk?: boolean; readonly late?: LateBuildOptions; readonly gateIo: GateIO; readonly deps: OsaToolDeps; readonly afterCapStop?: boolean; readonly owner: RunOwner }): void {
  const run = a.deps.run ?? runOsaCommand;
  const startedAt = new Date().toISOString();
  const resultPath = `${runDir(a.repoDir, a.runId)}/mcp-result.json`;
  const abort = new AbortController();
  let job: Job | undefined;
  // After a cancel the run's gate answers "declined" at once: a pipeline that reaches the gate late must not park there.
  const gateIo: GateIO = { show: (text) => a.gateIo.show(text), confirm: () => (abort.signal.aborted ? Promise.resolve(false) : a.gateIo.confirm()) };

  const promise = (async (): Promise<void> => {
    let report: OsaRunReport | null = null;
    let error: string | null = null;
    let thrown: unknown;
    const repliesBefore = a.afterCapStop === true ? await savedReplyTokens(a.repoDir, a.runId) : null;
    try {
      const baseOpts: OsaCommandOptions = {
        prompt: a.request.prompt,
        files: a.request.files,
        repoDir: a.repoDir,
        yes: false,
        json: true,
        build: true,
        fromDraft: true,
        ...(a.resume ? { fromSpec: true } : {}),
        ...(a.approvedSpecSha256 !== undefined ? { approvedSpecSha256: a.approvedSpecSha256 } : {}),
        ...(a.resumeBuild === true ? { resumeBuild: true } : {}),
        ...(a.resumeSessionId !== undefined ? { resumeSessionId: a.resumeSessionId } : {}),
        ...(a.resumeAcceptHead !== undefined ? { resumeAcceptHead: a.resumeAcceptHead } : {}),
        ...(a.acceptedAssumptions !== undefined ? { acceptedAssumptions: a.acceptedAssumptions } : {}),
        ...(a.assumptionCorrections !== undefined ? { assumptionCorrections: a.assumptionCorrections } : {}),
        ...(a.stopAfterPhase !== undefined ? { stopAfterPhase: a.stopAfterPhase } : {}),
        ...(a.level !== undefined ? { level: a.level } : {}),
        ...(a.acceptLightRisk === true ? { acceptLightRisk: true, acceptLightRiskBy: "mcp" as const } : {}),
      };
      const withAnswers = Object.keys(a.request.answers ?? {}).length > 0 ? { ...baseOpts, answers: a.request.answers } : baseOpts;
      // The build decision may arrive after this pipeline is already waiting at the gate (see LateBuildOptions): those three options are read live.
      const late = a.late;
      const opts: OsaCommandOptions = late === undefined ? withAnswers : Object.defineProperties({ ...withAnswers }, {
        acceptedAssumptions: { enumerable: true, get: () => late.acceptedAssumptions ?? withAnswers.acceptedAssumptions },
        assumptionCorrections: { enumerable: true, get: () => late.assumptionCorrections ?? withAnswers.assumptionCorrections },
        stopAfterPhase: { enumerable: true, get: () => late.stopAfterPhase ?? withAnswers.stopAfterPhase },
        gateLevel: { enumerable: true, get: () => late.gateLevel },
        gateTokenCap: { enumerable: true, get: () => late.gateTokenCap },
      });
      const whole = a.deps.pipeline?.stoppedAnywhere === true ? runWithWholeCommits : <T>(fn: () => Promise<T>): Promise<T> => fn();
      report = await runCancelScope(abort.signal, () => whole(() =>
        run(
          opts,
          { runId: a.runId, interactive: true, io: { ...NO_TERMINAL, choose: () => Promise.resolve("lock" as const) }, gateIo, ...(a.deps.pipeline ?? {}) },
        ),
      ));
    } catch (err) {
      thrown = err;
      error = err instanceof OsaError ? err.message : err instanceof Error ? err.message : String(err);
    }
    // A job that osa_cancel gave up on (see abandonJob) is no longer the live job of this run: a run may have been carried on since, so this late
    // finish must not write its result, drop its entry or answer its gate.
    if (job !== undefined && jobs.get(a.runId) !== job) return a.owner.release();
    try {
      // Another process took the run over while this one was paused: what the run came to is that process's to record.
      if (!a.owner.stillOwns()) return;
      // A cancel wins over whatever the pipeline reported as it unwound (usually a RunCancelledError or a killed turn).
      const cancelled = abort.signal.aborted;
      // A carry-on of a cap stop that ended before any model answered must not use up the chance: the new record keeps the reason and stays a cap stop.
      const capStop = !cancelled && stoppedByCapBeforeBuild(report, thrown);
      const unused = a.afterCapStop === true && !capStop && endedBeforeAnyModelAnswer({ report, error, cancelled, buildStarted: (await readEventNames(a.repoDir, a.runId)).includes("build_started"), repliesBefore, repliesAfter: await savedReplyTokens(a.repoDir, a.runId) });
      const stillOpen = `No AI model answered, so the run can still be carried on: correct the problem, then call osa_spec again with run_id ${a.runId} and the same plan_sha256, or run \`harnessify resume ${a.runId}\` in a terminal.`;
      const kept = !unused ? { report, error } : error !== null ? { report, error: `${error} ${stillOpen}` } : { report: report === null ? null : { ...report, problems: [...report.problems, stillOpen] }, error };
      await writeFile(resultPath, JSON.stringify(redactJson({ finished_at: new Date().toISOString(), report: cancelled ? null : kept.report, error: cancelled ? null : kept.error, cancelled, ...(capStop || unused ? { cap_stopped: true } : {}), ...(!cancelled && thrown instanceof OsaError && thrown.details["toolsGone"] === true ? { tools_gone: true } : {}) }), null, 2) + "\n", "utf8");
    } finally {
      await a.owner.release();
      jobs.delete(a.runId);
      // The pipeline has ended: nothing can be waiting on this gate any more (a still-pending one means it threw before the decision).
      pendingGates.get(a.runId)?.resolve(false);
      pendingGates.delete(a.runId);
    }
  })();

  job = { runId: a.runId, repoDir: a.repoDir, startedAt, promise, abort, owner: a.owner };
  jobs.set(a.runId, job);
  a.owner.lost.addEventListener("abort", () => {
    abort.abort();
    if (jobs.get(a.runId) === job) pendingGates.get(a.runId)?.resolve(false);
  }, { once: true });
}

/**
 * The saved state of a run that was lost while it waited at the post-spec gate (the server restarted, so its in-memory gate is gone), or null when
 * the run is not in that situation: still alive here, already decided, never reached the gate, or already building (a build interrupted part-way is
 * not carried on from the gate, because the repository has moved on).
 */
async function resumableState(repoDir: string, runId: string): Promise<ResumeState | null> {
  return savedRunState(repoDir, runId, false);
}

/**
 * The saved state of a run whose BUILD had begun when it was lost (no result, no live job here), or null. osa_build carries it on from the phase after
 * the last one that finished (see osa/build-resume.ts). A run stopped with osa_cancel has a result, so it is not offered: that stop was deliberate.
 */
async function resumableBuild(repoDir: string, runId: string): Promise<ResumeState | null> {
  return savedRunState(repoDir, runId, true);
}

async function erroredResumableBuild(repoDir: string, runId: string): Promise<{ record: SpecGateRecord; specSha256: string; lastFinished: number; finalCheckNotRun: boolean } | null> {
  if (pendingGates.has(runId) || jobs.has(runId)) return null;
  const result = await readJson(`${runDir(repoDir, runId)}/mcp-result.json`, ResultFile);
  if (result === null) return null;
  const report = result.report as Partial<OsaRunReport> | null;
  const lastFinished = await lastFinishedPhase(repoDir, runId);
  const finalCheckNotRun = finalCheckOpen(report);
  const verdict = classifyErroredBuild({ cancelled: result.cancelled, reportOk: report?.ok ?? null, stage: report?.stage ?? null, finalState: report?.build?.final_state ?? null, thrownError: result.report === null && result.error !== null, buildStarted: (await readEventNames(repoDir, runId)).includes("build_started"), lastFinishedPhase: lastFinished, resumeRefused: (await readEventNames(repoDir, runId)).at(-1) === "build_resume_refused", finalCheckNotRun });
  if (!verdict.resumable) return null;
  const record = await readJson(specGateRecordPath(repoDir, runId), SpecGateRecord);
  if (record === null || (await readResumeState(repoDir, runId)) === null) return null;
  return { record, specSha256: record.spec_gate_sha256, lastFinished, finalCheckNotRun };
}

async function pausedResumableBuild(repoDir: string, runId: string): Promise<{ record: SpecGateRecord; specSha256: string; lastFinished: number } | null> {
  if (pendingGates.has(runId) || jobs.has(runId)) return null;
  const result = await readJson(`${runDir(repoDir, runId)}/mcp-result.json`, ResultFile);
  const report = result?.report as Partial<OsaRunReport> | null;
  if (result === null || result.cancelled === true || report?.build?.final_state !== "D6_PAUSED_AFTER_PHASE") return null;
  const record = await readJson(specGateRecordPath(repoDir, runId), SpecGateRecord);
  if (record === null || (await readResumeState(repoDir, runId)) === null) return null;
  return { record, specSha256: record.spec_gate_sha256, lastFinished: await lastFinishedPhase(repoDir, runId) };
}

/**
 * For the ACP agent, where typing a message can stop a build the moment it was approved. Call it before a build is carried on: it clears what a stop during
 * the setup left, when it is proven that nothing was built from it.
 *
 * A build that was interrupted (or failed) after `build_started` but before the commit that closes its setup has done nothing yet, and there is nothing to
 * carry it on from: it is recorded as stopped before any work, exactly like one cancelled at that moment, so osa_build builds it from its saved, approved
 * spec with every check it makes for that. A part that was set up but never started is made again (see unstarted-parts.ts). Any sign of build work, and
 * anything that cannot be read, leaves the run as it is.
 */
export async function releaseUnstartedBuild(repoDir: string, runId: string): Promise<void> {
  if (pendingGates.has(runId) || jobs.has(runId)) return;
  // Nothing of a run another process works on is touched: startOsaBuild then says who has it.
  const look = await lookAtRun(runDir(repoDir, runId));
  const owner = look.heldBy !== null ? null : await takeRun(runDir(repoDir, runId), look);
  if (owner === null) return;
  try {
    await releaseOwnedBuild(repoDir, runId);
  } finally {
    await owner.release();
  }
}

async function releaseOwnedBuild(repoDir: string, runId: string): Promise<void> {
  await clearUnstartedParts(repoDir, runId);
  const events = await readEventNames(repoDir, runId);
  if (!events.includes("prd_locked") || !events.includes("build_started") || (await buildWorkEvidence(repoDir, runId, events)) !== null) return;
  const path = `${runDir(repoDir, runId)}/mcp-result.json`;
  const result = await readJson(path, ResultFile);
  if (result !== null && (result.cancelled || result.report !== null || result.error === null)) return;
  try {
    if (((await readPartsIndex(repoDir, runId))?.entries ?? []).length > 0) return;
    if ((await findCommitByMessage(repoDir, phaseBoundaryMessage(runId, 0))) !== null) return;
  } catch {
    return;
  }
  if (result !== null && !(await archiveResult(repoDir, runId, "errored"))) return;
  await writeDurably(path, JSON.stringify({ finished_at: new Date().toISOString(), report: null, error: null, cancelled: true }, null, 2) + "\n");
}

async function savedRunState(repoDir: string, runId: string, buildBegun: boolean): Promise<ResumeState | null> {
  if (pendingGates.has(runId) || jobs.has(runId)) return null;
  if ((await readJson(`${runDir(repoDir, runId)}/mcp-result.json`, ResultFile)) !== null) return null;
  const state = await readResumeState(repoDir, runId);
  if (state === null) return null;
  try {
    await stat(specGateRecordPath(repoDir, runId));
    const events = (await readFile(`${runDir(repoDir, runId)}/events.jsonl`, "utf8")).split("\n");
    if (events.some((l) => l.includes('"event":"build_started"')) !== buildBegun) return null;
  } catch {
    return null;
  }
  return state;
}

/**
 * The spec's own risky assumptions of a run waiting at the gate, read from its approved spec file (the bytes the spec-gate hashed), checked against the
 * list the run saved, and the ones the plan's list does not already carry. With no saved state the file alone is read. Unreadable is refused by osa_build
 * and said by osa_status. Never throws.
 */
async function specRiskyForRun(repoDir: string, runId: string, planRisky: readonly string[]): Promise<{ readonly kind: "ok"; readonly specOnly: string[]; readonly specPath: string; readonly safeOrDefaulted: number; readonly sha256: string | null } | { readonly kind: "unreadable"; readonly reason: string }> {
  const state = await readResumeState(repoDir, runId);
  const read = await readApprovedSpecAssumptions(repoDir, runId, state?.spec.specAssumptions ?? null);
  if (read.kind === "unreadable") return read;
  return { kind: "ok", specOnly: specOnlyRisky(planRisky, read.value.risky), specPath: read.value.specPath, safeOrDefaulted: read.value.safeOrDefaulted, sha256: read.value.sha256 };
}

/**
 * Why a run cannot be carried on because of its token cap, asked before anything is changed: a job launched only to be refused by the pipeline would
 * leave a result that hides how the run can be carried on. Null when there is no cap or room under it (or the config cannot be read: the job says so).
 */
export async function tokenCapRefusal(repoDir: string, runId: string, deps: OsaToolDeps): Promise<string | null> {
  const cap = (await configuredCap(repoDir, deps))?.cap ?? null;
  return cap === null ? null : capRefusal(repoDir, runId, await readSavedTotals(repoDir, runId), cap);
}

/** Why the config cannot be read, naming the file, or null when it can. */
export async function unreadableConfig(repoDir: string, deps: OsaToolDeps): Promise<string | null> {
  if (deps.pipeline?.config !== undefined) return null;
  return loadOsaConfig(repoDir).then(() => null, (err: unknown) => (err instanceof Error ? err.message : String(err)));
}

/** The token cap osa.config.json gives now (`cap: null` = none), or null when the config cannot be read. */
async function configuredCap(repoDir: string, deps: OsaToolDeps): Promise<{ readonly cap: number | null } | null> {
  const config = deps.pipeline?.config ?? (await loadOsaConfig(repoDir).then((l) => l.config, () => null));
  return config === null ? null : { cap: config.providers.maxRunTokens ?? null };
}

// ---- osa_spec -------------------------------------------------------------------------------------------------------------------

/** Starts research and spec as a background job, waiting at the post-spec gate for approval. */
export async function startOsaSpec(input: SpecInput, deps: OsaToolDeps = {}): Promise<SpecOutput | { readonly refusal: string }> {
  if (input.decision !== "go") return startOsaSpecUnlocked(input, deps);
  if (carryingOnNow.has(input.run_id)) return { refusal: ANOTHER_CALL_CARRYING_ON };
  carryingOnNow.add(input.run_id);
  try {
    return await startOsaSpecUnlocked(input, deps);
  } finally {
    carryingOnNow.delete(input.run_id);
  }
}

async function startOsaSpecUnlocked(input: SpecInput, deps: OsaToolDeps): Promise<SpecOutput | { readonly refusal: string }> {
  const request = await readJson(`${runDir(input.repo_dir, input.run_id)}/plan-request.json`, PlanRequestFile);
  if (request === null) return { refusal: `There is no plan for run ${input.run_id} in ${input.repo_dir}. Call osa_plan first.` };
  if (input.plan_sha256 !== request.plan_sha256) {
    return { refusal: `The plan_sha256 does not match the plan in the request file: either it is not the plan the person was shown, or the plan file changed after it was shown. Nothing was started. Call osa_plan again and show the person the new plan.` };
  }
  if (pendingGates.has(input.run_id) || [...jobs.values()].some((j) => j.runId === input.run_id)) {
    return { refusal: `Run ${input.run_id} is already waiting for a decision or is running. Use osa_status to see it, or osa_plan for a new plan.` };
  }
  // Looked at before anything about the run is read: if another process takes it after this, takeRun below refuses.
  const look = await lookAtRun(runDir(input.repo_dir, input.run_id), undefined, deps.onSlowLook);
  if (look.heldBy !== null) return { refusal: await ownedElsewhere(input.repo_dir, input.run_id, look) };
  if ((await finishedInTerminal(input.repo_dir, input.run_id)) !== null) return { refusal: alreadyFinished(input.run_id) };
  const result = await readJson(`${runDir(input.repo_dir, input.run_id)}/mcp-result.json`, ResultFile);
  // A run that osa_cancel stopped before its build began is not final: "go" carries it on (see stoppedRun).
  const stopped = result !== null && input.decision === "go" ? await stoppedRun(input.repo_dir, input.run_id, result, await readEventNames(input.repo_dir, input.run_id)) : null;
  if (stopped !== null && !stopped.beforeBuild && stopped.settling === true) return { refusal: `Run ${input.run_id} was stopped, but ${STILL_SHUTTING_DOWN}. Nothing was started.` };
  const carryingOn = stopped?.beforeBuild === true;
  const afterCap = !carryingOn && input.decision === "go" && (await stoppedByCap(input.repo_dir, input.run_id));
  if (result !== null && !carryingOn && !afterCap) {
    return { refusal: `Run ${input.run_id} was already decided or is already running. Use osa_status to see it, or osa_plan for a new plan.` };
  }

  if (input.decision === "cancel") {
    await writeFile(`${runDir(input.repo_dir, input.run_id)}/mcp-result.json`, JSON.stringify({ finished_at: new Date().toISOString(), report: null, error: null, cancelled: true }, null, 2) + "\n", "utf8");
    return { run_id: input.run_id, status: "cancelled", spec_reused: false, message: "Plan discarded; nothing was built." };
  }

  const busy = [...jobs.values()].find((j) => normRepo(j.repoDir) === normRepo(input.repo_dir));
  if (busy !== undefined) return { refusal: `Run ${busy.runId} is still working in this repository (started ${busy.startedAt}). Wait for it to end (osa_status) before starting another.` };

  // A run the cap stopped, whether this server or a terminal recorded the stop. A config that cannot be read is refused here: the job could only fail on it.
  const capCarryOn = afterCap || (result === null && stoppedByCapState(await readFinalState(runDir(input.repo_dir, input.run_id))));
  if (capCarryOn) {
    const why = await unreadableConfig(input.repo_dir, deps);
    if (why !== null) return { refusal: `${why}\nNothing was changed. Correct the file, then call osa_spec again.` };
  }
  const overCap = await tokenCapRefusal(input.repo_dir, input.run_id, deps);
  if (overCap !== null) return { refusal: overCap };

  if (input.discussion !== undefined && (await readProcessLevel(input.repo_dir, input.run_id)).kind !== "ok") {
    return { refusal: `The process level record for run ${input.run_id} is missing or unreadable, so the debate cannot be switched for it. Nothing was started. Call osa_spec without discussion, or osa_plan again with it.` };
  }

  // Keep the record of the stop beside the run; the run is live again.
  const owner = await takeAndArchive(input.repo_dir, input.run_id, look, afterCap ? "capped" : carryingOn ? "cancelled" : null);
  if (owner === null) return { refusal: ANOTHER_CALL_CARRYING_ON };
  let specReused = false;
  try {
    const lock = PrdLockRecord.parse(JSON.parse(await readFile(prdLockRecordPath(input.repo_dir, input.run_id), "utf8")));
    specReused = (await isReusableSpec(input.repo_dir, input.run_id, await sha256File(`${input.repo_dir}/${lock.prd_path}`))).reusable;
  } catch { /* an unlocked or incomplete run follows the normal authoring path */ }
  // `specReused` above is only what is reported. The pipeline makes the same reuse test itself and emits spec_reused; launching it in carry-on mode
  // (resume: true) would skip that branch, so the run would reuse the spec without recording that it did.
  let debate = "";
  if (input.discussion !== undefined) {
    const now = await chooseDiscussion(input.repo_dir, input.run_id, input.discussion, deps).catch(async (err: unknown) => {
      await owner.release();
      throw err;
    });
    debate = specReused ? "The spec is already written, so discussion changes nothing. " : now?.line != null ? `${now.line} ` : "";
  }
  const late: LateBuildOptions = {};
  launchRunJob({ repoDir: input.repo_dir, runId: input.run_id, request, resume: false, late, gateIo: makeWaitingGate(input.repo_dir, input.run_id, late), deps, afterCapStop: capCarryOn, owner });
  return {
    run_id: input.run_id,
    status: "started",
    spec_reused: specReused,
    message: (specReused ? "The existing matching spec was reused; the run is going straight to the approval gate. " : (carryingOn ? "The cancelled run is carried on; research that finished before the cancel is kept. " : afterCap ? "The stopped run is carried on; its plan and the research that finished are kept, and the tokens already used still count. " : "")) + debate + "Research and spec are running in the background (typically 15 to 20 minutes). Follow progress with osa_status, and once the spec is ready, call osa_build. The providers and models it resolved are shown by osa_status (seats) as soon as the job starts.",
  };
}

// ---- osa_build -------------------------------------------------------------------------------------------------------------------

/**
 * Releases the run that is waiting at the post-spec gate (started by osa_spec). The decision is bound to the spec the person was shown: the
 * spec_sha256 must equal the one recorded when the spec was written AND the one recomputed from the spec files on disk now, so a confirmation
 * cannot be applied to a spec that changed after it was shown. "lock" lets the pipeline carry on into the build in the same background job.
 */
export async function startOsaBuild(input: BuildInput, deps: OsaToolDeps = {}): Promise<BuildOutput | { readonly refusal: string }> {
  // A call that approves a run waiting at the gate only releases it. Any other call may carry a stopped run on in a new job: one at a time per run.
  if (pendingGates.has(input.run_id)) return startOsaBuildUnlocked(input, deps);
  if (carryingOnNow.has(input.run_id)) return { refusal: ANOTHER_CALL_CARRYING_ON };
  carryingOnNow.add(input.run_id);
  try {
    return await startOsaBuildUnlocked(input, deps);
  } finally {
    carryingOnNow.delete(input.run_id);
  }
}

/** The risky assumptions of a run's plan. A build is not started or carried on until each of them is accepted, every time. Throws when the plan cannot be read. */
export async function riskyOfPlan(repoDir: string, runId: string): Promise<string[]> {
  return parseBabyPrd(await readFile(draftPath(repoDir, runId), "utf8")).assumptions.filter((a) => a.risk === "risky").map((a) => a.text);
}

async function startOsaBuildUnlocked(input: BuildInput, deps: OsaToolDeps): Promise<BuildOutput | { readonly refusal: string }> {
  const gate = pendingGates.get(input.run_id);
  if (gate === undefined && input.level === "light") return { refusal: "A build already under way cannot switch to light. Carry it on with level \"full\", or start a new run for light. Nothing was built." };
  if (gate !== undefined && input.accept_light_risk === true && input.level !== "light") {
    return { refusal: "accept_light_risk applies only to a switch to light at the approval gate (level \"light\"). Nothing was built." };
  }
  if (gate !== undefined && jobs.get(input.run_id)?.owner.stillOwns() === false) return { refusal: await ownedElsewhere(input.repo_dir, input.run_id, { number: 0, heldBy: "another process", openIn: SOMEWHERE }) };
  // Looked at before anything about the run is read, as in startOsaSpecUnlocked. A run this process works on is answered by the checks below.
  const look: RunLook = gate !== undefined || jobs.has(input.run_id) ? { number: 0, heldBy: null } : await lookAtRun(runDir(input.repo_dir, input.run_id), undefined, deps.onSlowLook);
  if (look.heldBy !== null) return { refusal: await ownedElsewhere(input.repo_dir, input.run_id, look) };
  if (gate === undefined && (await finishedInTerminal(input.repo_dir, input.run_id)) !== null) return { refusal: alreadyFinished(input.run_id) };
  // No gate in memory: the run may have been lost to a server restart while it waited, with its spec and saved state on disk. It is then carried on
  // from the gate, in a new job, instead of being redone.
  const lostAtGate = gate === undefined ? await resumableState(input.repo_dir, input.run_id) : null;
  // Or the run was stopped (osa_cancel) or its spec declined at the gate before the build began: it is built from its saved spec, not redone.
  const cancelledRun: CarryOn = gate === undefined && lostAtGate === null ? await cancelledCarryOn(input.repo_dir, input.run_id) : { kind: "none" };
  const afterCancel = cancelledRun.kind === "buildable" ? cancelledRun.state : null;
  const resumed = lostAtGate ?? afterCancel;
  // Or the build had already begun: it is carried on from the phase after the last one that finished.
  const resumedBuild = gate === undefined && resumed === null ? await resumableBuild(input.repo_dir, input.run_id) : null;
  const erroredBuild = gate === undefined && resumed === null && resumedBuild === null ? await erroredResumableBuild(input.repo_dir, input.run_id) : null;
  const pausedBuild = gate === undefined && resumed === null && resumedBuild === null && erroredBuild === null ? await pausedResumableBuild(input.repo_dir, input.run_id) : null;
  if (gate === undefined && resumed === null && resumedBuild === null && erroredBuild === null && pausedBuild === null) {
    const stop = (await stoppedByCap(input.repo_dir, input.run_id)) ? await readFinalState(runDir(input.repo_dir, input.run_id)) : null;
    if (stop !== null && usageLimitTold(JSON.stringify(stop)) !== null) return { refusal: `Run ${input.run_id} was stopped by the AI provider's usage limit before its spec was ready, so there is nothing to build yet. When the limit has lifted, call osa_spec again with the same run_id and plan_sha256. Nothing was built.` };
    if (await stoppedByCap(input.repo_dir, input.run_id)) return { refusal: `Run ${input.run_id} was stopped by its token cap before its spec was ready, so there is nothing to build yet. Raise or remove providers.maxRunTokens, then call osa_spec again with the same run_id and plan_sha256. Nothing was built.` };
    if (cancelledRun.kind === "final" && cancelledRun.settling) return { refusal: `Run ${input.run_id} was stopped, but ${cancelledRun.because}. Nothing was built.` };
    if (cancelledRun.kind === "final") return { refusal: `No spec is waiting for a decision for run ${input.run_id}. The run was stopped or its spec declined, but it is now final and cannot be built from its saved spec: ${cancelledRun.because}. Start again with osa_plan.` };
    if (cancelledRun.kind === "no_resume_state") return { refusal: `Run ${input.run_id} was stopped or its spec declined before its build began, but ${NO_RESUME_STATE}. Nothing was built.` };
    return { refusal: `No spec is waiting for a decision for run ${input.run_id}. Call osa_plan, then osa_spec, and wait until osa_status shows awaiting_confirmation at stage spec. (A run whose build had begun when the MCP server stopped can be carried on only if it has a saved spec and was not stopped with osa_cancel; otherwise start again with osa_plan.)` };
  }
  let recorded: SpecGateRecord;
  try {
    recorded = SpecGateRecord.parse(JSON.parse(await readFile(specGateRecordPath(input.repo_dir, input.run_id), "utf8")));
  } catch {
    return { refusal: `The spec record for run ${input.run_id} is missing or unreadable, so the spec cannot be confirmed. Nothing was built.` };
  }
  // Before the build the whole spec folder must be as it was shown; once a build has begun it also holds later phases' specs, so only the approved files
  // themselves are compared.
  const specIntact = resumedBuild !== null || erroredBuild !== null || pausedBuild !== null ? (await changedApprovedSpecFiles(input.repo_dir, recorded)).length === 0 : (await buildSpecManifest(input.repo_dir, input.run_id)).gateHash === recorded.spec_gate_sha256;
  if (input.spec_sha256 !== recorded.spec_gate_sha256 || !specIntact) {
    return { refusal: "The spec_sha256 does not match: either it is not the spec the person was shown, or a spec file changed after it was shown. Nothing was built. Read osa_status again and show the person the TL;DR it reports." };
  }
  if (input.decision === "cancel") {
    if (gate !== undefined) {
      gate.resolve(false);
    } else {
      await writeFile(`${runDir(input.repo_dir, input.run_id)}/mcp-result.json`, JSON.stringify({ finished_at: new Date().toISOString(), report: null, error: null, cancelled: true }, null, 2) + "\n", "utf8");
    }
    return { run_id: input.run_id, status: "cancelled", message: "The spec was declined; nothing was built. The research and spec are kept under runs/. The run is not final: once it has ended (osa_status), osa_build with decision \"lock\" and the same spec_sha256 builds it from this spec, or osa_spec carries it on (config changes, such as a different reviewer, are re-read).", seats: null };
  }
  // A build that had begun keeps the seats and roles it started with, so they must be readable before anything is changed.
  if (gate === undefined && (resumedBuild !== null || erroredBuild !== null || pausedBuild !== null) && (await savedSeatsOf(input.repo_dir, input.run_id)) === null) {
    return { refusal: `${SAVED_SEATS_UNREADABLE} Nothing was changed.` };
  }
  // The cap, unlike the seats, can be applied to the waiting job: the one configured now is checked here and handed to the build.
  const capNow = gate === undefined ? null : await configuredCap(input.repo_dir, deps);
  const capUnread = gate !== undefined && capNow === null ? await unreadableConfig(input.repo_dir, deps) : null;
  if (capNow !== null) {
    const overCap = await tokenCapRefusal(input.repo_dir, input.run_id, deps);
    if (overCap !== null) return { refusal: overCap };
  }
  let gateLevel: { level: ProcessLevel; acceptLightRisk: boolean } | undefined;
  if (gate !== undefined && input.level !== undefined) {
    const read = await readProcessLevel(input.repo_dir, input.run_id);
    if (read.kind !== "ok") return { refusal: `The process level record for run ${input.run_id} is missing or unreadable, so the level cannot be switched. Nothing was built.` };
    const config = deps.pipeline?.config ?? (await loadOsaConfig(input.repo_dir)).config;
    const switched = switchLevelAtGate(read.record, { level: input.level, acceptLightRisk: input.accept_light_risk === true, at: new Date().toISOString(), limits: config.process.light, lightRisk: config.level.lightRisk });
    if (!switched.ok) return { refusal: `${switched.message} Nothing was built.` };
    gateLevel = { level: input.level, acceptLightRisk: input.accept_light_risk === true };
  }
  let risky: string[] = [];
  try {
    risky = await riskyOfPlan(input.repo_dir, input.run_id);
  } catch {
    return { refusal: `The plan file for run ${input.run_id} is missing, so its risky assumptions cannot be checked. Nothing was built.` };
  }
  // The spec's own risky assumptions are decided at the same gate, after the plan's. A build that had already begun is not asked about them again.
  const specRisky = gate !== undefined || resumed !== null ? await specRiskyForRun(input.repo_dir, input.run_id, risky) : { kind: "ok" as const, specOnly: [] as string[], specPath: "", safeOrDefaulted: 0, sha256: null };
  if (specRisky.kind === "unreadable") return { refusal: `The spec's risky assumptions cannot be read, so they cannot be decided: ${specRisky.reason}. Nothing was built.` };
  const specOnly = specRisky.specOnly;
  const allRisky = [...risky, ...specOnly];
  const resolved = resolveAssumptions(allRisky, { acceptAll: input.accept_risky_assumptions ?? false, accepted: input.accepted_assumptions ?? [], corrections: input.assumption_corrections ?? [] });
  // Nothing the person said is silently dropped: a selector that matches nothing (a typo, a stale number), is ambiguous, or a second different correction
  // of one item refuses the lock, whether or not every item is otherwise accepted.
  if (resolved.problems.length > 0) return { refusal: `Some of the assumption decisions cannot be applied:\n${resolved.problems.map((p) => `- ${p}`).join("\n")}\nNothing was built. Fix them and call osa_build again.` };
  if (allRisky.length > 0 && !resolved.satisfied) {
    const listed = resolved.unaccepted.map((a) => `- ${specOnly.includes(a) ? `(from the spec) [risky] ${a}` : a}`);
    return { refusal: `The plan or the spec has risky assumption(s) that remain unaccepted:\n${listed.join("\n")}\nShow them, and call osa_build again accepting or correcting each item.` };
  }
  // Looked at after every decision of the person was checked: who only needs to decline and approve again is told so, and nothing else is in the way.
  // A spec still waiting in this process has its seats fixed by the job that resolved them, so a config change is not applied to it: decline and approve again.
  if (gate !== undefined) {
    const now = await nowSeats(input.repo_dir, input.run_id, deps);
    const fixed = await readResolvedSeats(input.repo_dir, input.run_id);
    if ((now.kind === "exact" || now.kind === "pending") && fixed !== null && !sameBuildSeats(buildOf(fixed), now.build)) return { refusal: SEATS_CHANGED_AT_GATE };
    // A role named in a chat since the spec was written: the planner is no seat of the build's two, and with tools picked automatically nothing is planned above.
    if (await namedRoleNotHeld(input.repo_dir, input.run_id, deps)) return { refusal: SEATS_CHANGED_AT_GATE };
  }
  // A correction holds for the whole build, so what an earlier call gave is kept and merged with this call's (a correction of the same assumption replaces
  // the earlier text). It is written only once the call is going ahead, so a refused call leaves nothing behind.
  const corrections = mergeCorrections(await readStoredCorrections(input.repo_dir, input.run_id), resolved.corrections);
  if (gate !== undefined) {
    // The pipeline is already waiting at the gate: hand it the decision before releasing it (it reads these when it passes the gate).
    await writeStoredCorrections(input.repo_dir, input.run_id, corrections);
    gate.late.acceptedAssumptions = resolved.acceptedTexts;
    gate.late.assumptionCorrections = corrections;
    if (input.stop_after_phase !== undefined) gate.late.stopAfterPhase = input.stop_after_phase;
    if (gateLevel !== undefined) gate.late.gateLevel = gateLevel;
    if (capNow !== null) gate.late.gateTokenCap = capNow;
    gate.resolve(true);
  } else {
    const request = await readJson(`${runDir(input.repo_dir, input.run_id)}/plan-request.json`, PlanRequestFile);
    if (request === null) return { refusal: `The plan request for run ${input.run_id} is missing, so it cannot be carried on. Nothing was built.` };
    const busy = [...jobs.values()].find((j) => normRepo(j.repoDir) === normRepo(input.repo_dir));
    if (busy !== undefined) return { refusal: `Run ${busy.runId} is still working in this repository (started ${busy.startedAt}). Wait for it to end (osa_status) before starting another.` };
    const overCap = await tokenCapRefusal(input.repo_dir, input.run_id, deps);
    if (overCap !== null) return { refusal: overCap };
    // The person's yes is this call (spec hash and risky assumptions checked above), so the carried-on run's gate approves at once.
    const archiveAs = afterCancel !== null ? "cancelled" : erroredBuild !== null ? "errored" : pausedBuild !== null ? "paused" : null;
    const owner = await takeAndArchive(input.repo_dir, input.run_id, look, archiveAs);
    if (owner === null) return { refusal: ANOTHER_CALL_CARRYING_ON };
    await writeStoredCorrections(input.repo_dir, input.run_id, corrections).catch(async (err: unknown) => {
      await owner.release();
      throw err;
    });
    launchRunJob({ repoDir: input.repo_dir, runId: input.run_id, request, resume: true, ...(resumed !== null && specRisky.sha256 !== null ? { approvedSpecSha256: specRisky.sha256 } : {}), resumeBuild: resumedBuild !== null || erroredBuild !== null || pausedBuild !== null, ...(input.session_id !== undefined && (resumedBuild !== null || erroredBuild !== null || pausedBuild !== null) ? { resumeSessionId: input.session_id } : {}), ...(input.accept_cut_off_head !== undefined && (resumedBuild !== null || erroredBuild !== null || pausedBuild !== null) ? { resumeAcceptHead: input.accept_cut_off_head } : {}), acceptedAssumptions: resolved.acceptedTexts, assumptionCorrections: corrections, ...(input.stop_after_phase !== undefined ? { stopAfterPhase: input.stop_after_phase } : {}), ...(input.level === "full" ? { level: "full" as const } : {}), ...(input.accept_light_risk === true ? { acceptLightRisk: true } : {}), gateIo: { show: (): void => undefined, confirm: () => Promise.resolve(true) }, deps, owner });
  }
  const finishedBefore = resumedBuild !== null ? await lastFinishedPhase(input.repo_dir, input.run_id) : (erroredBuild?.lastFinished ?? pausedBuild?.lastFinished ?? 0);
  const buildCarriedOn = resumedBuild !== null || erroredBuild !== null || pausedBuild !== null;
  const sessionNote =
    input.session_id === undefined
      ? ""
      : buildCarriedOn
        ? " session_id is used only if the build is carried on at an unfinished turn; if it is not, it is ignored and the build's warnings say so."
        : " session_id was not used: this is not a build carried on at an unfinished turn.";
  const message =
    gate !== undefined
      ? "The spec is confirmed and the build is running in the background (typically 30 to 60 minutes, then a final check). Follow it with osa_status."
      : pausedBuild !== null
        ? `The paused build is resumed: phases 1 to ${String(finishedBefore)} had finished and are kept, and it carries on from phase ${String(finishedBefore + 1)}. It is running in the background (a phase takes a few minutes, then a final check). Follow it with osa_status.`
      : erroredBuild?.finalCheckNotRun === true
        ? "Every phase was already built and is kept; only the final check and the summary are run, in the background. Follow it with osa_status."
      : resumedBuild !== null || erroredBuild !== null
        ? `The build is carried on: ${finishedBefore === 0 ? "no phase had finished, so it restarts from phase 1" : `phases 1 to ${String(finishedBefore)} had finished and are kept`}; work left by the interrupted phase is folded back and that phase is redone. If the build recorded its turns, it instead carries on at the turn that did not finish and nothing of the interrupted phase is reset. It is running in the background (a phase takes a few minutes, then a final check). Follow it with osa_status.`
        : afterCancel !== null
          ? "The spec is confirmed. The run had been stopped or its spec declined before the build began, so it is carried on from its saved spec (the research and spec are not repeated; the cancel record is kept as mcp-result.cancelled.json) and the build is running in the background (typically 30 to 60 minutes, then a final check). Follow it with osa_status."
          : "The spec is confirmed. The server had restarted since the spec was written, so the run is carried on from its saved spec (the research and spec are not repeated) and the build is running in the background (typically 30 to 60 minutes, then a final check). Follow it with osa_status.";
  const acceptNote = input.accept_cut_off_head === undefined ? "" : buildCarriedOn ? " accept_cut_off_head is used only if KStack refuses to count commits of a cut-off turn without it; if it is not needed, it is ignored and the build's warnings say so." : " accept_cut_off_head was not used: this is not a build carried on at an unfinished turn.";
  // A build carried on at a turn keeps the seats it started with, and says so when the config now names others. A build carried on from its saved spec
  // reports the seats the config names now (the job reads the config when it starts), or none when OSA chooses them when the build starts.
  const saved = await readResolvedSeats(input.repo_dir, input.run_id);
  let seats = saved;
  let seatsNote = "";
  if (buildCarriedOn) {
    const now = await nowSeats(input.repo_dir, input.run_id, deps);
    if ((now.kind === "exact" || now.kind === "pending") && saved !== null && !sameBuildSeats(buildOf(saved), now.build)) seatsNote = " Note: this build keeps the seats it started with; the config change applies to a new run.";
  } else if (gate === undefined) {
    const now = await nowSeats(input.repo_dir, input.run_id, deps);
    if (now.kind === "exact") seats = now.seats;
    else if (now.kind === "pending") {
      seats = now.seats;
      seatsNote = ` ${pendingSeatsLine(now.providers)}`;
    } else if (now.kind === "auto") {
      seats = null;
      seatsNote = ` ${autoSeatsLine(saved)}`;
    }
  }
  const capNote = capUnread === null ? "" : ` Note: the config could not be read, so a change to providers.maxRunTokens was not applied; the token cap (or none) from when this run was started stays in force. ${capUnread}`;
  return { run_id: input.run_id, status: "started", message: message + sessionNote + acceptNote + seatsNote + capNote, seats };
}

// ---- osa_cancel ------------------------------------------------------------------------------------------------------------------

/** How long osa_cancel waits for the job to finish unwinding before it answers anyway. */
const CANCEL_WAIT_MS = 15_000;

/** Records the run as cancelled and takes its job off the table, for a job that did not unwind after osa_cancel. */
async function abandonJob(job: Job, repoDir: string): Promise<void> {
  // Registered before the result is written: a result that says "abandoned" must never be read while the set is still empty.
  abandonedJobs.add(job.promise);
  const settled = (): void => {
    abandonedJobs.delete(job.promise);
  };
  void job.promise.then(settled, settled);
  await writeFile(`${runDir(repoDir, job.runId)}/mcp-result.json`, JSON.stringify({ finished_at: new Date().toISOString(), report: null, error: null, cancelled: true, abandoned: true }, null, 2) + "\n", "utf8");
  await job.owner.release();
  jobs.delete(job.runId);
  pendingGates.get(job.runId)?.resolve(false);
  pendingGates.delete(job.runId);
}

/**
 * Stops a run this process is working on: aborts its child processes, declines its pending gate, and waits (briefly) for the job to record the
 * cancelled result. Nothing already committed is undone.
 */
export async function cancelOsaRun(input: CancelInput, opts: { readonly waitMs?: number } = {}): Promise<CancelOutput> {
  const job = jobs.get(input.run_id);
  if (job === undefined || normRepo(job.repoDir) !== normRepo(input.repo_dir)) {
    return {
      run_id: input.run_id,
      status: "not_running",
      message: "This server process is not working on that run, so there is nothing to stop. If the run is open in another window or tool, stop it there (osa_status says where). If it shows as interrupted, the process that ran it is gone; check osa_status.",
    };
  }
  job.abort.abort();
  // A run parked at the post-spec gate has no child process to kill: release it as declined so its job can end.
  pendingGates.get(input.run_id)?.resolve(false);
  let timer: NodeJS.Timeout | undefined;
  const ended = await Promise.race([
    job.promise.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), opts.waitMs ?? CANCEL_WAIT_MS);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  if (!ended) {
    // The job is stuck on something the abort cannot interrupt (not a child process: a hung network request, say). Leaving it on the table would keep
    // the repository "busy" and the run "running" until the server restarted, so the cancel is made final here and the job abandoned: when it does
    // unwind it finds it is no longer the live job and does nothing (see launchRunJob).
    await abandonJob(job, input.repo_dir);
    return {
      run_id: input.run_id,
      status: "cancelled",
      message:
        "The stop was sent and the agent processes were killed, but one step that is not an agent process did not stop. The run is recorded as cancelled and the repository is free for a new run; the stuck step may finish in the background but can start nothing further.",
    };
  }
  let carryOn = "";
  if (ended) {
    const request = await readJson(`${runDir(input.repo_dir, input.run_id)}/plan-request.json`, PlanRequestFile);
    const result = await readJson(`${runDir(input.repo_dir, input.run_id)}/mcp-result.json`, ResultFile);
    const names = await readEventNames(input.repo_dir, input.run_id);
    const verdict = await carryOnVerdict(input.repo_dir, input.run_id, result, names);
    if (request !== null && (verdict.kind === "spec_only" || verdict.kind === "no_resume_state" || verdict.kind === "buildable")) {
      carryOn = ` ${names.includes("build_started") ? "The build was approved but no build turn had started, so nothing was built." : "The build had not begun."} ${carryOnAdvice(input.run_id, request, verdict.kind !== "no_resume_state")}`;
    }
  }
  return {
    run_id: input.run_id,
    status: "cancelled",
    message: `The run was stopped. Work already committed to the repository stays; research and spec files are kept under runs/.${carryOn}`,
  };
}

// ---- osa_status ------------------------------------------------------------------------------------------------------------------

const STAGE_OF: Readonly<Record<string, string>> = {
  assumptions_generated: "plan",
  prd_locked: "locked",
  research_routed: "research",
  research_limited: "research",
  research_item_done: "research",
  research_validated: "research",
  research_crosscheck: "research",
  spec_written: "spec",
  spec_gate_written: "spec",
  spec_discussion_started: "spec",
  spec_discussion_progress: "spec",
  spec_discussion_debater_dropped: "spec",
  spec_discussion_settled: "spec",
  spec_discussion_checks: "spec",
  spec_discussion_budget_stop: "spec",
  spec_discussion_fallback: "spec",
  spec_discussion_done: "spec",
  spec_discussion_moves: "spec",
  spec_discussion_push_dropped: "spec",
  lateral_arch_done: "agents",
  implication_done: "agents",
  step14_done: "build",
  application_check: "verify",
  token_breakdown: "summary",
  memory_written: "summary",
};

async function latestRunId(repoDir: string): Promise<string | null> {
  try {
    const dir = `${osaDir(repoDir)}/runs`;
    const entries = await readdir(dir);
    let best: { id: string; t: number } | null = null;
    for (const id of entries) {
      try {
        const t = (await stat(`${dir}/${id}`)).mtimeMs;
        if (best === null || t > best.t) best = { id, t };
      } catch {
        // skip
      }
    }
    return best?.id ?? null;
  } catch {
    return null;
  }
}

/** The state of one run, from its own files plus this process's job table. */
export async function osaRunStatus(input: StatusInput, deps: OsaToolDeps = {}): Promise<StatusOutput | { readonly refusal: string }> {
  const status = await runStatusWithoutSeats(input, deps);
  if ("refusal" in status) return status;
  const saved = await readResolvedSeats(input.repo_dir, status.run_id);
  if (status.state !== "awaiting_confirmation" || status.stage !== "spec") return { ...status, seats: saved };
  return gateSeatsStatus(input.repo_dir, status, saved, deps);
}

/**
 * A run at the post-spec gate shows the seats a build would use NOW. When they differ from the seats the spec was written with, the message says so; when
 * the config cannot be used, the saved seats are shown and the reason is said.
 */
async function gateSeatsStatus(repoDir: string, status: Omit<StatusOutput, "seats">, saved: ResolvedSeats | null, deps: OsaToolDeps): Promise<StatusOutput> {
  const now = await nowSeats(repoDir, status.run_id, deps);
  // With roles named in a chat, the chat says who does what (rolesAhead): the sentences below would give the config, or the automatic pick, as the reason.
  if (now.kind !== "invalid" && hasChoice(await readChosenRoles(repoDir, status.run_id).catch(() => ({})))) return { ...status, seats: now.kind === "auto" ? saved : now.seats };
  if (now.kind === "auto") return { ...status, message: `${status.message}\n\n${autoSeatsLine(saved)}`, seats: null };
  if (now.kind === "invalid") return { ...status, message: `${status.message}\n\nThe seats in osa.config.json could not be used (${now.reason}), so the seats shown are the ones the spec was written with.`, seats: saved };
  const listing = now.kind === "pending" ? `\n\n${pendingSeatsLine(now.providers)}` : "";
  if (saved === null || sameBuildSeats(buildOf(saved), now.build)) return { ...status, message: `${status.message}${listing}`, seats: now.seats };
  const held = pendingGates.has(status.run_id) ? ` The run is still waiting in this server process, which fixed its seats when it started: to use the new seats, call osa_build with decision "cancel" (the spec is kept), then osa_build with decision "lock".` : "";
  const changed =
    now.kind === "exact"
      ? `The seats in osa.config.json changed since this spec was written; a build will use: ${seatPhrase(now.seats)} (the spec was written with ${seatPhrase(saved)}).`
      : `The seats in osa.config.json changed since this spec was written (the spec was written with ${seatPhrase(saved)}).`;
  return { ...status, message: `${status.message}\n\n${changed}${held}${listing}`, seats: now.seats };
}

async function runStatusWithoutSeats(input: StatusInput, deps: OsaToolDeps): Promise<Omit<StatusOutput, "seats"> | { readonly refusal: string }> {
  const runId = input.run_id ?? (await latestRunId(input.repo_dir));
  if (runId === null) return { refusal: `No KStack run found in ${input.repo_dir}.` };
  const dir = runDir(input.repo_dir, runId);
  // Looked at before the files are read, so a run that ends meanwhile is described by what it wrote. A run this process has is known without looking.
  const look: RunLook = jobs.get(runId)?.owner.stillOwns() === true ? { number: 0, heldBy: null } : await lookAtRun(dir, undefined, deps.onSlowLook);
  let lines: string[] = [];
  try {
    lines = (await readFile(`${dir}/events.jsonl`, "utf8")).split("\n").filter((l) => l !== "");
  } catch {
    // no events yet
  }
  const events: { at: string; event: string }[] = [];
  for (const l of lines) {
    try {
      const e = JSON.parse(l) as { at?: unknown; event?: unknown };
      if (typeof e.at === "string" && typeof e.event === "string") events.push({ at: e.at, event: e.event });
    } catch {
      // skip a damaged line
    }
  }
  const recent = events.slice(-6);
  let stage = "plan";
  for (const e of events) stage = STAGE_OF[e.event] ?? stage;
  if (look.openIn !== undefined) {
    const waits = await waitsForApproval(input.repo_dir, runId);
    return { run_id: runId, state: "running", stage: waits ? "spec" : stage, message: openElsewhere(runId, look, waits), recent_events: recent, report: null, summary_markdown: null, tldr: null, spec_sha256: null, risky_assumptions: [], defaulted_assumptions: [] };
  }
  const terminalReport = await finishedInTerminal(input.repo_dir, runId);
  const result = terminalReport !== null ? { finished_at: "", report: terminalReport, error: null, cancelled: false, abandoned: false } : await readJson(`${dir}/mcp-result.json`, ResultFile);
  const request = await readJson(`${dir}/plan-request.json`, PlanRequestFile);
  const running = [...jobs.values()].some((j) => j.runId === runId);

  // Check for spec gate: if pending and mcp-gate.json exists, return awaiting_confirmation. A run lost to a server restart while it waited here is
  // shown the same way: its saved spec is intact and osa_build carries it on (see resumableState).
  const restarted = pendingGates.has(runId) || terminalReport !== null ? null : await resumableState(input.repo_dir, runId);
  if (pendingGates.has(runId) || restarted !== null) {
    try {
      const gateFileContent = await readFile(`${dir}/mcp-gate.json`, "utf8");
      const gateData = JSON.parse(gateFileContent) as { tldr?: string[] };
      const tldr = gateData.tldr ?? restarted?.tldr ?? [];

      // Read the spec-gate.json to get spec_sha256 and extract risky/defaulted assumptions
      let specSha256: string | null = null;
      let risky: string[] = [];
      let defaulted: string[] = [];

      try {
        const specGateRecord = await readJson(specGateRecordPath(input.repo_dir, runId), SpecGateRecord);
        if (specGateRecord) specSha256 = specGateRecord.spec_gate_sha256;
      } catch {
        // no spec gate yet
      }

      // Read the baby-prd to get risky and defaulted assumptions
      try {
        const markdown = await readFile(`${input.repo_dir}/runs/${runId}/baby-prd.md`, "utf8");
        const prd = parseBabyPrd(markdown);
        risky = prd.assumptions.filter((a) => a.risk === "risky").map((a) => a.text);
        defaulted = prd.assumptions.filter((a) => a.risk === "defaulted").map((a) => a.text);
      } catch {
        // no prd yet
      }

      // The spec's own risky assumptions join the plan's, the same list osa_build decides on (see specRiskyForRun).
      const specRisky = await specRiskyForRun(input.repo_dir, runId, risky);
      const specOnly = specRisky.kind === "ok" ? specRisky.specOnly : [];
      const shownTldr = specRisky.kind === "ok" ? withSpecApprovalLines(tldr, { planCount: risky.length, specOnly, specPath: specRisky.specPath, safeOrDefaulted: specRisky.safeOrDefaulted }) : withoutSpecApprovalLines(tldr);
      const unreadable = specRisky.kind === "unreadable" ? `\n\nThe spec's risky assumptions cannot be read (${specRisky.reason}), so osa_build will refuse until that is fixed.` : "";

      return {
        run_id: runId,
        state: "awaiting_confirmation",
        stage: "spec",
        message: (restarted !== null ? "The server was restarted since this spec was written; its research and spec were kept, so approving it carries on without repeating them.\n\n" : "") + shownTldr.join("\n") + unreadable,
        recent_events: recent,
        report: null,
        summary_markdown: null,
        tldr: shownTldr,
        spec_sha256: specSha256,
        risky_assumptions: [...risky, ...specOnly],
        spec_risky_assumptions: specOnly,
        defaulted_assumptions: defaulted,
      };
    } catch {
      // mcp-gate.json doesn't exist yet, treat as running
    }
  }

  const erroredBuild = terminalReport !== null ? null : await erroredResumableBuild(input.repo_dir, runId);
  if (erroredBuild !== null && result !== null) {
    const unchecked = result.report as Partial<OsaRunReport> | null;
    if (unchecked?.stage === "verify") {
      return { run_id: runId, state: "stopped", stage: "build", message: `${(unchecked.problems ?? []).join(" ")} Call osa_build with decision "lock" and the spec_sha256 below, with the person's go-ahead.`, recent_events: recent, report: result.report, summary_markdown: null, tldr: null, spec_sha256: erroredBuild.specSha256, risky_assumptions: [], defaulted_assumptions: [] };
    }
    const saved = await readResumeState(input.repo_dir, runId);
    const total = saved?.spec.totalPhases ?? erroredBuild.lastFinished;
    const notStarted = (result.report as Partial<OsaRunReport> | null)?.build?.final_state === NOT_STARTED_FINAL_STATE;
    if (notStarted) {
      const why = ((result.report as Partial<OsaRunReport> | null)?.problems ?? [])[0] ?? "the build driver stopped before it began";
      return { run_id: runId, state: "stopped", stage: "build", message: `The build did not start: no phase was dispatched, so nothing was built (${why}) Once that is dealt with, it can be carried on from phase 1 with the person's go-ahead by calling osa_build with decision "lock" and the spec_sha256 below.`, recent_events: recent, report: result.report, summary_markdown: null, tldr: null, spec_sha256: erroredBuild.specSha256, risky_assumptions: [], defaulted_assumptions: [] };
    }
    const limited = (result.report as Partial<OsaRunReport> | null)?.usage_limit;
    if (limited !== undefined) {
      return { run_id: runId, state: "stopped", stage: "build", message: `${usageLimitMessage(limited)} ${erroredBuild.lastFinished === 0 ? `It was in phase 1 of ${String(total)}.` : `Phases 1 to ${String(erroredBuild.lastFinished)} of ${String(total)} are finished.`} When the limit has lifted, the build goes on at the turn that did not finish, with the person's go-ahead: call osa_build with decision "lock" and the spec_sha256 below.`, recent_events: recent, report: result.report, summary_markdown: null, tldr: null, spec_sha256: erroredBuild.specSha256, risky_assumptions: [], defaulted_assumptions: [] };
    }
    const refusedReport = result.report as (Partial<OsaRunReport> & { problems?: string[] }) | null;
    const refusedWhy = (await readEventNames(input.repo_dir, runId)).at(-1) === "build_resume_refused" && refusedReport?.build === null ? `\n\nThe last attempt to carry it on was refused before anything ran:\n${(refusedReport.problems ?? []).join("\n")}\n\n` : "";
    return { run_id: runId, state: "stopped", stage: "build", message: refusedWhy + `${erroredBuild.lastFinished === 0 ? `The build stopped with an error during phase 1 (no phase had finished, ${String(total)} planned)` : `The build stopped with an error after phase ${String(erroredBuild.lastFinished)} of ${String(total)}`}${result.report === null && result.error !== null ? ` (${result.error})` : ""}; it can be carried on with the person's go-ahead by calling osa_build with decision "lock" and the spec_sha256 below. ${erroredBuild.lastFinished === 0 ? "Whatever phase 1 had already committed is folded back and kept, and phase 1 is redone on top of it. If the build recorded its turns, it instead carries on at the turn that did not finish and nothing of the interrupted phase is reset." : "Finished phases are kept and the errored phase is folded back and redone."}`, recent_events: recent, report: result.report, summary_markdown: null, tldr: null, spec_sha256: erroredBuild.specSha256, risky_assumptions: [], defaulted_assumptions: [] };
  }
  const pausedBuild = terminalReport !== null ? null : await pausedResumableBuild(input.repo_dir, runId);
  if (pausedBuild !== null && result !== null) {
    const saved = await readResumeState(input.repo_dir, runId);
    const total = saved?.spec.totalPhases ?? pausedBuild.lastFinished;
    return { run_id: runId, state: "paused", stage: "build", message: `The build is paused after phase ${String(pausedBuild.lastFinished)} of ${String(total)}; approve the next phase by calling osa_build with decision "lock" and the spec_sha256 below to resume at phase ${String(pausedBuild.lastFinished + 1)}. Phases 1 to ${String(pausedBuild.lastFinished)} are kept.`, recent_events: recent, report: result.report, summary_markdown: null, tldr: null, spec_sha256: pausedBuild.specSha256, risky_assumptions: [], defaulted_assumptions: [] };
  }
  if (result !== null) {
    const report = result.report as (Partial<OsaRunReport> & { summary_path?: string | null }) | null;
    let summary: string | null = null;
    if (report?.summary_path != null) {
      try {
        summary = (await readFile(`${input.repo_dir}/${report.summary_path}`, "utf8")).slice(0, 8000);
      } catch {
        summary = null;
      }
    }
    const startedWork = events.some((e) => e.event === "prd_locked");
    const eventNames = events.map((e) => e.event);
    const verdict = await carryOnVerdict(input.repo_dir, runId, result, eventNames);
    const approvedNote = eventNames.includes("build_started") ? " The build was approved but no build turn had started, so nothing was built." : "";
    const carryOn = request !== null && (verdict.kind === "spec_only" || verdict.kind === "no_resume_state" || verdict.kind === "buildable") ? `${result.cancelled ? approvedNote : ""} ${carryOnAdvice(runId, request, verdict.kind !== "no_resume_state")}` : "";
    const finalNote = result.cancelled && verdict.kind === "final" ? (verdict.settling ? ` It cannot be continued yet: ${verdict.because}.` : ` It cannot be continued from its saved spec: ${verdict.because}.`) : "";
    // Only a run osa_build can really build (the same test osa_build applies) is given the spec hash it needs.
    const buildableSha = verdict.kind === "buildable" ? verdict.specSha256 : null;
    if (result.cancelled) {
      const cancelledSha = buildableSha;
      return { run_id: runId, state: "cancelled", stage: startedWork ? stage : "plan", message: startedWork ? `The run was cancelled during the ${stage} stage. Work already committed stays in the repository; research and spec files are kept under runs/.${carryOn}${finalNote}` : "The plan was discarded; nothing was built.", recent_events: recent, report: null, summary_markdown: null, tldr: null, spec_sha256: cancelledSha, risky_assumptions: [], defaulted_assumptions: [] };
    }
    const limited = usageLimitTold([result.error ?? "", ...(report?.problems ?? [])].join("\n")) !== null;
    const capHash = request === null || !(await stoppedByCap(input.repo_dir, runId)) ? "" : limited ? ` When the limit has lifted, call osa_spec again with run_id ${runId} and plan_sha256 ${request.plan_sha256}: what is finished is not repeated.` : ` The plan_sha256 is ${request.plan_sha256}.`;
    if (result.error !== null) return { run_id: runId, state: "stopped", stage, message: `The run stopped with an error: ${result.error}${carryOn}${capHash}`, recent_events: recent, report: null, summary_markdown: null, tldr: null, spec_sha256: buildableSha, risky_assumptions: [], defaulted_assumptions: [] };
    const good = report?.ok === true;
    // A spec declined at the gate is not final: say so, and give the spec hash osa_build needs to build it from the saved spec.
    const declinedSha = !good && carryOn !== "" ? buildableSha : null;
    return {
      run_id: runId,
      state: good ? "finished" : "stopped",
      stage: report?.stage ?? stage,
      message: good ? "The run finished. The report and the plain-language summary are attached." : carryOn !== "" ? `The spec was declined at the gate; nothing was built.${carryOn}` : `The run stopped: ${(report?.problems ?? []).join(" ") || "see the report"}${capHash}`,
      recent_events: recent,
      report: result.report,
      summary_markdown: summary,
      tldr: null,
      spec_sha256: declinedSha,
      risky_assumptions: [],
      defaulted_assumptions: [],
    };
  }
  if (running) return { run_id: runId, state: "running", stage, message: `Building. Last stage reached: ${stage}. Check again in a few minutes.`, recent_events: recent, report: null, summary_markdown: null, tldr: null, spec_sha256: null, risky_assumptions: [], defaulted_assumptions: [] };
  const locked = events.some((e) => e.event === "prd_locked");
  if (request !== null && !locked) {
    return { run_id: runId, state: "awaiting_confirmation", stage: "plan", message: "A plan exists but has not been locked. Call osa_spec to start research and spec, or call osa_plan again to refine it.", recent_events: recent, report: null, summary_markdown: null, tldr: null, spec_sha256: null, risky_assumptions: [], defaulted_assumptions: [] };
  }
  if (events.length === 0) return { refusal: `Run ${runId} has no events in ${input.repo_dir}.` };
  // Lost before its build began and its plan is still on file: osa_spec on the same run carries it on (the research that finished is kept, only the
  // rest is redone), so starting over would throw away work. A build that had begun is different: the repository has moved on.
  const buildBegun = events.some((e) => e.event === "build_started") || stage === "build" || stage === "verify" || stage === "summary";
  if (request !== null && !buildBegun) {
    return {
      run_id: runId,
      state: "interrupted",
      stage,
      message:
        `The run stopped at the ${stage} stage without recording a result (the MCP server was probably restarted, the process was killed, or a step hung). ` +
        `Its plan and the work finished so far are kept, and the build had not begun, so it can be carried on instead of redone: with the person's go-ahead, call osa_spec again with ` +
        `run_id ${runId} and plan_sha256 ${request.plan_sha256}. Research items that already finished are not repeated; the rest of research and the spec are run again.`,
      recent_events: recent,
      report: null,
      summary_markdown: null,
      tldr: null,
      spec_sha256: null,
      risky_assumptions: [],
      defaulted_assumptions: [],
    };
  }
  const buildState = await resumableBuild(input.repo_dir, runId);
  if (buildState !== null) {
    const recorded = await readJson(specGateRecordPath(input.repo_dir, runId), SpecGateRecord);
    const finished = await lastFinishedPhase(input.repo_dir, runId);
    return {
      run_id: runId,
      state: "interrupted",
      stage: "build",
      message:
        `The build was interrupted after ${finished === 0 ? "no finished phase" : `phase ${String(finished)} of ${String(buildState.spec.totalPhases)}`} (the MCP server was probably restarted, or the process was killed). It can be carried on instead of redone: ` +
        `with the person's go-ahead, call osa_build with run_id ${runId}, decision "lock" and the spec_sha256 below (accept_risky_assumptions true only if the person accepted the plan's risky assumptions). ` +
        `The phases already built are kept; work left by the interrupted phase is folded back so the reviewer still sees it, and that phase is redone. If the build recorded its turns, it instead carries on at the turn that did not finish and nothing of the interrupted phase is reset.`,
      recent_events: recent,
      report: null,
      summary_markdown: null,
      tldr: null,
      spec_sha256: recorded?.spec_gate_sha256 ?? null,
      risky_assumptions: [],
      defaulted_assumptions: [],
    };
  }
  return {
    run_id: runId,
    state: "interrupted",
    stage,
    message: "The run stopped without recording a result (the MCP server was probably restarted, or the process was killed) after its build had begun, or without a saved plan to carry on from. Its files up to the last stage are under runs/ and .osa/runs/; start again with osa_plan.",
    recent_events: recent,
    report: null,
    summary_markdown: null,
    tldr: null,
    spec_sha256: null,
    risky_assumptions: [],
    defaulted_assumptions: [],
  };
}

// ---- registration ----------------------------------------------------------------------------------------------------------------

/** Registers osa_plan, osa_spec, osa_build, osa_cancel and osa_status. */
export function registerOsaTools(server: McpServer, deps: OsaToolDeps = {}): void {
  server.registerTool("osa_plan", { description: PLAN_TOOL_DESCRIPTION, inputSchema: PlanInput, outputSchema: PlanOutput }, async (input) => {
    try {
      return ok(await planOsaRun(input, deps));
    } catch (err) {
      return errorResult(err);
    }
  });
  server.registerTool("osa_spec", { description: SPEC_TOOL_DESCRIPTION, inputSchema: SpecInput, outputSchema: SpecOutput }, async (input) => {
    try {
      const r = await startOsaSpec(input, deps);
      return "refusal" in r ? refuse(r.refusal) : ok(r);
    } catch (err) {
      return errorResult(err);
    }
  });
  server.registerTool("osa_build", { description: BUILD_TOOL_DESCRIPTION, inputSchema: BuildInput, outputSchema: BuildOutput }, async (input) => {
    try {
      const r = await startOsaBuild(input, deps);
      return "refusal" in r ? refuse(r.refusal) : ok(r);
    } catch (err) {
      return errorResult(err);
    }
  });
  server.registerTool("osa_cancel", { description: CANCEL_TOOL_DESCRIPTION, inputSchema: CancelInput, outputSchema: CancelOutput }, async (input) => {
    try {
      return ok(await cancelOsaRun(input));
    } catch (err) {
      return errorResult(err);
    }
  });
  server.registerTool("osa_status", { description: STATUS_TOOL_DESCRIPTION, inputSchema: StatusInput, outputSchema: StatusOutput }, async (input) => {
    try {
      const r = await osaRunStatus(input, deps);
      return "refusal" in r ? refuse(r.refusal) : ok(r);
    } catch (err) {
      return errorResult(err);
    }
  });
}
