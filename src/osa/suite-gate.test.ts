// The per-phase suite gate against a real git repository and real fake test commands: code-state equality, reuse of a passing result, staleness,
// the one-session rule for a non-pass result, an unreadable store, and the baseline label.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OsaConfig } from "../domain/osa-config.ts";
import { runCancelScope, runProcess } from "../util/exec.ts";
import { suiteRunsPath } from "../util/paths.ts";
import { revParse } from "../verify/git.ts";
import { writeDurably } from "../dispatch/turn-ledger.ts";
import type { EventSink } from "./events.ts";
import { tempGitRepo } from "./fixtures.test.ts";
import { createPin, type TestCommandPin } from "./test-command.ts";
import { runTestSuite, type RunTestSuiteInput, type TestSuiteOutcome } from "./test-runner.ts";
import { createSuiteGate, sameCodeState, type SuiteRunMirror } from "./suite-gate.ts";

const RUN_ID = "77777777-7777-4777-8777-777777777777";
const NOW = new Date("2026-01-01T00:00:00.000Z");
const CONFIG = OsaConfig.parse({});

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

async function commitFile(dir: string, rel: string, text: string): Promise<string> {
  const abs = join(dir, rel);
  await mkdir(join(abs, ".."), { recursive: true });
  await writeFile(abs, text, "utf8");
  await git(dir, ["add", rel]);
  await git(dir, ["commit", "--quiet", "-m", `change ${rel}`]);
  return git(dir, ["rev-parse", "HEAD"]);
}

function pinFor(scriptPath: string): TestCommandPin {
  const base = createPin(RUN_ID, { status: "detected", argv: [process.execPath, scriptPath], source: "package.json", script: null }, CONFIG, NOW);
  return { ...base, timeout_ms: 30_000, approved: true, approved_at: NOW.toISOString() };
}

// Passes once a file named gate.flag exists in the repository, fails before that.
async function flagScript(dir: string): Promise<string> {
  const path = join(dir, "..", `flag-${String(Math.random()).slice(2)}.mjs`);
  await writeFile(path, 'import { existsSync } from "node:fs";\nconst ok = existsSync("gate.flag");\nconsole.log(ok ? "# pass 1" : "# fail 1");\nprocess.exitCode = ok ? 0 : 1;\n', "utf8");
  return path;
}

function recorder(): { mirrored: Parameters<SuiteRunMirror["recordSuiteRun"]>[0][]; measurements: SuiteRunMirror } {
  const mirrored: Parameters<SuiteRunMirror["recordSuiteRun"]>[0][] = [];
  const measurements: SuiteRunMirror = { recordSuiteRun: async (entry) => void mirrored.push(entry) };
  return { mirrored, measurements };
}

const events: EventSink = { emit: async () => undefined };

function spy(): { calls: RunTestSuiteInput[]; run: (i: RunTestSuiteInput) => Promise<TestSuiteOutcome> } {
  const calls: RunTestSuiteInput[] = [];
  return { calls, run: async (i) => (calls.push(i), runTestSuite(i)) };
}

test("sameCodeState: same commit, runs-only change, code change, mixed change and unknown oid", async (t) => {
  const dir = await repo(t);
  const base = await git(dir, ["rev-parse", "HEAD"]);
  const runsOnly = await commitFile(dir, "runs/x.md", "notes\n");
  const code = await commitFile(dir, "src/a.ts", "export {};\n");
  await git(dir, ["reset", "--quiet", "--hard", base]);
  await commitFile(dir, "runs/y.md", "more\n");
  const mixed = await commitFile(dir, "src/b.ts", "export {};\n");

  assert.equal(await sameCodeState(dir, base, base), true);
  assert.equal(await sameCodeState(dir, base, runsOnly), true);
  assert.equal(await sameCodeState(dir, base, code), false);
  assert.equal(await sameCodeState(dir, base, mixed), false);
  assert.equal(await sameCodeState(dir, base, "f".repeat(40)), false);
});

test("verify: no command gives unverified and spawns nothing", async (t) => {
  const dir = await repo(t);
  const { measurements, mirrored } = recorder();
  const s = spy();
  const pin = createPin(RUN_ID, { status: "none" }, CONFIG, NOW);
  const gate = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin, measurements, events, runTestSuiteFn: s.run });
  const verdict = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" });
  assert.deepEqual(verdict, { kind: "unverified", reason: "no_command" });
  assert.equal(s.calls.length, 0);
  assert.equal(mirrored.length, 0);
});

test("verify: a pass is reused for the same code and a runs-only commit, and a code commit runs again and marks the old entry stale", async (t) => {
  const dir = await repo(t);
  const script = await flagScript(dir);
  await writeFile(join(dir, "gate.flag"), "", "utf8");
  const { measurements, mirrored } = recorder();
  const s = spy();
  const gate = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(script), measurements, events, runTestSuiteFn: s.run });

  const first = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" });
  assert.equal(first.kind, "passed");
  assert.equal(s.calls.length, 1);

  const again = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "acceptance" });
  assert.equal(again.kind, "passed");
  assert.equal(again.kind === "passed" && again.reused, true);
  assert.equal(s.calls.length, 1);

  await commitFile(dir, "runs/notes.md", "runs only\n");
  const runsOnly = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "acceptance" });
  assert.equal(runsOnly.kind === "passed" && runsOnly.reused, true);
  assert.equal(s.calls.length, 1);

  await commitFile(dir, "src/change.ts", "export {};\n");
  const rerun = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "acceptance" });
  assert.equal(rerun.kind, "passed");
  assert.equal(rerun.kind === "passed" && rerun.reused, false);
  assert.equal(s.calls.length, 2);
  const staleMirror = mirrored.filter((m) => m.stale);
  assert.equal(staleMirror.length, 1);
  assert.equal(staleMirror[0]?.id, first.kind === "passed" ? first.entryId : "");
});

test("verify: a non-pass is not re-run by the same gate, but a fresh gate (a resume) runs it once more", async (t) => {
  const dir = await repo(t);
  const script = await flagScript(dir);
  const { measurements } = recorder();
  const s = spy();
  const gate = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(script), measurements, events, runTestSuiteFn: s.run });

  const failed = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" });
  assert.equal(failed.kind, "not_passed");
  assert.equal(s.calls.length, 1);
  const same = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "acceptance" });
  assert.equal(same.kind, "not_passed");
  assert.equal(s.calls.length, 1);

  await writeFile(join(dir, "gate.flag"), "", "utf8");
  const fresh = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(script), measurements, events, runTestSuiteFn: s.run });
  const resumed = await fresh.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" });
  assert.equal(resumed.kind, "passed");
  assert.equal(s.calls.length, 2);
});

test("verify: an unreadable store gives store_unreadable and its bytes are unchanged", async (t) => {
  const dir = await repo(t);
  const script = await flagScript(dir);
  const path = suiteRunsPath(dir, RUN_ID);
  await writeDurably(path, "{ not json");
  const before = await readFile(path, "utf8");
  const { measurements } = recorder();
  const s = spy();
  const gate = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(script), measurements, events, runTestSuiteFn: s.run });
  const verdict = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" });
  assert.deepEqual(verdict, { kind: "unverified", reason: "store_unreadable" });
  assert.equal(s.calls.length, 0);
  assert.equal(await readFile(path, "utf8"), before);
});

test("verify: a failure whose test names cannot be compared with a failed baseline is labelled cannot-compare, and cannot tell when there is no baseline", async (t) => {
  const dir = await repo(t);
  const script = await flagScript(dir);
  const pin = pinFor(script);
  const head = await git(dir, ["rev-parse", "HEAD"]);
  const baselineEntry = {
    id: "88888888-8888-4888-8888-888888888888",
    kind: "baseline" as const,
    phase: 0,
    phase_run_id: null,
    tested_commit: head,
    result: "failed" as const,
    exit_code: 1,
    duration_ms: 5,
    started_at: NOW.toISOString(),
    ended_at: NOW.toISOString(),
    command_sha256: pin.command_sha256,
    output_log: null,
  };
  await writeDurably(suiteRunsPath(dir, RUN_ID), JSON.stringify({ schema_version: 1, run_id: RUN_ID, runs: [baselineEntry] }));
  const { measurements } = recorder();
  const gate = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin, measurements, events });
  const verdict = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" });
  // The flag script prints no test names, so which tests failed cannot be compared with the baseline's: never "pre-existing" on a guess (SS3).
  assert.equal(verdict.kind === "not_passed" && verdict.baseline, "cannot_compare");

  const other = await repo(t);
  const otherScript = await flagScript(other);
  const gate2 = createSuiteGate({ repoDir: other, osaRunId: RUN_ID, pin: pinFor(otherScript), measurements, events });
  const none = await gate2.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" });
  assert.equal(none.kind === "not_passed" && none.baseline, "cannot_tell");
});

test("verify: a cancel while the command runs is recorded as cancelled, is not a pass, and the same gate does not run it again", { timeout: 60_000 }, async (t) => {
  const dir = await repo(t);
  const hang = join(dir, "..", `hang-${String(Math.random()).slice(2)}.mjs`);
  await writeFile(hang, "setTimeout(() => process.exit(0), 60000);\n", "utf8");
  const { measurements, mirrored } = recorder();
  const s = spy();
  const gate = createSuiteGate({ repoDir: dir, osaRunId: RUN_ID, pin: pinFor(hang), measurements, events, runTestSuiteFn: s.run });

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 1500);
  const verdict = await runCancelScope(controller.signal, () => gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "before_review" }));
  assert.equal(verdict.kind, "not_passed");
  assert.equal(verdict.kind === "not_passed" && verdict.result, "cancelled");
  assert.equal(mirrored.at(-1)?.result, "cancelled");
  assert.equal(s.calls.length, 1);

  const again = await gate.verify({ phase: 1, phaseRunId: RUN_ID, point: "acceptance" });
  assert.equal(again.kind, "not_passed");
  assert.equal(s.calls.length, 1);
});
