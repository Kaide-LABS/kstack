// Legacy runs through runOsaCommand (PHASE_7_SPEC.md, Part B tests 1 to 3): a saved run and an interrupted run from before the later state files, and a
// Phase 5 process-level record with no test-command.json. The legacy-run contract table: a missing state file means the pre-change behaviour.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { readTurnLedger } from "../dispatch/turn-ledger.ts";
import { osaRunStatus } from "../mcp/tools/osa.ts";
import { suiteRunsPath, testCommandPath } from "../util/paths.ts";
import { readProcessLevel, processLevelPath } from "./process-level.ts";
import { runOsaCommand } from "./pipeline.ts";
import type { OsaDeps, OsaRunReport } from "./pipeline.ts";
import { FakeWorld, configWith, dropNewStateFiles, fakeSuite, gate, markerLines, opts, removeContextMapping } from "./legacy-world.test.ts";
import type { BabyPrd, ProcessAssessment } from "../domain/intake.ts";
import { FAKE_LIGHT_SPEC_REPLY, FAKE_SPEC_REPLY, fakeModel, samplePrd, tempGitRepo } from "./fixtures.test.ts";

const RUN_ID = "7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a";
const E2E_TEST_MS = 360_000;
const TESTS_UNVERIFIED = /Tests unverified: this run started before KStack ran test commands\./;

const LIGHT: ProcessAssessment = { level: "light", smallSize: true, easyToReverse: true, riskyAreas: [], declaredPaths: ["**/*.txt"], reason: "small text change" };

function lightPrd(): BabyPrd {
  return { ...samplePrd({ risky: false }), assumptions: [], processAssessment: LIGHT } as unknown as BabyPrd;
}

interface Dispatched {
  readonly phase: number;
  readonly process_level: string | undefined;
}

/** The real dispatch, with the run configs it was given recorded (their process level is the decision the phase runs under). */
function recordingDrive(world: FakeWorld, seen: Dispatched[]): NonNullable<OsaDeps["drive"]> {
  return {
    runDispatchFn: ((rc: { phase: number; process_level?: string }, d?: unknown) => {
      seen.push({ phase: rc.phase, process_level: rc.process_level });
      return world.dispatchFn(rc as never, d as never);
    }) as never,
    runProcessFn: world.runProcessFn,
  };
}

test("a saved legacy run carried on from its gate: no process level, no suite step, tests unverified, and the mapping warning once", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite();
  const world = new FakeWorld(repo, RUN_ID);
  const config = configWith(suite.argv);
  const first = await runOsaCommand(opts(repo, { stopAfterSpec: true }), world.deps(config, FAKE_SPEC_REPLY));
  assert.equal(first.ok, true, first.problems.join("; "));
  await removeContextMapping(repo, RUN_ID);
  await dropNewStateFiles(repo, RUN_ID);

  const status =await osaRunStatus({ repo_dir: repo, run_id: RUN_ID });
  assert.ok(!("refusal" in status), JSON.stringify(status));
  assert.equal(status.run_id, RUN_ID);

  const seen: Dispatched[] = [];
  const carried = await runOsaCommand(opts(repo, { fromDraft: true, fromSpec: true }), world.deps(config, FAKE_SPEC_REPLY, { gateIo: gate(), drive: recordingDrive(world, seen) }));
  assert.equal(carried.ok, true, carried.problems.join("; "));

  assert.ok(seen.length >= 2, "every phase was dispatched");
  assert.ok(seen.every((s) => s.process_level === undefined), "no phase carries a process level");
  const phaseOne = world.log.filter((r) => r.phase === 1).map((r) => r.archetype);
  assert.deepEqual(phaseOne, ["executor", "executor", "reviewer"], "phase 1 runs the full three-slot plan");

  assert.equal(await markerLines(suite.marker), 0, "the test command is never executed");
  assert.equal(existsSync(suiteRunsPath(repo, RUN_ID)), false, "no suite attempt is recorded");
  assert.equal(existsSync(testCommandPath(repo, RUN_ID)), false, "no test command is pinned");
  assert.equal(existsSync(processLevelPath(repo, RUN_ID)), false, "a legacy run is not given a level record on carry-on");
  assert.match(carried.summary_path === null ? "" : await readFile(`${repo}/${carried.summary_path}`, "utf8"), TESTS_UNVERIFIED);
  assert.equal(carried.warnings.filter((w) => /no acceptance-criteria mapping/.test(w)).length, 1, JSON.stringify(carried.warnings));
});

test("an interrupted legacy run resumes at the turn that was cut off, with three slots and no suite step", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite();
  const world = new FakeWorld(repo, RUN_ID);
  const config = configWith(suite.argv);
  const first = await runOsaCommand(opts(repo, { stopAfterSpec: true }), world.deps(config, FAKE_SPEC_REPLY));
  assert.equal(first.ok, true, first.problems.join("; "));
  await removeContextMapping(repo, RUN_ID);

  world.hangClaudeTurns = 1;
  const stopped: OsaRunReport = await runOsaCommand(opts(repo, { fromDraft: true, fromSpec: true }), world.deps(config, FAKE_SPEC_REPLY, { gateIo: gate() }));
  assert.equal(stopped.ok, false, "the claude-code turn of phase 1 was stopped");
  const cut = (await readTurnLedger(repo, RUN_ID))?.entries.find((e) => e.state === "stopped");
  assert.ok(cut !== undefined, "the ledger holds the cut-off turn");
  assert.equal(cut.phase, 1);
  assert.equal(cut.slot_index, 1, "the cut-off turn is slot 1");
  assert.equal(cut.provider, "claude-code");

  await dropNewStateFiles(repo, RUN_ID);
  const before = world.log.length;
  const suiteRunsBeforeResume = await markerLines(suite.marker);
  const seen: Dispatched[] = [];
  const resumed = await runOsaCommand(
    opts(repo, { fromDraft: true, fromSpec: true, resumeBuild: true }),
    world.deps(config, FAKE_SPEC_REPLY, { gateIo: gate(), drive: recordingDrive(world, seen) }),
  );
  assert.equal(resumed.ok, true, resumed.problems.join("; "));

  const after = world.log.slice(before);
  assert.equal(after[0]?.provider, "claude-code", "the first dispatched turn is the cut-off slot, not slot 0");
  assert.equal(after[0]?.archetype, "executor");
  const resumedAttempt = (await readTurnLedger(repo, RUN_ID))?.entries.find((e) => e.turn_index === after[0]?.turnIndex);
  assert.equal(resumedAttempt?.slot_index, 1, "the resumed attempt is the cut-off slot");
  assert.ok(resumedAttempt?.reconcile_from !== undefined, "the resumed attempt is reconciled from where the cut-off turn started");
  assert.equal(after.filter((r) => r.phase === 2).length, 3, "the second phase runs the full three-slot plan");
  assert.ok(seen.every((s) => s.process_level === undefined), "no phase carries a process level");
  assert.equal(await markerLines(suite.marker), suiteRunsBeforeResume, "the resumed run executes no suite step");
  assert.equal(existsSync(suiteRunsPath(repo, RUN_ID)), false, "the resumed legacy run records no suite attempt");
});

test("a Phase 5 process-level record with no declared paths or risk stop parses, the run resumes light, and no suite step runs", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite();
  const world = new FakeWorld(repo, RUN_ID);
  const config = configWith(suite.argv);
  const model = fakeModel({ prd: lightPrd(), spec: FAKE_LIGHT_SPEC_REPLY });
  const first = await runOsaCommand(opts(repo, { stopAfterSpec: true }), world.deps(config, FAKE_SPEC_REPLY, { textCall: model.call }));
  assert.equal(first.ok, true, first.problems.join("; "));
  await removeContextMapping(repo, RUN_ID);

  const record = JSON.parse(await readFile(processLevelPath(repo, RUN_ID), "utf8")) as Record<string, unknown>;
  delete record["declared_paths"];
  delete record["risk_stop"];
  await writeFile(processLevelPath(repo, RUN_ID), JSON.stringify(record, null, 2) + "\n", "utf8");
  await dropNewStateFiles(repo, RUN_ID, [`process-level.json`]);
  assert.equal(existsSync(testCommandPath(repo, RUN_ID)), false);

  const seen: Dispatched[] = [];
  const carried = await runOsaCommand(opts(repo, { fromDraft: true, fromSpec: true }), world.deps(config, FAKE_SPEC_REPLY, { gateIo: gate(), textCall: model.call, drive: recordingDrive(world, seen) }));

  const parsed = await readProcessLevel(repo, RUN_ID);
  assert.equal(parsed.kind, "ok", "the Phase 5 record parses");
  assert.equal(parsed.kind === "ok" ? parsed.record.level : null, "light", "the run resumes light");
  assert.ok(seen.length >= 1 && seen.every((s) => s.process_level === "light"), "the phase is dispatched light");
  assert.equal(await markerLines(suite.marker), 0, "no suite step runs without a pinned command");
  assert.ok(carried.warnings.some((w) => /declares no paths/.test(w)), JSON.stringify(carried.warnings));
  const afterRun = await readProcessLevel(repo, RUN_ID);
  assert.ok(afterRun.kind === "ok" && afterRun.record.risk_stop?.phase === 1, "with no declared paths the first changed file stops the light phase, and the stop is recorded");
  assert.equal(existsSync(suiteRunsPath(repo, RUN_ID)), false);
});
