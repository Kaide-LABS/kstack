// Build-turn stall window and hard ceiling: the defaults, how an existing `turnTimeoutMs` keeps loading, clamping, and the DriveConfig ->
// RunConfig threading of `turn_stall_ms`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultOsaConfig, OsaConfig } from "./osa-config.ts";
import { loadOsaConfig } from "../util/config-file.ts";
import { RunConfig } from "./run.ts";
import { DriveConfig } from "./driver.ts";
import { DEFAULT_TURN_CEILING_MS, DEFAULT_TURN_STALL_MS, derivePollMs, resolveTurnLimits } from "./turn-limits.ts";
import { buildPhaseRunConfig } from "../dispatch/driver-loop.ts";

const MINIMAL_RUN = {
  run_id: "11111111-1111-4111-8111-111111111111",
  repo_dir: ".",
  executor_providers: ["claude-code", "codex-cli"],
  phase: 1,
  spec_path: "spec/PHASE_1_SPEC.md",
  baby_prd_path: "baby-prd.md",
  context_path: "spec/context.md",
};

const MINIMAL_DRIVE = {
  repo_dir: ".",
  driver_run_id: "22222222-2222-4222-8222-222222222222",
  starting_phase: 1,
  starting_spec_path: "spec/PHASE_1_SPEC.md",
  baby_prd_path: "baby-prd.md",
  context_path: "spec/context.md",
  target_total_phases: 2,
  executor_providers: ["claude-code", "codex-cli"],
};

/** The limits a parsed `providers` block gives. */
const limitsOf = (p: { readonly turnTimeoutMs: number; readonly turnStallMs: number }) => resolveTurnLimits({ timeoutMs: p.turnTimeoutMs, stallMs: p.turnStallMs });

test("AC7: the default config gives a 600000 ms stall window and a 7200000 ms hard ceiling", () => {
  assert.equal(DEFAULT_TURN_STALL_MS, 600_000);
  assert.equal(DEFAULT_TURN_CEILING_MS, 7_200_000);
  assert.deepEqual(limitsOf(defaultOsaConfig().providers), { ceilingMs: 7_200_000, stallMs: 600_000, pollMs: 5000 });
  const run = RunConfig.parse(MINIMAL_RUN);
  const limits = resolveTurnLimits({ timeoutMs: run.turn_timeout_ms, stallMs: run.turn_stall_ms });
  assert.equal(limits.ceilingMs, 7_200_000);
  assert.equal(limits.stallMs, 600_000);
});

test("AC8: a config that sets only providers.turnTimeoutMs still loads; it is now the ceiling", async () => {
  const parsed = OsaConfig.safeParse({ providers: { turnTimeoutMs: 1_800_000 } });
  assert.equal(parsed.success, true);
  assert.ok(parsed.success);
  const limits = limitsOf(parsed.data.providers);
  assert.equal(limits.ceilingMs, 1_800_000);
  assert.equal(limits.stallMs, 600_000);

  const dir = await mkdtemp(join(tmpdir(), "osa-turn-limits-"));
  try {
    await writeFile(join(dir, "osa.config.json"), JSON.stringify({ providers: { turnTimeoutMs: 1_800_000 } }), "utf8");
    const loaded = await loadOsaConfig(dir);
    assert.equal(loaded.config.providers.turnTimeoutMs, 1_800_000);
    assert.equal(loaded.config.providers.turnStallMs, 600_000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a stall window above the ceiling is clamped to the ceiling", () => {
  assert.deepEqual(resolveTurnLimits({ timeoutMs: 800, stallMs: 5000 }), { ceilingMs: 800, stallMs: 800, pollMs: 200 });
  assert.equal(resolveTurnLimits({ timeoutMs: 300_000 }).stallMs, 300_000);
});

test("derivePollMs is a quarter of the stall window, between 50 ms and 5 s", () => {
  assert.equal(derivePollMs(400), 100);
  assert.equal(derivePollMs(100), 50);
  assert.equal(derivePollMs(600_000), 5000);
});

test("buildPhaseRunConfig threads turn_stall_ms when it is set and leaves it out when it is absent", () => {
  const without = buildPhaseRunConfig(DriveConfig.parse(MINIMAL_DRIVE), 1, "spec/PHASE_1_SPEC.md", false);
  assert.equal("turn_stall_ms" in without, false);
  assert.equal(without.turn_timeout_ms, 7_200_000);
  const withStall = buildPhaseRunConfig(DriveConfig.parse({ ...MINIMAL_DRIVE, turn_stall_ms: 120_000, turn_timeout_ms: 900_000 }), 2, "spec/PHASE_2_SPEC.md", true);
  assert.equal(withStall.turn_stall_ms, 120_000);
  assert.equal(withStall.turn_timeout_ms, 900_000);
  assert.equal(RunConfig.safeParse(withStall).success, true);
});
