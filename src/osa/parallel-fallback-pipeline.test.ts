// `build.parallel.enabled` through the pipeline (PHASE_7_SPEC.md): the approval TL;DR gains one parallel-parts line, the run warning is given once, and
// the build's run configs are the same as with parallel parts off. No worktree registry is written.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { BabyPrd, ProcessAssessment } from "../domain/intake.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import { MinIntervalLimiter } from "../research/net/http.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { worktreeRegistryPath } from "../util/paths.ts";
import { MemoryEventSink } from "./events.ts";
import { FAKE_SPEC_REPLY, fakeModel, researchFetch, samplePrd, tempGitRepo } from "./fixtures.test.ts";
import { writeParallelGate } from "./parallel-gate.ts";
import { SEQUENTIAL_BUILD_WARNING, runOsaCommand } from "./pipeline.ts";
import type { OsaCommandOptions, OsaDeps, OsaRunReport } from "./pipeline.ts";

const RUN_ID = "88888888-8888-4888-8888-888888888888";

let gateHome = "";
let savedGateEnv: string | undefined;

before(async () => {
  gateHome = await mkdtemp(join(tmpdir(), "osa-fb-gate-"));
  savedGateEnv = process.env["OSA_PARALLEL_GATE"];
  process.env["OSA_PARALLEL_GATE"] = join(gateHome, "parallel-gate.json");
});

after(async () => {
  if (savedGateEnv === undefined) delete process.env["OSA_PARALLEL_GATE"];
  else process.env["OSA_PARALLEL_GATE"] = savedGateEnv;
  await rm(gateHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const LIGHT: ProcessAssessment = { level: "light", smallSize: true, easyToReverse: true, riskyAreas: [], declaredPaths: ["src/word-count.ts"], reason: "one small file" };

function lightPrd(): BabyPrd {
  return { ...samplePrd({ risky: false }), assumptions: [], processAssessment: LIGHT } as unknown as BabyPrd;
}

function config(enabled: boolean): OsaConfig {
  return OsaConfig.parse({ build: { parallel: { enabled } } });
}

/** A build that succeeds without a provider: each phase writes the next phase's spec, the last writes BUILD_COMPLETE.md. Records each run config. */
function fakeDispatch(repoDir: string, seen: unknown[]): NonNullable<OsaDeps["drive"]> {
  return {
    runDispatchFn: (async (rc: { spec_path: string; phase: number; is_final_phase: boolean }) => {
      seen.push(rc);
      const dir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
      await mkdir(`${repoDir}/${dir}`, { recursive: true });
      await writeFile(rc.is_final_phase ? `${repoDir}/BUILD_COMPLETE.md` : `${repoDir}/${dir}PHASE_${String(rc.phase + 1)}_SPEC.md`, "x\n", "utf8");
      return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
    }) as never,
  };
}

function failingDispatch(): NonNullable<OsaDeps["drive"]> {
  return {
    runDispatchFn: (async () => ({ ok: false, exitCode: 1, turns: [], halt: null, problems: ["stopped for the test"], warnings: [] })) as never,
  };
}

function depsFor(model: ReturnType<typeof fakeModel>, drive: NonNullable<OsaDeps["drive"]>, enabled: boolean): OsaDeps {
  return {
    events: new MemoryEventSink(RUN_ID),
    io: { show: () => undefined, choose: () => Promise.resolve("cancel" as const), edit: () => Promise.resolve() },
    interactive: false,
    runId: RUN_ID,
    config: config(enabled),
    textCall: model.call,
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
    drive,
  };
}

function base(repoDir: string, over: Partial<OsaCommandOptions>): OsaCommandOptions {
  return { prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: true, ...over };
}

/** Replaces this run's directory and the random ids and timestamps, so two runs in different repositories can be compared. */
function normalise(value: unknown, repoDir: string): unknown {
  const escaped = JSON.stringify(repoDir).slice(1, -1);
  const text = JSON.stringify(value)
    .split(escaped).join("<repo>")
    .split(repoDir).join("<repo>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "<timestamp>");
  return JSON.parse(text) as unknown;
}

async function approvalLines(enabled: boolean): Promise<string[]> {
  const repoDir = await tempGitRepo();
  const report = await runOsaCommand(base(repoDir, { build: false, stopAfterSpec: true }), depsFor(fakeModel({ prd: samplePrd({ risky: false }) }), fakeDispatch(repoDir, []), enabled));
  assert.equal(report.ok, true, JSON.stringify(report.problems));
  return [...(report.tldr ?? [])];
}

test("enabled: the approval TL;DR gains exactly one parallel-parts line, and its other lines are as with parallel parts off", async () => {
  const on = await approvalLines(true);
  const off = await approvalLines(false);
  assert.equal(on.filter((line) => line === SEQUENTIAL_BUILD_WARNING).length, 1);
  assert.equal(off.some((line) => line === SEQUENTIAL_BUILD_WARNING), false);
  assert.deepEqual(on.filter((line) => line !== SEQUENTIAL_BUILD_WARNING), off);
});

async function buildRun(enabled: boolean, prd: BabyPrd, light: boolean): Promise<{ report: OsaRunReport; configs: unknown[]; repoDir: string }> {
  const repoDir = await tempGitRepo();
  const configs: unknown[] = [];
  const model = fakeModel({ prd });
  const report = await runOsaCommand(base(repoDir, light ? { level: "light" } : {}), depsFor(model, fakeDispatch(repoDir, configs), enabled));
  return { report, configs, repoDir };
}

for (const [label, prd, light] of [["a two-phase full run", samplePrd({ risky: false }), false], ["a two-phase light run", lightPrd(), true]] as const) {
  test(`${label}: with parallel parts enabled the phases are built exactly as with them off, with one warning and no worktree registry`, async () => {
    const on = await buildRun(true, prd, light);
    const off = await buildRun(false, prd, light);
    assert.equal(on.report.ok, true, JSON.stringify(on.report.problems));
    assert.equal(off.report.ok, true, JSON.stringify(off.report.problems));
    assert.ok(on.configs.length >= 1, "phases were dispatched");
    // The intended differences: with parallel parts enabled, a full build asks the next phase spec to declare each part's files, and (build.parallel.similarSizedParts, on by default) to make the parts of similar size, and to look for a second cut before giving up.
    const onConfigs = normalise(on.configs, on.repoDir) as Record<string, unknown>[];
    assert.ok(onConfigs.every((c) => c["next_phase_files_required"] === (light ? undefined : true)), JSON.stringify(onConfigs));
    assert.ok(onConfigs.every((c) => c["next_phase_balanced"] === (light ? undefined : true)), JSON.stringify(onConfigs));
    assert.ok(onConfigs.every((c) => c["next_phase_second_cut"] === (light ? undefined : true)), JSON.stringify(onConfigs));
    for (const c of onConfigs) {
      delete c["next_phase_files_required"];
      delete c["next_phase_balanced"];
      delete c["next_phase_second_cut"];
    }
    assert.deepEqual(onConfigs, normalise(off.configs, off.repoDir));
    assert.equal(on.report.warnings.filter((w) => w === SEQUENTIAL_BUILD_WARNING).length, 1);
    assert.equal(off.report.warnings.some((w) => w === SEQUENTIAL_BUILD_WARNING), false);
    assert.equal(existsSync(worktreeRegistryPath(on.repoDir, RUN_ID)), false);
  });
}

test("enabled: a build stopped and carried on with resumeBuild gives the warning once, not once per carry-on", async () => {
  const repoDir = await tempGitRepo();
  const model = fakeModel({ prd: samplePrd({ risky: false }) });
  const stopped = await runOsaCommand(base(repoDir, {}), depsFor(model, failingDispatch(), true));
  assert.equal(stopped.ok, false, "the first build stopped");
  const carried = await runOsaCommand(base(repoDir, { fromDraft: true, fromSpec: true, resumeBuild: true }), depsFor(model, fakeDispatch(repoDir, []), true));
  assert.equal(carried.warnings.filter((w) => w === SEQUENTIAL_BUILD_WARNING).length, 1, JSON.stringify(carried.warnings));
});

test("an allowed gate and declared files, but one provider on both seats and no pool: sequential, and the recorded reason says the parts would queue", async () => {
  const gatePath = process.env["OSA_PARALLEL_GATE"] as string;
  const hash = "e".repeat(64);
  await writeParallelGate(gatePath, { schema_version: 1, passed_at: "2026-12-01T10:00:00.000Z", osa_build_hash: hash, runs_passed: 3, runs_total: 3, resume_checked: true });
  try {
    const spec = FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2\n", "=== TOTAL_PHASES ===\n1\n")
      .replace("## Part A (first agent)\n", "## Contract between parts\nPart A provides what Part B uses; Part A owns it.\n\n## Part A (first agent)\nFiles: a.txt\n")
      .replace("## Part B (second agent)\n", "## Part B (second agent)\nFiles: b.txt\n");
    const repoDir = await tempGitRepo();
    const configs: unknown[] = [];
    const events = new MemoryEventSink(RUN_ID);
    const report = await runOsaCommand(base(repoDir, {}), {
      ...depsFor(fakeModel({ prd: samplePrd({ risky: false }), spec }), fakeDispatch(repoDir, configs), true),
      events,
      buildStamp: { schema_version: 1, source_hash: hash, built_at: "2026-12-01T09:00:00.000Z", file_count: 200 },
      config: OsaConfig.parse({ providers: { pair: ["claude-code", "claude-code"], seatModels: ["model-one", "model-two"] }, build: { parallel: { enabled: true } } }),
    });
    assert.equal(report.ok, true, JSON.stringify(report.problems));
    const reason = "Parallel parts are not used because parts A and B would queue: their first turns all need claude-code, which has 1 slot.";
    assert.deepEqual(events.events.filter((e) => e.event === "parallel_decided").map((e) => [e.data["parallel"], e.data["reason"]]), [[false, reason]]);
    assert.equal(report.warnings.filter((w) => w.includes(reason)).length, 1, JSON.stringify(report.warnings));
    assert.equal(configs.length, 1, "the phase was built once, one part at a time");
    assert.equal(existsSync(worktreeRegistryPath(repoDir, RUN_ID)), false);
  } finally {
    await rm(gatePath, { force: true });
  }
});
