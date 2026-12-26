// Windows regression for the safe runner with a project whose pinned test command is `npm test`. `npm` there is a `.cmd` shim, which cannot be
// spawned without a shell, so the runner launches npm-cli through node. These cases run the real runner against a real temporary npm project.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OsaConfig } from "../domain/osa-config.ts";
import { tempGitRepo } from "./fixtures.test.ts";
import { createPin, type TestCommandPin } from "./test-command.ts";
import { runTestSuite } from "./test-runner.ts";

const RUN_ID = "77777777-7777-4777-8777-777777777777";
const NOW = new Date("2026-01-01T00:00:00.000Z");
const SKIP = process.platform === "win32" ? false : "Windows only: the npm .cmd shim launch problem does not exist on this platform";

function npmPin(): TestCommandPin {
  const base = createPin(RUN_ID, { status: "detected", argv: ["npm", "test"], source: "package.json", script: null }, OsaConfig.parse({}), NOW);
  return { ...base, timeout_ms: 80_000, approved: true, approved_at: NOW.toISOString() };
}

async function project(t: { after: (fn: () => Promise<void>) => void }, testFile: string): Promise<string> {
  const dir = await tempGitRepo();
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "fake-project", version: "1.0.0", scripts: { test: "node check.js" } }), "utf8");
  await writeFile(join(dir, "check.js"), testFile, "utf8");
  return dir;
}

test("Windows: the runner passes a project whose pinned command is npm test", { timeout: 90_000, skip: SKIP }, async (t) => {
  const dir = await project(t, 'console.log("OSA-NPM-PASS-MARKER\\n# pass 1");\n');
  const outcome = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: npmPin(), kind: "baseline", phase: 0, phaseRunId: null });
  const log = await readFile(join(dir, outcome.entry.output_log ?? "missing.log"), "utf8");
  assert.equal(outcome.entry.result, "passed", log);
  assert.ok(log.includes("OSA-NPM-PASS-MARKER"), log);
  assert.deepEqual(npmPin().argv, ["npm", "test"]);
});

test("Windows: the runner reports a failing npm test project as failed and captures its output", { timeout: 90_000, skip: SKIP }, async (t) => {
  const dir = await project(t, 'console.log("OSA-NPM-FAIL-MARKER");\nprocess.exit(3);\n');
  const outcome = await runTestSuite({ repoDir: dir, osaRunId: RUN_ID, pin: npmPin(), kind: "baseline", phase: 0, phaseRunId: null, rerunFailed: false });
  const log = await readFile(join(dir, outcome.entry.output_log ?? "missing.log"), "utf8");
  assert.equal(outcome.entry.result, "failed", log);
  assert.ok(log.includes("OSA-NPM-FAIL-MARKER"), log);
});
