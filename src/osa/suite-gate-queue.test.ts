// The per-phase suite gate with the shared test queue: no queue behaves as before, a queue that passes through gives the same result, a queue
// timeout is reported as unverified (never as a pass), other queue errors propagate, and the unverified sentence for queue_timeout exists.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OsaConfig } from "../domain/osa-config.ts";
import { runProcess } from "../util/exec.ts";
import { tempGitRepo } from "./fixtures.test.ts";
import { createPin, type TestCommandPin } from "./test-command.ts";
import { runTestSuite, type RunTestSuiteInput, type TestSuiteOutcome } from "./test-runner.ts";
import { createSuiteGate, type SuiteRunMirror } from "./suite-gate.ts";
import type { EventSink } from "./events.ts";
import { UNVERIFIED_SENTENCES } from "../dispatch/run-loop.ts";

const RUN_ID = "66666666-6666-4666-8666-666666666666";
const NOW = new Date("2026-01-01T00:00:00.000Z");
const CONFIG = OsaConfig.parse({});
const TIMEOUT_MESSAGE = "Another test run held the test queue for 30m; this phase's tests were not run.";

async function repo(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const dir = await tempGitRepo();
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return dir;
}

async function git(dir: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ command: "git", args, cwd: dir, timeoutMs: 60_000 });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function pinFor(scriptPath: string): TestCommandPin {
  const base = createPin(RUN_ID, { status: "detected", argv: [process.execPath, scriptPath], source: "package.json", script: null }, CONFIG, NOW);
  return { ...base, timeout_ms: 30_000, approved: true, approved_at: NOW.toISOString() };
}

// Passes once a file named gate.flag exists in the repository, fails before that.
async function flagScript(dir: string): Promise<string> {
  const path = join(dir, "..", `queue-flag-${String(Math.random()).slice(2)}.mjs`);
  await writeFile(path, 'import { existsSync } from "node:fs";\nconst ok = existsSync("gate.flag");\nconsole.log(ok ? "# pass 1" : "# fail 1");\nprocess.exitCode = ok ? 0 : 1;\n', "utf8");
  return path;
}

function recorder(): SuiteRunMirror {
  return { recordSuiteRun: async () => undefined };
}

const events: EventSink = { emit: async () => undefined };

function spy(): { calls: RunTestSuiteInput[]; run: (i: RunTestSuiteInput) => Promise<TestSuiteOutcome> } {
  const calls: RunTestSuiteInput[] = [];
  return { calls, run: async (i) => (calls.push(i), runTestSuite(i)) };
}

function queue(behaviour: "pass" | "timeout" | "other-error"): { waits: number[]; calls: number; runTests: <T>(fn: () => Promise<T>, waitMs: number) => Promise<T> } {
  const seen = { waits: [] as number[], calls: 0 };
  return {
    get waits() {
      return seen.waits;
    },
    get calls() {
      return seen.calls;
    },
    runTests: async <T>(fn: () => Promise<T>, waitMs: number): Promise<T> => {
      seen.calls += 1;
      seen.waits.push(waitMs);
      if (behaviour === "timeout") throw new Error(TIMEOUT_MESSAGE);
      if (behaviour === "other-error") throw new Error("the queue file is corrupt");
      return fn();
    },
  };
}

test("no queue: a passing run is passed and a failing run is not passed, as before", async (t) => {
  const dir = await repo(t);
  const script = await flagScript(dir);
  const s = spy();
  const gate = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(script), measurements: recorder(), events, runTestSuiteFn: s.run });
  const failed = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" });
  assert.equal(failed.kind, "not_passed");
  await writeFile(join(dir, "gate.flag"), "", "utf8");
  const fresh = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(script), measurements: recorder(), events, runTestSuiteFn: s.run });
  const passed = await fresh.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" });
  assert.equal(passed.kind, "passed");
  assert.equal(s.calls.length, 2);
});

test("a queue that passes the function through gives the same results as no queue", async (t) => {
  const dir = await repo(t);
  const script = await flagScript(dir);
  const q = queue("pass");
  const failing = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(script), measurements: recorder(), events, testQueue: q });
  assert.equal((await failing.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" })).kind, "not_passed");
  await writeFile(join(dir, "gate.flag"), "", "utf8");
  const fresh = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(script), measurements: recorder(), events, testQueue: q });
  assert.equal((await fresh.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" })).kind, "passed");
  assert.equal(q.calls, 2);
  assert.deepEqual(q.waits, [1_800_000, 1_800_000]);
});

test("a queue timeout is unverified with reason queue_timeout and is never reported as passed", async (t) => {
  const dir = await repo(t);
  const script = await flagScript(dir);
  await writeFile(join(dir, "gate.flag"), "", "utf8");
  const s = spy();
  const gate = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(script), measurements: recorder(), events, runTestSuiteFn: s.run, testQueue: queue("timeout") });
  const verdict = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" });
  assert.deepEqual(verdict, { kind: "unverified", reason: "queue_timeout" });
  assert.equal(s.calls.length, 0);
});

test("a queue error that is not the timeout message propagates and is not turned into queue_timeout", async (t) => {
  const dir = await repo(t);
  const script = await flagScript(dir);
  const gate = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(script), measurements: recorder(), events, testQueue: queue("other-error") });
  await assert.rejects(gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" }), /the queue file is corrupt/);
});

test("the queue wait can be set with testQueueWaitMs", async (t) => {
  const dir = await repo(t);
  const script = await flagScript(dir);
  await writeFile(join(dir, "gate.flag"), "", "utf8");
  const q = queue("pass");
  const gate = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(script), measurements: recorder(), events, testQueue: q, testQueueWaitMs: 5_000 });
  assert.equal((await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" })).kind, "passed");
  assert.deepEqual(q.waits, [5_000]);
});

test("UNVERIFIED_SENTENCES has a queue_timeout sentence that names the shared test queue", () => {
  const sentence = UNVERIFIED_SENTENCES.queue_timeout;
  assert.equal(typeof sentence, "string");
  assert.match(sentence, /shared test queue/);
  assert.equal(sentence, "The tests were not run: another test run held the shared test queue too long.");
});
