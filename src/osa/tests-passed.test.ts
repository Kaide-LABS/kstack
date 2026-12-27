// When KStack may say that the tests passed (see tests-passed.ts).

import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { OsaConfig } from "../domain/osa-config.ts";
import { commitPaths } from "../verify/git.ts";
import { tempGitRepo } from "./fixtures.test.ts";
import { createSuiteGate } from "./suite-gate.ts";
import { createPin, type TestCommandResolution } from "./test-command.ts";
import { testsSentence } from "./for-a-person.ts";
import { runTestSuite } from "./test-runner.ts";
import { finalTests, readTestOutput, readTestRun } from "./tests-passed.ts";

const PASSED: Record<string, string> = {
  unittest: "...\n----------------------------------------------------------------------\nRan 3 tests in 0.001s\n\nOK (skipped=1)\n",
  pytest: "============================= test session starts ====\ncollected 3 items\n\ntest_a.py ..s  [100%]\n\n========================= 2 passed, 1 skipped in 0.02s =========================\n",
  "pytest -q": "..                                 [100%]\n2 passed in 0.01s\n",
  "node (tap)": "TAP version 13\n# Subtest: adds\nok 1 - adds\n1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n",
  "node (spec, coloured)": "\u001b[32m✔ adds \u001b[90m(0.4ms)\u001b[39m\u001b[39m\n\u001b[34mℹ tests 1\u001b[39m\n\u001b[34mℹ pass 1\u001b[39m\n\u001b[34mℹ fail 0\u001b[39m\n",
  tape: "TAP version 13\n# adds\nok 1 should be equal\n\n1..1\n# tests 1\n# pass  1\n\n# ok\n",
  go: "=== RUN   TestA\n--- PASS: TestA (0.00s)\nPASS\nok  \texample.com/wc\t0.003s\n?   \texample.com/wc/cmd\t[no test files]\n",
  cargo: "running 2 tests\ntest a ... ok\ntest b ... ok\n\ntest result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n",
  jest: "Test Suites: 1 passed, 1 total\nTests:       2 passed, 2 total\nSnapshots:   0 total\n",
  vitest: " Test Files  1 passed (1)\n      Tests  2 passed (2)\n   Start at  10:00:00\n",
  mocha: "\n  words\n    ✔ counts\n\n\n  1 passing (4ms)\n",
  maven: "[INFO] Tests run: 4, Failures: 0, Errors: 0, Skipped: 1\n[INFO] BUILD SUCCESS\n",
  dotnet: "Passed!  - Failed:     0, Passed:     5, Skipped:     0, Total:     5, Duration: 9 ms\n",
  rspec: "Finished in 0.01 seconds\n2 examples, 0 failures\n",
  phpunit: "OK (5 tests, 8 assertions)\r\n",
  minitest: "3 runs, 4 assertions, 0 failures, 0 errors, 0 skips\n",
  bun: " 5 pass\n 0 fail\nRan 5 tests across 1 file. [10.00ms]\n",
  deno: "ok | 5 passed | 0 failed (12ms)\n",
};

const NO_TEST: Record<string, string> = {
  "nothing said": "",
  "a compiler that is happy": "Build finished.\n",
  "unittest, none": "Ran 0 tests in 0.000s\n\nOK\n",
  "unittest, all skipped": "Ran 2 tests in 0.000s\n\nOK (skipped=2)\n",
  "pytest, all skipped": "=== 2 skipped in 0.01s ===\n",
  "node, none": "TAP version 13\n1..0\n# tests 0\n# pass 0\n# fail 0\n# skipped 0\n",
  "node, a file without a test in it (node counts the file)": "TAP version 13\n# Subtest: a.test.js\nok 1 - a.test.js\n1..1\n# tests 1\n# pass 1\n# fail 0\n",
  "the same, for people": "✔ my tests/a.test.js (43.9ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0\n",
  "node, all skipped": "ok 1 - x # SKIP\n1..1\n# tests 1\n# pass 0\n# fail 0\n# skipped 1\n",
  "go, all skipped": "=== RUN   TestA\n    x_test.go:3: no\n--- SKIP: TestA (0.00s)\nPASS\nok  \texample.com/wc\t0.004s\n",
  "go, no test files": "?   \texample.com/wc\t[no test files]\n",
  "go, no tests to run": "testing: warning: no tests to run\nPASS\nok  \texample.com/wc\t0.002s [no tests to run]\n",
  "cargo, none": "running 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n",
  "jest, none": "No tests found, exiting with code 0\n",
};

test("a run is a pass only when the command ended well and its output shows a test that ran", () => {
  for (const [runner, output] of Object.entries(PASSED)) {
    assert.equal(readTestOutput(output, 0), "passed", runner);
    assert.equal(readTestOutput(output, 1), "failed", `${runner}, exit code 1`);
  }
  for (const [what, output] of Object.entries(NO_TEST)) assert.equal(readTestOutput(output, 0), "no_tests", what);
});

test("a failed test counts although the command hides it behind exit code 0", () => {
  for (const output of ["Ran 2 tests in 0.1s\n\nFAILED (failures=1)\n", "1 failed, 2 passed in 0.1s\n", "# tests 2\n# pass 1\n# fail 1\n", "Tests:       1 failed, 1 passed, 2 total\n", "  3 passing (4ms)\n  1 failing\n", "test result: FAILED. 1 passed; 1 failed; 0 ignored\n", "ok  \ta\t0.1s\nFAIL\tb\t0.1s\n"]) {
    assert.equal(readTestOutput(output, 0), "failed", output);
  }
});

test("a command that ended badly because there is nothing to test yet is not a failure; one whose code is broken is", () => {
  for (const [code, output] of [[5, "Ran 0 tests in 0.000s\n\nNO TESTS RAN\n"], [5, "no tests ran in 0.01s\n"], [5, "collected 0 items\n\n============================ no tests ran in 0.01s =============================\n"], [1, "ImportError: Start directory is not importable: 'tests'\n"], [1, "Could not find 'test/*.test.js'\n"], [1, "pattern ./...: directory prefix . does not contain main module or its selected dependencies\n"], [101, "error: could not find `Cargo.toml` in `/x` or any parent directory\n"]] as const) {
    assert.equal(readTestOutput(output, code), "no_tests", output);
  }
  for (const [code, output] of [[1, "Ran 0 tests in 0.000s\n\nFAILED (errors=1)\n"], [101, "error[E0308]: mismatched types\n"], [2, "1 error in 0.05s\n"], [1, ""]] as const) assert.equal(readTestOutput(output, code), "failed", output);
});

test("an expected failure is no failure, and a success nobody expected is one", () => {
  assert.equal(readTestOutput("Ran 2 tests in 0.001s\n\nOK (expected failures=1)\n", 0), "passed");
  assert.equal(readTestOutput("Ran 3 tests in 0.001s\n\nOK (skipped=1, expected failures=1)\n", 0), "passed");
  assert.equal(readTestOutput("Ran 3 tests in 0.001s\n\nFAILED (failures=1, expected failures=1)\n", 0), "failed");
  assert.equal(readTestOutput("Ran 1 test in 0.001s\n\nFAILED (unexpected successes=1)\n", 0), "failed");
  assert.equal(readTestOutput("1 xfailed, 1 xpassed in 0.01s\n", 0), "passed");
});

test("a test program that is not there says nothing about the tests; code that cannot be loaded is a failure", () => {
  const missing: Record<string, string> = {
    "/usr/bin/python3: No module named pytest\n": "pytest",
    "C:\\Python312\\python.exe: No module named pytest\r\n": "pytest",
    "\n> test\n> vitest run\n\nsh: 1: vitest: not found\n": "vitest",
    "sh: jest: command not found\n": "jest",
    "/bin/bash: line 1: jest: command not found\n": "jest",
    "'jest' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n": "jest",
  };
  for (const [output, program] of Object.entries(missing)) assert.deepEqual(readTestRun(output, 1), { result: "could_not_start", skipped: 0, missing: program }, output);
  const broken = "E\nImportError: Failed to import test module: test_a\nModuleNotFoundError: No module named 'wordcount'\n\nRan 1 test in 0.000s\n\nFAILED (errors=1)\n";
  assert.equal(readTestOutput(broken, 1), "failed");
  assert.equal(readTestOutput(`sh: 1: tput: not found\n${broken}`, 1), "failed", "a failure that is shown counts, whatever else is missing");
  assert.equal(readTestOutput("sh: 1: tput: not found\n# pass 2\n# fail 0\n", 0), "passed");
});

test("skipped tests are counted, whatever the runner calls them", () => {
  const skipped: Record<string, number> = {
    "Ran 10 tests in 0.001s\n\nOK (skipped=9)\n": 9,
    "=== 1 passed, 9 skipped in 0.01s ===\n": 9,
    "# tests 5\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 3\n# todo 1\n": 4,
    "ℹ pass 1\nℹ fail 0\nℹ skipped 2\nℹ todo 0\n": 2,
    "  1 passing (4ms)\n  2 pending\n": 2,
    " 5 pass\n 2 skip\n 0 fail\n": 2,
    "--- PASS: TestA (0.00s)\n--- SKIP: TestB (0.00s)\nPASS\nok  \tx\t0.1s\n": 1,
    "test result: ok. 2 passed; 0 failed; 3 ignored; 0 measured\n": 3,
    "Tests:       2 skipped, 1 passed, 3 total\n": 2,
    "Tests run: 4, Failures: 0, Errors: 0, Skipped: 1\n": 1,
    "Passed!  - Failed:     0, Passed:     5, Skipped:     2, Total:     7\n": 2,
    "3 examples, 0 failures, 1 pending\n": 1,
    "3 runs, 4 assertions, 0 failures, 0 errors, 1 skips\n": 1,
    "ok | 5 passed | 0 failed | 1 ignored (12ms)\n": 1,
  };
  for (const [output, count] of Object.entries(skipped)) assert.deepEqual(readTestRun(output, 0), { result: "passed", skipped: count, missing: null }, output);
  assert.match(testsSentence({ state: "passed", reason: null, skipped: 9 }), /^The tests that ran passed[^\n]*9 tests were skipped/);
  assert.match(testsSentence({ state: "passed", reason: null, skipped: 1 }), /1 test was skipped/);
  assert.match(testsSentence({ state: "passed", reason: null }), /^Its tests passed/);
});

test("hundreds of thousands of blank lines do not keep KStack busy, and the summary after them is read", () => {
  const start = Date.now();
  for (const blank of ["\n", "\r\n", "   \n", "\t\n"]) {
    assert.equal(readTestOutput(`${blank.repeat(200_000)}Ran 1 test in 0.1s\n${blank.repeat(200_000)}OK\n`, 0), "passed");
    assert.equal(readTestOutput(`# pass 1\n${blank.repeat(200_000)}# fail 1\n`, 0), "failed");
  }
  assert.ok(Date.now() - start < 10_000, `${String(Date.now() - start)} ms`);
});

// ---- the final answer, on real repositories with a real command ----

const RUN_ID = "88888888-8888-4888-8888-888888888888";
const CONFIG = OsaConfig.parse({});
const events = { emit: async () => undefined };
const ONE_TEST = 'require("node:test")("adds", () => {});\n';

async function project(t: { after: (fn: () => Promise<void>) => void }, files: Record<string, string>, over: Partial<Extract<TestCommandResolution, { status: "detected" }>> = {}) {
  const dir = await tempGitRepo();
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const write = async (all: Record<string, string>): Promise<void> => {
    for (const [path, text] of Object.entries(all)) {
      await mkdir(join(dir, path, ".."), { recursive: true });
      await writeFile(join(dir, path), text);
    }
  };
  const save = async (all: Record<string, string>): Promise<void> => {
    await write(all);
    await commitPaths(dir, "work", Object.keys(all));
  };
  await save(files);
  const pin = { ...createPin(RUN_ID, { status: "detected", argv: [process.execPath, "--test"], source: "spec", script: null, ...over }, CONFIG, new Date()), approved: true };
  let runs = 0;
  const gateFor = () => {
    const gate = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin, measurements: { recordSuiteRun: async () => void runs++ }, events });
    return { phase: () => gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "acceptance" }), final: () => finalTests({ repoDir: dir, pin, gate, ownRunner: true, phase: 1, phaseRunId: RUN_ID }) };
  };
  return { dir, write, save, gateFor, runs: () => runs };
}

test("final files: a result stands while the code is the same, and the tests run again when it changed after them", async (t) => {
  const p = await project(t, { "a.test.js": ONE_TEST });
  const gate = p.gateFor();
  assert.equal((await gate.phase()).kind, "passed");
  await p.save({ "runs/x/note.md": "KStack's own file\n" });
  assert.deepEqual(await gate.final(), { state: "passed", reason: null });
  const before = p.runs();
  await p.save({ "a.test.js": 'require("node:test")("adds", () => { throw new Error("no"); });\n' });
  assert.equal((await gate.final()).state, "failed", "the phase passed, the final files do not");
  assert.ok(p.runs() > before);
});

test("final files: a tracked file changed but not saved in git is not what was tested", async (t) => {
  const p = await project(t, { "a.test.js": ONE_TEST, "words.js": "1\n" });
  const gate = p.gateFor();
  await gate.phase();
  await p.write({ "words.js": "2\n" });
  const said = await gate.final();
  assert.equal(said.state, "unverified");
  assert.match(said.reason ?? "", /changed/);
});

test("final files: a pass that needed an edit which was never saved does not stand once the edit is gone", async (t) => {
  const p = await project(t, { "a.test.js": 'require("node:test")("adds", () => { require("node:assert").equal(require("./words.js"), 2); });\n', "words.js": "module.exports = 1;\n" });
  const gate = p.gateFor();
  await p.write({ "words.js": "module.exports = 2;\n" });
  assert.equal((await gate.phase()).kind, "passed");
  await p.write({ "words.js": "module.exports = 1;\n" });
  assert.equal((await gate.final()).state, "failed");
});

test("run by KStack itself: a pass that only stands in the saved record is not taken over", async (t) => {
  const p = await project(t, { "a.test.js": ONE_TEST });
  await p.gateFor().phase();
  await p.save({ "runs/x": "" });
  const before = p.runs();
  assert.equal((await p.gateFor().final()).state, "passed");
  assert.ok(p.runs() > before, "a later session runs the tests again");
});

test("approved command: a test script rewritten during the build is not the command the person approved", async (t) => {
  const pkg = (script: string): string => JSON.stringify({ scripts: { test: script } });
  const { sha256String } = await import("../util/hash.ts");
  const p = await project(t, { "a.test.js": ONE_TEST, "package.json": pkg("node --test") }, { source: "package.json", script: { file: "package.json", key: "test", sha256: sha256String("node --test") } });
  assert.equal((await p.gateFor().final()).state, "passed");
  await p.save({ "package.json": pkg("node --test || true") });
  const said = await p.gateFor().final();
  assert.equal(said.state, "unverified");
  assert.match(said.reason ?? "", /approved/);
});

test("at least one test: files without a test in them are not a pass", async (t) => {
  const p = await project(t, { "a.test.js": "console.log(1);\n" });
  assert.equal((await p.gateFor().final()).state, "unverified");
});

// ---- real runners, where this computer has them ----

const PYTHON = process.platform === "win32" ? "python" : "python3";
const has = (program: string, ...args: string[]): boolean => spawnSync(program, args, { stdio: "ignore", timeout: 60_000 }).status === 0;
const SKIP_PYTHON = has(PYTHON, "-c", "import unittest") ? false : "no Python here";
const SKIP_PYTEST = has(PYTHON, "-m", "pytest", "--version") ? false : "no pytest here";
const SKIP_GO = has("go", "version") ? false : "no go here";
const pyTest = (body: string): Record<string, string> => ({ "test_words.py": `import unittest\n\n\nclass T(unittest.TestCase):\n${body}` });
const GO_FILE = (body: string): Record<string, string> => ({ "go.mod": "module example.com/wc\n\ngo 1.21\n", "wc_test.go": `package wc\n\nimport "testing"\n\n${body}` });
const PASS = "    def test_a(self):\n        self.assertEqual(1, 1)\n";
const SKIPPED = '    @unittest.skip("later")\n    def test_b(self):\n        self.fail("no")\n';
const EXPECTED = "    @unittest.expectedFailure\n    def test_c(self):\n        self.assertEqual(1, 2)\n";
const SURPRISE = "    @unittest.expectedFailure\n    def test_d(self):\n        self.assertEqual(1, 1)\n";
const WRONG = "    def test_e(self):\n        self.assertEqual(1, 2)\n";

const REAL: readonly { name: string; argv: string[]; files: Record<string, string>; skip: string | false; result: string; skipped?: number; note?: RegExp }[] = [
  ...([["unittest", ["-m", "unittest"], SKIP_PYTHON], ["pytest", ["-m", "pytest"], SKIP_PYTEST]] as const).flatMap(([runner, args, skip]) => {
    const argv = [PYTHON, ...args];
    return [
      { name: `${runner}: an expected failure`, argv, files: pyTest(PASS + EXPECTED), skip, result: "passed" },
      { name: `${runner}: only an expected failure`, argv, files: pyTest(EXPECTED), skip, result: "passed" },
      { name: `${runner}: one passed, two skipped`, argv, files: pyTest(PASS + SKIPPED + SKIPPED.replace("test_b", "test_f")), skip, result: "passed", skipped: 2 },
      { name: `${runner}: an unexpected success`, argv, files: pyTest(PASS + SURPRISE), skip, result: "failed" },
      { name: `${runner}: a real failure beside an expected one`, argv, files: pyTest(EXPECTED + WRONG), skip, result: "failed" },
      { name: `${runner}: a test file that cannot be loaded`, argv, files: { "test_words.py": "import no_such_module_here\n" }, skip, result: "failed" },
      { name: `${runner}: no tests yet`, argv, files: { "words.py": "" }, skip, result: "no_tests" },
    ];
  }),
  { name: "pytest is not installed", argv: [PYTHON, "-S", "-m", "pytest"], files: pyTest(PASS), skip: SKIP_PYTHON, result: "could_not_start", note: /`pytest`, which the test command needs, is not installed/ },
  { name: "a test program that is not on this computer", argv: ["kstack-no-such-runner"], files: {}, skip: false, result: "could_not_start", note: /`kstack-no-such-runner`.*not installed/ },
  { name: "node: a folder, as KStack names it", argv: ["node", "--test", "tests/**/*.*js"], files: { "tests/a.js": ONE_TEST, "tests/deep/b.mjs": 'import { test } from "node:test";\ntest.skip("b", () => {});\n' }, skip: false, result: "passed", skipped: 1 },
  { name: "go: one passed, one skipped", argv: ["go", "test", "./..."], files: GO_FILE('func TestA(t *testing.T) {}\n\nfunc TestB(t *testing.T) { t.Skip("later") }\n'), skip: SKIP_GO, result: "passed", skipped: 1 },
  { name: "go: a failure", argv: ["go", "test", "./..."], files: GO_FILE('func TestA(t *testing.T) { t.Error("no") }\n'), skip: SKIP_GO, result: "failed" },
  { name: "blank lines without end", argv: [process.execPath, "loud.js"], files: { "loud.js": 'console.log("\\n".repeat(200000) + "# pass 1");\n' }, skip: false, result: "passed" },
];

for (const c of REAL) {
  test(`a real run: ${c.name}`, { skip: c.skip, timeout: 120_000 }, async (t) => {
    const p = await project(t, { "README.md": "x\n", ...c.files });
    const pin = { ...createPin(RUN_ID, { status: "detected", argv: c.argv, source: "spec", script: null }, CONFIG, new Date()), approved: true };
    const start = Date.now();
    const { entry } = await runTestSuite({ repoDir: p.dir, osaRunId: RUN_ID, pin, kind: "phase", phase: 1, phaseRunId: RUN_ID });
    assert.equal(entry.result, c.result, JSON.stringify(entry));
    assert.equal(entry.skipped_tests, c.skipped);
    if (c.note !== undefined) assert.match(entry.note ?? "", c.note);
    assert.ok(Date.now() - start < 60_000);
  });
}

test("a missing test program: nobody can say, so it is neither a failure nor a pass; what was skipped is part of the answer", { skip: SKIP_PYTHON }, async (t) => {
  const p = await project(t, pyTest(PASS + SKIPPED), { argv: [PYTHON, "-S", "-m", "pytest"] });
  const phase = await p.gateFor().phase();
  assert.equal(phase.kind, "unverified");
  const said = await p.gateFor().final();
  assert.equal(said.state, "unverified");
  assert.match(testsSentence(said), /cannot say that its tests pass\*\* \(`pytest`, which the test command needs, is not installed on this computer\)/);
  const q = await project(t, pyTest(PASS + SKIPPED), { argv: [PYTHON, "-m", "unittest"] });
  const gate = q.gateFor();
  await gate.phase();
  assert.deepEqual(await gate.final(), { state: "passed", reason: null, skipped: 1 }, "also when the run of the phase stands for the finished files");
});

test("GitHub Actions could not be asked: unverified with its reason, and not a failure", async (t) => {
  const p = await project(t, { "a.test.js": ONE_TEST });
  const pin = { ...createPin(RUN_ID, { status: "detected", argv: ["npm", "test"], source: "package.json", script: null }, CONFIG, new Date()), approved: true };
  const at = "2026-12-01T10:00:00.000Z";
  const note = "The GitHub CLI (gh) was not found. The tests were not run.";
  const gate = createSuiteGate({ repoDir: p.dir, osaRunId: RUN_ID, pin, measurements: { recordSuiteRun: async () => undefined }, events, runTestSuiteFn: async () => ({ changedPaths: 0, entry: { id: RUN_ID, kind: "phase", phase: 1, phase_run_id: RUN_ID, tested_commit: null, result: "could_not_start", exit_code: null, duration_ms: null, started_at: at, ended_at: at, command_sha256: null, output_log: null, note } }) });
  assert.deepEqual(await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" }), { kind: "unverified", reason: "could_not_start", note });
  assert.deepEqual(await finalTests({ repoDir: p.dir, pin, gate, ownRunner: false, phase: 1, phaseRunId: RUN_ID }), { state: "unverified", reason: note.slice(0, -1) });
});

test("a failed after() of a group is a failure, although Node 22 counts none and ends well", () => {
  const run = (line: string, type: string): string => `ok 1 - x\n${line}\n  ---\n  duration_ms: 1.5\n  type: 'suite'\n  location: '/p/a.test.mjs:2:1'\n  failureType: '${type}'\n  error: 'hook'\n  ...\n1..1\n# pass 1\n# fail 0\n`;
  assert.equal(readTestOutput(run("not ok 1 - group", "hookFailed"), 0), "failed");
  assert.equal(readTestOutput(run("not ok 1 - group # TODO later", "hookFailed"), 0), "passed");
  assert.equal(readTestOutput(run("ok 1 - group", "hookFailed"), 0), "passed", "only a result that is not ok");
});
