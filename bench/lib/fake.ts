// The fake executor: builds a task without any model. It copies the task's reference solution into a fresh folder and writes a synthetic
// measurement record and event log in the same files and formats a real OSA run writes, so the same reader (measure.ts) and the same acceptance
// and test runs are used for fake and real runs. Its timings and token counts are SYNTHETIC (seeded from the task, variant and repeat); they only
// show that the harness works. A fake run says nothing about the swarm.

import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { balanceReport, type PartBalanceInput } from "../../src/dispatch/part-balance.ts";
import { NOT_OBSERVABLE, MeasurementRecord } from "../../src/osa/measurements.ts";
import { taskUnits } from "./tasks.ts";
import type { TaskDef, Variant } from "./types.ts";

export const FAKE_PROFILES = ["typical", "token-heavy", "defect", "no-engage"] as const;
export type FakeProfile = (typeof FAKE_PROFILES)[number];

const BASE = Date.parse("2026-01-01T00:00:00.000Z");
const iso = (ms: number): string => new Date(BASE + ms).toISOString();

/** A number in [0, 1) from the text; the same text gives the same number on every machine. */
export function seeded(text: string): number {
  return createHash("sha256").update(text).digest().readUInt32BE(0) / 2 ** 32;
}

/**
 * THE FAKE COST MODEL FOR EXTRA PARTS. A swarm of 2 parts is the baseline (its cost is in `setup`, `combine`, the review and the 1.05 token factor below).
 * Every part beyond the second is charged what a real part costs, so more parts never look free:
 *  - its builder reads the whole spec first: +{@link PART_SPEC_READ_MS} ms on that builder's span (and a fixed {@link PART_SETUP_MS} ms to set up its own copy),
 *  - the combine step merges one more part: +{@link PART_COMBINE_MS} ms,
 *  - the reviewer checks one more part: +{@link PART_REVIEW_MS} ms,
 *  - tokens: +{@link PART_TOKEN_FRACTION} of the task's sequential tokens (spec read and review), per extra part.
 * The builder work itself is still split evenly, so the total build work is the same; only the fixed costs grow with the part count.
 */
export const PART_SPEC_READ_MS = 8_000;
export const PART_SETUP_MS = 4_000;
export const PART_COMBINE_MS = 2_500;
export const PART_REVIEW_MS = 6_000;
export const PART_TOKEN_FRACTION = 0.04;

export interface FakeTimes {
  readonly builderMs: readonly [number, number];
  readonly reviewMs: number;
  readonly tokens: number;
}

/** Synthetic times and tokens for one run; paired runs of the same task and repeat share their builder and review times. */
export function fakeTimes(task: TaskDef, repeat: number, seed: string): FakeTimes {
  const j = (k: string): number => seeded(`${seed}|${task.id}|${String(repeat)}|${k}`);
  return {
    builderMs: [60_000 + Math.round(j("a") * 10_000), 60_000 + Math.round(j("b") * 10_000)],
    reviewMs: 40_000 + Math.round(j("r") * 8_000),
    tokens: Math.round(task.estimate.sequentialTokens * (0.9 + j("t") * 0.2)),
  };
}

export interface FakeRunOptions {
  readonly task: TaskDef;
  readonly variant: Variant;
  readonly repeat: number;
  readonly profile: FakeProfile;
  readonly seed: string;
  readonly repoDir: string;
  /** The swarm's part limit (build.parallel.maxParts); default 2. The fake swarm makes as many parts as that, up to the task's independent units. */
  readonly maxParts?: number;
  /** What the fake planner decides: the number of parts of a swarm run, at most `maxParts`. Absent: as many as the limit and the task's units allow. */
  readonly fakeParts?: number;
  /** Scales the builder work (both builders' times) to model a small task, where the fixed cost of each part weighs more. Default 1; used by tests only. */
  readonly workScale?: number;
}

/** Fills `repoDir` with the fixture plus the reference solution, and writes the run's record and events. Returns the run id. */
export async function fakeBuild(o: FakeRunOptions): Promise<string> {
  const { task, variant, repoDir, profile } = o;
  await cp(join(task.dir, "fixture"), repoDir, { recursive: true });
  await cp(join(task.dir, "reference"), repoDir, { recursive: true });
  if (variant === "swarm" && profile === "defect") {
    // The swarm "loses" the second part's source file: its acceptance checks fail, the sequential run's pass.
    const lost = task.parts[1]?.files.find((f) => f.startsWith("src/"));
    if (lost !== undefined) await rm(join(repoDir, lost), { force: true });
  }
  const t = fakeTimes(task, o.repeat, o.seed);
  const limit = o.maxParts ?? 2;
  const nParts = variant === "swarm" && profile !== "no-engage" ? (o.fakeParts !== undefined ? Math.min(o.fakeParts, limit) : Math.min(limit, taskUnits(task).length)) : 0;
  const swarmRuns = nParts >= 2;
  const setup = 3_000;
  const combine = 5_000;
  const scale = o.workScale ?? 1;
  const [wa, wb] = [Math.round(t.builderMs[0] * scale), Math.round(t.builderMs[1] * scale)];
  const stagesBefore = 35_000;
  const buildStart = stagesBefore;
  // Builder spans: two for a sequential build (one after the other) and for a two-part swarm (side by side); more parts share the same total work.
  const extraParts = Math.max(0, nParts - 2);
  const partFixedMs = extraParts > 0 ? PART_SPEC_READ_MS + PART_SETUP_MS : 0;
  const partMs = (i: number): number => partFixedMs + (nParts === 2 ? (i === 0 ? wa : wb) : Math.round(((wa + wb) / nParts) * (0.9 + 0.2 * seeded(`${o.seed}|${task.id}|${String(o.repeat)}|part${String(i)}`))));
  let builders: [number, number][];
  let r: [number, number];
  if (swarmRuns) {
    builders = Array.from({ length: nParts }, (_, i) => [buildStart + setup, buildStart + setup + partMs(i)] as [number, number]);
    const joined = Math.max(...builders.map((x) => x[1])) + combine + extraParts * PART_COMBINE_MS;
    r = [joined, joined + t.reviewMs + extraParts * PART_REVIEW_MS];
  } else {
    const a: [number, number] = [buildStart, buildStart + wa];
    const b: [number, number] = [a[1], a[1] + wb];
    builders = [a, b];
    r = [b[1], b[1] + t.reviewMs];
  }
  const buildEnd = r[1];
  const tokenFactor = variant === "swarm" ? (profile === "token-heavy" ? 1.4 : 1.05) : 1;
  const tokens = Math.round(t.tokens * (tokenFactor + (swarmRuns ? Math.max(0, nParts - 2) * PART_TOKEN_FRACTION : 0)));
  const runId = randomUUID();
  const phaseRun = randomUUID();
  const stage = (name: string, from: number, to: number) => ({ stage: name, started_at: iso(from), ended_at: iso(to), wall_ms: to - from, outcome: "ok" as const });
  const turn = (slot: number, archetype: "executor" | "reviewer", provider: string, span: [number, number]) => ({
    phase: 1,
    phase_run_id: phaseRun,
    turn_index: 0,
    slot_index: slot,
    archetype,
    provider,
    state: "completed" as const,
    failure_kind: null,
    started_at: iso(span[0]),
    ended_at: iso(span[1]),
    wall_ms: span[1] - span[0],
  });
  const record = MeasurementRecord.parse({
    schema_version: 1,
    osa_run_id: runId,
    created_at: iso(0),
    updated_at: iso(buildEnd + 3_000),
    starting_commit: null,
    sessions: [{ started_at: iso(0), kind: "new" }],
    environment: null,
    seats: null,
    osa_process: { level: "full", per_phase_full_suite: true, parallel_parts: variant === "swarm" },
    stages: [stage("intake", 0, 5_000), stage("research", 5_000, 15_000), stage("spec", 15_000, stagesBefore), stage("build", buildStart, buildEnd), stage("summary", buildEnd, buildEnd + 3_000)],
    phases: [{ phase: 1, phase_run_id: phaseRun, resumed: false, started_at: iso(buildStart), dispatch_ended_at: iso(buildEnd), dispatch_wall_ms: buildEnd - buildStart, ended_at: iso(buildEnd), wall_ms: buildEnd - buildStart, ok: true, exit_code: 0 }],
    turns: [...builders.map((span, i) => turn(i, "executor", i % 2 === 0 ? "codex-cli" : "claude-code", span)), turn(builders.length, "reviewer", "claude-code", r)],
    osa_suite_runs: [],
    agent_test_reports: [],
    agent_reported_test_runs: [],
    not_observable: [...NOT_OBSERVABLE],
  });
  const runDir = join(repoDir, ".osa", "runs", runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, "measurements.json"), JSON.stringify(record, null, 2));
  const event = { schema_version: 1, at: iso(buildEnd), run_id: runId, event: "token_breakdown", data: { scope: "run", total: tokens, reported: { inputTokens: Math.round(tokens * 0.8), outputTokens: Math.round(tokens * 0.2), cacheReadTokens: 0, cacheCreationTokens: 0 } } };
  const balance = { schema_version: 1, at: iso(buildEnd), run_id: runId, event: "parts_balance", data: { phase: 1, ...balanceReport(builders.map((span, i) => fakePartRow(i, span))) } };
  await writeFile(join(runDir, "events.jsonl"), [...(swarmRuns ? [balance] : []), event].map((e) => `${JSON.stringify(e)}\n`).join(""));
  if (swarmRuns) await writePartRecords(runDir, runId, phaseRun, builders);
  return runId;
}

/** What the harness records about one fake part: its one builder turn had a slot and a process for the whole of `span`. */
function fakePartRow(i: number, span: readonly [number, number]): PartBalanceInput {
  const [from, to] = [BASE + span[0], BASE + span[1]];
  return { part: `p1-${String.fromCharCode(97 + i)}`, state: "built", size: null, startedAt: from, endedAt: to, builderStartedAt: from, reviewMs: null, builderTurns: [{ turn_index: 0, slot_granted_at: iso(span[0]), process_ended_at: iso(span[1]) }] };
}

/** The parts index and each part's executor hand-over record, in the shape a real swarm run leaves them (`parts.json`, `parts/<name>/handoff/1/`). */
async function writePartRecords(runDir: string, runId: string, phaseRun: string, builders: readonly [number, number][]): Promise<void> {
  const entries = builders.map((_, i) => {
    const letter = String.fromCharCode(65 + i);
    return { phase: 1, part: letter, name: `p1-${letter.toLowerCase()}`, phase_run_id: i === 0 ? phaseRun : randomUUID(), state: "built", updated_at: iso(builders[i]?.[1] ?? 0) };
  });
  await writeFile(join(runDir, "parts.json"), JSON.stringify({ schema_version: 1, osa_run_id: runId, entries }, null, 2));
  for (const [i, span] of builders.entries()) {
    const dir = join(runDir, "parts", entries[i]?.name ?? "", "handoff", "1");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "000-executor-fake.json"), JSON.stringify({ role: "executor", started_at: iso(span[0]), completed_at: iso(span[1]) }));
  }
}
