// The record of how even a phase's parts were: lines changed per part (read from git), wall and setup time, and the imbalance figures. Part of what makes
// `build.parallel.similarSizedParts` measurable.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess } from "../util/exec.ts";
import type { TurnLedgerEntry } from "./turn-ledger.ts";
import { balanceReport, builderTurnsOf, parseNumstat, partSizeOf } from "./part-balance.ts";

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ command: "git", args, cwd, timeoutMs: 120_000 });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

test("parseNumstat counts files and lines; a binary file is a file with no lines; empty output is nothing", () => {
  assert.deepEqual(parseNumstat("10\t2\tsrc/a.ts\0 3\t0\tsrc/b.ts\0-\t-\timg.png\0".replace(" 3", "3")), { files: 3, added: 13, deleted: 2 });
  assert.deepEqual(parseNumstat(""), { files: 0, added: 0, deleted: 0 });
});

test("partSizeOf reads what a branch changed from the base, and says null for a branch git cannot read", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "osa-balance-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await git(dir, ["init", "--quiet", "-b", "main"]);
  await git(dir, ["config", "user.email", "t@example.com"]);
  await git(dir, ["config", "user.name", "t"]);
  await writeFile(join(dir, "keep.txt"), "one\ntwo\n", "utf8");
  await git(dir, ["add", "-A"]);
  await git(dir, ["commit", "--quiet", "-m", "base"]);
  const base = await git(dir, ["rev-parse", "HEAD"]);
  await git(dir, ["checkout", "--quiet", "-b", "part"]);
  await mkdir(join(dir, "src"), { recursive: true });
  await writeFile(join(dir, "src", "a.ts"), "a\nb\nc\n", "utf8");
  await writeFile(join(dir, "keep.txt"), "one\n", "utf8");
  await git(dir, ["add", "-A"]);
  await git(dir, ["commit", "--quiet", "-m", "part work"]);
  assert.deepEqual(await partSizeOf(dir, base, "part"), { files: 2, added: 3, deleted: 1 });
  assert.equal(await partSizeOf(dir, base, "no-such-branch"), null);
});

test("balanceReport: the ratios, the slowest part, and the imbalance (longest minus mean) of an uneven pair", () => {
  const report = balanceReport([
    { part: "p1-a", state: "built", size: { files: 3, added: 150, deleted: 10 }, startedAt: 1000, endedAt: 61_000, builderStartedAt: 1500, reviewMs: 20_000, builderTurns: null },
    { part: "p1-b", state: "built", size: { files: 2, added: 90, deleted: 0 }, startedAt: 1000, endedAt: 41_000, builderStartedAt: 4000, reviewMs: null, builderTurns: null },
  ]);
  assert.equal(report.parts[0]?.lines_changed, 160);
  assert.equal(report.parts[0]?.wall_ms, 60_000);
  assert.equal(report.parts[0]?.setup_ms, 500);
  assert.equal(report.parts[1]?.setup_ms, 3000);
  assert.equal(report.parts[1]?.review_ms, null);
  assert.equal(report.lines_ratio, 1.78);
  assert.equal(report.wall_ratio, 1.5);
  assert.equal(report.slowest_part, "p1-a");
  assert.equal(report.imbalance_ms, 10_000, "60 s against a mean of 50 s: perfect balance saves at most 10 s of the builder phase");
});

test("balanceReport: what is not known stays null, and nothing is guessed", () => {
  const report = balanceReport([
    { part: "p1-a", state: "built", size: null, startedAt: null, endedAt: null, builderStartedAt: null, reviewMs: null, builderTurns: null },
    { part: "p1-b", state: "failed", size: { files: 0, added: 0, deleted: 0 }, startedAt: 5, endedAt: 9, builderStartedAt: null, reviewMs: null, builderTurns: null },
  ]);
  assert.equal(report.lines_ratio, null);
  assert.equal(report.wall_ratio, null);
  assert.equal(report.parts[0]?.wall_ms, null);
  assert.equal(report.parts[1]?.setup_ms, null);
  assert.equal(report.slowest_part, "p1-b");
  assert.equal(report.imbalance_ms, 0);
  assert.deepEqual(balanceReport([]).parts, []);
});

test("builderTurnsOf: a part's builder turns with their harness times; not known is null, and a turn that ran no process is left out", () => {
  const entry = (o: Partial<TurnLedgerEntry>): TurnLedgerEntry => ({
    phase: 1,
    phase_run_id: "3fa85f64-5717-4562-b3fc-2c963f66afa1",
    part: "p1-a",
    turn_index: 0,
    slot_index: 0,
    archetype: "executor",
    provider: "codex-cli",
    session: { support: "none", id: null, mode: "none" },
    state: "completed",
    head_before: "0".repeat(40),
    commits: [],
    handoff_path: "x.json",
    failure_kind: null,
    started_at: "2026-12-24T12:00:00.000Z",
    ended_at: "2026-12-24T12:05:00.000Z",
    ...o,
  });
  const times = { slot_granted_at: "2026-12-24T12:01:00.000Z", process_ended_at: "2026-12-24T12:04:00.000Z" };
  assert.deepEqual(
    builderTurnsOf(
      [
        entry(times),
        entry({ turn_index: 1 }),
        entry({ turn_index: 2, state: "started", ended_at: null, slot_granted_at: null, process_ended_at: null }),
        entry({ turn_index: 3, state: "failed", slot_granted_at: null, process_ended_at: null }),
        entry({ turn_index: 4, state: "stopped", slot_granted_at: times.slot_granted_at, process_ended_at: null }),
        entry({ turn_index: 5, archetype: "reviewer" }),
        entry({ turn_index: 6, part: "p1-b", ...times }),
      ],
      "p1-a",
    ),
    [
      { turn_index: 0, ...times },
      { turn_index: 1, slot_granted_at: null, process_ended_at: null },
      { turn_index: 2, slot_granted_at: null, process_ended_at: null },
    ],
    "kept: a timed turn, one from an older ledger, one never seen to end; left out: never got a slot, refused after it, a reviewer, another part",
  );
});
