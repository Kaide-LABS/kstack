// SW5 step 11: what the two runners refuse and what a dry run does. `--real` without `--yes-spend` prints the estimate and refuses; `--dry-run`
// prints the plan, the provider turns and the estimate and starts no process at all (every child_process entry point is replaced by a counter).

import { test } from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { main as gateMain, parseGateArgs } from "./gate.ts";
import { main as compareMain, parseCompareArgs } from "./compare.ts";
import { MAX_PARTS } from "../../src/domain/part-limits.ts";
import { maxPartsAllowed } from "./lib.ts";
import { compareTurns, estimateTokens, gateTurns, PER_TURN_TOKENS } from "./estimate.ts";

const SPAWNERS = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"] as const;

/** Runs `fn` with every child_process entry point replaced by a counter that throws; returns how many were called. */
async function countingSpawns(fn: () => Promise<void>): Promise<number> {
  const cp = childProcess as unknown as Record<string, unknown>;
  const saved = new Map<string, unknown>();
  let calls = 0;
  for (const name of SPAWNERS) {
    saved.set(name, cp[name]);
    cp[name] = () => {
      calls += 1;
      throw new Error(`a process was started during a dry run (${name})`);
    };
  }
  syncBuiltinESMExports();
  try {
    await fn();
  } finally {
    for (const name of SPAWNERS) cp[name] = saved.get(name);
    syncBuiltinESMExports();
  }
  return calls;
}

function spy(): { fn: () => never; calls: number } {
  const s = {
    calls: 0,
    fn: (): never => {
      s.calls += 1;
      throw new Error("a build was started");
    },
  };
  return s;
}

for (const [name, run] of [
  ["gate", gateMain],
  ["comparison", compareMain],
] as const) {
  test(`${name}: --real without --yes-spend prints the estimate first, then refuses, and starts no build`, async () => {
    const lines: string[] = [];
    const s = spy();
    const code = await run(["--real"], { out: (l) => lines.push(l), runBuildFn: s.fn as never });
    assert.equal(code, 2);
    assert.equal(s.calls, 0);
    const text = lines.join("\n");
    const est = text.search(/ESTIMATE/);
    const refusal = text.search(/Refusing/);
    assert.ok(est >= 0, text);
    assert.ok(refusal > est, "the estimate is printed before the refusal");
    assert.match(text, /--yes-spend/);
  });

  test(`${name}: --dry-run prints the plan, the provider turns and the estimate, and starts no process`, async () => {
    const lines: string[] = [];
    const s = spy();
    let code = -1;
    const spawned = await countingSpawns(async () => {
      code = await run(["--dry-run"], { out: (l) => lines.push(l), runBuildFn: s.fn as never });
    });
    assert.equal(code, 0);
    assert.equal(spawned, 0, "no process was started");
    assert.equal(s.calls, 0, "no build was started");
    const text = lines.join("\n");
    assert.match(text, /DRY RUN/);
    assert.match(text, /provider turns/i);
    assert.match(text, /ESTIMATE/);
    assert.match(text, /claude-haiku-5-5/);
  });
}

test("comparison: --dry-run with --parts 4 plans 4-part runs and promises them only because this build allows 4 parts", async () => {
  const lines: string[] = [];
  const spawned = await countingSpawns(async () => {
    assert.equal(await compareMain(["--dry-run", "--parts", "4"], { out: (l) => lines.push(l) }), 0);
  });
  assert.equal(spawned, 0);
  const text = lines.join("\n");
  assert.match(text, /4 parts/);
  // The limit was 2 when this was written and is 5 now (src/domain/part-limits.ts), so the plan must no longer say that such a run cannot start.
  assert.equal(maxPartsAllowed(4), true);
  assert.equal(maxPartsAllowed(MAX_PARTS + 1), false);
  assert.doesNotMatch(text, /cannot start/);
});

test("gate: --real --yes-spend with --fake is a usage error, before anything starts", async () => {
  const lines: string[] = [];
  const s = spy();
  assert.equal(await gateMain(["--real", "--fake", "--yes-spend"], { out: (l) => lines.push(l), runBuildFn: s.fn as never }), 2);
  assert.equal(s.calls, 0);
});

test("--keep is taken by the gate and the comparison, and absent otherwise", () => {
  assert.equal(parseGateArgs(["--fake", "--keep"]).keep, true);
  assert.equal(parseGateArgs(["--fake"]).keep, undefined);
  assert.equal(parseCompareArgs(["--fake", "--keep"]).keep, true);
  assert.equal(parseCompareArgs(["--fake"]).keep, undefined);
});

test("estimate: turn counts follow the plan, and low <= expected <= high", () => {
  const g = gateTurns(3);
  assert.deepEqual({ builder: g.expected.builder, review: g.expected.review }, { builder: 3 * 2 + 3 + 3, review: 5 }, "3 runs of 2 parts x 1 builder turn + 1 review, a meeting run with one repair turn, and a kill/resume run with one turn run again");
  const c2 = compareTurns(2, 3, 5);
  assert.deepEqual({ builder: c2.expected.builder, review: c2.expected.review }, { builder: 5 * (3 * 2 + 3 * 2), review: 5 * 6 });
  const c4 = compareTurns(4, 3, 5);
  assert.equal(c4.expected.builder, 5 * (3 * 2 + 3 * 4));
  for (const turns of [g, c2, c4]) {
    const t = estimateTokens(turns);
    assert.ok(t.low <= t.expected && t.expected <= t.high, JSON.stringify(t));
    assert.ok(turns.low.builder + turns.low.review <= turns.high.builder + turns.high.review);
  }
  assert.ok(PER_TURN_TOKENS.low < PER_TURN_TOKENS.expected && PER_TURN_TOKENS.expected < PER_TURN_TOKENS.high);
});
