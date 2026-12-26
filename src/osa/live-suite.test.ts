import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withLiveContext } from "../dispatch/live-turn.ts";
import { runProcess } from "../util/exec.ts";
import { readLiveFile } from "../cli/harnessify/live-view.ts";
import { MemoryEventSink } from "./events.ts";
import { TestCounter, liveSuite } from "./live-suite.ts";
import type { RunTestSuiteInput, TestSuiteOutcome } from "./test-runner.ts";

const counted = (text: string, err = ""): string | null => {
  const c = new TestCounter();
  for (let i = 0; i < text.length; i += 13) c.stdout(Buffer.from(text.slice(i, i + 13)));
  if (err !== "") c.stderr(Buffer.from(err));
  return c.words();
};

const NODE_FILE = `import { describe, it, test } from "node:test";
test("one", () => {});
test("bad", () => { throw new Error("no"); });
test("skipped", { skip: true }, () => {});
describe("group", () => { it("two", () => {}); it("three", () => {}); describe("inner", () => { it("four", () => {}); }); });
`;

test("node's own test program, in both of its forms: groups are no tests, and the list of failures is not counted twice", async () => {
  const dir = await mkdtemp(join(tmpdir(), "live-suite-"));
  try {
    await writeFile(join(dir, "a.test.mjs"), NODE_FILE);
    const { NODE_TEST_CONTEXT: _outer, ...env } = process.env as Record<string, string>;
    for (const reporter of ["tap", "spec"]) {
      const raw = await runProcess({ command: process.execPath, args: ["--test", `--test-reporter=${reporter}`, "a.test.mjs"], cwd: dir, env, timeoutMs: 30_000 });
      assert.equal(counted(raw.stdout), "4 passed, 1 failed", `${reporter}\n${raw.stdout}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("other test programs, and output that says nothing", () => {
  assert.equal(counted("tests/test_a.py ..F.s                    [ 50%]\ntests/test_b.py ...                      [100%]\n\n=== FAILURES ===\nfoo.py ...F\n"), "6 passed, 1 failed");
  assert.equal(counted("....F..   [100%]\n"), "6 passed, 1 failed");
  assert.equal(counted("t.py::test_a PASSED  [ 50%]\nt.py::test_b FAILED  [100%]\n"), "1 passed, 1 failed");
  assert.equal(counted("", "..F.E"), "3 passed, 2 failed");
  assert.equal(counted("", "test_a (m.T.test_a) ... ok\ntest_b (m.T.test_b) ... FAIL\n"), "1 passed, 1 failed");
  assert.equal(counted("=== RUN   TestA\n--- PASS: TestA (0.00s)\n    --- PASS: TestA/x (0.00s)\n--- FAIL: TestB (0.00s)\n"), "1 passed, 1 failed");
  assert.equal(counted("test a::b ... ok\ntest a::c ... FAILED\ntest a::d ... ignored\n\nfailures:\n"), "1 passed, 1 failed");
  assert.equal(counted("  ✓ adds (3 ms)\n  ✕ subtracts\n"), "1 passed, 1 failed");
  assert.equal(counted(" ✓ src/a.test.ts (3 tests) 4ms\n ❯ src/b.test.ts\n ✓ src/c.test.ts (5 tests | 2 failed) 4ms\n"), "6 passed, 2 failed");
  assert.equal(counted(`building...\nok\n${"x".repeat(200_000)}\n`), null);
});

const outcome = (result: string): TestSuiteOutcome => ({ entry: { result }, changedPaths: 0 }) as unknown as TestSuiteOutcome;
const INPUT = { repoDir: "/none", kind: "phase", phase: 2 } as unknown as RunTestSuiteInput;

test("a test run shows that it runs and how many passed so far, and closes with its result; without anybody watching it is only run", async () => {
  const dir = await mkdtemp(join(tmpdir(), "live-suite-"));
  try {
    const ctx = { repoDir: dir, osaRunId: "r", events: new MemoryEventSink(), stallSeconds: 120 };
    const folder = join(dir, ".osa", "runs", "r");
    const code = 'console.log("ok 1 - a\\nnot ok 2 - b"); setTimeout(() => { console.log("ok 3 - c"); process.exitCode = 1; }, 2500);';
    const during: (string | null)[] = [];
    const run = liveSuite(async (i) => {
      const running = (i.runProcessFn ?? runProcess)({ command: process.execPath, args: ["-e", code], cwd: dir, timeoutMs: 20_000 });
      for (let n = 0; n < 40 && during.at(-1)?.includes("passed") !== true; n++) {
        await new Promise((r) => setTimeout(r, 50));
        during.push((await readLiveFile(folder)).turns[0]?.last_action ?? null);
      }
      const raw = await running;
      assert.equal(raw.stdout, "ok 1 - a\nnot ok 2 - b\nok 3 - c\n", "the output is what it is without a listener");
      return outcome("failed");
    });
    assert.equal((await withLiveContext(ctx, () => run(INPUT))).entry.result, "failed");
    assert.equal(during.at(-1), "running, 1 passed, 1 failed so far");
    let ended = (await readLiveFile(folder)).ended;
    for (let n = 0; n < 40 && ended.length === 0; n++) {
      await new Promise((r) => setTimeout(r, 50));
      ({ ended } = await readLiveFile(folder));
    }
    assert.deepEqual(ended.map((e) => [e.about, e.ok, e.result]), [["after phase 2", false, "failed (2 passed, 1 failed)"]]);

    const alone = liveSuite((i) => Promise.resolve(outcome(i.runProcessFn === undefined ? "passed" : "failed")));
    assert.equal((await alone(INPUT)).entry.result, "passed");
    await assert.rejects(withLiveContext(ctx, () => liveSuite(() => Promise.reject(new Error("the store")))(INPUT)), /the store/);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
