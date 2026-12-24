// The over-splitting benchmark task `tightlycoupled`: a ledger whose files import each other, so the right plan is one or two parts. These tests use the
// fake executor only (no model is called). They show the task is well formed and that the report reads a 1, 2 or 4 part plan the way it must: at most
// 2 parts is PASS, anything above is FAIL.

import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toPosix } from "./posix.ts";
import { compareRuns, renderComparison } from "./compare.ts";
import { runAcceptance, runRepoTests } from "./evaluate.ts";
import { buildReport, runBench } from "./runner.ts";
import { LARGE_TASKS_DIR, loadTask } from "./tasks.ts";
import type { RunRow, TaskDef } from "./types.ts";

const rm1 = (dir: string): Promise<void> => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
const task = (): Promise<TaskDef> => loadTask("tightlycoupled", LARGE_TASKS_DIR);

test("tightlycoupled: its source files import each other, the goal says nothing about splitting, and the task states 'at most 2 parts'", async () => {
  const t = await task();
  assert.equal(t.expectMaxParts, 2);
  assert.doesNotMatch(t.goal, /\b(parts?|builders?|parallel|swarm|split|worktree|independent|agents?)\b/i, "the goal does not tell the planner how to split, or that it should not");
  const src = (await readdir(join(t.dir, "reference", "src"))).sort();
  assert.deepEqual(src, ["errors.js", "ledger.js", "money.js", "statement.js"]);
  const imports = async (f: string): Promise<string[]> => (await readFile(join(t.dir, "reference", "src", f), "utf8")).split(/\r?\n/).flatMap((l) => (/^\s*import\b.*\bfrom\b\s*["']\.\/([^"']+)["']/.exec(l)?.[1] ?? []));
  assert.deepEqual(await imports("errors.js"), []);
  assert.deepEqual(await imports("money.js"), ["errors.js"]);
  assert.deepEqual(await imports("ledger.js"), ["errors.js", "money.js"]);
  assert.deepEqual(await imports("statement.js"), ["errors.js", "money.js"]);
  const tests = (await readdir(join(t.dir, "reference", "test"), { recursive: true })).map((f) => toPosix(String(f))).sort();
  assert.deepEqual(tests, ["ledger.test.js", "money.test.js", "statement.test.js"]);
});

test("tightlycoupled: the goal gives the argument order of LedgerError, which a hidden check relies on, and the reference has the same order", async () => {
  const t = await task();
  assert.match(t.goal, /new LedgerError\(code, message\)/);
  assert.match(await readFile(join(t.dir, "acceptance.mjs"), "utf8"), /new LedgerError\("X", "message"\)/);
  assert.match(await readFile(join(t.dir, "reference", "src", "errors.js"), "utf8"), /constructor\(code, message\)/);
});

test("tightlycoupled: the reference passes all 29 checks and its own tests, an empty repository fails every check, a missing file fails the checks of every file that uses it", async () => {
  const t = await task();
  const dir = await mkdtemp(join(tmpdir(), "osa-bench-tc-"));
  try {
    const full = join(dir, "full");
    await cp(join(t.dir, "fixture"), full, { recursive: true });
    await cp(join(t.dir, "reference"), full, { recursive: true });
    const ok = await runAcceptance(t, full);
    assert.ok(ok !== null);
    assert.equal(ok.length, 29);
    assert.deepEqual(ok.filter((c) => !c.pass).map((c) => c.name), []);
    const own = await runRepoTests(full);
    assert.ok(own.pass > 0 && own.fail === 0);
    const empty = join(dir, "empty");
    await mkdir(empty);
    const none = await runAcceptance(t, empty);
    assert.ok(none !== null && none.length === 29 && none.every((c) => !c.pass));
    // The coupling is real: without money.js every check of money, ledger and statement fails; only errors survives.
    const broken = join(dir, "no-money");
    await cp(full, broken, { recursive: true });
    await rm(join(broken, "src", "money.js"));
    const got = await runAcceptance(t, broken);
    assert.ok(got !== null);
    const failed = new Set(got.filter((c) => !c.pass).map((c) => c.name.split(":")[0]));
    assert.deepEqual([...failed].sort(), ["ledger", "money", "statement"]);
  } finally {
    await rm1(dir);
  }
});

async function reportFor(fakeParts: number, maxParts = 4, repeats = 2): Promise<{ rows: RunRow[]; text: string }> {
  const t = await task();
  const rows = await runBench({ mode: "fake", tasks: [t], repeats, seed: "tc", fakeProfile: "typical", providers: null, timeoutMs: 1000, layers: { maxParts } as never, fakeParts });
  return { rows, text: renderComparison(compareRuns(rows)) };
}

test("a 4-part plan on tightlycoupled is reported as FAIL, with the parts of every repeat", async () => {
  const { rows, text } = await reportFor(4);
  assert.deepEqual(rows.filter((r) => r.variant === "swarm").map((r) => r.parts_made), [4, 4]);
  assert.match(text, /^FAIL {4}parts \(tightlycoupled\): at most 2 parts: run 1 made 4, run 2 made 4$/m);
  assert.match(text, /^OVERALL FAIL/m);
  assert.equal(compareRuns(rows).overall, "FAIL");
  assert.match(buildReport(rows, "t", []).markdown, /parts \(tightlycoupled\): at most 2 parts/);
});

test("a 3-part plan is FAIL as well", async () => {
  assert.match((await reportFor(3)).text, /^FAIL {4}parts \(tightlycoupled\): at most 2 parts: run 1 made 3, run 2 made 3$/m);
});

test("a 2-part plan on tightlycoupled is reported as PASS", async () => {
  const { rows, text } = await reportFor(2);
  assert.deepEqual(rows.filter((r) => r.variant === "swarm").map((r) => r.parts_made), [2, 2]);
  assert.match(text, /^PASS {4}parts \(tightlycoupled\): at most 2 parts: run 1 made 2, run 2 made 2$/m);
  assert.match(text, /^OVERALL PASS/m);
});

test("a 1-part plan (the swarm did not split) is reported as PASS and read as one part, not as 0", async () => {
  const { rows, text } = await reportFor(1);
  assert.deepEqual(rows.filter((r) => r.variant === "swarm").map((r) => r.parts_made), [0, 0]);
  assert.match(text, /^PASS {4}parts \(tightlycoupled\): at most 2 parts: run 1 made 1, run 2 made 1$/m);
  assert.doesNotMatch(text, /did not split/, "one part is the right answer here, not a miss");
  assert.match(text, /^OVERALL PASS/m);
});

test("one over-split repeat among good ones is a FAIL, and the report lists each repeat", () => {
  const row = (repeat: number, parts: number): RunRow => ({
    task: "tightlycoupled", variant: "swarm", repeat, source: "fake", build_wall_ms: 1000, build_started: true, total_wall_ms: 2000, tokens: 10, token_source: "reported", turns: 3,
    parallel_engaged: parts > 1, tests_pass: 1, tests_fail: 0, checks: [{ name: "money: x", pass: true }], osa_run_id: null, error: null, parts_made: parts === 1 ? 0 : parts, max_parts: 4, expect_max_parts: 2,
  });
  const seq = (repeat: number): RunRow => ({ ...row(repeat, 1), variant: "sequential" });
  const rows = [seq(0), row(0, 1), seq(1), row(1, 2), seq(2), row(2, 4)];
  const c = compareRuns(rows);
  assert.equal(c.partsChecks[0]?.verdict, "FAIL");
  assert.deepEqual(c.partsChecks[0]?.runs, [{ run: 1, parts: 1 }, { run: 2, parts: 2 }, { run: 3, parts: 4 }]);
  assert.match(renderComparison(c), /FAIL {4}parts \(tightlycoupled\): at most 2 parts: run 1 made 1, run 2 made 2, run 3 made 4/);
});

test("without --max-parts, or with a limit of 2, the check says NO DATA and never PASS, because it could not have seen an over-split", async () => {
  const t = await task();
  const plain = await runBench({ mode: "fake", tasks: [t], repeats: 2, seed: "tc", fakeProfile: "typical", providers: null, timeoutMs: 1000 });
  const a = compareRuns(plain);
  assert.equal(a.partsChecks[0]?.verdict, "NO DATA");
  assert.match(renderComparison(a), /NO DATA parts \(tightlycoupled\).*--max-parts/);
  assert.notEqual(a.overall, "PASS");
  const two = await reportFor(2, 2);
  assert.equal(compareRuns(two.rows).partsChecks[0]?.verdict, "NO DATA");
  assert.match(two.text, /not above 2, so the planner could not have over-split/);
});

test("a task without an expectation reads exactly as before: no parts line, speed thresholds in force", async () => {
  const t = await loadTask("fourindep", LARGE_TASKS_DIR);
  const rows = await runBench({ mode: "fake", tasks: [t], repeats: 2, seed: "s", fakeProfile: "typical", providers: null, timeoutMs: 1000, layers: { maxParts: 4 } as never });
  const c = compareRuns(rows);
  assert.deepEqual(c.partsChecks, []);
  assert.doesNotMatch(renderComparison(c), /parts \(/);
  assert.ok(c.wallRatio !== null && c.tokenRatio !== null);
});
