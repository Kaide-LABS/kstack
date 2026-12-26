// Process level (B2): light or full, decided from positive evidence once intake has run and before research.
//
// The classifier is pure and deterministic. Light is earned only when every check passes; any failing check, missing evidence or
// disagreement selects full. Keywords alone never select light, and the absence of risk words is never evidence for it. The decision is
// written once to `.osa/runs/<run-id>/process-level.json`; a run with no such file predates this and is full. The record holds IDs and
// fixed reason strings only, never prompt text or model text.

import { readFile } from "node:fs/promises";
import { z } from "zod";
import { TASK_GRADES } from "../domain/intake.ts";
import type { BabyPrd, ProcessAssessment, TaskGrade, TaskGradeReply } from "../domain/intake.ts";
import { LightLimitsSchema } from "../domain/osa-config.ts";
import type { LightLimits } from "../domain/osa-config.ts";
import { writeDurably } from "../dispatch/turn-ledger.ts";
import { osaDir } from "../util/paths.ts";

export type ProcessLevel = "light" | "full";

/** Phrases that name a risky area. Matched case-insensitively on word boundaries against the PRD's TL;DR, in-scope lines, acceptance criteria and constraints. */
export const RISKY_KEYWORDS = [
  "process control",
  "resume",
  "resumes",
  "resumed",
  "resuming",
  "resumable",
  "data safety",
  "data loss",
  "delete",
  "deletes",
  "deleted",
  "deletion",
  "drop table",
  "git history",
  "rewrite history",
  "force push",
  "security",
  "secure",
  "authentication",
  "authenticate",
  "auth",
  "login",
  "password",
  "secret",
  "secrets",
  "credential",
  "credentials",
  "money",
  "payment",
  "payments",
  "billing",
  "migration",
  "migrations",
  "concurrency",
  "concurrent",
  "race condition",
  "lock",
  "locks",
  "locking",
  "verification",
  "verifier",
  "attestation",
  "irreversible",
  "hard to undo",
  "cannot be undone",
] as const;

/** Path globs that name a risky area. Built in; a run's `process.riskyPaths` can only add to them. */
export const BUILT_IN_RISKY_PATHS = [
  "**/migrations/**",
  "**/migration/**",
  "**/*.sql",
  "**/auth*/**",
  "**/*auth*",
  "**/*lock*",
  "**/*.lock",
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  ".github/**",
  ".gitlab-ci.yml",
  ".circleci/**",
  "azure-pipelines.yml",
  "Jenkinsfile",
  "**/security/**",
  "**/billing/**",
  "**/payment*/**",
  "**/secret*/**",
  "**/credential*/**",
  "src/osa/resume*",
  "src/osa/pipeline.ts",
  "src/osa/process-level.ts",
  "src/dispatch/**",
  "src/verify/**",
  "src/util/exec.ts",
  "src/domain/osa-config.ts",
] as const;

/**
 * The short hard list: light is refused for these even in `warn` mode (unless acknowledged with `--accept-light-risk`). Secrets and credentials
 * paths, data-migration paths, and CI or release configuration. `level.hardPaths` can only add to it.
 */
export const HARD_PATHS: Readonly<Record<"secrets" | "migration" | "ci", readonly string[]>> = {
  secrets: ["**/.env", "**/.env.*", "**/*.pem", "**/*.key", "**/id_rsa*", "**/secret*/**", "**/secrets*", "**/credential*/**", "**/credentials*"],
  migration: ["**/migrations/**", "**/migration/**", "**/*.sql"],
  ci: [".github/**", ".gitlab-ci.yml", ".circleci/**", "azure-pipelines.yml", "Jenkinsfile", "**/release*.yml", "**/release*.yaml"],
};

/** Phrases in the request that name a destructive git operation or a data migration. `level.hardKeywords` can only add to them. */
export const HARD_KEYWORDS = ["force push", "rewrite history", "rewrite git history", "git reset --hard", "drop table", "data migration", "migrate the database", "migrate existing data"] as const;

/** The score at which evidence of risk makes the classifier choose full. Keywords alone can never reach it (see {@link KEYWORD_WEIGHT_CAP}). */
export const LIGHT_RISK_THRESHOLD = 3;
/** What each kind of evidence adds to the score. A declared path in a risky area is the strongest; keywords only add weight. */
export const RISK_WEIGHTS = { riskyPath: 3, escapesRepo: 5, assessmentAreas: 2, areaAssumption: 2, sizeLarge: 1, sizeVeryLarge: 2, noTests: 1, keyword: 0.5 } as const;
export const KEYWORD_WEIGHT_CAP = 1.5;
/** Declared-path counts above which the size of the change adds to the score. */
export const SIZE_LARGE_PATHS = 5;
export const SIZE_VERY_LARGE_PATHS = 12;

/** A request that asks for the full or risky process in so many words. */
const FULL_PROCESS_REQUEST = /\b(full process|full level|risky process|heavy process)\b/i;

/** Signals whose presence makes light for this work "flagged": light then needs an acknowledgement. */
const FLAGGED_SIGNAL_IDS = new Set(["risky_assumption", "risk_keyword", "risky_path", "path_escapes_repo", "assessment_risky_areas", "risk_score", "hard_secrets", "hard_migration", "hard_ci", "hard_destructive"]);

/** True for the signal ids of the hard list. */
export function isHardSignal(id: string): boolean {
  return id.startsWith("hard_");
}

export const ProcessSignalSchema = z.strictObject({
  id: z.string().min(1),
  points: z.enum(["light", "full"]),
  detail: z.string().min(1),
});
export type ProcessSignal = z.infer<typeof ProcessSignalSchema>;

export interface ClassifyInput {
  readonly prd: BabyPrd;
  readonly assessment: ProcessAssessment | null;
  readonly riskyPaths: readonly string[];
  readonly limits: LightLimits;
  /** Path matching case: default is case-insensitive on Windows only. */
  readonly caseInsensitive?: boolean;
  /** Extra hard-list path globs and phrases (`level.hardPaths`, `level.hardKeywords`). */
  readonly hardPaths?: readonly string[];
  readonly hardKeywords?: readonly string[];
  /** Whether tests exist for the area the declared paths touch: all of it, some of it, none, or not known (nothing is added to the score when not known). */
  readonly testEvidence?: "all" | "some" | "none" | "unknown";
}

export interface Classification {
  readonly level: ProcessLevel;
  /** The reasons: the failing checks when full, the evidence when light. */
  readonly reasons: readonly string[];
  readonly signals: readonly ProcessSignal[];
  /** The evidence score, and each piece of evidence in plain words (the "risk reasons" shown at the confirmation). Empty when there is none. */
  readonly riskScore?: number;
  readonly riskFactors?: readonly string[];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Converts a repo-relative glob (`**`, `*`, `?`, POSIX separators) to a regular expression. Pure. */
export function globToRegExp(glob: string, caseInsensitive: boolean): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (c === "*") {
      re += "[^/]*";
    } else if (c === "?") {
      re += "[^/]";
    } else {
      re += escapeRegExp(c);
    }
  }
  return new RegExp(`^${re}$`, caseInsensitive ? "i" : "");
}

/** The first pattern a repo-relative path matches, or null. Backslashes count as separators. Pure. */
export function matchRiskyPath(path: string, patterns: readonly string[], caseInsensitive: boolean = process.platform === "win32"): string | null {
  const normalised = path.replace(/\\/g, "/").replace(/^\.\//, "");
  for (const pattern of patterns) {
    if (globToRegExp(pattern, caseInsensitive).test(normalised)) return pattern;
  }
  return null;
}

/** True when a declared path leaves the repository: `..` segments, an absolute path, or a drive letter. Pure. */
export function escapesRepo(path: string): boolean {
  const normalised = path.replace(/\\/g, "/");
  return normalised.startsWith("/") || /^[A-Za-z]:/.test(normalised) || normalised.split("/").includes("..");
}

const KEYWORD_RES = RISKY_KEYWORDS.map((kw) => ({ kw, re: new RegExp(`(?<![a-z0-9])${escapeRegExp(kw)}(?![a-z0-9])`, "i") }));

/** The risky-area keywords that appear in `text`. Pure. */
export function riskyKeywordsIn(text: string): string[] {
  return KEYWORD_RES.filter((k) => k.re.test(text)).map((k) => k.kw);
}

/** The hard-list phrases that appear in `text`. Pure. */
function hardKeywordsIn(text: string, extra: readonly string[]): string[] {
  return [...HARD_KEYWORDS, ...extra].filter((kw) => new RegExp(`(?<![a-z0-9])${escapeRegExp(kw)}(?![a-z0-9])`, "i").test(text));
}

/**
 * Decides light or full from the PRD, intake's assessment and the risky path list. Pure: no I/O, no model call.
 *
 * Risk is scored from evidence (declared paths against the risky-area map, the size of the change, whether tests exist for the touched area, intake's
 * own risky areas, and assumptions flagged as touching a risky area); keyword hits only add a little weight and can never reach the threshold alone.
 * Items on the hard list always choose full.
 */
export function classifyProcessLevel(input: ClassifyInput): Classification {
  const { prd, assessment: a, limits } = input;
  const caseInsensitive = input.caseInsensitive ?? process.platform === "win32";
  const failed: ProcessSignal[] = [];
  const evidence: ProcessSignal[] = [];
  const fail = (id: string, detail: string): void => {
    failed.push({ id, points: "full", detail });
  };
  const prove = (id: string, detail: string): void => {
    evidence.push({ id, points: "light", detail });
  };
  // Risk evidence: [signal id, plain reason, weight]. Turned into failing signals only when the score reaches the threshold.
  const risk: { id: string; detail: string; weight: number }[] = [];

  if (a === null) {
    fail("no_assessment", "no intake assessment");
  } else {
    if (a.level !== "light") fail("assessment_full", "the intake assessment chose full");
    else prove("assessment_small_reversible", "the intake assessment shows a small change that is easy to reverse");
    if (!a.smallSize) fail("assessment_not_small", "the intake assessment did not show a small change");
    if (!a.easyToReverse) fail("assessment_not_reversible", "the intake assessment did not show that the change is easy to reverse");
    if (a.riskyAreas.length > 0) risk.push({ id: "assessment_risky_areas", detail: "the intake assessment names a risky area", weight: RISK_WEIGHTS.assessmentAreas });
    if (a.declaredPaths.length === 0) fail("assessment_no_paths", "the intake assessment declares no files");
  }

  // Only an assumption flagged as touching a risky area counts; the plain `risky` tag means "look at this", not "this touches a risky area".
  if (prd.assumptions.some((x) => x.riskyArea === true)) risk.push({ id: "risky_assumption", detail: "an assumption in the plan touches a risky area", weight: RISK_WEIGHTS.areaAssumption });
  if (prd.scope !== "narrow") fail("scope_broad", "the request is broad");
  else prove("narrow_request", `the request is narrow: ${String(prd.acceptanceCriteria.length)} acceptance criteria, ${String(prd.inScope.length)} in-scope lines`);
  if (prd.acceptanceCriteria.length > limits.maxCriteria) fail("too_many_criteria", `more than ${String(limits.maxCriteria)} acceptance criteria`);
  if (prd.inScope.length > limits.maxInScope) fail("too_many_in_scope", `more than ${String(limits.maxInScope)} in-scope lines`);

  const prdText = [...prd.tldr, ...prd.inScope, ...prd.acceptanceCriteria, ...prd.constraints].join("\n");
  const keywords = riskyKeywordsIn(prdText);
  if (keywords.length > 0) {
    risk.push({ id: "risk_keyword", detail: `a risky-area keyword appears in the PRD ("${keywords[0] as string}")`, weight: Math.min(KEYWORD_WEIGHT_CAP, keywords.length * RISK_WEIGHTS.keyword) });
  }
  if (prd.constraints.some((c) => FULL_PROCESS_REQUEST.test(c))) fail("constraint_full_process", "a constraint asks for the full or risky process");

  const hardKeywords = hardKeywordsIn(prdText, input.hardKeywords ?? []);
  if (hardKeywords.length > 0) fail("hard_destructive", `the request names a destructive or data-migrating operation ("${hardKeywords[0] as string}")`);

  if (a !== null) {
    const patterns = [...BUILT_IN_RISKY_PATHS, ...input.riskyPaths];
    const extraHard = input.hardPaths ?? [];
    let outside = 0;
    let riskyPaths = 0;
    for (const path of a.declaredPaths) {
      if (escapesRepo(path)) {
        risk.push({ id: "path_escapes_repo", detail: "a declared path leaves the repository", weight: RISK_WEIGHTS.escapesRepo });
        continue;
      }
      const hard = matchRiskyPath(path, HARD_PATHS.secrets, caseInsensitive) !== null ? "hard_secrets"
        : matchRiskyPath(path, HARD_PATHS.migration, caseInsensitive) !== null ? "hard_migration"
        : matchRiskyPath(path, HARD_PATHS.ci, caseInsensitive) !== null ? "hard_ci"
        : matchRiskyPath(path, extraHard, caseInsensitive) !== null ? "hard_secrets"
        : null;
      if (hard !== null) {
        fail(hard, hard === "hard_secrets" ? "a declared path holds secrets or credentials (or is on the configured hard list)" : hard === "hard_migration" ? "a declared path is a data migration" : "a declared path is CI or release configuration");
      } else if (matchRiskyPath(path, patterns, caseInsensitive) !== null) {
        riskyPaths += 1;
      } else {
        outside += 1;
      }
    }
    if (riskyPaths > 0) risk.push({ id: "risky_path", detail: riskyPaths === 1 ? "a declared path is in a risky area" : `${String(riskyPaths)} declared paths are in risky areas`, weight: RISK_WEIGHTS.riskyPath });
    if (a.declaredPaths.length > SIZE_VERY_LARGE_PATHS) risk.push({ id: "size", detail: `the change touches ${String(a.declaredPaths.length)} declared paths`, weight: RISK_WEIGHTS.sizeVeryLarge });
    else if (a.declaredPaths.length > SIZE_LARGE_PATHS) risk.push({ id: "size", detail: `the change touches ${String(a.declaredPaths.length)} declared paths`, weight: RISK_WEIGHTS.sizeLarge });
    if (input.testEvidence === "none" && a.declaredPaths.length > 0) risk.push({ id: "no_tests", detail: "no tests were found for the area the change touches", weight: RISK_WEIGHTS.noTests });
    if (a.declaredPaths.length > 0 && outside === a.declaredPaths.length) {
      prove("paths_outside_risk", `${String(outside)} declared file path(s), none in a risky area`);
    }
  }

  const score = risk.reduce((sum, r) => sum + r.weight, 0);
  if (score >= LIGHT_RISK_THRESHOLD) {
    // The evidence is strong enough to choose full: each piece becomes a failing signal (keyed by its own id, so an acknowledgement names what it accepts).
    for (const r of risk) fail(r.id, r.detail);
    fail("risk_score", `the risk evidence adds up to ${String(score)} (threshold ${String(LIGHT_RISK_THRESHOLD)})`);
  }

  const level: ProcessLevel = failed.length === 0 ? "light" : "full";
  const signals = level === "light" ? evidence : failed;
  const reasons = [...new Set(signals.map((s) => s.detail))];
  return { level, reasons, signals, riskScore: score, riskFactors: [...new Set(risk.map((r) => r.detail))] };
}

/** A request for a level from the flag, config and the caller, with the acknowledgement that caller can give. */
export interface LevelRequest {
  /** `--level` (or the MCP `level`); null when none was given. */
  readonly flag: ProcessLevel | null;
  /** `process.level` from the config. */
  readonly config: "auto" | ProcessLevel;
  readonly acceptLightRisk: boolean;
  /** `plan`: the person approved the plan that showed the risk reasons (the default in `warn` mode and for the single confirmation). */
  readonly acknowledgedBy: "flag" | "mcp" | "plan";
  /** `level.lightRisk`. Absent = `warn`. */
  readonly lightRisk?: "warn" | "refuse";
}

export type LevelDecision =
  | {
      readonly ok: true;
      readonly level: ProcessLevel;
      readonly source: "classifier" | "config" | "flag";
      readonly acknowledgement: { readonly by: "flag" | "mcp" | "plan"; readonly signals: readonly string[] } | null;
      /** Risk reasons the person is shown at the confirmation (light chosen over, or despite, evidence of risk). Empty when there are none. */
      readonly riskNotes: readonly string[];
    }
  | {
      readonly ok: false;
      readonly message: string;
      readonly flagged: readonly string[];
      /** True when the refusal is from the hard list (or `level.lightRisk: "refuse"`), the plan is kept, and one confirmation continues it. */
      readonly hard: boolean;
      readonly riskNotes: readonly string[];
    };

/**
 * Picks the level in force. With `level.lightRisk: "warn"` (default) light over a classified full proceeds with the risk reasons attached, and approving the
 * plan accepts them; only the hard list is refused. With `"refuse"`, any flagged signal refuses light unless acknowledged. A refusal carries what a
 * caller needs to keep the plan and ask once. Full needs nothing. Pure.
 */
export function decideProcessLevel(classification: Classification, request: LevelRequest): LevelDecision {
  const requested = request.flag ?? (request.config === "auto" ? null : request.config);
  const source = request.flag !== null ? "flag" : requested !== null ? "config" : "classifier";
  const level: ProcessLevel = requested ?? classification.level;
  const notes = [...new Set([...(classification.riskFactors ?? [])])];
  if (level !== "light" || classification.level === "light") {
    return { ok: true, level, source, acknowledgement: null, riskNotes: level === "light" ? notes : [] };
  }
  const flaggedSignals = classification.signals.filter((s) => s.points === "full" && FLAGGED_SIGNAL_IDS.has(s.id));
  if (flaggedSignals.length === 0) return { ok: true, level, source, acknowledgement: null, riskNotes: notes };
  const flagged = flaggedSignals.map((s) => s.id);
  const reasons = [...new Set(flaggedSignals.map((s) => s.detail))];
  const mode = request.lightRisk ?? "warn";
  const hardSignals = flaggedSignals.filter((s) => isHardSignal(s.id));
  const refused = mode === "refuse" || hardSignals.length > 0;
  if (refused && !request.acceptLightRisk) {
    const which = mode === "refuse" && hardSignals.length === 0 ? "flagged as risky" : "on the hard list (secrets or credentials, destructive git or data migrations, CI or release configuration)";
    return {
      ok: false,
      flagged,
      hard: true,
      riskNotes: reasons,
      message: `Light is refused for this work because it is ${which}: ${reasons.join("; ")}. The plan is kept. Continue it as full, or confirm once to accept the risk (--accept-light-risk with --level light).`,
    };
  }
  // Warn mode, or an explicit acknowledgement: light proceeds. An explicit flag is recorded as such; approving the plan accepts a warning.
  return { ok: true, level, source, acknowledgement: { by: request.acceptLightRisk ? request.acknowledgedBy : "plan", signals: flagged }, riskNotes: reasons };
}

// ---- the task's grade: how difficult and big it is (docs/osa/TASK_GRADE.md) ----------------------------------------------------------
//
// Beside light/full, and never an input to it: risk decides light/full, difficulty decides the grade. Intake's model gives a grade and the facts behind it in
// its one reply; the rule below checks that grade against what the plan holds. A grade that is too high costs money, one that is too low a weaker plan that
// the person still reads before the build, so "large" needs the model AND support, and the code alone never makes a task large.

/** What code counts in the plan. */
export interface TaskCounts {
  readonly criteria: number;
  readonly inScope: number;
  /** Declared files (a glob counts once). 0 = not known. */
  readonly files: number;
  readonly scope: BabyPrd["scope"];
}

/** From these numbers on, a count is a sign of a large task. The kept plans of real multi-part requests have 17 to 38 criteria and 8 to 19 in-scope lines. */
export const GRADE_SIGNS = { criteria: 15, inScope: 8, files: 10, separateParts: 4, outsideServices: 2, unknowns: 3 } as const;
/** A plan within all of these is tiny, and a tiny plan is never large. */
export const GRADE_TINY = { criteria: 5, inScope: 3, files: 3 } as const;
/** The points "large" needs: one per sign, two for the unknowns, because finding the way is what a debate is for. */
export const GRADE_LARGE_POINTS = 2;

/** Why the grade is what it is. The record keeps the id. */
export const GRADE_REASONS = {
  supported: "",
  large_tiny_plan: "the AI said large, but the plan is tiny",
  large_unsupported: "the AI said large, but the numbers do not support it",
  small_raised: "the AI said small, but the plan holds more than that",
  counts_look_larger: "the plan looks larger than the AI's grade",
  no_ai_grade: "the AI gave no usable grade, so only the plan was counted",
} as const;
export type GradeReason = keyof typeof GRADE_REASONS;

const Count = z.number().int().min(0);
/** The grade as it is kept with the run: ids, numbers and fixed reasons; no text of the prompt or the model. */
export const TaskGradeRecord = z.strictObject({
  grade: z.enum(TASK_GRADES),
  /** What the model said, or null when it gave no usable grade. */
  ai_grade: z.enum(TASK_GRADES).nullable(),
  reason: z.enum(Object.keys(GRADE_REASONS) as [GradeReason, ...GradeReason[]]),
  counted: z.strictObject({ criteria: Count, in_scope: Count, files: Count, scope: z.enum(["narrow", "broad"]) }),
  /** The model's facts; null for one it did not give. */
  facts: z.strictObject({ separate_parts: Count.nullable(), unknowns: Count.nullable(), outside_services: Count.nullable(), code: z.enum(["new", "existing"]).nullable() }).nullable(),
});
export type TaskGradeRecord = z.infer<typeof TaskGradeRecord>;

/** The counts of a plan. Pure. */
export function countTask(prd: Pick<BabyPrd, "acceptanceCriteria" | "inScope" | "scope">, assessment: ProcessAssessment | null): TaskCounts {
  return { criteria: prd.acceptanceCriteria.length, inScope: prd.inScope.length, files: new Set(assessment?.declaredPaths ?? []).size, scope: prd.scope };
}

/** Settles the grade from the model's reply and the counts. Pure: no I/O, no model call. */
export function settleTaskGrade(reply: TaskGradeReply | null, counts: TaskCounts): TaskGradeRecord {
  const at = (n: number | null, from: number): number => (n !== null && n >= from ? 1 : 0);
  const counted = at(counts.criteria, GRADE_SIGNS.criteria) + at(counts.inScope, GRADE_SIGNS.inScope) + at(counts.files, GRADE_SIGNS.files) + (counts.scope === "broad" ? 1 : 0);
  const told = reply === null ? 0 : at(reply.separateParts, GRADE_SIGNS.separateParts) + at(reply.outsideServices, GRADE_SIGNS.outsideServices) + 2 * at(reply.unknowns, GRADE_SIGNS.unknowns);
  // Files that nobody named are not few files.
  const tiny = counts.scope === "narrow" && counts.criteria <= GRADE_TINY.criteria && counts.inScope <= GRADE_TINY.inScope && counts.files > 0 && counts.files <= GRADE_TINY.files;
  const settle = (): [TaskGrade, GradeReason] => {
    if (reply === null) return [tiny ? "small" : "medium", "no_ai_grade"];
    if (reply.grade === "large") return tiny ? ["medium", "large_tiny_plan"] : counted + told >= GRADE_LARGE_POINTS ? ["large", "supported"] : ["medium", "large_unsupported"];
    if (counted >= GRADE_LARGE_POINTS) return ["medium", "counts_look_larger"];
    return reply.grade === "small" && counted > 0 ? ["medium", "small_raised"] : [reply.grade, "supported"];
  };
  const [grade, reason] = settle();
  return {
    grade,
    ai_grade: reply?.grade ?? null,
    reason,
    counted: { criteria: counts.criteria, in_scope: counts.inScope, files: counts.files, scope: counts.scope },
    facts: reply === null ? null : { separate_parts: reply.separateParts, unknowns: reply.unknowns, outside_services: reply.outsideServices, code: reply.code },
  };
}

/** What the person asked for in this run about the spec discussion; it wins over `spec.discussion.enabled`. */
export const DISCUSSION_CHOICES = ["auto", "on", "off"] as const;
export type DiscussionChoice = (typeof DISCUSSION_CHOICES)[number];

/** The decision record: `.osa/runs/<run-id>/process-level.json`. */
export const ProcessLevelRecord = z.strictObject({
  schema_version: z.literal(1),
  run_id: z.uuid(),
  classified: z.enum(["light", "full"]),
  level: z.enum(["light", "full"]),
  source: z.enum(["classifier", "config", "flag", "gate"]),
  reasons: z.array(z.string()),
  signals: z.array(ProcessSignalSchema),
  acknowledgement: z.strictObject({ at: z.string().min(1), by: z.enum(["flag", "gate", "mcp", "plan"]), signals: z.array(z.string()) }).nullable(),
  /** The risk reasons shown at the plan confirmation (the evidence behind a light run over flagged work). Optional: absent on older records. */
  risk_notes: z.array(z.string()).optional(),
  /** Set when light was asked for and refused: the plan is kept, the level is full, and one confirmation (the acknowledgement) continues it as light. */
  light_refused: z.strictObject({ message: z.string().min(1), hard: z.boolean() }).optional(),
  limits: LightLimitsSchema.nullable(),
  /**
   * The intake's declared paths, the files a light build may touch. Optional: absent on records written before the risky-area check (Phase 5),
   * and such a record still parses.
   */
  declared_paths: z.array(z.string()).optional(),
  /**
   * The unresolved risky-area stop of a light phase: the phase, the paths that stopped it and when. Written when the phase stops at its check,
   * cleared when a carry-on resolves it (accepted, or carried on to full). Optional: absent on older records and when nothing is pending.
   */
  risk_stop: z.strictObject({ phase: z.number().int().min(1), paths: z.array(z.string()).min(1), at: z.string().min(1) }).optional(),
  /** The task's grade. Absent on older records and when none was asked for (the spec discussion is off). One that cannot be read counts as absent: a grade never stops a run. */
  task_grade: TaskGradeRecord.optional().catch(undefined),
  /** What the person said in this run about the spec discussion. Absent = nothing, so the config decides. */
  discussion_choice: z.enum(DISCUSSION_CHOICES).optional().catch(undefined),
  decided_at: z.string().min(1),
});
export type ProcessLevelRecord = z.infer<typeof ProcessLevelRecord>;

/** Builds the record for a decision. Pure. */
export function buildProcessLevelRecord(input: {
  readonly runId: string;
  readonly classification: Classification;
  readonly decision: Extract<LevelDecision, { ok: true }>;
  readonly limits: LightLimits;
  readonly declaredPaths?: readonly string[];
  readonly decidedAt: string;
  /** Light was asked for and refused: the record is full and keeps the refusal, so a later confirmation can switch it to light. */
  readonly refusal?: { readonly message: string; readonly hard: boolean; readonly riskNotes: readonly string[] };
  readonly taskGrade?: TaskGradeRecord;
  readonly discussionChoice?: DiscussionChoice;
}): ProcessLevelRecord {
  const { runId, classification, decision, limits, declaredPaths, decidedAt, refusal, taskGrade, discussionChoice } = input;
  const light = decision.level === "light";
  return {
    schema_version: 1,
    run_id: runId,
    classified: classification.level,
    level: decision.level,
    source: decision.source,
    reasons: [...classification.reasons],
    signals: classification.signals.map((s) => ({ id: s.id, points: s.points, detail: s.detail })),
    acknowledgement: decision.acknowledgement === null ? null : { at: decidedAt, by: decision.acknowledgement.by, signals: [...decision.acknowledgement.signals] },
    limits: light ? { ...limits } : null,
    ...(declaredPaths !== undefined ? { declared_paths: [...declaredPaths] } : {}),
    ...(decision.riskNotes.length > 0 ? { risk_notes: [...decision.riskNotes] } : refusal !== undefined ? { risk_notes: [...refusal.riskNotes] } : {}),
    ...(refusal !== undefined ? { light_refused: { message: refusal.message, hard: refusal.hard } } : {}),
    ...(taskGrade !== undefined ? { task_grade: taskGrade } : {}),
    ...(discussionChoice !== undefined ? { discussion_choice: discussionChoice } : {}),
    decided_at: decidedAt,
  };
}

/**
 * A level chosen at the approval gate (PHASE_6_SPEC.md, carry-over 4). `classified` stays as it was; light over flagged work needs the acknowledgement,
 * exactly as at the start. Returns the record to write, or the refusal. Pure.
 */
export function switchLevelAtGate(
  record: ProcessLevelRecord,
  request: { readonly level: ProcessLevel; readonly acceptLightRisk: boolean; readonly at: string; readonly limits: LightLimits; readonly lightRisk?: "warn" | "refuse" },
): { readonly ok: true; readonly record: ProcessLevelRecord } | { readonly ok: false; readonly message: string } {
  if (request.level === "full") {
    const { light_refused: _refused, ...kept } = record;
    return { ok: true, record: { ...kept, level: "full", source: "gate", limits: null } };
  }
  const classification: Classification = { level: record.classified, reasons: record.reasons, signals: record.signals, riskFactors: record.risk_notes ?? [] };
  const decision = decideProcessLevel(classification, { flag: "light", config: "auto", acceptLightRisk: request.acceptLightRisk, acknowledgedBy: "mcp", ...(request.lightRisk !== undefined ? { lightRisk: request.lightRisk } : {}) });
  if (!decision.ok) return { ok: false, message: decision.message };
  const acknowledgement = decision.acknowledgement === null ? null : { at: request.at, by: decision.acknowledgement.by, signals: [...decision.acknowledgement.signals] };
  const { light_refused: _refused, ...kept } = record;
  return { ok: true, record: { ...kept, level: "light", source: "gate", limits: { ...request.limits }, acknowledgement, ...(decision.riskNotes.length > 0 ? { risk_notes: [...decision.riskNotes] } : {}) } };
}

export function processLevelPath(repoDir: string, runId: string): string {
  return `${osaDir(repoDir)}/runs/${runId}/process-level.json`;
}

export type ProcessLevelRead =
  | { readonly kind: "absent" }
  | { readonly kind: "ok"; readonly record: ProcessLevelRecord }
  | { readonly kind: "unreadable"; readonly path: string; readonly message: string };

/** The run's decision record. A missing file is `absent` (the run is full); a file that cannot be read or does not validate is `unreadable`. */
export async function readProcessLevel(repoDir: string, runId: string): Promise<ProcessLevelRead> {
  const path = processLevelPath(repoDir, runId);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    return { kind: "unreadable", path, message: err instanceof Error ? err.message : String(err) };
  }
  try {
    const record = ProcessLevelRecord.parse(JSON.parse(text));
    if (record.run_id !== runId) return { kind: "unreadable", path, message: "the record belongs to another run" };
    return { kind: "ok", record };
  } catch (err) {
    return { kind: "unreadable", path, message: err instanceof Error ? err.message : String(err) };
  }
}

/** Writes the decision. Refuses to overwrite a file that exists but does not validate. */
export async function writeProcessLevel(repoDir: string, record: ProcessLevelRecord): Promise<void> {
  const existing = await readProcessLevel(repoDir, record.run_id);
  if (existing.kind === "unreadable") throw new Error(`${existing.path} exists but cannot be read (${existing.message}); it is not overwritten.`);
  await writeDurably(processLevelPath(repoDir, record.run_id), `${JSON.stringify(record, null, 2)}\n`);
}

/** Records what the person said about the spec discussion of a run whose plan is made. False when the run has no readable record. */
export async function writeDiscussionChoice(repoDir: string, runId: string, choice: DiscussionChoice): Promise<boolean> {
  const read = await readProcessLevel(repoDir, runId);
  if (read.kind !== "ok") return false;
  await writeProcessLevel(repoDir, { ...read.record, discussion_choice: choice });
  return true;
}

/** The person's word on the discussion that is kept with a run; undefined when there is none, or no readable record. */
export async function keptDiscussionChoice(repoDir: string, runId: string): Promise<DiscussionChoice | undefined> {
  const read = await readProcessLevel(repoDir, runId);
  return read.kind === "ok" ? read.record.discussion_choice : undefined;
}

/** The level a run is in force at: its record's level, or full when there is none. */
export function levelOf(record: ProcessLevelRecord | null): ProcessLevel {
  return record?.level ?? "full";
}

const SOURCE_TEXT: Record<ProcessLevelRecord["source"], string> = {
  classifier: "classifier",
  config: "config",
  flag: "--level flag",
  gate: "chosen at the gate",
};

/** The lines shown to the person: the level and source, up to five reasons, and the acknowledgement when one was given. Pure. */
export function describeProcessLevel(record: ProcessLevelRecord): { readonly summary: string; readonly reasons: readonly string[]; readonly acknowledgement: string | null } {
  const acknowledgement = record.acknowledgement === null ? null : record.acknowledgement.by === "plan" ? `light for flagged work; approving the plan accepts the risk (${record.acknowledgement.signals.join(", ")})` : `light for flagged work, acknowledged and recorded (${record.acknowledgement.by}; ${record.acknowledgement.signals.join(", ")})`;
  return {
    summary: `${record.level} (${SOURCE_TEXT[record.source]})`,
    reasons: record.reasons.slice(0, 5),
    acknowledgement,
  };
}

/** The risk reasons shown at the single confirmation, and what approving does. Empty when there are none. Pure. */
export function riskNoteLines(record: ProcessLevelRecord): string[] {
  const notes = record.risk_notes ?? [];
  if (record.light_refused !== undefined) {
    return [`**Light was not started:** ${record.light_refused.message}`, ...notes.map((n) => `  - ${n}`)];
  }
  if (record.level !== "light" || notes.length === 0) return [];
  return ["**Risk to confirm (a light run, so approving this plan accepts it):**", ...notes.map((n) => `  - ${n}`)];
}

/** The approval TL;DR lines for the process level. A run with no record is shown as full. Pure. */
export function processLevelTldrLines(record: ProcessLevelRecord | null): string[] {
  if (record === null) return ["**Process level:** full (no decision record, so this run keeps the full process)"];
  const described = describeProcessLevel(record);
  return [
    `**Process level:** ${described.summary}`,
    ...described.reasons.map((reason) => `  - ${reason}`),
    ...(described.acknowledgement !== null ? [`**Acknowledgement:** ${described.acknowledgement}`] : []),
    ...riskNoteLines(record),
  ];
}

/** Sizes the research plan for a light run: the first N free items and documentation targets in plan order; cuts are warnings, never additions. Pure. */
export function capLightResearch(prd: BabyPrd, limits: LightLimits): { readonly prd: BabyPrd; readonly warnings: readonly string[] } {
  const plan = prd.researchPlan;
  const warnings: string[] = [];
  const items = plan.items.length > limits.maxResearchItems ? plan.items.slice(0, limits.maxResearchItems) : plan.items;
  if (items.length < plan.items.length) warnings.push(`Light run: research cut to ${String(items.length)} of ${String(plan.items.length)} free items (process.light.maxResearchItems).`);
  const docsTargets = plan.docsTargets.length > limits.maxDocsTargets ? plan.docsTargets.slice(0, limits.maxDocsTargets) : plan.docsTargets;
  if (docsTargets.length < plan.docsTargets.length) warnings.push(`Light run: research cut to ${String(docsTargets.length)} of ${String(plan.docsTargets.length)} documentation targets (process.light.maxDocsTargets).`);
  return { prd: { ...prd, researchPlan: { ...plan, items, docsTargets } }, warnings };
}
