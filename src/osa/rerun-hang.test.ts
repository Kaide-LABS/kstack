// A failed test is run again without loading the files that do not hold it, for a time that suits it, and a re-run that gives no answer is no second failure:
// then the whole suite decides, once. Against real `node --test` projects; the pinned command is what a person's project has.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { RunFollower, STAGE } from "../acp/progress.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import { runProcess } from "../util/exec.ts";
import { isPidAlive } from "../util/process-tree.ts";
import { FileEventSink, MemoryEventSink } from "./events.ts";
import { nodeTestCall, type FailedTest } from "./failed-tests.ts";
import { tempGitRepo } from "./fixtures.test.ts";
import { filesOfFailedTests, globPattern } from "./rerun-files.ts";
import { testsLine } from "./step14.ts";
import { createSuiteGate } from "./suite-gate.ts";
import { createPin, type TestCommandPin } from "./test-command.ts";
import { readSuiteRuns, rerunLimitMs, runTestSuite, type RunTestSuiteInput } from "./test-runner.ts";

const RUN_ID = "99999999-9999-4999-8999-999999999999";
const NOW = new Date("2026-01-01T00:00:00.000Z");
const LIMIT_MS = 45_000;

type Cleanup = { after: (fn: () => Promise<void>) => void };

async function project(t: Cleanup, files: Readonly<Record<string, string>>): Promise<string> {
  const dir = await tempGitRepo();
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(join(dir, rel, ".."), { recursive: true });
    await writeFile(join(dir, rel), text, "utf8");
  }
  for (const args of [["add", "."], ["commit", "--quiet", "-m", "project"]]) {
    const done = await runProcess({ command: "git", args, cwd: dir, timeoutMs: 60_000 });
    assert.equal(done.exitCode, 0, done.stderr);
  }
  return dir;
}

const pinOf = (argv: readonly string[]): TestCommandPin => ({
  ...createPin(RUN_ID, { status: "configured", argv: [...argv], source: "config", script: null }, OsaConfig.parse({}), NOW),
  timeout_ms: LIMIT_MS,
  approved: true,
  approved_at: NOW.toISOString(),
});

const pkg = (script: string): string => JSON.stringify({ name: "shaky-project", version: "1.0.0", scripts: { test: script } });

/** Each load of the file adds its name to loads.txt. */
const LOADED = (name: string): string => `import { appendFileSync } from "node:fs"; appendFileSync("loads.txt", "${name} ");\n`;

// Its server starts in before(). With no test selected, Node runs after() while before() is still starting the server: the server stays, and the file never ends.
const SERVER = (name: string): string => `${LOADED(name)}import { test, before, after } from "node:test";
import { spawn } from "node:child_process";
let server;
const start = async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((r) => setTimeout(r, 100));
  return child;
};
before(async () => { server = await start(); });
after(() => { server?.kill(); });
test("the server answers", () => {});
`;

const SHAKY = `${LOADED("shaky")}import { test, describe, it } from "node:test";
import { existsSync, writeFileSync } from "node:fs";
describe("reading (all of it)", () => {
  it("handles a/b, [x] and $1 # \\\\ too", () => {
    if (!existsSync("seen.flag")) { writeFileSync("seen.flag", "x"); throw new Error("first time"); }
  });
  it("is steady", () => {});
});
`;
const TITLE = "handles a/b, [x] and $1 # \\ too";

for (const [what, script, places] of [
  ["node --test, which looks for the files itself", "node --test", ["test/shaky.test.mjs", "test/server"]],
  ["a script of two commands that names its files by a glob", 'node -e "0" && node --test "checks/**/*.test.mjs"', ["checks/deep/(group) [id].test.mjs", "checks/server"]],
] as const) {
  test(`one shaky test beside files that hang when nothing in them is selected: only its own file runs again (${what})`, { timeout: 120_000 }, async (t) => {
    const [shaky, server] = places;
    const dir = await project(t, { "package.json": pkg(script), [shaky]: SHAKY, [`${server}1.test.mjs`]: SERVER("server1"), [`${server}2.test.mjs`]: SERVER("server2") });
    const limits: number[] = [];
    const said: string[] = [];
    const { entry } = await runTestSuite({
      repoDir: dir, osaRunId: RUN_ID, pin: pinOf(["npm", "test"]), kind: "phase", phase: 1, phaseRunId: null,
      // A hang is cut short here, so that this test is quick when it fails.
      runProcessFn: (o) => { limits.push(o.timeoutMs); return runProcess({ ...o, timeoutMs: Math.min(o.timeoutMs, limits.length > 1 ? 15_000 : o.timeoutMs) }); },
      onRerun: async (step, text) => void said.push(`${step}: ${text}`),
    });
    assert.equal(entry.result, "flaky", JSON.stringify(entry));
    assert.deepEqual(entry.flaky_tests, [TITLE]);
    assert.deepEqual(entry.rerun, { status: "passed", note: "Only the failed tests were run again and they passed." });
    assert.equal(limits.length, 2, "no further whole run was needed");
    assert.deepEqual((await readFile(join(dir, "loads.txt"), "utf8")).trim().split(" ").sort(), ["server1", "server2", "shaky", "shaky"], "the other files were not loaded again");
    assert.deepEqual(said, ["failed_only: One test failed; running only that one again.", "result: Only the failed tests were run again and they passed."]);
  });
}

/** Fails in run 1. In run 2 it hangs beside a server of its own session that holds the output. From run 3 on: `then`. */
const HANGS_SECOND = (then: string): string => `import { test } from "node:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
const run = existsSync("runs.txt") ? Number(readFileSync("runs.txt", "utf8")) + 1 : 1;
writeFileSync("runs.txt", String(run));
test("shaky", async () => {
  if (run === 1) throw new Error("first time");
  if (run === 2) {
    const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: ["ignore", "inherit", "inherit"] });
    writeFileSync("server.pid", String(server.pid));
    await new Promise((r) => setInterval(r, 1e8));
  }
  ${then}
});
test("steady", () => {});
`;

/** The pinned suite, with the re-run of the failed tests cut to a few seconds. */
const shortRerun = (limits: number[]): NonNullable<RunTestSuiteInput["runProcessFn"]> => (o) => {
  limits.push(o.timeoutMs);
  return runProcess({ ...o, timeoutMs: limits.length === 2 ? 4000 : o.timeoutMs });
};

async function goneSoon(pid: number): Promise<boolean> {
  for (let i = 0; i < 50 && isPidAlive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  return !isPidAlive(pid);
}

test("a re-run that hangs is ended with everything it started, and one more whole run decides: passed means shaky, said in the record, the chat and the summary", { timeout: 120_000 }, async (t) => {
  const dir = await project(t, { "shaky.test.mjs": HANGS_SECOND("") });
  const events = new MemoryEventSink();
  const limits: number[] = [];
  const gate = createSuiteGate({
    repoDir: dir, osaRunId: RUN_ID, pin: pinOf([process.execPath, "--test"]), measurements: { recordSuiteRun: async () => undefined }, events,
    runTestSuiteFn: (input) => runTestSuite({ ...input, runProcessFn: shortRerun(limits) }),
  });
  const verdict = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" });
  assert.equal(verdict.kind, "flaky", JSON.stringify(verdict));
  assert.equal(verdict.kind === "flaky" && verdict.wholeRerun, true);
  assert.equal(await readFile(join(dir, "runs.txt"), "utf8"), "3");
  assert.ok(await goneSoon(Number(await readFile(join(dir, "server.pid"), "utf8"))), "the server of the stopped re-run is gone");

  const entry = (await readSuiteRuns(dir, RUN_ID))?.runs.at(-1);
  assert.equal(entry?.rerun?.status, "passed");
  assert.equal(entry?.rerun?.whole_suite, true);
  assert.match(entry?.rerun?.note ?? "", /^Running only the failed test again gave no answer \(it did not finish within 45 seconds and was stopped\)\. The whole test suite was then run once more, and it passed\.$/);
  assert.deepEqual(events.events.filter((e) => e.event === "test_rerun").map((e) => e.data["step"]), ["failed_only", "whole_suite", "result"]);
  assert.ok(gate.warnings.some((w) => /shaky failed once and passed when the whole suite was run once more \(running them alone gave no answer\)/.test(w)), gate.warnings.join());
  assert.match(testsLine({ state: "flaky", commit: "a".repeat(40), reason: "flaky: shaky", wholeRerun: true }, "gate"), /not a pass .*passed when the whole suite was run once more\.$/);
  // Read again from the record, it still says so.
  const again = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "acceptance" });
  assert.equal(again.kind === "flaky" && again.wholeRerun, true);
});

test("a test that fails in the further whole run too has failed, and there is no third try", { timeout: 120_000 }, async (t) => {
  const dir = await project(t, { "shaky.test.mjs": HANGS_SECOND('throw new Error("always");') });
  const limits: number[] = [];
  const { entry } = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinOf([process.execPath, "--test"]), kind: "phase", phase: 1, phaseRunId: null, runProcessFn: shortRerun(limits) });
  assert.equal(entry.result, "failed");
  assert.deepEqual(entry.failed_tests, ["shaky"]);
  assert.equal(entry.rerun?.status, "failed");
  assert.match(entry.rerun?.note ?? "", /run once more, and it failed again/);
  assert.equal(limits.length, 3);
});

test("when neither run gives an answer the first result stands", { timeout: 60_000 }, async (t) => {
  const dir = await project(t, { "a.test.mjs": "" });
  let calls = 0;
  const { entry } = await runTestSuite({
    repoDir: dir, osaRunId: RUN_ID, pin: pinOf([process.execPath, "--test"]), kind: "phase", phase: 1, phaseRunId: null,
    runProcessFn: async () => (++calls === 1
      ? { exitCode: 1, signal: null, stdout: "not ok 1 - x\n# pass 1\n# fail 1\n", stderr: "", durationMs: 5, timedOut: false }
      : { exitCode: null, signal: "SIGKILL", stdout: "", stderr: "", durationMs: 5, timedOut: true }),
  });
  assert.equal(entry.result, "failed");
  assert.equal(entry.rerun?.status, "could_not_start");
  assert.match(entry.rerun?.note ?? "", /gave no answer either .*the first result stands/);
  assert.equal(calls, 3);
});

test("a test inside a test that always fails is not taken for passed because the re-run did not reach it", { timeout: 120_000 }, async (t) => {
  const dir = await project(t, {
    "a.test.mjs": `import { test } from "node:test"; import { existsSync, writeFileSync } from "node:fs";
test("outer", async (t) => { await t.test("inner always fails", () => { throw new Error("always"); }); });
test("shaky", () => { if (!existsSync("seen.flag")) { writeFileSync("seen.flag", "x"); throw new Error("first time"); } });
`,
  });
  const { entry } = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinOf([process.execPath, "--test"]), kind: "phase", phase: 1, phaseRunId: null });
  assert.equal(entry.result, "failed");
  assert.deepEqual(entry.failed_tests, ["inner always fails"]);
  assert.deepEqual(entry.flaky_tests, ["shaky"]);
  assert.equal(entry.rerun?.whole_suite, undefined, "the re-run reached it");
});

test("a command after the failed `node --test` has not run yet, so a pass of the failed test alone is not enough", { timeout: 120_000 }, async (t) => {
  const dir = await project(t, { "package.json": pkg("node --test one && node --test two"), "one/shaky.test.mjs": SHAKY, "two/bad.test.mjs": 'import { test } from "node:test"; test("bad", () => { throw new Error("always"); });\n' });
  await writeFile(join(dir, "package.json"), pkg("node --test one/shaky.test.mjs && node --test two/bad.test.mjs"));
  const { entry } = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinOf(["npm", "test"]), kind: "phase", phase: 1, phaseRunId: null });
  assert.equal(entry.result, "failed", "the second command fails");
  assert.deepEqual(entry.failed_tests, ["bad"]);
  assert.equal(entry.rerun?.whole_suite, true);
});

test("the re-run may take twice as long as the whole suite took: at least a minute, at most ten, never more than the suite's own limit", () => {
  const min = 60_000;
  assert.equal(rerunLimitMs(5_000, 30 * min), min);
  assert.equal(rerunLimitMs(3 * min, 30 * min), 6 * min);
  assert.equal(rerunLimitMs(20 * min, 30 * min), 10 * min);
  assert.equal(rerunLimitMs(5_000, 20_000), 20_000);
});

test("files are only named when it is certain that the command runs them and that nothing else brings them in", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "kstack-rerun-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries({
    "test/a.test.js": "", "test/used.test.js": "", "test/user.test.js": 'import { x } from "./used.test.js";', "lib/shared.js": "", "src/b [1].test.ts": "", "index.test.js": "",
  })) {
    await mkdir(join(dir, rel, ".."), { recursive: true });
    await writeFile(join(dir, rel), text);
  }
  const at = (...files: (string | null)[]): FailedTest[] => files.map((file) => ({ name: "x", title: "x", file, above: null }));
  const call = (...args: string[]) => {
    const read = nodeTestCall(["node", "--test", ...args], null);
    assert.ok(read !== null);
    return read;
  };
  assert.deepEqual(await filesOfFailedTests(dir, at("test/a.test.js", join(dir, "test", "a.test.js")), call()), ["test/a.test.js"], "relative or absolute");
  assert.deepEqual(await filesOfFailedTests(dir, at("test/a.test.js", "index.test.js"), call()), ["test/a.test.js", "index.test.js"]);
  assert.deepEqual(await filesOfFailedTests(dir, at("src/b [1].test.ts"), call("src/**/*.test.ts")), ["src/b [[]1].test.ts"], "Node reads a file argument as a glob");
  assert.equal(await filesOfFailedTests(dir, at("test/a.test.js", null), call()), null, "one place is not known");
  assert.equal(await filesOfFailedTests(dir, at("lib/shared.js"), call()), null, "a helper that defines tests");
  assert.equal(await filesOfFailedTests(dir, at("test/used.test.js"), call()), null, "another file imports it");
  assert.equal(await filesOfFailedTests(dir, at("test/a.test.js"), call("src/**/*.test.ts")), null, "the command does not run it");
  assert.equal(await filesOfFailedTests(dir, at("../outside.test.js"), call()), null);
  assert.equal(await filesOfFailedTests(dir, at("test/gone.test.js"), call()), null);
});

test("globs: what a test command may name", () => {
  const hit = (glob: string, file: string): boolean | undefined => globPattern(glob)?.test(file);
  assert.equal(hit("src/**/*.test.ts", "src/a.test.ts"), true);
  assert.equal(hit("src/**/*.test.ts", "src/x/y/a.test.ts"), true);
  assert.equal(hit("src/**/*.test.ts", "bench/a.test.ts"), false);
  assert.equal(hit("test/*.{js,mjs}", "test/a.mjs"), true);
  assert.equal(hit("test/*.{js,mjs}", "test/x/a.mjs"), false);
  assert.equal(hit("test/[ab]?.js", "test/a1.js"), true);
  assert.equal(hit("test/[!ab]?.js", "test/a1.js"), false);
  assert.equal(globPattern("test/@(a|b).js"), null);
  assert.equal(globPattern("test/{a.js"), null);
});

test("the chat shows that only the failed test runs again, while it does", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kstack-rerun-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sent: SessionUpdate[] = [];
  const follower = new RunFollower({ repoDir: dir, runId: RUN_ID, stage: STAGE.build, send: async (u) => { sent.push(u); return true; } });
  await follower.start();
  await new FileEventSink(dir, RUN_ID).emit("test_rerun", { phase: 2, step: "failed_only", to_person: "One test failed; running only that one again." });
  await follower.poll();
  assert.ok(sent.some((u) => u.sessionUpdate === "agent_message_chunk" && u.content.type === "text" && u.content.text.trim() === "Phase 2: One test failed; running only that one again."), JSON.stringify(sent));
});
