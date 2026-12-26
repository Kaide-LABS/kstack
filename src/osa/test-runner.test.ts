// The test-suite runner with real fake test commands: result mapping, the store, the scrubbed environment, the whole-tree kill on timeout and
// cancel, the output cap and the absence of a stall window. Fake commands are small Node scripts run through the real runProcess.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { OsaConfig } from "../domain/osa-config.ts";
import { runCancelScope, runProcess } from "../util/exec.ts";
import { isPidAlive } from "../util/process-tree.ts";
import { suiteRunsPath } from "../util/paths.ts";
import { revParse } from "../verify/git.ts";
import { tempGitRepo } from "./fixtures.test.ts";
import { createPin, type TestCommandPin } from "./test-command.ts";
import { readSuiteRuns, runTestSuite, SuiteRunStoreError } from "./test-runner.ts";

const RUN_ID = "66666666-6666-4666-8666-666666666666";
const NOW = new Date("2026-01-01T00:00:00.000Z");
const CONFIG = OsaConfig.parse({});

async function scratch(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "osa-runner-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return dir;
}

async function repo(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const dir = await tempGitRepo();
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return dir;
}

function pinFor(argv: string[] | null, timeoutMs = 30_000, approved = true): TestCommandPin {
  const base = createPin(RUN_ID, argv === null ? { status: "none" } : { status: "detected", argv, source: "package.json", script: null }, CONFIG, NOW);
  return { ...base, timeout_ms: timeoutMs, approved: approved && argv !== null, approved_at: approved ? NOW.toISOString() : null };
}

async function writeScript(dir: string, name: string, body: string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, body, "utf8");
  return path;
}

async function waitForFile(path: string, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      await readFile(path, "utf8");
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  throw new Error(`${path} never appeared`);
}

async function waitDead(pid: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (isPidAlive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  return !isPidAlive(pid);
}

// A parent that starts a child process which sleeps for a minute, writes the child's pid and then sleeps too.
function treeScript(pidFile: string): string {
  return [
    'import { spawn } from "node:child_process";',
    'import { writeFileSync } from "node:fs";',
    'const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });',
    `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
    "setTimeout(() => {}, 60000);",
    "",
  ].join("\n");
}

test("AC14 (unit): an unapproved pin and a pin without argv never call the process runner", async (t) => {
  const dir = await scratch(t);
  let calls = 0;
  const spy: typeof runProcess = (o) => {
    calls += 1;
    return runProcess(o);
  };
  const unapproved = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(["node", "x.js"], 30_000, false), kind: "baseline", phase: 0, phaseRunId: null, runProcessFn: spy, now: () => NOW });
  assert.equal(unapproved.entry.result, "could_not_start");
  assert.equal(unapproved.entry.tested_commit, null);

  const none = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(null), kind: "phase", phase: 1, phaseRunId: "77777777-7777-4777-8777-777777777777", runProcessFn: spy, now: () => NOW });
  assert.equal(none.entry.result, "no_command");
  assert.equal(calls, 0);
  assert.equal((await readSuiteRuns(dir, RUN_ID))?.runs.length, 2);
});

test("result mapping: exit 0 passes, exit 3 fails with its code, a missing program could not start; each keeps HEAD and a distinct id", async (t) => {
  const dir = await repo(t);
  const head = await revParse(dir, "HEAD");
  const ok = await writeScript(dir, "ok.mjs", 'console.log("# pass 1");\n');
  const bad = await writeScript(dir, "bad.mjs", "process.exit(3);\n");

  const passed = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor([process.execPath, ok]), kind: "baseline", phase: 0, phaseRunId: null });
  assert.equal(passed.entry.result, "passed");
  assert.equal(passed.entry.tested_commit, head);

  const failed = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor([process.execPath, bad]), kind: "phase", phase: 1, phaseRunId: "77777777-7777-4777-8777-777777777777" });
  assert.equal(failed.entry.result, "failed");
  assert.equal(failed.entry.exit_code, 3);

  const missing = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(["osa-no-such-program-7f3a"]), kind: "phase", phase: 1, phaseRunId: "77777777-7777-4777-8777-777777777777" });
  assert.equal(missing.entry.result, "could_not_start");

  const store = await readSuiteRuns(dir, RUN_ID);
  assert.equal(store?.runs.length, 3);
  assert.equal(new Set(store?.runs.map((r) => r.id)).size, 3);
  assert.equal(JSON.parse(await readFile(suiteRunsPath(dir, RUN_ID), "utf8")).runs.length, 3);
});

test("a corrupt store is never rewritten and the attempt throws", async (t) => {
  const dir = await scratch(t);
  const path = suiteRunsPath(dir, RUN_ID);
  await mkdir(join(dir, ".osa", "runs", RUN_ID), { recursive: true });
  await writeFile(path, "{ corrupt", "utf8");
  await assert.rejects(runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(null), kind: "phase", phase: 1, phaseRunId: null }), SuiteRunStoreError);
  assert.equal(await readFile(path, "utf8"), "{ corrupt");
});

test("AC16: the test process gets no OSA or provider credential, and keeps unrelated project variables", async (t) => {
  const dir = await repo(t);
  const dump = join(dir, "env.json");
  const script = await writeScript(dir, "env.mjs", `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env));\nconsole.log('# pass 1');\n`);
  const marker = "osa-test-marker-7f3a";
  const keys = ["OSA_GITHUB_TOKEN", "GITHUB_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "PROJECT_VAR"];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    process.env.OSA_GITHUB_TOKEN = marker;
    process.env.GITHUB_TOKEN = marker;
    process.env.ANTHROPIC_API_KEY = marker;
    process.env.OPENAI_API_KEY = marker;
    process.env.PROJECT_VAR = "project-ok";
    const outcome = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor([process.execPath, script]), kind: "baseline", phase: 0, phaseRunId: null });
    assert.equal(outcome.entry.result, "passed");
  } finally {
    for (const k of keys) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  }
  const seen = JSON.parse(await readFile(dump, "utf8")) as Record<string, string>;
  for (const k of ["OSA_GITHUB_TOKEN", "GITHUB_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"]) assert.equal(seen[k], undefined, k);
  assert.equal(Object.values(seen).includes(marker), false);
  assert.equal(seen.PROJECT_VAR, "project-ok");
});

test("AC17: a timeout kills the whole process tree, including a child process", { timeout: 30_000 }, async (t) => {
  const dir = await repo(t);
  const pidFile = join(dir, "child.pid");
  const script = await writeScript(dir, "tree.mjs", treeScript(pidFile));
  const outcome = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor([process.execPath, script], 2000), kind: "phase", phase: 1, phaseRunId: null });
  assert.equal(outcome.entry.result, "timed_out");
  await waitForFile(pidFile, 5000);
  const pid = Number(await readFile(pidFile, "utf8"));
  assert.equal(await waitDead(pid, 10_000), true);
});

test("AC17: a cancel kills the whole process tree and the attempt is recorded as cancelled", { timeout: 30_000 }, async (t) => {
  const dir = await repo(t);
  const pidFile = join(dir, "child.pid");
  const script = await writeScript(dir, "tree.mjs", treeScript(pidFile));
  const controller = new AbortController();
  const run = runCancelScope(controller.signal, () =>
    runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor([process.execPath, script], 30_000), kind: "phase", phase: 1, phaseRunId: null }),
  );
  await waitForFile(pidFile, 15_000);
  controller.abort();
  const outcome = await run;
  assert.equal(outcome.entry.result, "cancelled");
  const pid = Number(await readFile(pidFile, "utf8"));
  assert.equal(await waitDead(pid, 10_000), true);
});

test("AC18: a silent test run longer than a stall window but shorter than its timeout is not killed, and no activity option is passed", { timeout: 30_000 }, async (t) => {
  const dir = await repo(t);
  const script = await writeScript(dir, "quiet.mjs", 'setTimeout(() => console.log("# pass 1"), 2000);\n');
  const seen: Parameters<typeof runProcess>[0][] = [];
  const spy: typeof runProcess = (o) => {
    seen.push(o);
    return runProcess(o);
  };
  const outcome = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor([process.execPath, script], 8000), kind: "phase", phase: 1, phaseRunId: null, runProcessFn: spy });
  assert.equal(outcome.entry.result, "passed");
  assert.equal(seen.length, 1);
  assert.equal("activity" in (seen[0] ?? {}), false);
  assert.equal(seen[0]?.killTree, true);
});

test("output: only the last 16 KiB is kept in a local log and no output reaches the store", async (t) => {
  const dir = await repo(t);
  const script = await writeScript(dir, "noisy.mjs", "process.stdout.write('START-MARKER' + 'x'.repeat(102400) + '\\n# pass 1\\n');\n");
  const outcome = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor([process.execPath, script]), kind: "phase", phase: 1, phaseRunId: null });
  assert.equal(outcome.entry.result, "passed");
  assert.ok(outcome.entry.output_log !== null);
  const log = await readFile(join(dir, outcome.entry.output_log ?? ""), "utf8");
  assert.ok(Buffer.byteLength(log, "utf8") <= 16 * 1024);
  assert.equal(log.includes("START-MARKER"), false);
  const store = await readFile(suiteRunsPath(dir, RUN_ID), "utf8");
  assert.equal(store.includes("START-MARKER"), false);
  assert.equal(store.includes("xxxxxxxxxx"), false);
});

test("a passing run that writes files reports how many paths outside .osa/ changed", async (t) => {
  const dir = await repo(t);
  const script = await writeScript(dir, "touch.mjs", "import { writeFileSync } from 'node:fs';\nwriteFileSync('made-by-tests.txt', 'x');\nconsole.log('# pass 1');\n");
  const outcome = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor([process.execPath, script]), kind: "phase", phase: 1, phaseRunId: null });
  assert.equal(outcome.entry.result, "passed");
  assert.equal(outcome.changedPaths, 1);
});

test("runTestSuite writes suite-output/.gitignore before the first log, and git status lists no suite-output path", async (t) => {
  const dir = await repo(t);
  const outside = await scratch(t);
  const script = await writeScript(outside, "pass.mjs", 'console.log("# pass 1");\n');
  await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor([process.execPath, script]), kind: "phase", phase: 1, phaseRunId: null });
  assert.equal(await readFile(join(dir, ".osa", "runs", RUN_ID, "suite-output", ".gitignore"), "utf8"), "*\n");
  const status = await runProcess({ command: "git", args: ["status", "--porcelain"], cwd: dir, timeoutMs: 60_000 });
  assert.equal(status.stdout.includes("suite-output"), false);
});

async function npmProject(dir: string, testScript: string): Promise<void> {
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "fake-project", version: "1.0.0", scripts: { test: testScript, "check:ok": testScript } }), "utf8");
  await writeFile(join(dir, "marker-ok.mjs"), "console.log('OSA-NPM-MARKER-OK\\n# pass 1');\n", "utf8");
  await writeFile(join(dir, "marker-bad.mjs"), "console.log('OSA-NPM-MARKER-BAD');\nprocess.exit(4);\n", "utf8");
}

test("npm test runs a fake project's test script from another working directory: the marker is printed and the exit code is 0", { timeout: 60_000 }, async (t) => {
  const dir = await repo(t);
  await npmProject(dir, "node marker-ok.mjs");
  assert.notEqual(process.cwd(), dir);
  const outcome = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(["npm", "test"], 50_000), kind: "baseline", phase: 0, phaseRunId: null });
  const log = await readFile(join(dir, outcome.entry.output_log ?? "missing.log"), "utf8");
  assert.ok(log.includes("OSA-NPM-MARKER-OK"), log);
  assert.equal(outcome.entry.exit_code, 0, log);
  assert.equal(outcome.entry.result, "passed");
});

test("npm run <script> also runs from the project folder", { timeout: 60_000 }, async (t) => {
  const dir = await repo(t);
  await npmProject(dir, "node marker-ok.mjs");
  const outcome = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(["npm", "run", "check:ok"], 50_000), kind: "baseline", phase: 0, phaseRunId: null });
  const log = await readFile(join(dir, outcome.entry.output_log ?? "missing.log"), "utf8");
  assert.ok(log.includes("OSA-NPM-MARKER-OK"), log);
  assert.equal(outcome.entry.result, "passed");
});

test("npm test with a failing script is a failure with a non-zero exit code, not a pass", { timeout: 60_000 }, async (t) => {
  const dir = await repo(t);
  await npmProject(dir, "node marker-bad.mjs");
  const outcome = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(["npm", "test"], 50_000), kind: "baseline", phase: 0, phaseRunId: null });
  const log = await readFile(join(dir, outcome.entry.output_log ?? "missing.log"), "utf8");
  assert.ok(log.includes("OSA-NPM-MARKER-BAD"), log);
  assert.notEqual(outcome.entry.exit_code, 0);
  assert.equal(outcome.entry.result, "failed");
});

test("a non-npm program keeps its command line unchanged", async (t) => {
  const dir = await repo(t);
  const seen: Parameters<typeof runProcess>[0][] = [];
  const spy: typeof runProcess = (o) => {
    seen.push(o);
    return runProcess({ ...o, command: process.execPath, args: ["-e", "console.log('# pass 1')"] });
  };
  await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor([process.execPath, "x.js", "--flag"]), kind: "baseline", phase: 0, phaseRunId: null, runProcessFn: spy });
  assert.equal(seen[0]?.command, process.execPath);
  assert.deepEqual(seen[0]?.args, ["x.js", "--flag"]);
});

test("npm: Windows runs npm-cli through node with the pinned arguments; elsewhere the command line is unchanged", async (t) => {
  const dir = await repo(t);
  const seen: Parameters<typeof runProcess>[0][] = [];
  const spy: typeof runProcess = (o) => {
    seen.push(o);
    return runProcess({ ...o, command: process.execPath, args: ["-e", "console.log('# pass 1')"] });
  };
  await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(["npm", "run", "check:ok"]), kind: "baseline", phase: 0, phaseRunId: null, runProcessFn: spy });
  const call = seen[0];
  if (process.platform === "win32") {
    assert.match(call?.command ?? "", /node(\.exe)?$/i);
    assert.match(call?.args[0] ?? "", /node_modules[\\/]npm[\\/]bin[\\/]npm-cli\.js$/);
    assert.deepEqual(call?.args.slice(1), ["run", "check:ok"]);
  } else {
    assert.equal(call?.command, "npm");
    assert.deepEqual(call?.args, ["run", "check:ok"]);
  }
});

test("Windows: a real npm test whose script is node --version runs, and is not a pass because it runs no test", { timeout: 90_000, skip: process.platform !== "win32" }, async (t) => {
  const dir = await repo(t);
  await npmProject(dir, "node --version");
  const outcome = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(["npm", "test"], 80_000), kind: "baseline", phase: 0, phaseRunId: null });
  const log = await readFile(join(dir, outcome.entry.output_log ?? "missing.log"), "utf8");
  assert.equal(outcome.entry.exit_code, 0, log);
  assert.equal(outcome.entry.result, "no_tests", log);
});

test("Windows: a bare program name that resolves to a .cmd shim runs the shim, which finds its sibling script through %~dp0", { timeout: 60_000, skip: process.platform !== "win32" }, async (t) => {
  const dir = await repo(t);
  const bin = await scratch(t);
  await writeFile(join(bin, "tool-script.js"), 'console.log("OSA-SHIM-MARKER-OK\\n# pass 1");\n', "utf8");
  await writeFile(join(bin, "tool.cmd"), '@echo off\r\nnode "%~dp0tool-script.js"\r\n', "utf8");
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === "string"));
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  env[pathKey] = `${bin}${delimiter}${env[pathKey] ?? ""}`;
  const outcome = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(["tool"]), kind: "baseline", phase: 0, phaseRunId: null, env });
  const log = await readFile(join(dir, outcome.entry.output_log ?? "missing.log"), "utf8");
  assert.ok(log.includes("OSA-SHIM-MARKER-OK"), log);
  assert.equal(outcome.entry.result, "passed", log);
});

test("output: secrets in the test output are redacted in the local log, and the tail is cut after redaction", async (t) => {
  const dir = await repo(t);
  const key = "-----BEGIN RSA " + "PRIVATE KEY-----\\nMIIEowIBAAKCAQEAfakefakefake\\n-----END RSA " + "PRIVATE KEY-----";
  const script = await writeScript(
    dir,
    "leaky.mjs",
    `console.log("start commit 4b8f0c2d9e7a1b3c5d6e7f8091a2b3c4d5e6f708 in src/a.ts"); console.log("DB_PASSWORD=" + "hunter2hunter2"); console.log("ghp_" + "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"); console.log(${JSON.stringify(key)}.replaceAll("\\\\n", "\\n")); console.error("done");\n`,
  );
  const outcome = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor([process.execPath, script]), kind: "phase", phase: 1, phaseRunId: null });
  assert.ok(outcome.entry.output_log !== null);
  const log = await readFile(join(dir, outcome.entry.output_log ?? ""), "utf8");
  for (const secret of ["hunter2hunter2", "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789", "MIIEowIBAAKCAQEA"]) assert.equal(log.includes(secret), false, secret);
  assert.ok(log.includes("[redacted:"));
  assert.ok(log.includes("commit 4b8f0c2d9e7a1b3c5d6e7f8091a2b3c4d5e6f708 in src/a.ts"), "commit ids and paths are kept");
  assert.ok(log.includes("done"));
});
