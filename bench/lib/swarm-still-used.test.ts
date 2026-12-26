// The swarm's safety check (evals/sw5/gate.ts) is a program, not a test: `npm test` runs src/ and bench/ only. On 2026-12-09 the pipeline began to ask
// for a `## Contract between parts` section, the check's own spec had none, and the pipeline quietly built its two parts one after the other for 17
// days. This file runs the same build (fake builders, no model, about two seconds) in the ordinary test run, so that turns red at once.

import { test } from "node:test";
import assert from "node:assert/strict";
import { decideParallel } from "../../src/osa/parallel-decision.ts";
import { CONTRACT_HEADING } from "../../src/dispatch/phase-shape.ts";
import { DEFAULT_SEATS, explainFailedChecks, loadGateTask, loadTasks, renderPhaseSpec, runBuild, type BuildChecks, type CheckFacts } from "../../evals/sw5/lib.ts";

const LONG = { timeout: 300_000 };
const ALL_TRUE: BuildChecks = { parallelUsed: true, bothPartsBuilt: true, combinedWithoutConflict: true, suiteGreen: true, reviewPassed: true, allContinued: true, noHumanStepIn: true };

/** The decision for a spec when nothing but the spec could stand in the way. */
function decide(specMd: string, parts: number) {
  return decideParallel({
    phase: 1,
    setting: true,
    maxParts: parts,
    gate: { allowed: true },
    light: false,
    startedSequentially: false,
    partProviders: Array.from({ length: parts }, () => "claude-code" as const),
    limits: { "claude-code": parts },
    specMd,
    submodules: false,
    worktreeRoot: { ok: true },
    suiteGate: true,
    tokenCap: false,
  });
}

test("the build of the swarm's safety check is really built in parts, combined and reviewed", LONG, async () => {
  const o = await runBuild({ task: await loadGateTask(), parts: 2, parallel: true, mode: "fake", seats: DEFAULT_SEATS });
  assert.deepEqual(o.partsDecision, { parallel: true, reason: null });
  assert.deepEqual(o.problems, []);
  assert.deepEqual(o.checks, ALL_TRUE);
});

test("every spec the safety check and the comparison build from is one the pipeline builds in parts, with 2, 3 and 4 parts", async () => {
  const gate = await loadGateTask();
  for (const task of [gate, ...(await loadTasks())]) {
    for (let n = 2; n <= task.parts.length; n++) {
      const d = decide(renderPhaseSpec(task, n), n);
      assert.equal(d.parallel, true, `${task.id} with ${String(n)} parts: ${d.parallel ? "" : d.reason}`);
    }
  }
  const without = renderPhaseSpec(gate, 2).replace(CONTRACT_HEADING, "## Notes");
  assert.equal(decide(without, 2).parallel, false, "the safety rule itself still holds: no contract, no building at once");
});

test("a failed check always says why: the pipeline's own reason, and what the reviewer said", () => {
  const facts: CheckFacts = {
    parts: 2,
    partsDecision: { parallel: false, reason: "the reason the pipeline gave" },
    partStates: null,
    combineStopped: null,
    suiteResult: "failed",
    combinedReviewOk: null,
    reviewSaid: ["[completed] what the reviewer wrote"],
    continuity: ["BROKEN"],
    stepIns: 1,
  };
  assert.deepEqual(explainFailedChecks(ALL_TRUE, facts), []);
  for (const name of Object.keys(ALL_TRUE)) {
    const lines = explainFailedChecks({ ...ALL_TRUE, [name]: false }, facts);
    assert.equal(lines.length, 1, name);
    assert.match(lines[0] as string, new RegExp(`^${name}: \\S`));
  }
  assert.match(explainFailedChecks({ ...ALL_TRUE, parallelUsed: false }, facts).join("\n"), /the reason the pipeline gave/);
  assert.match(explainFailedChecks({ ...ALL_TRUE, reviewPassed: false }, facts).join("\n"), /what the reviewer wrote/);
});
