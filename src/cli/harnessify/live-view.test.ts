import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runHarnessify } from "./index.ts";
import { capturingDeps, makeFakeRun } from "./fixtures.ts";
import type { FakeRun } from "./fixtures.ts";
import { LiveWatchPrinter, renderLiveLine } from "./live-view.ts";
import type { LiveTurnView } from "./live-view.ts";

const T0 = Date.parse("2026-12-09T10:00:00.000Z");
const turn = (over: Partial<LiveTurnView> = {}): LiveTurnView => ({
  turn_id: "p1/t0",
  role: "builder",
  part: "A",
  provider: "kiro-cli",
  started_at: "2026-12-09T10:00:00.000Z",
  last_activity_at: "2026-12-09T10:00:40.000Z",
  tool_calls: 3,
  last_action: "editing src/lru.js",
  files_touched: ["src/lru.js"],
  bytes_received: 900,
  quiet: false,
  last_event: null,
  purpose: null,
  about: null,
  model: null,
  doing: null,
  doing_since: null,
  written: 0,
  steps: [],
  note: null,
  ...over,
});
const writeLive = (run: FakeRun, turns: LiveTurnView[]): Promise<void> => writeFile(join(run.folder, "live-turns.json"), JSON.stringify({ schema_version: 1, updated_at: new Date().toISOString(), turns }), "utf8");

test("the live line reads: Part | provider | role | elapsed | action | tool calls", () => {
  assert.equal(renderLiveLine(turn(), T0 + 42_000), "Part A | kiro-cli | builder | 42s | editing src/lru.js | 3 tool calls");
  assert.equal(renderLiveLine(turn({ part: null, tool_calls: 1, last_action: "thinking" }), T0 + 65_000), "kiro-cli | builder | 1m 05s | thinking | 1 tool call");
});

test("a quiet turn says 'no output for N s', never 'stuck'; a provider with no parser gets the generic line", () => {
  const quiet = renderLiveLine(turn({ quiet: true }), T0 + 160_000);
  assert.match(quiet, /no output for 120 s$/);
  assert.doesNotMatch(quiet, /stuck/i);
  assert.equal(renderLiveLine(turn({ provider: "claude-code", last_action: null, tool_calls: 0 }), T0 + 5_000), "Part A | claude-code | builder | 5s | output received (900 bytes)");
  assert.match(renderLiveLine(turn({ last_action: null, last_event: "metadata" }), T0 + 5_000), /activity seen \(metadata\)/);
});

test("status shows the running turns and keeps every old line; without a live file the output is unchanged", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("run_started");
  const d0 = capturingDeps(run.runsDir);
  await runHarnessify(["status", run.runId], d0);
  const plain = d0.outText();
  assert.doesNotMatch(plain, /running turns/);
  await writeLive(run, [turn()]);
  const d = capturingDeps(run.runsDir);
  assert.equal(await runHarnessify(["status", run.runId], d), 0);
  assert.ok(d.outText().startsWith(plain), "the old lines come first, unchanged");
  assert.match(d.outText(), /\nrunning turns:\n  Part A \| kiro-cli \| builder \| 0s \| editing src\/lru\.js \| 3 tool calls\n$/);
});

test("status --json only ADDS liveTurns, and only while running", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  const d0 = capturingDeps(run.runsDir);
  await runHarnessify(["status", run.runId, "--json"], d0);
  const before = JSON.parse(d0.outText()) as Record<string, unknown>;
  await writeLive(run, [turn()]);
  const d = capturingDeps(run.runsDir);
  await runHarnessify(["status", run.runId, "--json"], d);
  const after = JSON.parse(d.outText()) as Record<string, unknown>;
  const { liveTurns, ...rest } = after;
  assert.deepEqual(rest, before);
  assert.equal((liveTurns as unknown[]).length, 1);
  await run.finish({ ok: true });
  const d2 = capturingDeps(run.runsDir);
  await runHarnessify(["status", run.runId, "--json"], d2);
  assert.equal("liveTurns" in (JSON.parse(d2.outText()) as object), false);
});

test("watch prints a live line when not a terminal, once per change, and none in --json", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("run_started");
  await writeLive(run, [turn()]);
  const d = capturingDeps(run.runsDir, 50);
  const watching = runHarnessify(["watch", run.runId], d);
  await new Promise((r) => setTimeout(r, 400));
  await run.finish({ ok: true });
  assert.equal(await watching, 0);
  const lines = d.outText().split("\n").filter((l) => l.includes("kiro-cli | builder"));
  assert.equal(lines.length, 1, d.outText());
  const dj = capturingDeps(run.runsDir, 50);
  await runHarnessify(["watch", run.runId, "--json"], dj);
  assert.doesNotMatch(dj.outText(), /kiro-cli/);
});

test("on a terminal the live block is redrawn in place", () => {
  let out = "";
  const p = new LiveWatchPrinter(true);
  p.update([turn()], T0, (s) => void (out += s));
  p.update([turn({ tool_calls: 4 })], T0, (s) => void (out += s));
  assert.match(out, /\x1b\[1A\x1b\[0J/);
});
