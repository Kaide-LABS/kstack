// Tests of the swarm benchmark harness, with fake measurement records and the fake executor. No model is called.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NOT_OBSERVABLE, MeasurementRecord } from "../../src/osa/measurements.ts";
import { compareRuns, median, renderComparison, THRESHOLDS } from "./compare.ts";
import { parseChecks, parseTapCounts, runAcceptance, runRepoTests } from "./evaluate.ts";
import { fakeBuild, fakeTimes, seeded } from "./fake.ts";
import { measureRecord, partClock, partsOverlapped, spansOverlap, tokensFromEvents } from "./measure.ts";
import { estimateSpend, parseProviders, realCommand, realConfig, renderEstimate } from "./real.ts";
import { buildReport, cliResultError, runBench } from "./runner.ts";
import { extraDefects, renderTable, toTableRows } from "./table.ts";
import { BENCH_DIR, LARGE_TASKS_DIR, loadAllTasks, smallestTask } from "./tasks.ts";
import type { RunRow, TaskDef, Variant } from "./types.ts";

function row(task: string, variant: Variant, o: Partial<RunRow> = {}): RunRow {
  return {
    task,
    variant,
    repeat: 0,
    source: "fake",
    build_wall_ms: 100_000,
    total_wall_ms: 130_000,
    tokens: 100_000,
    token_source: "reported",
    turns: 3,
    parallel_engaged: variant === "swarm",
    tests_pass: 6,
    tests_fail: 0,
    checks: [
      { name: "c1", pass: true },
      { name: "c2", pass: true },
    ],
    osa_run_id: null,
    error: null,
    ...o,
  };
}
// Two repeats of a pair: a task needs at least 2 finished runs of each variant before it can give a verdict.
const pairOf = (task: string, wallRatio: number, tokenRatio: number, swarm: Partial<RunRow> = {}): RunRow[] =>
  [0, 1].flatMap((repeat) => [
    row(task, "sequential", { repeat }),
    row(task, "swarm", { repeat, build_wall_ms: 100_000 * wallRatio, tokens: 100_000 * tokenRatio, ...swarm }),
  ]);
const verdicts = (rows: RunRow[]): string => compareRuns(rows).thresholds.map((t) => t.verdict).join(",");

// ---- tasks

test("five tasks, each with two parts, a reference solution that passes every acceptance check, and an empty repository that passes none", async () => {
  const tasks = await loadAllTasks();
  assert.equal(tasks.length, 5);
  assert.equal(smallestTask(tasks).id, "wordcount");
  for (const t of tasks) {
    assert.equal(t.parts.length, 2, t.id);
    const dir = await mkdtemp(join(tmpdir(), "osa-bench-ref-"));
    const empty = await mkdtemp(join(tmpdir(), "osa-bench-empty-"));
    try {
      await cp(join(t.dir, "fixture"), dir, { recursive: true });
      await cp(join(t.dir, "reference"), dir, { recursive: true });
      const ok = await runAcceptance(t, dir);
      assert.ok(ok !== null && ok.length >= 8, `${t.id}: checks ran`);
      assert.deepEqual(ok.filter((c) => !c.pass).map((c) => c.name), [], `${t.id}: reference passes every check`);
      const none = await runAcceptance(t, empty);
      assert.ok(none !== null && none.length === ok.length && none.every((c) => !c.pass), `${t.id}: an empty repository fails every check`);
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      await rm(empty, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
});

test("the larger tasks are separate from the default five; each has 25 to 40 checks that the reference passes and an empty repository fails", async () => {
  const large = await loadAllTasks(LARGE_TASKS_DIR);
  assert.ok(large.length >= 1);
  const defaults = (await loadAllTasks()).map((t) => t.id);
  for (const t of large) {
    assert.ok(!defaults.includes(t.id), `${t.id} is not one of the default tasks`);
    assert.equal(t.parts.length, 2, t.id);
    const dir = await mkdtemp(join(tmpdir(), "osa-bench-ref-"));
    const empty = await mkdtemp(join(tmpdir(), "osa-bench-empty-"));
    try {
      await cp(join(t.dir, "fixture"), dir, { recursive: true });
      await cp(join(t.dir, "reference"), dir, { recursive: true });
      const ok = await runAcceptance(t, dir);
      assert.ok(ok !== null && ok.length >= 25 && ok.length <= 40, `${t.id}: 25 to 40 checks ran`);
      assert.deepEqual(ok.filter((c) => !c.pass).map((c) => c.name), [], `${t.id}: reference passes every check`);
      const own = await runRepoTests(dir);
      assert.ok(own.pass > 0 && own.fail === 0, `${t.id}: the reference's own tests pass`);
      const none = await runAcceptance(t, empty);
      assert.ok(none !== null && none.length === ok.length && none.every((c) => !c.pass), `${t.id}: an empty repository fails every check`);
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      await rm(empty, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
});

// ---- measurement reading

test("tokens: reported usage is preferred, the estimate is the fallback, only the run scope counts, the last record wins", () => {
  const ev = (data: Record<string, unknown>): string => JSON.stringify({ schema_version: 1, event: "token_breakdown", data });
  const reported = { inputTokens: 700, outputTokens: 200, cacheReadTokens: 99_999, cacheCreationTokens: 100 };
  assert.deepEqual(tokensFromEvents(ev({ scope: "run", total: 5000, reported })), { tokens: 1000, source: "reported" });
  assert.deepEqual(tokensFromEvents(ev({ scope: "run", total: 5000, reported: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 } })), { tokens: 5000, source: "estimated" });
  assert.deepEqual(tokensFromEvents(ev({ scope: "phase-1", total: 5000, reported })), { tokens: null, source: "none" });
  assert.deepEqual(tokensFromEvents(`not json\n${ev({ scope: "run", total: 1 })}\n${ev({ scope: "run", total: 2 })}\n`), { tokens: 2, source: "estimated" });
  assert.deepEqual(tokensFromEvents(""), { tokens: null, source: "none" });
});

async function fakeRecord(variant: Variant, profile: "typical" | "no-engage" = "typical"): Promise<MeasurementRecord> {
  const task = (await loadAllTasks())[0] as TaskDef;
  const dir = await mkdtemp(join(tmpdir(), "osa-bench-rec-"));
  try {
    const id = await fakeBuild({ task, variant, repeat: 0, profile, seed: "s", repoDir: dir });
    const { collectRun } = await import("./measure.ts");
    const got = await collectRun(dir);
    assert.equal(got?.measured.osa_run_id, id);
    const { readFile } = await import("node:fs/promises");
    return MeasurementRecord.parse(JSON.parse(await readFile(join(dir, ".osa", "runs", id, "measurements.json"), "utf8")));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

test("a fake record is a valid measurement record; overlap of builder turns is read from the turn times", async () => {
  const seq = await fakeRecord("sequential");
  const swarm = await fakeRecord("swarm");
  const noEngage = await fakeRecord("swarm", "no-engage");
  assert.deepEqual(seq.not_observable, [...NOT_OBSERVABLE]);
  assert.equal(partsOverlapped(seq), false);
  assert.equal(partsOverlapped(swarm), true);
  assert.equal(partsOverlapped(noEngage), false);
  const m = measureRecord(swarm);
  assert.equal(m.turns, 3);
  assert.equal(m.build_wall_ms, swarm.stages.find((s) => s.stage === "build")?.wall_ms);
  assert.ok((m.total_wall_ms ?? 0) > (m.build_wall_ms ?? 0));
  assert.ok((measureRecord(swarm).build_wall_ms ?? 0) < (measureRecord(seq).build_wall_ms ?? 0), "the swarm's builder turns overlap, so its build is shorter");
});

test("fake times are deterministic from the seed and the same for a pair", async () => {
  const t = (await loadAllTasks())[0] as TaskDef;
  assert.equal(seeded("x"), seeded("x"));
  assert.notEqual(seeded("x"), seeded("y"));
  assert.deepEqual(fakeTimes(t, 0, "s"), fakeTimes(t, 0, "s"));
  assert.notDeepEqual(fakeTimes(t, 0, "s"), fakeTimes(t, 1, "s"));
});

test("acceptance output and TAP counts are parsed; garbage is not a result", () => {
  assert.deepEqual(parseChecks('noise\n[{"name":"a","pass":true},{"name":"b","pass":false}]\n'), [{ name: "a", pass: true }, { name: "b", pass: false }]);
  assert.equal(parseChecks("nothing"), null);
  assert.equal(parseChecks('[{"name":1}]'), null);
  assert.deepEqual(parseTapCounts("ok 1\n# tests 7\n# pass 5\n# fail 2\n"), { pass: 5, fail: 2 });
  assert.deepEqual(parseTapCounts(""), { pass: 0, fail: 0 });
});

// ---- table

test("extra defects: a check failing in the swarm run that passes in the sequential run; nothing else", () => {
  const seq = row("t", "sequential", { checks: [{ name: "a", pass: true }, { name: "b", pass: false }, { name: "c", pass: true }] });
  const swarm = row("t", "swarm", { checks: [{ name: "a", pass: false }, { name: "b", pass: false }, { name: "c", pass: true }, { name: "new", pass: false }] });
  assert.equal(extraDefects(seq, swarm), 1, "only a: b fails in both, new is unknown to the sequential run");
  assert.equal(extraDefects(seq, row("t", "swarm", { checks: [] })), 0);
});

test("the table has one line per run, with counts, extra defects only on swarm rows, and n/a for missing numbers", () => {
  const rows = [
    row("t", "sequential"),
    row("t", "swarm", { checks: [{ name: "c1", pass: false }, { name: "c2", pass: true }], tests_fail: 1 }),
    row("u", "sequential", { build_wall_ms: null, tokens: null, token_source: "none", error: "boom" }),
  ];
  const t = toTableRows(rows);
  assert.deepEqual(t.map((r) => r.extra_defects), [null, 1, null]);
  assert.deepEqual(t.map((r) => `${String(r.checks_pass)}/${String(r.checks_total)}`), ["2/2", "1/2", "2/2"]);
  const lines = renderTable(rows).split("\n");
  assert.equal(lines.length, 2 + rows.length);
  assert.match(lines[2] as string, /\| t \| sequential \| 1 \| 100\.0 \| 130\.0 \| 100000 \| reported \| 3 \| - \| 6\/0 \| 2\/2 \| - \| {2}\|$/);
  assert.match(lines[3] as string, /\| swarm \| 1 \| 100\.0 .*\| yes \| 6\/1 \| 1\/2 \| 1 \|/);
  assert.match(lines[4] as string, /\| n\/a \| 130\.0 \(error\) \| n\/a \| none .* \| boom \|$/);
});

// ---- comparison and thresholds

test("thresholds: 75% wall, 115% tokens and zero extra defects are limits that pass exactly at the limit", () => {
  assert.deepEqual(THRESHOLDS, { wallRatioMax: 0.75, tokenRatioMax: 1.15, extraDefectsMax: 0 });
  assert.equal(verdicts(pairOf("a", 0.75, 1.15)), "PASS,PASS,PASS");
  assert.equal(verdicts(pairOf("a", 0.76, 1.15)), "FAIL,PASS,PASS");
  assert.equal(verdicts(pairOf("a", 0.5, 1.16)), "PASS,FAIL,PASS");
  assert.equal(verdicts(pairOf("a", 0.5, 1, { checks: [{ name: "c1", pass: false }, { name: "c2", pass: true }] })), "PASS,PASS,FAIL");
  const c = compareRuns(pairOf("a", 0.6, 1.1));
  assert.equal(c.overall, "PASS");
  assert.equal(c.wallRatio, 0.6);
  assert.match(renderComparison(c), /PASS {4}wall time: 60\.0%/);
  assert.match(renderComparison(c), /OVERALL PASS/);
  assert.match(renderComparison(compareRuns(pairOf("a", 0.9, 1.1))), /FAIL {4}wall time: 90\.0%/);
});

test("the overall ratio sums the tasks, so a long task weighs more; every pair needs both variants", () => {
  const rows = [
    row("long", "sequential", { build_wall_ms: 900_000 }),
    row("long", "swarm", { build_wall_ms: 600_000 }),
    row("short", "sequential", { build_wall_ms: 100_000 }),
    row("short", "swarm", { build_wall_ms: 100_000 }),
  ];
  const c = compareRuns(rows);
  assert.equal(c.wallRatio, 0.7);
  assert.equal(c.tasks.find((t) => t.task === "short")?.wallRatio, 1);
  assert.equal(verdicts([row("a", "sequential")]), "NO DATA,NO DATA,NO DATA");
  assert.equal(compareRuns([]).overall, "INCONCLUSIVE");
});

test("missing numbers are NO DATA, never a pass", () => {
  const c = compareRuns(pairOf("a", 0.5, 1, { tokens: null, token_source: "none" }));
  assert.deepEqual(c.thresholds.map((t) => t.verdict), ["PASS", "NO DATA", "PASS"]);
  assert.equal(c.overall, "INCONCLUSIVE");
});

test("repeats: the median of each variant is compared, and extra defects are counted per matching repeat", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), null);
  const rows: RunRow[] = [];
  for (const [i, ratio] of [0.6, 0.7, 2.0].entries()) rows.push(row("a", "sequential", { repeat: i }), row("a", "swarm", { repeat: i, build_wall_ms: 100_000 * ratio }));
  assert.equal(compareRuns(rows).wallRatio, 0.7, "median of 0.6, 0.7, 2.0");
  rows[3] = row("a", "swarm", { repeat: 1, checks: [{ name: "c1", pass: false }, { name: "c2", pass: false }] });
  assert.equal(compareRuns(rows).extraDefects, 2);
});

test("a swarm that never ran two parts at once is INCONCLUSIVE even when the numbers pass", () => {
  const c = compareRuns(pairOf("a", 0.5, 1, { parallel_engaged: false }));
  assert.deepEqual(c.thresholds.map((t) => t.verdict), ["PASS", "PASS", "PASS"]);
  assert.deepEqual(c.notEngaged, ["a"]);
  assert.equal(c.overall, "INCONCLUSIVE");
  assert.match(renderComparison(c), /never ran two parts at once on: a/);
});

// ---- whole harness with the fake executor

test("fake mode end to end: typical passes, token-heavy and defect fail on their own threshold, no-engage is inconclusive", async () => {
  const tasks = (await loadAllTasks()).slice(0, 2);
  const base = { mode: "fake", tasks, repeats: 2, seed: "t", providers: null, timeoutMs: 60_000 } as const;
  const typical = await runBench({ ...base, fakeProfile: "typical" });
  assert.equal(typical.length, 8);
  assert.deepEqual(typical.map((r) => r.variant), ["sequential", "swarm", "sequential", "swarm", "sequential", "swarm", "sequential", "swarm"]);
  assert.ok(typical.every((r) => r.error === null && r.tests_fail === 0 && r.tests_pass > 0 && r.checks.length >= 8 && r.checks.every((c) => c.pass)));
  const r1 = buildReport(typical, "t", ["n"]);
  assert.equal(r1.comparison.overall, "PASS");
  assert.match(r1.markdown, /OVERALL PASS/);
  assert.equal(verdicts(await runBench({ ...base, fakeProfile: "token-heavy" })), "PASS,FAIL,PASS");
  assert.equal(verdicts(await runBench({ ...base, fakeProfile: "defect" })), "PASS,PASS,FAIL");
  const none = compareRuns(await runBench({ ...base, fakeProfile: "no-engage" }));
  assert.equal(none.overall, "FAIL", "no overlap means no wall-time gain: wall time fails, and the note says why");
  assert.equal(none.notEngaged.length, 2);
});

// ---- real mode: nothing here spends anything

test("real mode helpers: one or two valid providers, a config that differs only in the parallel switch, an estimate", async () => {
  assert.deepEqual(parseProviders("codex-cli, claude-code"), ["codex-cli", "claude-code"]);
  // One provider on both seats is allowed (the swarm then needs --seats 2 and --model); an unknown id or three ids are not.
  assert.deepEqual(parseProviders("kiro-cli"), ["kiro-cli", "kiro-cli"]);
  assert.deepEqual(parseProviders("claude-code,claude-code"), ["claude-code", "claude-code"]);
  assert.throws(() => parseProviders("nope"), /one or two provider ids/);
  assert.throws(() => parseProviders("claude-code,nope"), /one or two provider ids/);
  assert.throws(() => parseProviders("claude-code,codex-cli,kiro-cli"), /one or two provider ids/);
  const kiroOnly = realConfig("swarm", ["kiro-cli", "kiro-cli"], { research: false, premortem: false, seats: 2, providerModel: "claude-sonnet-5.5" });
  assert.deepEqual(kiroOnly.providers.pool, [{ provider: "kiro-cli", model: "claude-sonnet-5.5", maxConcurrent: 2 }]);
  assert.deepEqual(kiroOnly.providers.seatModels, ["claude-sonnet-5.5", "claude-sonnet-5.5"]);
  const off = realConfig("sequential", ["codex-cli", "claude-code"]);
  const on = realConfig("swarm", ["codex-cli", "claude-code"]);
  assert.equal(off.build.parallel.enabled, false);
  assert.equal(on.build.parallel.enabled, true);
  assert.deepEqual({ ...on, build: { ...on.build, parallel: { ...on.build.parallel, enabled: false } } }, off);
  const tasks = await loadAllTasks();
  const e = estimateSpend(tasks, 3, 10);
  assert.equal(e.runs, 30);
  assert.equal(e.tokens, Math.round(tasks.reduce((n, t) => n + t.estimate.sequentialTokens, 0) * 3 * 2.15));
  assert.match(renderEstimate(e), /NOT a measurement/);
  const t = tasks[0] as TaskDef;
  const cmd = realCommand(t, "/some/repo");
  assert.ok(cmd.args.includes("--yes") && cmd.args.includes("/some/repo") && cmd.args.includes(t.goal));
});

function runCli(args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "NODE_TEST_CONTEXT") env[k] = v;
  return new Promise((resolve) => {
    execFile(process.execPath, [join(BENCH_DIR, "run.ts"), ...args], { env, timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ code: err === null ? 0 : typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1, stdout, stderr });
    });
  });
}

test("a larger task runs only when named: --tasks finds it in tasks-large, and an unknown id is still refused", async () => {
  const out = await realpath(await mkdtemp(join(tmpdir(), "osa-bench-out-")));
  try {
    const r = await runCli(["--tasks", "exprlang", "--repeats", "2", "--out", out]);
    assert.equal(r.code, 0, r.stderr);
    const { readFile } = await import("node:fs/promises");
    const rows = (JSON.parse(await readFile(join(out, "results.json"), "utf8")) as { rows: { task: string }[] }).rows;
    assert.deepEqual(rows.map((x) => x.task), ["exprlang", "exprlang", "exprlang", "exprlang"]);
    const bad = await runCli(["--tasks", "nosuchtask", "--out", out]);
    assert.equal(bad.code, 2);
    assert.match(bad.stderr, /unknown task\(s\): nosuchtask; known: .*wordcount.*exprlang/);
  } finally {
    await rm(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("real mode refuses to start without --confirm-spend, and prints the estimate first", async () => {
  const r = await runCli(["--mode", "real", "--providers", "codex-cli,claude-code"]);
  assert.equal(r.code, 2);
  assert.match(r.stdout, /Estimated spend: 10 OSA builds/);
  assert.match(r.stderr, /--confirm-spend/);
  assert.match(r.stderr, /Nothing was started/);
  assert.doesNotMatch(r.stderr, /^running /m);
});

test("real mode with --confirm-spend still refuses an unknown provider, or none, before starting anything", async () => {
  const bad = await runCli(["--mode", "real", "--confirm-spend", "--providers", "nope"]);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /one or two provider ids/);
  const none = await runCli(["--mode", "real", "--confirm-spend"]);
  assert.equal(none.code, 2);
  assert.match(none.stderr, /needs --providers/);
  assert.doesNotMatch(bad.stderr + none.stderr, /^running /m);
});

test("fake mode runs from the command line and writes results.md and results.json", async () => {
  const out = await realpath(await mkdtemp(join(tmpdir(), "osa-bench-out-")));
  try {
    const r = await runCli(["--tasks", "wordcount", "--repeats", "2", "--out", out]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /FAKE MODE/);
    const { readFile } = await import("node:fs/promises");
    assert.match(await readFile(join(out, "results.md"), "utf8"), /OVERALL PASS/);
    assert.equal((JSON.parse(await readFile(join(out, "results.json"), "utf8")) as { rows: unknown[] }).rows.length, 4);
  } finally {
    await rm(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("spansOverlap: two parts in flight at the same moment", () => {
  assert.equal(spansOverlap([{ part: "a", from: 10, to: 20 }, { part: "b", from: 15, to: 30 }]), true);
  assert.equal(spansOverlap([{ part: "a", from: 10, to: 20 }, { part: "b", from: 20, to: 30 }]), false);
  assert.equal(spansOverlap([{ part: "a", from: 10, to: 20 }, { part: "a", from: 15, to: 30 }]), false, "two turns of one part are not an overlap");
});

test("the builders of parts are timed by the harness: the last parts_balance of each phase, and anything missing makes it incomplete", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "osa-bench-parts-")));
  try {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const turn = (from: string | null, to: string | null) => ({ turn_index: 0, slot_granted_at: from, process_ended_at: to });
    const T = (s: number): string => `2026-12-08T08:21:${String(s).padStart(2, "0")}.000Z`;
    const balance = (phase: number, parts: Record<string, unknown>): string => `${JSON.stringify({ event: "parts_balance", data: { phase, parts: Object.entries(parts).map(([part, builder_turns]) => (builder_turns === undefined ? { part } : { part, builder_turns })) } })}\n`;
    const index = (...names: string[]): Promise<void> => writeFile(join(dir, "parts.json"), JSON.stringify({ entries: names.map((name) => ({ phase: 1, name })) }));
    const a = [turn(T(10), T(20))];
    const b = [turn(T(12), T(40))];

    assert.deepEqual(await partClock(dir, ""), { spans: [], complete: true }, "a run without parts has nothing to know");
    await index("p1-a", "p1-b");
    // What a builder model typed in its hand-over record is not a time.
    await mkdir(join(dir, "parts", "p1-a", "handoff", "1"), { recursive: true });
    await writeFile(join(dir, "parts", "p1-a", "handoff", "1", "000-executor-x.json"), JSON.stringify({ role: "executor", started_at: T(1), completed_at: T(59) }));
    assert.deepEqual(await partClock(dir, ""), { spans: [], complete: false }, "parts, but no parts_balance (a run cut off while they were built)");

    const good = await partClock(dir, balance(1, { "p1-a": a, "p1-b": b }));
    assert.equal(good.complete, true);
    assert.deepEqual(good.spans.map((s) => [s.part, s.to - s.from]), [["p1-a", 10_000], ["p1-b", 28_000]]);
    assert.deepEqual(await partClock(dir, balance(1, { "p1-a": a, "p1-b": null }) + balance(1, { "p1-a": a, "p1-b": b })), good, "a resumed phase records itself again, complete");
    assert.equal((await partClock(dir, balance(1, { "p1-a": a, "p1-b": [] }))).complete, true, "a part whose builder never ran is known");

    const incomplete: readonly [string, string][] = [
      ["an event of an older harness", balance(1, { "p1-a": undefined, "p1-b": undefined })],
      ["a ledger that could not be read", balance(1, { "p1-a": a, "p1-b": null })],
      ["a turn with no end", balance(1, { "p1-a": a, "p1-b": [turn(T(12), null)] })],
      ["a turn from an older ledger", balance(1, { "p1-a": a, "p1-b": [turn(null, null)] })],
      ["a clock that went backwards", balance(1, { "p1-a": a, "p1-b": [turn(T(40), T(12))] })],
      ["a part that is missing", balance(1, { "p1-a": a })],
      ["a line that was cut off", balance(1, { "p1-a": a, "p1-b": b }).slice(0, -20)],
    ];
    for (const [name, events] of incomplete) assert.equal((await partClock(dir, events)).complete, false, name);
    await writeFile(join(dir, "parts.json"), "{ not json");
    assert.equal((await partClock(dir, balance(1, { "p1-a": a, "p1-b": b }))).complete, false, "a parts index that cannot be read");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("real mode leaves research and the pre-mortem off by default (the swarm is a build-layer feature), and each can be switched on", () => {
  const providers = ["claude-code", "kiro-cli"] as const;
  const dflt = realConfig("swarm", providers);
  assert.equal(dflt.research.enabled, false);
  assert.equal(dflt.premortem.mode, "off");
  const full = realConfig("swarm", providers, { research: true, premortem: true });
  assert.equal(full.research.enabled, true);
  assert.equal(full.premortem.mode, "on");
  assert.deepEqual({ ...realConfig("sequential", providers), build: dflt.build }, { ...dflt, build: dflt.build }, "the two variants still differ only in build.parallel.enabled");
});

test("--part-reviewers sets build.parallel.partReviewers for the swarm variant only", () => {
  const providers = ["claude-code", "codex-cli"] as const;
  assert.equal(realConfig("swarm", providers, { research: false, premortem: false, partReviewers: true }).build.parallel.partReviewers, true);
  assert.equal(realConfig("sequential", providers, { research: false, premortem: false, partReviewers: true }).build.parallel.partReviewers, undefined);
  assert.equal(realConfig("swarm", providers).build.parallel.partReviewers, undefined, "off unless asked for");
  assert.equal(realConfig("swarm", providers, { research: false, premortem: false, overlapReview: true }).build.parallel.partReviewers, undefined);
});

test("a failed real run reports the error recorded in cli-result.json, and null when there is none", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-bench-cause-"));
  try {
    assert.equal(await cliResultError(dir), null, "no .osa folder");
    const run = join(dir, ".osa", "runs", "11111111-1111-4111-8111-111111111111");
    await mkdir(run, { recursive: true });
    await writeFile(join(run, "cli-result.json"), JSON.stringify({ finished_at: "2026-01-01T00:00:00Z", report: null, error: null, cancelled: false }), "utf8");
    assert.equal(await cliResultError(dir), null, "a record with no error");
    await writeFile(join(run, "cli-result.json"), JSON.stringify({ finished_at: "2026-01-01T00:00:00Z", report: null, error: "Invalid input: expected object, received undefined at halt\nmore", cancelled: false }), "utf8");
    assert.equal(await cliResultError(dir), "Invalid input: expected object, received undefined at halt", "first line of the recorded error");
    // The report's problems beat a top-level error that is only a provider warning.
    const warning = "Kiro pricing: credits are not tokens";
    await writeFile(join(run, "cli-result.json"), JSON.stringify({ finished_at: "2026-01-01T00:00:00Z", report: { ok: false, problems: ["", "The reviewer changed src/tokenize.js after the tests ran.\nmore"] }, error: warning, cancelled: false }), "utf8");
    assert.equal(await cliResultError(dir), "The reviewer changed src/tokenize.js after the tests ran.", "first line of the report's first problem");
    await writeFile(join(run, "cli-result.json"), JSON.stringify({ finished_at: "2026-01-01T00:00:00Z", report: { ok: false, problems: [], build: { problems: ["Part p1-b failed: x"] } }, error: warning, cancelled: false }), "utf8");
    assert.equal(await cliResultError(dir), "Part p1-b failed: x", "the build report's problems are the second choice");
    await writeFile(join(run, "cli-result.json"), JSON.stringify({ finished_at: "2026-01-01T00:00:00Z", report: { ok: false, problems: [] }, error: warning, cancelled: false }), "utf8");
    assert.equal(await cliResultError(dir), warning, "with no problems the recorded error is still used");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
