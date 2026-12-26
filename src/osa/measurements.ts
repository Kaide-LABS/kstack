// The per-run measurement record (`.osa/runs/<id>/measurements.json`). A fail-soft side channel: nothing here decides a
// phase, a gate or a verdict, and a failed write never fails the build. It holds no prompt text, secret values or test
// output; agent self-reports keep only enum and number values.

import { lstat, readFile } from "node:fs/promises";
import { z } from "zod";
import type { TurnLedgerEntry } from "../dispatch/turn-ledger.ts";
import { TURN_STATES, writeDurably } from "../dispatch/turn-ledger.ts";
import { ProviderIdSchema } from "../domain/run.ts";
import { measurementsPath } from "../util/paths.ts";
import { SUITE_RESULTS } from "./suite-results.ts";

export const NOT_OBSERVABLE = [
  "How many test runs agents make inside their provider sessions, and their results: only the agents' own optional reports are available (agent_reported_test_runs), and OSA does not verify them.",
  "How a turn's wall time divides between waiting for the model and running tools or commands inside the provider.",
  "Time a provider spends queued or rate-limited on its own side.",
  "Work done before this measurement record existed (runs started by an older OSA version) and time between OSA processes (for example while a run waited to be carried on).",
] as const;

export const MEASUREMENT_SESSION_KINDS = ["new", "from_draft", "from_spec", "resume_build"] as const;
export type MeasurementSessionKind = (typeof MEASUREMENT_SESSION_KINDS)[number];

export const MEASUREMENT_STAGES = ["intake", "research", "spec", "gate", "baseline", "build", "application", "summary"] as const;
export type MeasurementStage = (typeof MEASUREMENT_STAGES)[number];

/** The `FailureKind` values from `src/dispatch/failure-kind.ts`. A ledger failure kind outside this list is stored as null. */
export const KNOWN_FAILURE_KINDS = ["timeout", "stalled", "ceiling", "cli_missing", "auth", "network", "rate_limit", "model_missing", "malformed_output", "nonzero_exit"] as const;

const RESULTS_THAT_NEED_A_COMMIT = ["passed", "flaky", "failed", "timed_out", "cancelled"] as const;
const REPORT_SCOPES = ["targeted", "full", "unknown"] as const;
const REPORT_RESULTS = ["passed", "failed", "unknown"] as const;

const TESTED_COMMIT = /^[0-9a-f]{40,64}$/;
const STARTING_COMMIT = /^[0-9a-f]{40,64}$/;
const MAX_AGENT_REPORT_BYTES = 65_536;
const MAX_AGENT_REPORT_ITEMS = 50;
const MAX_REPORT_DURATION_SECONDS = 86_400;

const Iso = z.iso.datetime();

const Session = z.strictObject({ started_at: Iso, kind: z.enum(MEASUREMENT_SESSION_KINDS) });

const Environment = z.strictObject({
  platform: z.string(),
  arch: z.string(),
  node_version: z.string(),
  git_version: z.string().nullable(),
  osa_version: z.string().nullable(),
  cpu_count: z.number().int().nonnegative(),
});

const Seats = z.strictObject({
  executor_providers: z.tuple([ProviderIdSchema, ProviderIdSchema]),
  seat_models: z.tuple([z.string().nullable(), z.string().nullable()]),
  builder_model: z.string().nullable(),
  reviewer_model: z.string().nullable(),
});

const OsaProcess = z.strictObject({
  level: z.enum(["full", "light"]),
  per_phase_full_suite: z.boolean(),
  parallel_parts: z.boolean(),
});

const Stage = z.strictObject({
  stage: z.enum(MEASUREMENT_STAGES),
  started_at: Iso,
  ended_at: Iso.nullable(),
  wall_ms: z.number().nonnegative().nullable(),
  outcome: z.enum(["ok", "stopped"]).nullable(),
});

const PhaseSpan = z.strictObject({
  phase: z.number().int().min(1),
  phase_run_id: z.uuid(),
  resumed: z.boolean(),
  started_at: Iso,
  dispatch_ended_at: Iso.nullable(),
  dispatch_wall_ms: z.number().nonnegative().nullable(),
  ended_at: Iso.nullable(),
  wall_ms: z.number().nonnegative().nullable(),
  ok: z.boolean().nullable(),
  exit_code: z.number().int().nullable(),
});

/** Timestamps are copied from the ledger unchecked, so an unparseable one is kept and only its wall time is null. */
const Turn = z.strictObject({
  phase: z.number().int().min(1),
  phase_run_id: z.uuid(),
  turn_index: z.number().int().nonnegative(),
  slot_index: z.number().int().nonnegative(),
  archetype: z.enum(["executor", "reviewer"]),
  provider: ProviderIdSchema,
  state: z.enum(TURN_STATES),
  failure_kind: z.enum(KNOWN_FAILURE_KINDS).nullable(),
  started_at: z.string().min(1),
  ended_at: z.string().nullable(),
  wall_ms: z.number().nonnegative().nullable(),
});

const SuiteRunFields = {
  id: z.string().min(1),
  kind: z.enum(["baseline", "phase"]),
  phase: z.number().int().nonnegative(),
  phase_run_id: z.uuid().nullable(),
  tested_commit: z.string().regex(TESTED_COMMIT).nullable(),
  result: z.enum(SUITE_RESULTS),
  duration_ms: z.number().nonnegative().nullable(),
  started_at: Iso,
  stale: z.boolean(),
};

function suiteRunIsConsistent(run: { result: (typeof SUITE_RESULTS)[number]; tested_commit: string | null; duration_ms: number | null }): boolean {
  if (!(RESULTS_THAT_NEED_A_COMMIT as readonly string[]).includes(run.result)) return true;
  return run.tested_commit !== null && run.duration_ms !== null;
}

const SUITE_RUN_CONSISTENCY_MESSAGE = "passed, failed, timed_out and cancelled runs need tested_commit and duration_ms";

/** Input to `MeasurementRecorder.recordSuiteRun`; the `source` label is added by the recorder. */
const SuiteRunInput = z.strictObject(SuiteRunFields).refine(suiteRunIsConsistent, SUITE_RUN_CONSISTENCY_MESSAGE);
export type SuiteRunInput = z.infer<typeof SuiteRunInput>;

const OsaSuiteRun = z
  .strictObject({ source: z.literal("osa"), ...SuiteRunFields })
  .refine(suiteRunIsConsistent, SUITE_RUN_CONSISTENCY_MESSAGE);
export type OsaSuiteRun = z.infer<typeof OsaSuiteRun>;

const AgentTestReportStatus = z.enum(["present", "absent", "unreadable"]);

const AgentTestReport = z.strictObject({
  phase: z.number().int().min(1),
  phase_run_id: z.uuid(),
  turn_index: z.number().int().nonnegative(),
  status: AgentTestReportStatus,
});

const AgentReportedTestRun = z.strictObject({
  source: z.literal("agent-reported"),
  phase: z.number().int().min(1),
  phase_run_id: z.uuid(),
  turn_index: z.number().int().nonnegative(),
  scope: z.enum(REPORT_SCOPES),
  result: z.enum(REPORT_RESULTS),
  duration_ms: z.number().nonnegative().nullable(),
});

export const MeasurementRecord = z.strictObject({
  schema_version: z.literal(1),
  osa_run_id: z.uuid(),
  created_at: Iso,
  updated_at: Iso,
  /** HEAD when the run started. Optional so records written before this field existed still load. */
  starting_commit: z.string().regex(STARTING_COMMIT).nullable().optional(),
  sessions: z.array(Session),
  environment: Environment.nullable(),
  seats: Seats.nullable(),
  osa_process: OsaProcess,
  stages: z.array(Stage),
  phases: z.array(PhaseSpan),
  turns: z.array(Turn),
  osa_suite_runs: z.array(OsaSuiteRun),
  /** Byte sizes of each phase spec (phase 1 from the spec stage, later ones at the reviewer-time check). Optional so older records still load. */
  spec_sizes: z.array(z.strictObject({ phase: z.number().int().min(1), bytes: z.number().int().nonnegative() })).optional(),
  /** The run's process level and where it came from (PHASE_5_SPEC.md, B2); absent means a run from before it was recorded, which is full. */
  process_level: z.strictObject({ level: z.enum(["light", "full"]), classified: z.enum(["light", "full"]), source: z.enum(["classifier", "config", "flag", "gate"]) }).optional(),
  agent_test_reports: z.array(AgentTestReport),
  agent_reported_test_runs: z.array(AgentReportedTestRun),
  not_observable: z
    .array(z.string())
    .refine((list) => list.length === NOT_OBSERVABLE.length && list.every((text, i) => text === NOT_OBSERVABLE[i]), "not_observable must equal NOT_OBSERVABLE"),
});
export type MeasurementRecord = z.infer<typeof MeasurementRecord>;
export type MeasurementEnvironment = z.infer<typeof Environment>;
export type MeasurementSeats = z.infer<typeof Seats>;
export type MeasurementTurn = z.infer<typeof Turn>;
export type AgentTestRun = z.infer<typeof AgentReportedTestRun>;

export interface ParsedAgentTestReport {
  readonly status: "present" | "unreadable";
  readonly runs: readonly Omit<AgentTestRun, "source" | "phase" | "phase_run_id" | "turn_index">[];
}

export interface AgentTestReportRead {
  readonly status: "present" | "absent" | "unreadable";
  readonly runs: readonly Omit<AgentTestRun, "source" | "phase" | "phase_run_id" | "turn_index">[];
}

export interface MeasurementDeps {
  readonly now?: () => Date;
  readonly write?: (absPath: string, content: string) => Promise<void>;
  readonly read?: (absPath: string) => Promise<string>;
  readonly onFailure?: (message: string) => void;
}

interface ResolvedDeps {
  readonly now: () => Date;
  readonly write: (absPath: string, content: string) => Promise<void>;
  readonly read: (absPath: string) => Promise<string>;
  readonly onFailure: (message: string) => void;
}

function resolveDeps(deps: MeasurementDeps): ResolvedDeps {
  return {
    now: deps.now ?? (() => new Date()),
    write: deps.write ?? writeDurably,
    read: deps.read ?? ((absPath) => readFile(absPath, "utf8")),
    onFailure: deps.onFailure ?? (() => undefined),
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ENOENT";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function wallMs(startedAt: string, endedAt: string | null): number | null {
  if (endedAt === null) return null;
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

function knownFailureKind(kind: string | null): (typeof KNOWN_FAILURE_KINDS)[number] | null {
  return kind !== null && (KNOWN_FAILURE_KINDS as readonly string[]).includes(kind) ? (kind as (typeof KNOWN_FAILURE_KINDS)[number]) : null;
}

function freshRecord(osaRunId: string, kind: MeasurementSessionKind, startedAt: string): MeasurementRecord {
  return {
    schema_version: 1,
    osa_run_id: osaRunId,
    created_at: startedAt,
    updated_at: startedAt,
    sessions: [{ started_at: startedAt, kind }],
    environment: null,
    seats: null,
    osa_process: { level: "full", per_phase_full_suite: false, parallel_parts: false },
    stages: [],
    phases: [],
    turns: [],
    osa_suite_runs: [],
    agent_test_reports: [],
    agent_reported_test_runs: [],
    not_observable: [...NOT_OBSERVABLE],
  };
}

export function turnsFromLedger(entries: readonly TurnLedgerEntry[]): MeasurementTurn[] {
  return entries.map((entry) => ({
    phase: entry.phase,
    phase_run_id: entry.phase_run_id,
    turn_index: entry.turn_index,
    slot_index: entry.slot_index,
    archetype: entry.archetype,
    provider: entry.provider,
    state: entry.state,
    failure_kind: knownFailureKind(entry.failure_kind),
    started_at: entry.started_at,
    ended_at: entry.ended_at,
    wall_ms: wallMs(entry.started_at, entry.ended_at),
  }));
}

function reportDurationMs(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_REPORT_DURATION_SECONDS
    ? Math.round(value * 1000)
    : null;
}

function reportEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: "unknown"): T | typeof fallback {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

const UNREADABLE_REPORT: ParsedAgentTestReport = { status: "unreadable", runs: [] };

export function parseAgentTestReport(text: string): ParsedAgentTestReport {
  if (text.length > MAX_AGENT_REPORT_BYTES) return { status: "unreadable", runs: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { status: "unreadable", runs: [] };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.test_runs)) return { status: "unreadable", runs: [] };
  const runs = parsed.test_runs
    .slice(0, MAX_AGENT_REPORT_ITEMS)
    .filter(isRecord)
    .map((item) => ({
      scope: reportEnum(item.scope, ["targeted", "full"] as const, "unknown"),
      result: reportEnum(item.result, ["passed", "failed"] as const, "unknown"),
      duration_ms: reportDurationMs(item.duration_seconds),
    }));
  return { status: "present", runs };
}

export async function readAgentTestReport(absPath: string): Promise<AgentTestReportRead> {
  try {
    const info = await lstat(absPath);
    if (!info.isFile() || info.size > MAX_AGENT_REPORT_BYTES) return UNREADABLE_REPORT;
    return parseAgentTestReport(await readFile(absPath, "utf8"));
  } catch (err) {
    return isNotFound(err) ? { status: "absent", runs: [] } : UNREADABLE_REPORT;
  }
}

export class MeasurementRecorder {
  readonly path: string;
  lastError: string | null = null;
  disabled = false;
  private failureReported = false;
  private chain: Promise<void> = Promise.resolve();
  private record: MeasurementRecord | null;
  private readonly deps: ResolvedDeps;

  private constructor(path: string, record: MeasurementRecord | null, deps: ResolvedDeps) {
    this.path = path;
    this.record = record;
    this.deps = deps;
  }

  static async open(repoDir: string, osaRunId: string, sessionKind: MeasurementSessionKind, deps: MeasurementDeps = {}): Promise<MeasurementRecorder> {
    const resolved = resolveDeps(deps);
    const path = measurementsPath(repoDir, osaRunId);
    const startedAt = resolved.now().toISOString();

    let text: string;
    try {
      text = await resolved.read(path);
    } catch (err) {
      if (isNotFound(err)) return new MeasurementRecorder(path, freshRecord(osaRunId, sessionKind, startedAt), resolved);
      return MeasurementRecorder.unusable(path, `the existing file could not be read (${errorMessage(err)}); it was left unchanged`, resolved);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return MeasurementRecorder.unusable(path, "the existing file is not valid JSON; it was left unchanged", resolved);
    }
    const checked = MeasurementRecord.safeParse(parsed);
    if (!checked.success) {
      return MeasurementRecorder.unusable(path, "the existing file does not match the measurement schema; it was left unchanged", resolved);
    }
    const record = checked.data;
    record.sessions.push({ started_at: startedAt, kind: sessionKind });
    return new MeasurementRecorder(path, record, resolved);
  }

  private static unusable(path: string, reason: string, deps: ResolvedDeps): MeasurementRecorder {
    const recorder = new MeasurementRecorder(path, null, deps);
    recorder.disabled = true;
    recorder.fail(reason);
    return recorder;
  }

  private fail(message: string): void {
    this.lastError = message;
    if (this.failureReported) return;
    this.failureReported = true;
    try {
      this.deps.onFailure(message);
    } catch {
      // The notification is best-effort; the recorder must stay fail-soft.
    }
  }

  private async persist(): Promise<void> {
    const record = this.record;
    if (record === null) return;
    try {
      await this.deps.write(this.path, `${JSON.stringify(MeasurementRecord.parse(record), null, 2)}\n`);
    } catch (err) {
      this.fail(`could not write the measurement record (${errorMessage(err)})`);
    }
  }

  private update(change: (draft: MeasurementRecord) => boolean): Promise<void> {
    const current = this.record;
    if (current === null) return this.chain;
    const draft: MeasurementRecord = structuredClone(current);
    if (!change(draft)) return this.chain;
    draft.updated_at = this.deps.now().toISOString();
    const checked = MeasurementRecord.safeParse(draft);
    if (!checked.success) {
      this.lastError = "a measurement update was rejected because it did not match the schema";
      return this.chain;
    }
    this.record = checked.data;
    this.chain = this.chain.then(() => this.persist());
    return this.chain;
  }

  flush(): Promise<void> {
    return this.chain;
  }

  setEnvironment(environment: MeasurementEnvironment): Promise<void> {
    return this.update((draft) => {
      draft.environment = environment;
      return true;
    });
  }

  setStartingCommit(sha: string): Promise<void> {
    return this.update((draft) => {
      if (draft.starting_commit !== undefined) return false;
      draft.starting_commit = sha;
      return true;
    });
  }

  /** True when OSA runs the full test suite once per code state for each phase (a suite gate is in use). */
  setPerPhaseFullSuite(value: boolean): Promise<void> {
    return this.update((draft) => {
      if (draft.osa_process.per_phase_full_suite === value) return false;
      draft.osa_process.per_phase_full_suite = value;
      return true;
    });
  }

  recordSpecSize(phase: number, bytes: number): Promise<void> {
    return this.update((draft) => {
      const sizes = draft.spec_sizes ?? [];
      if (sizes.some((size) => size.phase === phase && size.bytes === bytes)) return false;
      draft.spec_sizes = [...sizes.filter((size) => size.phase !== phase), { phase, bytes }].sort((a, b) => a.phase - b.phase);
      return true;
    });
  }

  setProcessLevel(level: { readonly level: "light" | "full"; readonly classified: "light" | "full"; readonly source: "classifier" | "config" | "flag" | "gate" }): Promise<void> {
    return this.update((draft) => {
      draft.process_level = { level: level.level, classified: level.classified, source: level.source };
      return true;
    });
  }

  setSeats(seats: MeasurementSeats): Promise<void> {
    return this.update((draft) => {
      draft.seats = seats;
      return true;
    });
  }

  startStage(stage: MeasurementStage): Promise<void> {
    return this.update((draft) => {
      draft.stages.push({ stage, started_at: this.deps.now().toISOString(), ended_at: null, wall_ms: null, outcome: null });
      return true;
    });
  }

  endStage(stage: MeasurementStage, outcome: "ok" | "stopped"): Promise<void> {
    return this.update((draft) => {
      const span = draft.stages.findLast((s) => s.stage === stage && s.ended_at === null);
      if (span === undefined) return false;
      span.ended_at = this.deps.now().toISOString();
      span.wall_ms = wallMs(span.started_at, span.ended_at);
      span.outcome = outcome;
      return true;
    });
  }

  startPhase(phase: number, phaseRunId: string, resumed: boolean): Promise<void> {
    return this.update((draft) => {
      draft.phases.push({
        phase,
        phase_run_id: phaseRunId,
        resumed,
        started_at: this.deps.now().toISOString(),
        dispatch_ended_at: null,
        dispatch_wall_ms: null,
        ended_at: null,
        wall_ms: null,
        ok: null,
        exit_code: null,
      });
      return true;
    });
  }

  phaseDispatchEnded(phase: number, phaseRunId: string, ok: boolean, exitCode: number | null): Promise<void> {
    return this.update((draft) => {
      const span = draft.phases.findLast((p) => p.phase === phase && p.phase_run_id === phaseRunId && p.ended_at === null);
      if (span === undefined) return false;
      const endedAt = this.deps.now().toISOString();
      span.dispatch_ended_at = endedAt;
      span.dispatch_wall_ms = wallMs(span.started_at, endedAt);
      span.ok = ok;
      span.exit_code = exitCode;
      return true;
    });
  }

  endPhase(phase: number, phaseRunId: string): Promise<void> {
    return this.update((draft) => {
      const span = draft.phases.findLast((p) => p.phase === phase && p.phase_run_id === phaseRunId && p.ended_at === null);
      if (span === undefined) return false;
      span.ended_at = this.deps.now().toISOString();
      span.wall_ms = wallMs(span.started_at, span.ended_at);
      return true;
    });
  }

  syncTurns(entries: readonly TurnLedgerEntry[]): Promise<void> {
    return this.update((draft) => {
      draft.turns = turnsFromLedger(entries);
      return true;
    });
  }

  recordAgentReport(phase: number, phaseRunId: string, turnIndex: number, parsed: AgentTestReportRead): Promise<void> {
    return this.update((draft) => {
      const sameTurn = (x: { phase_run_id: string; turn_index: number }): boolean => x.phase_run_id === phaseRunId && x.turn_index === turnIndex;
      const existing = draft.agent_test_reports.find(sameTurn);
      if (existing === undefined) {
        draft.agent_test_reports.push({ phase, phase_run_id: phaseRunId, turn_index: turnIndex, status: parsed.status });
      } else {
        existing.status = parsed.status;
      }
      draft.agent_reported_test_runs = [
        ...draft.agent_reported_test_runs.filter((run) => !sameTurn(run)),
        ...parsed.runs.map((run) => ({
          source: "agent-reported" as const,
          phase,
          phase_run_id: phaseRunId,
          turn_index: turnIndex,
          scope: run.scope,
          result: run.result,
          duration_ms: run.duration_ms,
        })),
      ];
      return true;
    });
  }

  recordSuiteRun(entry: SuiteRunInput): Promise<void> {
    if (this.record === null) return this.chain;
    const checked = SuiteRunInput.safeParse(entry);
    if (!checked.success) {
      this.lastError = `a suite run was not recorded: ${SUITE_RUN_CONSISTENCY_MESSAGE} (or the entry is malformed)`;
      return this.chain;
    }
    const input = checked.data;
    return this.update((draft) => {
      const existing = draft.osa_suite_runs.find((run) => run.id === input.id);
      if (existing === undefined) {
        draft.osa_suite_runs.push({ source: "osa", ...input });
        return true;
      }
      const unchanged =
        existing.kind === input.kind &&
        existing.phase === input.phase &&
        existing.phase_run_id === input.phase_run_id &&
        existing.tested_commit === input.tested_commit &&
        existing.result === input.result &&
        existing.duration_ms === input.duration_ms &&
        existing.started_at === input.started_at;
      if (!unchanged) {
        this.lastError = `suite run ${input.id} already has different data; only its stale flag may change`;
        return false;
      }
      existing.stale = input.stale;
      return true;
    });
  }
}
