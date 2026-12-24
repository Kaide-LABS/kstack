// Tests of the many-part benchmark: the fourmods task (its checks, its independence), --max-parts, and the parts columns and "did not split" flag.
// Fake mode only: no model is called and nothing is spent.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toPosix } from "./posix.ts";
import { compareRuns, renderComparison } from "./compare.ts";
import { runAcceptance, runRepoTests } from "./evaluate.ts";
import { fakeBuild } from "./fake.ts";
import { collectRun, maxConcurrent, partsMade } from "./measure.ts";
import { realConfig } from "./real.ts";
import { settingsDifferences } from "./results.ts";
import type { BenchSettings } from "./results.ts";
import { buildReport } from "./runner.ts";
import { checkModule, failedByModule, renderTable } from "./table.ts";
import { BENCH_DIR, LARGE_TASKS_DIR, loadTask, taskUnits } from "./tasks.ts";
import type { RunRow, TaskDef, Variant } from "./types.ts";

const MODULES = ["csv", "markdown", "recur", "limits"] as const;
const CHECKS_PER_GROUP = { csv: 9, markdown: 10, recur: 10, limits: 9, index: 2 };

const rm1 = (dir: string): Promise<void> => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
async function inTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "osa-bench-manypart-")));
  try {
    await fn(dir);
  } finally {
    await rm1(dir);
  }
}

const fourmods = (): Promise<TaskDef> => loadTask("fourmods", LARGE_TASKS_DIR);

function row(variant: Variant, o: Partial<RunRow> = {}): RunRow {
  return {
    task: "fourmods",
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
    checks: [{ name: "csv: a", pass: true }],
    osa_run_id: null,
    error: null,
    ...o,
  };
}

function runCli(args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "NODE_TEST_CONTEXT") env[k] = v;
  return new Promise((resolve) => {
    execFile(process.execPath, [join(BENCH_DIR, "run.ts"), ...args], { env, timeout: 120_000, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ code: err === null ? 0 : typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1, stdout, stderr });
    });
  });
}

// ---- the task

test("fourmods: four independent modules are declared, the two-way grouping stays, and the goal gives every signature without saying how to split", async () => {
  const t = await fourmods();
  assert.equal(t.parts.length, 2);
  assert.deepEqual(taskUnits(t).map((m) => m.name), [...MODULES]);
  for (const m of taskUnits(t)) assert.deepEqual(m.files, [`src/${m.name}.js`, `test/${m.name}.test.js`]);
  const grouped = t.parts.flatMap((p) => p.files).sort();
  assert.deepEqual(grouped, taskUnits(t).flatMap((m) => m.files).sort(), "the two-way grouping covers the same files");
  for (const name of ["parseCsv(text, { delimiter", "writeCsv(rows, { delimiter", "CsvError", "markdownToHtml(source)", "nextOccurrences(rule, from, count)", "new LruCache({ capacity", "new TokenBucket({ capacity", "src/index.js"]) {
    assert.ok(t.goal.includes(name), `the goal states ${name}`);
  }
  assert.doesNotMatch(t.goal, /\b(part [A-E]|builders?|parallel|swarm|split|worktree)\b/i, "the goal says nothing about how to divide the work");
  assert.ok(t.estimate.sequentialTokens > 450_000, "larger than exprlang");
});

test("fourmods: no module imports another; only the index imports, and it imports all four", async () => {
  const t = await fourmods();
  const importsOf = async (rel: string): Promise<string[]> =>
    (await readFile(join(t.dir, "reference", rel), "utf8")).split(/\r?\n/).flatMap((l) => (/^\s*(import|export)\b.*\bfrom\b\s*["']([^"']+)["']/.exec(l)?.[2] ?? []));
  for (const m of MODULES) {
    assert.deepEqual(await importsOf(`src/${m}.js`), [], `src/${m}.js imports nothing`);
    assert.deepEqual(await importsOf(`test/${m}.test.js`), ["node:test", "node:assert/strict", `../src/${m}.js`], `test/${m}.test.js imports only its own module`);
  }
  assert.deepEqual((await importsOf("src/index.js")).sort(), MODULES.map((m) => `./${m}.js`).sort());
  const size = (await Promise.all([...MODULES.map((m) => `src/${m}.js`), "src/index.js"].map(async (f) => (await readFile(join(t.dir, "reference", f), "utf8")).split(/\r?\n/).length))).reduce((a, b) => a + b, 0);
  assert.ok(size >= 400 && size <= 600, `reference source is 400 to 600 lines (is ${String(size)})`);
});

test("fourmods: 40 checks named by module; the reference passes all, an empty repository fails all, and a missing module fails only its own group (and the index)", async () => {
  const t = await fourmods();
  await inTempDir(async (dir) => {
    const full = join(dir, "full");
    await cp(join(t.dir, "fixture"), full, { recursive: true });
    await cp(join(t.dir, "reference"), full, { recursive: true });
    const ok = await runAcceptance(t, full);
    assert.ok(ok !== null);
    assert.equal(ok.length, 40);
    assert.deepEqual(ok.filter((c) => !c.pass).map((c) => c.name), []);
    const groups: Record<string, number> = {};
    for (const c of ok) groups[checkModule(c.name) ?? "?"] = (groups[checkModule(c.name) ?? "?"] ?? 0) + 1;
    assert.deepEqual(groups, CHECKS_PER_GROUP);
    assert.equal(new Set(ok.map((c) => c.name)).size, 40, "names are unique");

    const empty = join(dir, "empty");
    await mkdir(empty);
    const none = await runAcceptance(t, empty);
    assert.ok(none !== null && none.length === 40 && none.every((c) => !c.pass), "an empty repository fails every check");

    for (const m of MODULES) {
      const broken = join(dir, `without-${m}`);
      await cp(full, broken, { recursive: true });
      await rm(join(broken, "src", `${m}.js`));
      const got = await runAcceptance(t, broken);
      assert.ok(got !== null);
      const failed = new Set(got.filter((c) => !c.pass).map((c) => checkModule(c.name)));
      assert.deepEqual([...failed].sort(), [m, "index"].sort(), `without ${m}.js only ${m} and index fail`);
      assert.equal(got.filter((c) => !c.pass).length, CHECKS_PER_GROUP[m] + CHECKS_PER_GROUP.index);
    }
  });
});

test("toPosix: Windows-style separators from readdir become forward slashes, POSIX paths are unchanged (simulates the Windows listing on any OS)", () => {
  assert.deepEqual(["src\\csv.js", "test\\csv.test.js", "src/x.js", "a.js"].map(toPosix), ["src/csv.js", "test/csv.test.js", "src/x.js", "a.js"]);
  assert.equal(toPosix("a\\b\\c"), "a/b/c");
});

test("fourindep: four modules with their own tests, no index file and no shared helper; the reference passes all 38 checks, an empty repository fails all, a missing module fails only its group", async () => {
  const t = await loadTask("fourindep", LARGE_TASKS_DIR);
  assert.deepEqual(taskUnits(t).map((m) => m.name), [...MODULES]);
  for (const m of taskUnits(t)) assert.deepEqual(m.files, [`src/${m.name}.js`, `test/${m.name}.test.js`]);
  assert.doesNotMatch(t.goal, /src\/index\.js|\b(part [A-E]|builders?|parallel|swarm|split|worktree)\b/i, "no index file, and nothing about how to divide the work");
  // Round 3: the goal only describes the modules; it must not recite the planner rule's own words, or a real run shows only that a model obeys the goal.
  assert.doesNotMatch(t.goal, /never import|import each other|share nothing|no index|no shared|barrel|helper|shared config|independent/i, "the goal does not echo the planner's rule");
  assert.match(t.goal, /four modules/);
  const files = (await readdir(join(t.dir, "reference"), { recursive: true })).map((f) => toPosix(String(f))).filter((f) => f.endsWith(".js")).sort();
  assert.deepEqual(files, MODULES.flatMap((m) => [`src/${m}.js`, `test/${m}.test.js`]).sort(), "the reference has exactly the four modules and their tests");
  for (const f of files) {
    const imports = (await readFile(join(t.dir, "reference", f), "utf8")).split(/\r?\n/).flatMap((l) => (/^\s*(import|export)\b.*\bfrom\b\s*["']([^"']+)["']/.exec(l)?.[2] ?? []));
    assert.ok(imports.every((i) => i.startsWith("node:") || i === `../src/${f.replace(/^test\//, "").replace(".test", "")}`), `${f} imports only node: modules or its own module`);
  }
  await inTempDir(async (dir) => {
    const full = join(dir, "full");
    await cp(join(t.dir, "fixture"), full, { recursive: true });
    await cp(join(t.dir, "reference"), full, { recursive: true });
    const ok = await runAcceptance(t, full);
    assert.ok(ok !== null);
    assert.equal(ok.length, 38);
    assert.deepEqual(ok.filter((c) => !c.pass).map((c) => c.name), []);
    assert.ok(ok.every((c) => checkModule(c.name) !== "index"));
    const own = await runRepoTests(full);
    assert.ok(own.pass > 0 && own.fail === 0, "the reference's own tests pass");
    const empty = join(dir, "empty");
    await mkdir(empty);
    const none = await runAcceptance(t, empty);
    assert.ok(none !== null && none.length === 38 && none.every((c) => !c.pass));
    for (const m of MODULES) {
      const broken = join(dir, `without-${m}`);
      await cp(full, broken, { recursive: true });
      await rm(join(broken, "src", `${m}.js`));
      const got = await runAcceptance(t, broken);
      assert.ok(got !== null);
      assert.deepEqual([...new Set(got.filter((c) => !c.pass).map((c) => checkModule(c.name)))], [m]);
    }
  });
});

// ---- measuring parts

test("maxConcurrent counts distinct builders in flight; touching spans do not overlap and one key counts once", () => {
  assert.equal(maxConcurrent([]), 0);
  assert.equal(maxConcurrent([{ from: 0, to: 10 }, { from: 10, to: 20 }]), 1);
  assert.equal(maxConcurrent([{ from: 0, to: 10 }, { from: 5, to: 15 }, { from: 8, to: 9 }]), 3);
  assert.equal(maxConcurrent([{ key: "a", from: 0, to: 10 }, { key: "a", from: 5, to: 15 }]), 1, "two spans of one part are one builder");
  assert.equal(maxConcurrent([{ key: "a", from: 0, to: 10 }, { key: "b", from: 5, to: 15 }, { key: "c", from: 20, to: 30 }]), 2);
});

test("partsMade is the most parts of any one phase in parts.json, and 0 when the file is missing or unreadable", async () => {
  await inTempDir(async (dir) => {
    assert.equal(await partsMade(dir), 0);
    await writeFile(join(dir, "parts.json"), "{ not json", "utf8");
    assert.equal(await partsMade(dir), 0);
    const e = (phase: number, letter: string) => ({ phase, part: letter.toUpperCase(), name: `p${String(phase)}-${letter}`, state: "built" });
    await writeFile(join(dir, "parts.json"), JSON.stringify({ schema_version: 1, entries: [e(1, "a"), e(1, "b"), e(2, "a"), e(2, "b"), e(2, "c"), e(2, "c")] }), "utf8");
    assert.equal(await partsMade(dir), 3, "phase 2 has three distinct parts");
  });
});

test("the fake executor makes as many parts as the limit allows, up to the task's modules, and reads back the same way a real run is read", async () => {
  const t = await fourmods();
  const read = async (variant: Variant, maxParts: number | undefined, profile: "typical" | "no-engage" = "typical"): Promise<{ parts: number; builders: number | null } | null> => {
    let out: { parts: number; builders: number | null } | null = null;
    await inTempDir(async (dir) => {
      await fakeBuild({ task: t, variant, repeat: 0, profile, seed: "s", repoDir: dir, ...(maxParts !== undefined ? { maxParts } : {}) });
      const got = await collectRun(dir);
      out = got === null ? null : { parts: got.partInfo.parts_made, builders: got.partInfo.builders_overlapped };
    });
    return out;
  };
  assert.deepEqual(await read("swarm", 4), { parts: 4, builders: 4 });
  assert.deepEqual(await read("swarm", 3), { parts: 3, builders: 3 });
  assert.deepEqual(await read("swarm", 5), { parts: 4, builders: 4 }, "a limit above the number of modules makes one part per module");
  assert.deepEqual(await read("swarm", undefined), { parts: 2, builders: 2 }, "the default limit is 2, as before");
  assert.deepEqual(await read("swarm", 4, "no-engage"), { parts: 0, builders: 1 });
  assert.deepEqual(await read("sequential", 4), { parts: 0, builders: 1 });
});

// ---- the report

test("the runs table has the parts columns only when a run carries part data; sequential rows show a dash", () => {
  const plain = renderTable([row("sequential"), row("swarm")]);
  assert.doesNotMatch(plain, /parts made|builders at once/);
  const rows = [row("sequential", { parts_made: 0, builders_overlapped: 1, max_parts: 4 }), row("swarm", { parts_made: 4, builders_overlapped: 3, builders_clock: "harness", max_parts: 4 })];
  const lines = renderTable(rows).split("\n");
  assert.match(lines[0] as string, /\| parts overlapped \| parts made \| builders at once \| tests pass\/fail \|/);
  assert.match(lines[2] as string, /\| - \| - \| - \| 6\/0 \|/);
  assert.match(lines[3] as string, /\| yes \| 4 \| 3 \| 6\/0 \|/);
  assert.equal(lines[0]?.split("|").length, lines[3]?.split("|").length, "every line has the same number of cells");
});

test("builders at once is unknown, never a number, for a run without the harness's times and for a row counted from typed times", () => {
  const cell = (o: Partial<RunRow>): string => (renderTable([row("swarm", { max_parts: 4, ...o })]).split("\n")[2] as string).split(" | ").slice(8, 11).join(" ");
  assert.equal(cell({ parts_made: 4, builders_overlapped: null, builders_clock: "harness", parallel_engaged: null }), "unknown 4 unknown");
  assert.equal(cell({ parts_made: 4, builders_overlapped: 2 }), "yes 4 unknown", "a results file written before the harness clock");
  assert.equal(cell({ parts_made: 0, builders_overlapped: 1, parallel_engaged: false }), "no 0 1", "a run that was not split was always on the harness clock");

  const unknown = compareRuns([0, 1].flatMap((repeat) => [row("sequential", { repeat }), row("swarm", { repeat, build_wall_ms: 60_000, parallel_engaged: null })]));
  assert.equal(unknown.overall, "INCONCLUSIVE", "a swarm that is not shown to have run at once gives no PASS");
  assert.match(renderComparison(unknown), /fourmods: whether two parts ran at once is not known for 2 swarm run\(s\)/);
});

test("the comparison has a parts column, and flags a swarm run that made fewer than 3 parts when 3 or more were allowed", () => {
  const pair = (parts: number | undefined, maxParts: number | undefined, repeat = 0): RunRow[] => [
    row("sequential", { repeat, ...(parts === undefined ? {} : { parts_made: 0, builders_overlapped: 1 }) }),
    row("swarm", { repeat, build_wall_ms: 60_000, ...(parts === undefined ? {} : { parts_made: parts, builders_overlapped: parts }), ...(maxParts === undefined ? {} : { max_parts: maxParts }) }),
  ];
  const flagged = (rows: RunRow[]): string => renderComparison(compareRuns(rows));
  assert.match(flagged(pair(2, 4)), /\| swarm engaged \| parts made \| errored runs seq\/swarm \|/);
  assert.match(flagged(pair(2, 4)), /NOTE {4}did not split: fourmods, the planner made fewer than 3 parts \(run 1 made 2\)/);
  assert.match(flagged(pair(0, 4)), /did not split: fourmods.*run 1 made 0/);
  assert.match(flagged(pair(2, undefined)), /did not split/, "a run that does not record its limit is flagged on the parts alone");
  assert.doesNotMatch(flagged(pair(3, 4)), /did not split/);
  assert.doesNotMatch(flagged(pair(4, 4)), /did not split/);
  assert.doesNotMatch(flagged(pair(2, 2)), /did not split/, "a limit of 2 was met by 2 parts");
  assert.doesNotMatch(flagged(pair(undefined, undefined)), /did not split|parts made/, "without part data the output is the old one");
  const many = [...pair(4, 4, 0), ...pair(2, 4, 1)];
  const c = compareRuns(many);
  assert.deepEqual(c.didNotSplit, [{ task: "fourmods", run: 2, parts: 2 }]);
  assert.equal(c.tasks[0]?.partsMin, 2);
  assert.equal(c.tasks[0]?.partsMax, 4);
  assert.match(renderComparison(c), /\| 2-4 \| 0\/0 \|/, "a range when the runs differ");
  assert.equal(c.overall, "PASS", "the flag does not change the verdict");
});

test("failed checks are listed by module, only for runs that failed some, and only in a report with part data", () => {
  const checks = [
    { name: "csv: one", pass: true },
    { name: "recur: one", pass: false },
    { name: "recur: two", pass: false },
    { name: "recur: three", pass: true },
    { name: "no module prefix", pass: false },
  ];
  assert.equal(checkModule("recur: two"), "recur");
  assert.equal(checkModule("plain"), null);
  assert.deepEqual(failedByModule([row("swarm", { checks })]), ["- fourmods swarm run 1: recur 2/3 failed"]);
  assert.deepEqual(failedByModule([row("sequential")]), []);
  const withData = buildReport([row("sequential"), row("swarm", { checks, parts_made: 4, builders_overlapped: 4, max_parts: 4 })], "t", []);
  assert.match(withData.markdown, /## Failed checks by module\n\n- fourmods swarm run 1: recur 2\/3 failed/);
  assert.doesNotMatch(buildReport([row("sequential"), row("swarm", { checks })], "t", []).markdown, /Failed checks by module/);
});

// ---- the option

test("--max-parts reaches the config of both variants; without it the benchmark's setting of 2 is unchanged", () => {
  const providers = ["kiro-cli", "kiro-cli"] as const;
  const base = { research: false, premortem: false, seats: 4, providerModel: "m" } as const;
  for (const variant of ["sequential", "swarm"] as const) {
    assert.equal(realConfig(variant, providers, { ...base, maxParts: 4 }).build.parallel.maxParts, 4);
    assert.equal(realConfig(variant, providers, base).build.parallel.maxParts, 2);
    assert.equal(realConfig(variant, providers).build.parallel.maxParts, 2);
  }
  const four = realConfig("swarm", providers, { ...base, maxParts: 4 });
  assert.equal(four.build.parallel.enabled, true);
  assert.deepEqual(four.providers.pool, [{ provider: "kiro-cli", model: "m", maxConcurrent: 4 }], "one pool entry for the one provider, four turns at a time");
  assert.deepEqual(four.providers.pair, ["kiro-cli", "kiro-cli"]);
  const seq = realConfig("sequential", providers, { ...base, maxParts: 4 });
  assert.deepEqual({ ...four, build: { ...four.build, parallel: { ...four.build.parallel, enabled: false } } }, seq, "the variants still differ only in build.parallel.enabled");
  assert.throws(() => realConfig("swarm", providers, { ...base, maxParts: 6 }));
});

test("settings: --max-parts is a setting a resume must match, in both directions, and an old file without it matches a run without it", () => {
  const base: BenchSettings = { mode: "fake", providers: null, seats: 1, model: null, tasks: ["fourmods"], repeats: 1, timeout_min: 60, research: false, premortem: false, overlap_review: false, part_reviewers: false, fake_profile: "typical", seed: "bench-1" };
  assert.deepEqual(settingsDifferences(base, { ...base }), []);
  assert.deepEqual(settingsDifferences(base, { ...base, max_parts: 4 }), ["max_parts: recorded null, now 4"]);
  assert.deepEqual(settingsDifferences({ ...base, max_parts: 4 }, base), ["max_parts: recorded 4, now null"]);
  assert.deepEqual(settingsDifferences({ ...base, max_parts: 4 }, { ...base, max_parts: 4 }), []);
});

test("--max-parts from the command line: refused outside 1 to 5; fake runs record parts, builders and the limit; the report flags a run that did not split", async () => {
  for (const bad of ["0", "6", "2.5", "x"]) {
    const r = await runCli(["--max-parts", bad]);
    assert.equal(r.code, 2, `--max-parts ${JSON.stringify(bad)}`);
    assert.match(r.stderr, /--max-parts must be an integer from 1 to 5/);
    assert.doesNotMatch(r.stderr, /^running /m);
  }
  await inTempDir(async (dir) => {
    const out = join(dir, "four");
    const r = await runCli(["--tasks", "fourmods", "--max-parts", "4", "--repeats", "2", "--out", out]);
    assert.equal(r.code, 0, r.stderr);
    const saved = JSON.parse(await readFile(join(out, "results.json"), "utf8")) as { settings: BenchSettings; rows: RunRow[] };
    assert.equal(saved.settings.max_parts, 4);
    const [seq, swarm] = saved.rows;
    assert.deepEqual([seq?.parts_made, seq?.builders_overlapped, seq?.max_parts], [0, 1, 4]);
    assert.deepEqual([swarm?.parts_made, swarm?.builders_overlapped, swarm?.max_parts], [4, 4, 4]);
    assert.ok(swarm?.checks.length === 40 && swarm.checks.every((c) => c.pass));
    const md = await readFile(join(out, "results.md"), "utf8");
    assert.match(md, /\| parts made \| builders at once \|/);
    assert.match(md, /\| yes \| 4 \| 4 \|/);
    assert.match(md, /build\.parallel\.maxParts is 4/);
    assert.doesNotMatch(md, /did not split|Failed checks by module/);

    const lost = join(dir, "lost");
    const d = await runCli(["--tasks", "fourmods", "--max-parts", "4", "--fake-profile", "defect", "--repeats", "2", "--out", lost]);
    assert.equal(d.code, 1, d.stderr);
    const dmd = await readFile(join(lost, "results.md"), "utf8");
    assert.match(dmd, /## Failed checks by module\n\n- fourmods swarm run 1: recur 10\/10 failed, index 2\/2 failed\n/);

    const flat = join(dir, "flat");
    const n = await runCli(["--tasks", "fourmods", "--max-parts", "4", "--fake-profile", "no-engage", "--out", flat]);
    assert.equal(n.code, 1, n.stderr);
    assert.match(await readFile(join(flat, "results.md"), "utf8"), /NOTE {4}did not split: fourmods, the planner made fewer than 3 parts \(run 1 made 0\)/);

    // A resume with another limit is refused and writes nothing.
    const other = await runCli(["--tasks", "fourmods", "--max-parts", "3", "--repeats", "2", "--out", out, "--resume"]);
    assert.equal(other.code, 2);
    assert.match(other.stderr, /different settings[\s\S]*max_parts: recorded 4, now 3/);
    assert.deepEqual((await readdir(out)).sort(), ["results.json", "results.md"]);
  });
});

test("without --max-parts a fake run records no part data: rows, settings and the report carry nothing new", async () => {
  await inTempDir(async (dir) => {
    const r = await runCli(["--tasks", "fourmods", "--repeats", "2", "--out", dir]);
    assert.equal(r.code, 0, r.stderr);
    const saved = JSON.parse(await readFile(join(dir, "results.json"), "utf8")) as { settings: Record<string, unknown>; rows: Record<string, unknown>[] };
    assert.ok(!("max_parts" in saved.settings));
    for (const x of saved.rows) assert.ok(!("parts_made" in x) && !("builders_overlapped" in x) && !("max_parts" in x));
    const md = await readFile(join(dir, "results.md"), "utf8");
    assert.doesNotMatch(md, /parts made|builders at once|did not split|maxParts/);
  });
});

// ---- runs that die before the spec, and what an extra part costs in the fake

const dead = (variant: Variant, o: Partial<RunRow> = {}): RunRow =>
  row(variant, { error: "intake failed", build_wall_ms: null, tokens: 20_000, parallel_engaged: false, checks: [], ...(variant === "swarm" ? { parts_made: 0, builders_overlapped: 0, max_parts: 4 } : {}), ...o });

test("a swarm run that died before the spec is ERRORED: not 'did not split', not in the parts range, and its time and tokens are not in the medians", () => {
  const rows = [
    row("sequential", { repeat: 0 }), row("swarm", { repeat: 0, build_wall_ms: 60_000, parts_made: 4, builders_overlapped: 4, max_parts: 4 }),
    row("sequential", { repeat: 1 }), dead("swarm", { repeat: 1 }),
    row("sequential", { repeat: 2 }), dead("swarm", { repeat: 2, tokens: 10_000 }),
  ];
  const c = compareRuns(rows);
  assert.deepEqual(c.didNotSplit, [], "an error is not a planner decision");
  assert.equal(c.tasks[0]?.partsMin, 4);
  assert.equal(c.tasks[0]?.partsMax, 4, "the parts range is 4, not 0-4");
  assert.equal(c.tasks[0]?.swarmWallMs, 60_000);
  assert.equal(c.tasks[0]?.swarmTokens, 100_000, "nor their tokens");
  assert.equal(c.deadSwarm, 2);
  assert.equal(c.finishedSwarm, 1);
  assert.equal(c.overall, "INCONCLUSIVE", "one finished swarm run out of three is never a PASS");
  const text = renderComparison(c);
  assert.match(text, /ERRORED 2 run\(s\) died before building \(sequential 0, swarm 2\)/);
  assert.doesNotMatch(text, /did not split/);
  assert.doesNotMatch(text, /\| 0-4 \|/);
  assert.match(text, /OVERALL INCONCLUSIVE/);
  // All swarm runs dead: the parts cell says ERRORED, no number, and no verdict.
  const all = compareRuns([row("sequential"), dead("swarm")]);
  assert.match(renderComparison(all), /\| ERRORED \|/);
  assert.equal(all.overall, "INCONCLUSIVE");
  assert.equal(all.thresholds.every((t) => t.verdict === "NO DATA"), true);
});

test("two finished swarm runs beside a dead one still give a verdict, and a dead run's missing checks do not count as extra defects", () => {
  const ok = (repeat: number): RunRow[] => [row("sequential", { repeat }), row("swarm", { repeat, build_wall_ms: 60_000, parts_made: 4, builders_overlapped: 4, max_parts: 4 })];
  const c = compareRuns([...ok(0), ...ok(1), row("sequential", { repeat: 2 }), dead("swarm", { repeat: 2, checks: [] })]);
  assert.equal(c.finishedSwarm, 2);
  assert.equal(c.overall, "PASS");
  assert.equal(c.extraDefects, 0);
  assert.match(renderComparison(c), /ERRORED 1 run\(s\)/);
});

// ---- round 2: a run that built and then failed counts; the finished-run floor is per task and per variant

const OK_CHECKS = Array.from({ length: 40 }, (_, i) => ({ name: `c${String(i)}`, pass: true }));
const BAD_CHECKS = OK_CHECKS.map((c, i) => (i < 30 ? { ...c, pass: false } : c));

test("round 2: a swarm run that built in sequence (parts_made 0) and then failed is NOT dead: its wall and failed checks count, so the verdict is FAIL", () => {
  const seq = [0, 1, 2].map((repeat) => row("sequential", { repeat, build_wall_ms: 1_000_000, tokens: 100_000, checks: OK_CHECKS }));
  const swarm = [
    row("swarm", { repeat: 0, build_wall_ms: 100_000, tokens: 100_000, checks: OK_CHECKS, parts_made: 2, max_parts: 4 }),
    row("swarm", { repeat: 1, build_wall_ms: 100_000, tokens: 100_000, checks: OK_CHECKS, parts_made: 2, max_parts: 4 }),
    row("swarm", { repeat: 2, build_wall_ms: 3_000_000, tokens: 100_000, checks: BAD_CHECKS, parts_made: 0, max_parts: 4, parallel_engaged: false, error: "osa exited 1: phase 1 review failed" }),
  ];
  const c = compareRuns([...seq, ...swarm]);
  assert.equal(c.deadSwarm, 0, "it built, so it did not die");
  assert.equal(c.extraDefects, 30);
  assert.equal(c.thresholds.find((t) => t.name === "extra defects")?.verdict, "FAIL");
  assert.equal(c.overall, "FAIL");
  // The same row without the error string already gave FAIL; the error string must not change it.
  const noErr = compareRuns([...seq, ...swarm.slice(0, 2), { ...(swarm[2] as RunRow), error: null }]);
  assert.equal(noErr.overall, "FAIL");
  // A run with no build wall time and an error did die.
  assert.equal(compareRuns([...seq, ...swarm.slice(0, 2), { ...(swarm[2] as RunRow), build_wall_ms: null }]).deadSwarm, 1);
});

test("round 2: the finished-run floor is per task: one task with a single finished swarm run makes the verdict INCONCLUSIVE", () => {
  const mk = (task: string, repeat: number, variant: Variant, o: Partial<RunRow> = {}): RunRow => row(variant, { task, repeat, build_wall_ms: variant === "swarm" ? 60_000 : 100_000, ...o });
  const rows = [
    mk("fourmods", 0, "sequential"), mk("fourmods", 1, "sequential"), mk("fourmods", 2, "sequential"),
    mk("fourmods", 0, "swarm"), mk("fourmods", 1, "swarm", { error: "x", build_wall_ms: null }), mk("fourmods", 2, "swarm", { error: "x", build_wall_ms: null }),
    mk("t2", 0, "sequential"), mk("t2", 1, "sequential"), mk("t2", 0, "swarm"), mk("t2", 1, "swarm"),
  ];
  const c = compareRuns(rows);
  assert.equal(c.finishedSwarm, 3, "3 finished over all tasks is not what counts");
  assert.equal(c.tasks.find((t) => t.task === "fourmods")?.tooFewFinished, true);
  assert.equal(c.tasks.find((t) => t.task === "t2")?.tooFewFinished, false);
  assert.equal(c.overall, "INCONCLUSIVE");
  assert.match(renderComparison(c), /NOTE {4}fourmods: 1 swarm and 3 sequential run\(s\) finished/);
});

test("round 2: the floor applies when nothing died (a single-run benchmark) and to the sequential arm (1 of 3 finished)", () => {
  assert.equal(compareRuns([row("sequential"), row("swarm", { build_wall_ms: 60_000 })]).overall, "INCONCLUSIVE", "1 swarm run, 1 sequential run, nothing died");
  const two = (v: Variant, r: number, o: Partial<RunRow> = {}): RunRow => row(v, { repeat: r, build_wall_ms: v === "swarm" ? 60_000 : 100_000, ...o });
  const dead1 = { error: "intake failed", build_wall_ms: null };
  const seqShort = compareRuns([two("sequential", 0), two("sequential", 1, dead1), two("sequential", 2, dead1), two("swarm", 0), two("swarm", 1), two("swarm", 2)]);
  assert.equal(seqShort.tasks[0]?.finishedSequential, 1);
  assert.equal(seqShort.overall, "INCONCLUSIVE");
  // Two of each is enough.
  assert.equal(compareRuns([two("sequential", 0), two("sequential", 1), two("swarm", 0), two("swarm", 1)]).overall, "PASS");
});

test("the runner records no parts at all for a run that left no measurement record (it died before building)", async () => {
  const { runBench } = await import("./runner.ts");
  const t = await fourmods();
  const broken: TaskDef = { ...t, dir: join(tmpdir(), "osa-bench-no-such-task-dir") };
  const rows = await runBench({ mode: "fake", tasks: [broken], repeats: 1, seed: "s", fakeProfile: "typical", providers: null, timeoutMs: 1000, layers: { maxParts: 4 } as never });
  const swarm = rows.find((r) => r.variant === "swarm");
  assert.ok(swarm?.error !== null && swarm?.error !== undefined);
  assert.equal(swarm?.parts_made, undefined, "not 'made 0'");
  assert.equal(swarm?.max_parts, 4);
  assert.deepEqual(compareRuns(rows).didNotSplit, []);
  assert.equal(compareRuns(rows).deadSwarm, 1);
});

test("fake cost model: every part beyond the second costs a spec read, setup, combine, review and tokens, so more parts are not free", async () => {
  const { PART_COMBINE_MS, PART_REVIEW_MS, PART_SETUP_MS, PART_SPEC_READ_MS, PART_TOKEN_FRACTION } = await import("./fake.ts");
  const t = await fourmods();
  const run = async (maxParts: number, workScale = 1): Promise<{ wall: number; tokens: number; spans: number[]; review: number }> => {
    let out = { wall: 0, tokens: 0, spans: [] as number[], review: 0 };
    await inTempDir(async (dir) => {
      await fakeBuild({ task: t, variant: "swarm", repeat: 0, profile: "typical", seed: "s", repoDir: dir, maxParts, workScale });
      const got = await collectRun(dir);
      assert.ok(got !== null);
      const runId = (await readdir(join(dir, ".osa", "runs")))[0] ?? "";
      const rec = JSON.parse(await readFile(join(dir, ".osa", "runs", runId, "measurements.json"), "utf8")) as { turns: { archetype: string; wall_ms: number }[] };
      out = { wall: got.measured.build_wall_ms ?? 0, tokens: got.tokens.tokens ?? 0, spans: rec.turns.filter((x) => x.archetype === "executor").map((x) => x.wall_ms), review: rec.turns.find((x) => x.archetype === "reviewer")?.wall_ms ?? 0 };
    });
    return out;
  };
  const two = await run(2);
  const four = await run(4);
  assert.equal(PART_SPEC_READ_MS + PART_SETUP_MS, 12_000);
  // Tokens: 2 extra parts at 4% of the sequential tokens each (the same seed gives the same base).
  assert.ok(Math.abs(four.tokens - two.tokens * (1 + (2 * PART_TOKEN_FRACTION) / 1.05)) < two.tokens * 0.002, `tokens ${String(four.tokens)} vs ${String(two.tokens)}`);
  // Review: two extra parts add two part reviews.
  assert.equal(four.review - two.review, 2 * PART_REVIEW_MS);
  // Every one of the 4 builders carries the fixed cost: its span is at least spec read + setup + 0.9 of its even share (about 30 s of 2 x 65 s / 4).
  assert.equal(four.spans.length, 4);
  for (const s of four.spans) assert.ok(s >= PART_SPEC_READ_MS + PART_SETUP_MS + 25_000, `span ${String(s)}`);
  assert.ok(PART_COMBINE_MS > 0);
  // Not free: four parts must not be 'faster at no cost' by construction: wall gain is smaller than the plain division of the builder work.
  assert.ok(four.wall > two.wall / 2, `4 parts took ${String(four.wall)} ms against ${String(two.wall)} ms for 2`);
  // A test that can fail: on a small task (builder work scaled to 20%, so the fixed cost of each extra part is large) 4 parts are NOT faster than 2.
  // This fails if the extra-part costs are removed from the fake (then 4 parts would halve the builder spans and win).
  const smallTwo = await run(2, 0.2);
  const smallFour = await run(4, 0.2);
  assert.ok(smallFour.wall >= smallTwo.wall, `small task: 4 parts took ${String(smallFour.wall)} ms, 2 parts ${String(smallTwo.wall)} ms`);
  // While on the full-size task 4 parts still win somewhat in the fake: the model is a trade-off, not a fixed answer.
  assert.ok(four.wall < two.wall, "full-size task: 4 parts are faster than 2 in the fake");
});

// ---- round 3: a run that started building is never dead; a measured FAIL is never hidden

test("round 3: a swarm run killed by the timeout during its build (open build stage, build_wall_ms null) is NOT dead: 30 of 40 checks failed => FAIL, not PASS", () => {
  const seq = [0, 1, 2].map((repeat) => row("sequential", { repeat, build_wall_ms: 1_000_000, tokens: 100_000, checks: OK_CHECKS }));
  const good = [0, 1].map((repeat) => row("swarm", { repeat, build_wall_ms: 100_000, tokens: 100_000, checks: OK_CHECKS, parts_made: 2, max_parts: 4 }));
  const timedOut = row("swarm", { repeat: 2, build_wall_ms: null, build_started: true, tokens: 9_000_000, checks: BAD_CHECKS, parts_made: 0, max_parts: 4, parallel_engaged: false, error: "osa exited 1" });
  const c = compareRuns([...seq, ...good, timedOut]);
  assert.equal(c.deadSwarm, 0, "it started its build, so it did not die before building");
  assert.equal(c.extraDefects, 30);
  assert.equal(c.overall, "FAIL");
  // The same shape in a file written before `build_started` existed keeps the old behaviour (dead).
  const { build_started: _drop, ...old } = timedOut;
  assert.equal(compareRuns([...seq, ...good, old as RunRow]).deadSwarm, 1);
  // A run that died before any build stage stays dead.
  assert.equal(compareRuns([...seq, ...good, { ...timedOut, build_started: false }]).deadSwarm, 1);
});

test("round 3: a timed-out swarm run with no checks at all counts as a failure of that run (all the pair's passing checks are extra defects), never dead", () => {
  const seq = [0, 1, 2].map((repeat) => row("sequential", { repeat, checks: OK_CHECKS }));
  const good = [0, 1].map((repeat) => row("swarm", { repeat, build_wall_ms: 60_000, checks: OK_CHECKS }));
  const c = compareRuns([...seq, ...good, row("swarm", { repeat: 2, build_wall_ms: null, build_started: true, checks: [], error: "osa exited 1" })]);
  assert.equal(c.deadSwarm, 0);
  assert.equal(c.extraDefects, 40);
  assert.equal(c.overall, "FAIL");
});

test("round 3: measureRecord marks a record whose build stage is open as build_started with no wall time", async () => {
  const { measureRecord } = await import("./measure.ts");
  const base = { osa_run_id: "r", turns: [] } as unknown as Parameters<typeof measureRecord>[0];
  const stage = (s: string, ended: string | null, wall: number | null) => ({ stage: s, started_at: "2026-01-01T00:00:00.000Z", ended_at: ended, wall_ms: wall });
  const open = measureRecord({ ...base, stages: [stage("intake", "2026-01-01T00:00:01.000Z", 1000), stage("build", null, null)] } as never);
  assert.equal(open.build_started, true);
  assert.equal(open.build_wall_ms, null);
  const none = measureRecord({ ...base, stages: [stage("intake", "2026-01-01T00:00:01.000Z", 1000)] } as never);
  assert.equal(none.build_started, false);
});

test("round 3: a measured FAIL is not hidden by the finished-run floor: --fake-profile defect with 1 repeat reports OVERALL FAIL, a no-defect single run stays INCONCLUSIVE", async () => {
  await inTempDir(async (dir) => {
    const bad = await runCli(["--fake-profile", "defect", "--tasks", "wordcount", "--out", join(dir, "a")]);
    assert.match(bad.stdout, /OVERALL FAIL/);
    assert.equal(bad.code, 1);
    const fine = await runCli(["--tasks", "wordcount", "--out", join(dir, "b")]);
    assert.match(fine.stdout, /OVERALL INCONCLUSIVE/);
    assert.doesNotMatch(fine.stdout, /OVERALL (PASS|FAIL)/);
  });
});

test("round 3: FAIL over INCONCLUSIVE over PASS: a fully measured task that fails makes the overall FAIL and the thin task is named separately; fewer than 2 finished never PASS", () => {
  const mk = (task: string, repeat: number, variant: Variant, o: Partial<RunRow> = {}): RunRow => row(variant, { task, repeat, build_wall_ms: variant === "swarm" ? 60_000 : 100_000, checks: OK_CHECKS, ...o });
  const t1 = [0, 1, 2].flatMap((r) => [mk("t1", r, "sequential"), mk("t1", r, "swarm", { checks: BAD_CHECKS })]);
  const t2 = [mk("t2", 0, "sequential"), mk("t2", 1, "sequential"), mk("t2", 2, "sequential"), mk("t2", 0, "swarm"), mk("t2", 1, "swarm", { error: "x", build_wall_ms: null }), mk("t2", 2, "swarm", { error: "x", build_wall_ms: null })];
  const c = compareRuns([...t1, ...t2]);
  assert.equal(c.overall, "FAIL");
  assert.deepEqual(c.inconclusiveTasks, ["t2"]);
  assert.match(renderComparison(c), /OVERALL FAIL[\s\S]*$/);
  assert.match(renderComparison(c), /NOTE {4}INCONCLUSIVE tasks[^\n]*t2/);
  // No failure anywhere: the thin task keeps the whole benchmark INCONCLUSIVE.
  assert.equal(compareRuns([...[0, 1, 2].flatMap((r) => [mk("t1", r, "sequential"), mk("t1", r, "swarm")]), ...t2]).overall, "INCONCLUSIVE");
});

// ---- round 4: a measured defect FAIL is never hidden by a task with no finished run in one arm

test("round 4: extra defects measured in one task are a FAIL although another task has no finished swarm run (1 repeat, and 3 repeats)", () => {
  const mk = (task: string, repeat: number, variant: Variant, o: Partial<RunRow> = {}): RunRow => row(variant, { task, repeat, build_wall_ms: variant === "swarm" ? 60_000 : 100_000, checks: OK_CHECKS, ...o });
  const threeBad = OK_CHECKS.map((c, i) => (i < 3 ? { ...c, pass: false } : c));
  const a = compareRuns([mk("t1", 0, "sequential"), mk("t1", 0, "swarm", { checks: threeBad }), mk("t2", 0, "sequential"), dead("swarm", { task: "t2", repeat: 0 })]);
  assert.equal(a.extraDefects, 3);
  assert.equal(a.thresholds.find((t) => t.name === "extra defects")?.verdict, "FAIL");
  assert.equal(a.thresholds.find((t) => t.name === "wall time")?.verdict, "NO DATA");
  assert.equal(a.overall, "FAIL");
  const rows: RunRow[] = [];
  for (const r of [0, 1, 2]) rows.push(mk("t1", r, "sequential"), mk("t1", r, "swarm", { checks: BAD_CHECKS }), mk("t2", r, "sequential"), dead("swarm", { task: "t2", repeat: r }));
  const b = compareRuns(rows);
  assert.equal(b.extraDefects, 90);
  assert.equal(b.overall, "FAIL");
  // No finished pair anywhere: still no data. One finished pair and no defect: not a PASS while the other task has none.
  assert.equal(compareRuns([row("sequential"), dead("swarm")]).thresholds.find((t) => t.name === "extra defects")?.verdict, "NO DATA");
  assert.equal(compareRuns([mk("t1", 0, "sequential"), mk("t1", 0, "swarm"), mk("t2", 0, "sequential"), dead("swarm", { task: "t2" })]).overall, "INCONCLUSIVE");
});
