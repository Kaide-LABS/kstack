// Implements PHASE_3_SPEC.md §1.1 -- plan.test.ts
// Covers §8 acceptance criteria #10, #11.

import { test } from "node:test";
import assert from "node:assert/strict";
import { InternalError } from "../domain/errors.ts";
import type { RunConfig } from "../domain/run.ts";
import { planTurnSequence } from "./plan.ts";

function baseConfig(overrides: Partial<RunConfig> = {}): RunConfig {
  return {
    run_id: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    repo_dir: "/tmp/fake-repo",
    executor_providers: ["claude-code", "codex-cli"],
    reviewer_provider: null,
    turn_timeout_ms: 1_800_000,
    phase: 1,
    spec_path: "PHASE_1_SPEC.md",
    baby_prd_path: ".claude/loopr/baby_prd.md",
    context_path: ".claude/loopr/context.md",
    is_final_phase: false,
    chat_log_gitignored: true,
    ...overrides,
  };
}

test("three known identities do not collapse an unpinned run's two executor slots", () => {
  const plan = planTurnSequence(baseConfig({ executor_providers: ["claude-code", "antigravity-cli"] }));
  assert.deepStrictEqual(plan.slice(0, 2), [
    { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
    { archetype: "executor", provider: "antigravity-cli", reviewerReviewedOwnWork: false },
  ]);
});

test("planTurnSequence produces the three-slot sequence in order, defaulting the reviewer to the non-second-executor provider", () => {
  const plan = planTurnSequence(baseConfig());
  assert.deepStrictEqual(plan, [
    { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false },
  ]);
});

test("planTurnSequence honours an explicit non-null reviewer_provider override", () => {
  const plan = planTurnSequence(baseConfig({ reviewer_provider: "codex-cli" }));
  assert.deepStrictEqual(plan[2], { archetype: "reviewer", provider: "codex-cli", reviewerReviewedOwnWork: true });
});

test("planTurnSequence respects executor_providers' own order", () => {
  const plan = planTurnSequence(baseConfig({ executor_providers: ["codex-cli", "claude-code"] }));
  assert.deepStrictEqual(plan[0], { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false });
  assert.deepStrictEqual(plan[1], { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false });
  assert.deepStrictEqual(plan[2], { archetype: "reviewer", provider: "codex-cli", reviewerReviewedOwnWork: false });
});

// -------------------------------------------------------------------------------------------
// PHASE_7_SPEC.md §6.1 -- role pinning. Covers every row of the worked resolution table (all
// seven valid pin states); the two RP1/RP2-rejected states are schema-level rejections, covered
// in src/cli/run.test.ts and src/domain/driver.test.ts, not reachable via planTurnSequence
// itself (§6.5: a RunConfig that reaches planTurnSequence is already known-valid).
// -------------------------------------------------------------------------------------------

test("planTurnSequence row 1 (role_pins absent): byte-identical to today, reviewerReviewedOwnWork always false (AC2)", () => {
  const plan = planTurnSequence(baseConfig());
  assert.deepStrictEqual(plan, [
    { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false },
  ]);
});

test("planTurnSequence row 2: {A: executor} where A === executor_providers[0] collapses the naive reviewer default onto providers[1], which reviews its own diff (AC3)", () => {
  const plan = planTurnSequence(baseConfig({ role_pins: { "claude-code": "executor" } }));
  assert.deepStrictEqual(plan, [
    { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "codex-cli", reviewerReviewedOwnWork: true },
  ]);
});

test("planTurnSequence row 3: {A: executor} where A === executor_providers[1] does not disturb the naive reviewer default", () => {
  const plan = planTurnSequence(baseConfig({ role_pins: { "codex-cli": "executor" } }));
  assert.deepStrictEqual(plan, [
    { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false },
  ]);
});

test("planTurnSequence row 4: {B: reviewer} only collapses both executor slots onto the sole remaining provider", () => {
  const plan = planTurnSequence(baseConfig({ role_pins: { "codex-cli": "reviewer" } }));
  assert.deepStrictEqual(plan, [
    { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
    { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "codex-cli", reviewerReviewedOwnWork: false },
  ]);
});

test("planTurnSequence rows 5/6 (AC1): {A: executor, B: reviewer} produces clean role separation for either provider as A", () => {
  const forward = planTurnSequence(baseConfig({ role_pins: { "claude-code": "executor", "codex-cli": "reviewer" } }));
  assert.deepStrictEqual(forward, [
    { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
    { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "codex-cli", reviewerReviewedOwnWork: false },
  ]);

  const reversed = planTurnSequence(baseConfig({ role_pins: { "codex-cli": "executor", "claude-code": "reviewer" } }));
  assert.deepStrictEqual(reversed, [
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false },
  ]);
});

test("planTurnSequence row 7: {A: reviewer} only, B unpinned, produces the same clean separation as an explicit executor pin on B", () => {
  const plan = planTurnSequence(baseConfig({ role_pins: { "claude-code": "reviewer" } }));
  assert.deepStrictEqual(plan, [
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false },
  ]);
});


test("planTurnSequence light: one executor and one reviewer, the reviewer on the seat the full plan gives it", () => {
  const light = planTurnSequence(baseConfig({ process_level: "light" }));
  assert.deepEqual(light, [
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false },
  ]);
});

test("planTurnSequence light with role_pins: the same pin rules as full, and the executor is the sole remaining seat", () => {
  const light = planTurnSequence(baseConfig({ process_level: "light", role_pins: { "claude-code": "reviewer" } }));
  assert.deepEqual(light, [
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false },
  ]);
});

test("planTurnSequence: an absent or full process level gives the three-slot sequence unchanged", () => {
  const absent = planTurnSequence(baseConfig());
  assert.equal(absent.length, 3);
  assert.deepEqual(planTurnSequence(baseConfig({ process_level: "full" })), absent);
});

test("planTurnSequence builder_only in full mode: the two executor slots only, no reviewer turn", () => {
  const plan = planTurnSequence(baseConfig({ builder_only: true }));
  assert.deepStrictEqual(plan, [
    { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
  ]);
});

test("planTurnSequence builder_only in light mode: the single executor on the seat the light plan gives it, no reviewer turn", () => {
  const plan = planTurnSequence(baseConfig({ builder_only: true, process_level: "light" }));
  assert.deepStrictEqual(plan, [{ archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false }]);
});

test("planTurnSequence builder_only with role_pins: the executor pool still applies and no reviewer turn is planned", () => {
  const plan = planTurnSequence(baseConfig({ builder_only: true, role_pins: { "claude-code": "reviewer" } }));
  assert.deepStrictEqual(plan, [
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
  ]);
});

test("planTurnSequence builder_only absent or false: the same plan as before, full and light (golden)", () => {
  const threeSlot = [
    { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false },
  ];
  const twoSlot = [
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false },
  ];
  for (const builder_only of [undefined, false]) {
    assert.deepStrictEqual(planTurnSequence(baseConfig({ builder_only })), threeSlot);
    assert.deepStrictEqual(planTurnSequence(baseConfig({ builder_only, process_level: "full" })), threeSlot);
    assert.deepStrictEqual(planTurnSequence(baseConfig({ builder_only, process_level: "light" })), twoSlot);
  }
});

test("planTurnSequence reviewer_only in full and light mode: the reviewer turn only, no builder turn", () => {
  const reviewerOnly = [{ archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false }];
  assert.deepStrictEqual(planTurnSequence(baseConfig({ reviewer_only: true })), reviewerOnly);
  assert.deepStrictEqual(planTurnSequence(baseConfig({ reviewer_only: true, process_level: "light" })), reviewerOnly);
});

test("planTurnSequence reviewer_only absent or false: the same plan as before, full and light (golden)", () => {
  const threeSlot = [
    { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false },
  ];
  const twoSlot = [
    { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
    { archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false },
  ];
  for (const reviewer_only of [undefined, false]) {
    assert.deepStrictEqual(planTurnSequence(baseConfig({ reviewer_only })), threeSlot);
    assert.deepStrictEqual(planTurnSequence(baseConfig({ reviewer_only, process_level: "full" })), threeSlot);
    assert.deepStrictEqual(planTurnSequence(baseConfig({ reviewer_only, process_level: "light" })), twoSlot);
  }
});

test("planTurnSequence refuses reviewer_only together with builder_only", () => {
  assert.throws(() => planTurnSequence(baseConfig({ reviewer_only: true, builder_only: true })), InternalError);
});

// ---- part_plan: one part of a phase built in parts ----

type PartPlanOf = NonNullable<RunConfig["part_plan"]>;

function partPlan(letter_index: number, second_pass: PartPlanOf["second_pass"], over: Partial<RunConfig> = {}) {
  return planTurnSequence(baseConfig({ builder_only: true, part_plan: { letter_index, second_pass }, ...over }));
}

test("part_plan: the three second-pass modes, with the first seat picked by the letter index", () => {
  const first = { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false };
  const second = { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false };
  assert.deepStrictEqual(partPlan(0, "never"), [first]);
  assert.deepStrictEqual(partPlan(0, "when-blocked"), [first, { ...second, onlyWhenBlocked: true }]);
  assert.deepStrictEqual(partPlan(0, "always"), [first, second]);
  assert.deepStrictEqual(partPlan(1, "when-blocked"), [second, { ...first, onlyWhenBlocked: true }]);
});

test("part_plan: letters wrap round the building seats", () => {
  assert.deepStrictEqual([0, 1, 2, 3].map((i) => partPlan(i, "never")[0]?.provider), ["claude-code", "codex-cli", "claude-code", "codex-cli"]);
});

test("part_plan: a seat pinned reviewer is not a building seat, so one seat takes every slot", () => {
  for (const index of [0, 1]) {
    assert.deepStrictEqual(partPlan(index, "when-blocked", { role_pins: { "claude-code": "reviewer" } }).map((s) => s.provider), ["codex-cli", "codex-cli"]);
  }
});

test("part_plan: the same provider on two models keeps each seat's model", () => {
  const over: Partial<RunConfig> = { executor_providers: ["claude-code", "claude-code"], seat_models: ["m1", "m2"] };
  assert.deepStrictEqual(partPlan(1, "always", over).map((s) => s.model), ["m2", "m1"]);
  assert.deepStrictEqual(partPlan(1, "always", { ...over, builder_model: "b" }).map((s) => s.model), ["b", "b"]);
});

test("part_plan is refused without builder_only or on a light run", () => {
  const part_plan: PartPlanOf = { letter_index: 0, second_pass: "never" };
  assert.throws(() => planTurnSequence(baseConfig({ part_plan })), InternalError);
  assert.throws(() => planTurnSequence(baseConfig({ part_plan, builder_only: true, process_level: "light" })), InternalError);
});
