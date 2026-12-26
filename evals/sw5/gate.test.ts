// SW5 step 11: the gate harness with fake providers. The real OSA pipeline runs on the gate fixture (evals/sw5/fixtures/gate) with the fake provider
// seam of src/osa/parallel-pipeline.test.ts: no provider process starts. The gate record is written only where --gate-out says, never to the
// OSA_PARALLEL_GATE path or the real ~/.osa.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readParallelGate } from "../../src/osa/parallel-gate.ts";
import { DEFAULT_GATE_OUT, main as gateMain, parseGateArgs, resumeProblems, runGate, runKillResumeScenario } from "./gate.ts";
import { loadGateTask, runBuild } from "./lib.ts";

const LONG = { timeout: 900_000 };
let home = "";
let savedEnv: string | undefined;

before(async () => {
  home = await mkdtemp(join(tmpdir(), "osa-sw5-gate-test-"));
  savedEnv = process.env["OSA_PARALLEL_GATE"];
  // A sentinel: the harness must never write here (this is where OSA itself would look).
  process.env["OSA_PARALLEL_GATE"] = join(home, "env-gate.json");
});

after(async () => {
  if (savedEnv === undefined) delete process.env["OSA_PARALLEL_GATE"];
  else process.env["OSA_PARALLEL_GATE"] = savedEnv;
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

function stamp(path: string): number | null {
  return existsSync(path) ? statSync(path).mtimeMs : null;
}

test("the fake gate passes 3 of 3 runs and the kill/resume run, and writes the gate record only where --gate-out says", LONG, async () => {
  const out = join(home, "out", "gate.json");
  const defaultBefore = stamp(DEFAULT_GATE_OUT);
  const lines: string[] = [];
  const result = await runGate(parseGateArgs(["--fake", "--gate-out", out]), { out: (l) => lines.push(l) });
  assert.equal(result.passed, true, JSON.stringify(result.runs, null, 2));
  assert.equal(result.runsTotal, 3);
  assert.equal(result.runsPassed, 3);
  assert.equal(result.resumeChecked, true);
  for (const run of result.runs.filter((r) => r.kind === "main")) {
    assert.deepEqual(run.checks, { parallelUsed: true, bothPartsBuilt: true, combinedWithoutConflict: true, suiteGreen: true, reviewPassed: true, allContinued: true, noHumanStepIn: true }, JSON.stringify(run));
  }
  const read = await readParallelGate(out);
  assert.equal(read.kind, "ok");
  if (read.kind === "ok") {
    assert.equal(read.record.runs_passed, 3);
    assert.equal(read.record.runs_total, 3);
    assert.equal(read.record.resume_checked, true);
  }
  assert.deepEqual(result.gateWritten, [out]);
  assert.equal(existsSync(join(home, "env-gate.json")), false, "the OSA_PARALLEL_GATE path is never written");
  assert.equal(stamp(DEFAULT_GATE_OUT), defaultBefore, "the default --gate-out is not touched when another path is given");
  assert.ok(lines.some((l) => /PASS/.test(l)));
});

test("the gate fails when one run's review fails: no record is written, and the kill/resume run is not attempted", LONG, async () => {
  const out = join(home, "out-fail", "gate.json");
  const lines: string[] = [];
  const result = await runGate(parseGateArgs(["--fake", "--gate-out", out]), { out: (l) => lines.push(l), fake: { failReviewerOnRun: 2 } });
  assert.equal(result.passed, false);
  const failed = result.runs.find((r) => r.index === 2);
  assert.ok(failed !== undefined);
  assert.equal(failed.checks.reviewPassed, false);
  assert.equal(failed.passed, false);
  assert.match(failed.problems.join("\n"), /^reviewPassed: \S/m, "a failed run records why");
  assert.match(lines.join("\n"), /^ {2}why: reviewPassed: \S/m, "and prints it");
  assert.equal(result.runs.some((r) => r.kind === "kill-resume"), false, "a failed gate stops before spending on the kill/resume run");
  assert.equal(existsSync(out), false, "no gate record on a failed gate");
  assert.deepEqual(result.gateWritten, []);
});

test("kill/resume: part A is killed during its turn 0, and the carry-on reopens that exact slot without rerunning any completed slot", LONG, async () => {
  const task = await loadGateTask();
  const r = await runKillResumeScenario({ task, mode: "fake", seats: { provider: "claude-code", model: "claude-haiku-5-5", reviewerModel: "claude-haiku-5-5" } });
  assert.equal(r.killedTurn, 0);
  assert.equal(r.firstStopped, true, "the first attempt stopped when the part was killed");
  assert.equal(r.killedSlot, 0, "the killed turn is part A's one builder slot, and its ledger shows it did not complete");
  assert.equal(r.resumedSlot, 0, "part A's first turn after the carry-on reopens that same slot (OSA gives the reopened turn a new turn index)");
  assert.ok(r.resumedAtTurn !== null && r.resumedAtTurn > 0, String(r.resumedAtTurn));
  assert.deepEqual(r.rerunCompletedTurns, [], "no slot that had completed was run again, in either part");
  assert.equal(r.resumedAtExactTurn, true);
  // The fake kill lands AFTER the turn committed (as the real one does): the cut-off entry must say where HEAD was and which commit the turn made,
  // or the resume cannot prove the commit as the turn's own and refuses the part.
  assert.equal(r.killedAfterCommit, true, "the fake kill cut off a turn that had committed");
  assert.equal(r.cutOffRecorded, true, "the cut-off ledger entry has head_after and a non-empty commits");
  assert.equal(r.outcome.checks.reviewPassed, true);
  assert.equal(r.outcome.checks.suiteGreen, true);
  assert.equal(r.outcome.checks.allContinued, true);
  assert.equal(r.passed, true);
});

test("kill/resume: a kill BEFORE the turn committed anything still resumes at the exact slot (nothing for the ledger to prove)", LONG, async () => {
  const task = await loadGateTask();
  const r = await runKillResumeScenario({ task, mode: "fake", seats: { provider: "claude-code", model: "claude-haiku-5-5", reviewerModel: "claude-haiku-5-5" }, killAfterCommit: false });
  assert.equal(r.killedAfterCommit, false);
  assert.equal(r.resumedAtExactTurn, true);
  assert.equal(r.passed, true);
});

// A real gate run: a builder in a part's worktree copied the MAIN OSA run id into its own hand-over record (the part's phase run id is another id), and the
// combine step refused the part's record as not its own. OSA now sets run_id, phase, turn_index and role from the turn itself, so the build passes.
test("a part's builder that writes the main OSA run id into its own record does not fail the build: OSA records the turn's own run id", LONG, async () => {
  const task = await loadGateTask();
  const o = await runBuild({ task, parts: 2, parallel: true, mode: "fake", seats: { provider: "claude-code", model: "claude-haiku-5-5", reviewerModel: "claude-haiku-5-5" }, fake: { mainRunIdInPart: "A" } });
  assert.deepEqual(o.problems, []);
  assert.deepEqual(o.checks, { parallelUsed: true, bothPartsBuilt: true, combinedWithoutConflict: true, suiteGreen: true, reviewPassed: true, allContinued: true, noHumanStepIn: true }, JSON.stringify(o.checks));
});

// A user-level default of build.parallel.enabled: true (~/.osa/config.json, or OSA_USER_CONFIG) must never reach the harness's builds: the sequential runs of the
// comparison stay sequential, and the variable is put back afterwards.
test("a user-level parallel default does not contaminate a sequential harness build, and OSA_USER_CONFIG is restored", LONG, async () => {
  const userFile = join(home, "user-config.json");
  await writeFile(userFile, JSON.stringify({ build: { parallel: { enabled: true } } }));
  const saved = process.env["OSA_USER_CONFIG"];
  process.env["OSA_USER_CONFIG"] = userFile;
  try {
    const task = await loadGateTask();
    const o = await runBuild({ task, parts: 2, parallel: false, mode: "fake", seats: { provider: "claude-code", model: "claude-haiku-5-5", reviewerModel: "claude-haiku-5-5" } });
    assert.equal(o.parallel, false);
    assert.equal(o.ok, true, JSON.stringify(o.problems));
    assert.equal(process.env["OSA_USER_CONFIG"], userFile, "the harness puts the variable back");
  } finally {
    if (saved === undefined) delete process.env["OSA_USER_CONFIG"];
    else process.env["OSA_USER_CONFIG"] = saved;
  }
});

test("--install-gate is refused with --fake: a fake pass never becomes the real gate", async () => {
  const lines: string[] = [];
  const code = await gateMain(["--fake", "--install-gate"], { out: (l) => lines.push(l) });
  assert.equal(code, 2);
  assert.match(lines.join("\n"), /--install-gate.*--real/);
});

// The failure of 2026-12-26: the pipeline refused to build in parts, and the check said only that four things were false.
test("when the pipeline does not build in parts, the check prints and records the pipeline's reason and what the review said", LONG, async () => {
  const out = join(home, "out-refused", "gate.json");
  const lines: string[] = [];
  const overlapping = (spec: Parameters<typeof runBuild>[0]) => ({ ...spec, task: { ...spec.task, parts: spec.task.parts.map((p) => ({ ...p, files: [...p.files, "src/shared.ts"] })) } });
  const result = await runGate(parseGateArgs(["--fake", "--gate-out", out]), { out: (l) => lines.push(l), runBuildFn: (spec, opts) => runBuild(overlapping(spec), opts) });
  assert.equal(result.passed, false);
  const run = result.runs[0];
  assert.equal(run?.checks.parallelUsed, false);
  assert.match(run?.partsDecision?.reason ?? "", /Parts A and B overlap on src\/shared\.ts/);
  assert.match(lines.join("\n"), /why: parallelUsed: .*overlap on src\/shared\.ts/);
  assert.match(lines.join("\n"), /why: reviewPassed: no combined review ran.*The reviewer said: \[completed\] did the part's work/);
  const saved = JSON.parse(await readFile(join(home, "out-refused", "gate-report-fake.json"), "utf8")) as typeof result;
  assert.deepEqual(saved.runs[0]?.problems, run?.problems);
});

test("a failed kill/resume run says what did not resume", () => {
  const good = { passed: true, firstStopped: true, resumedAtExactTurn: true, killedSlot: 0, resumedSlot: 0, rerunCompletedTurns: [], killedAfterCommit: true, cutOffRecorded: true };
  assert.deepEqual(resumeProblems(good), []);
  assert.match(resumeProblems({ ...good, passed: false, firstStopped: false }).join(), /^kill: /);
  assert.match(resumeProblems({ ...good, passed: false, resumedAtExactTurn: false, resumedSlot: 1 }).join(), /cut-off slot 0, carried on at slot 1/);
  assert.match(resumeProblems({ ...good, passed: false, cutOffRecorded: false }).join(), /head_after/);
});
