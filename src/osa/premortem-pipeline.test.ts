// The pre-mortem through the real pipeline (src/premortem, ported from Harness Anything): fake provider turns through the real dispatch and the real
// test-suite gate, a fake test command, and a fake pre-mortem agent. Covers: on by default and off at the light level, a fix phase that closes a finding,
// a failed fix phase that stops the build, errors of the pre-mortem that only warn, the gate deciding whether a finding closes, a timed-out call not being
// repeated, a secret withheld whole, and a stopped build carried on (it keeps its findings and does not check a finished phase again).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ExitCode, InternalError, TurnTimeoutError } from "../domain/errors.ts";
import type { BabyPrd, ProcessAssessment } from "../domain/intake.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import type { RunConfig } from "../domain/run.ts";
import type { TextCall, TextRequest } from "../ports/text-provider.ts";
import type { Sandbox } from "../agents/application.ts";
import { eventsPath } from "./events.ts";
import { FAKE_LIGHT_SPEC_REPLY, FAKE_SPEC_REPLY, fakeModel, samplePrd } from "./fixtures.test.ts";
import { FakeWorld, gate, opts, removeContextMapping } from "./legacy-world.test.ts";
import type { OsaRunReport } from "./pipeline.ts";
import { tempGitRepo } from "./fixtures.test.ts";
import { runOsaCommand } from "./pipeline.ts";
import type { OsaDeps } from "./pipeline.ts";

const RUN_ID = "5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a";
const E2E_TEST_MS = 360_000;
const SECRET = `ghp_${"Q".repeat(36)}`;
const WITHHELD = "[withheld: looks like a secret]";
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } }).trim();

const EMPTY = JSON.stringify({ hypotheses: [], rechecks: [] });
const finding = (claim: string, evidence = { command: "node repro.mjs", output: "TypeError: x is undefined" }): string =>
  JSON.stringify({ hypotheses: [{ claim, severity: "high", status: "confirmed", location: "src/a.ts:1", evidence, regression_test: null }], rechecks: [] });
const fixed = (id: string, command = "node repro.mjs"): string => JSON.stringify({ hypotheses: [], rechecks: [{ id, status: "fixed", evidence: { command, output: "ok", exit_code: 0 } }] });

/** A test command that fails while `bad.flag` exists in the project, and passes otherwise. */
async function flagSuite(): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "osa-premortem-suite-"));
  const script = join(dir, "suite.cjs");
  await writeFile(script, 'const fs = require("node:fs");\nconst path = require("node:path");\nconst bad = fs.existsSync(path.join(process.cwd(), "bad.flag"));\nconsole.log(bad ? "# fail 1" : "# pass 1");\nprocess.exitCode = bad ? 1 : 0;\n', "utf8");
  return [process.execPath, script];
}

function configFor(suite: readonly string[], premortem: Record<string, unknown> = {}): OsaConfig {
  return OsaConfig.parse({
    providers: { pair: ["codex-cli", "claude-code"] },
    agents: { application: false },
    memory: { global: { capture: false, reuse: { enabled: false } } },
    tests: { command: [...suite] },
    premortem,
  });
}

interface PremortemCall {
  readonly n: number;
  readonly provider: string;
  readonly req: TextRequest;
}

/** The model for everything but the pre-mortem, and a scripted pre-mortem agent: `script(n)` is the n-th reply (from 1), or an error. */
function agent(script: (n: number) => string | Error, model: { spec: string; prd?: BabyPrd }) {
  const calls: PremortemCall[] = [];
  const base = fakeModel(model);
  const textCall: TextCall = (provider, req, purpose) => {
    if (purpose !== "premortem") return base.call(provider, req, purpose);
    calls.push({ n: calls.length + 1, provider, req });
    const reply = script(calls.length);
    return Promise.resolve(typeof reply === "string" ? { provider, outcome: { ok: true, text: reply, failure: null }, durationMs: 1 } : { provider, outcome: { ok: false, text: null, failure: reply as never }, durationMs: 1 });
  };
  return { textCall, calls };
}

const sandboxFactory = (): ((repoDir: string) => Promise<Sandbox>) => async () => ({ dir: await mkdtemp(join(tmpdir(), "premortem-sandbox-")), cleanup: () => Promise.resolve() });

type Dispatch = NonNullable<OsaDeps["drive"]>["runDispatchFn"];
/** The real dispatch, with the run configs it was given recorded, and optional work before or after a phase. */
function drive(world: FakeWorld, seen: number[], hooks: { before?: (rc: RunConfig) => Promise<void> | void; after?: (rc: RunConfig) => Promise<void> | void; refuse?: (rc: RunConfig) => boolean } = {}): NonNullable<OsaDeps["drive"]> {
  const dispatch: Dispatch = (async (rc: RunConfig, d?: unknown) => {
    seen.push(rc.phase);
    if (hooks.refuse?.(rc) === true) return { ok: false, exitCode: ExitCode.RUN_HALTED, turns: [], halt: null, problems: ["the phase was stopped on purpose"], warnings: [] };
    await hooks.before?.(rc);
    const result = await world.dispatchFn(rc, d as never);
    await hooks.after?.(rc);
    return result;
  }) as never;
  return { runDispatchFn: dispatch, runProcessFn: world.runProcessFn };
}


/**
 * Spec first, then the build from the saved spec, the way the legacy-run tests do it: the fake reviewer's next-phase spec has no acceptance-criteria
 * mapping, so the run starts without the mapping check (its context has none).
 */
async function specThenBuild(world: FakeWorld, repo: string, config: OsaConfig, spec: string, extra: Partial<OsaDeps>, optsExtra: Partial<Parameters<typeof opts>[1]> = {}): Promise<OsaRunReport> {
  const first = await runOsaCommand(opts(repo, { stopAfterSpec: true }), world.deps(config, spec, { textCall: extra.textCall as TextCall }));
  assert.equal(first.ok, true, first.problems.join("; "));
  await removeContextMapping(repo, RUN_ID);
  return runOsaCommand(opts(repo, { fromDraft: true, fromSpec: true, ...optsExtra }), world.deps(config, spec, { gateIo: gate(), ...extra }));
}

const eventsOf = async (repo: string, name: string): Promise<Record<string, unknown>[]> =>
  (await readFile(eventsPath(repo, RUN_ID), "utf8"))
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as { event: string; data: Record<string, unknown> })
    .filter((e) => e.event === name)
    .map((e) => e.data);

const LIGHT: ProcessAssessment = { level: "light", smallSize: true, easyToReverse: true, riskyAreas: [], declaredPaths: ["**/*.txt"], reason: "small text change" };

test("on by default: every finished phase gets one pre-mortem call, run with a shell by the second seat, and its report is committed", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld(repo, RUN_ID);
  const { textCall, calls } = agent(() => EMPTY, { spec: FAKE_SPEC_REPLY });
  const seen: number[] = [];
  const config = OsaConfig.parse({ providers: { pair: ["codex-cli", "claude-code"] }, agents: { application: false }, memory: { global: { capture: false, reuse: { enabled: false } } }, tests: { command: await flagSuite() } });
  assert.equal(config.premortem.mode, "on", "nothing about the pre-mortem is set");
  const report = await specThenBuild(world, repo, config, FAKE_SPEC_REPLY, { textCall, sandboxFactory: sandboxFactory(), drive: drive(world, seen) });
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.deepEqual(seen, [1, 2]);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.provider === "claude-code" && c.req.execute === true && c.req.webSearch === false), "seat 1 first, with a shell");
  for (const phase of [1, 2]) assert.equal(git(repo, "ls-files", `runs/${RUN_ID}/premortem/phase-${String(phase)}.json`), `runs/${RUN_ID}/premortem/phase-${String(phase)}.json`);
  assert.deepEqual((await eventsOf(repo, "premortem_check")).map((e) => e["phase"]), [1, 2]);
});

test("off at the light level: a light run makes no pre-mortem call, and says nothing about it", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld(repo, RUN_ID);
  const prd = { ...samplePrd({ risky: false }), assumptions: [], processAssessment: LIGHT } as unknown as BabyPrd;
  const { textCall, calls } = agent(() => finding("would be found"), { spec: FAKE_LIGHT_SPEC_REPLY, prd });
  const seen: number[] = [];
  const report = await specThenBuild(world, repo, configFor(await flagSuite(), { mode: "on" }), FAKE_LIGHT_SPEC_REPLY, { textCall, sandboxFactory: sandboxFactory(), gateIo: gate(), drive: drive(world, seen) });
  assert.ok(seen.length >= 1, "the build ran");
  assert.equal(calls.length, 0, `no pre-mortem call (${report.problems.join("; ")})`);
  assert.equal((await eventsOf(repo, "premortem_check")).length, 0);
  assert.ok(!report.warnings.some((w) => /pre-mortem/i.test(w)), report.warnings.join("; "));
});

test("mode off: no pre-mortem call", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld(repo, RUN_ID);
  const { textCall, calls } = agent(() => finding("never asked"), { spec: FAKE_SPEC_REPLY });
  const report = await specThenBuild(world, repo, configFor(await flagSuite(), { mode: "off" }), FAKE_SPEC_REPLY, { textCall, sandboxFactory: sandboxFactory(), drive: drive(world, []) });
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.equal(calls.length, 0);
});

test("a finding on the last phase adds a fix phase; its tests pass at the suite gate and the repro passes, so the next pre-mortem closes it and the build finishes", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld(repo, RUN_ID);
  const { textCall, calls } = agent((n) => (n === 1 ? EMPTY : n === 2 ? finding("the counter crashes on an empty file") : fixed("PM2-1")), { spec: FAKE_SPEC_REPLY });
  const seen: number[] = [];
  const report = await specThenBuild(world, repo, configFor(await flagSuite()), FAKE_SPEC_REPLY, { textCall, sandboxFactory: sandboxFactory(), drive: drive(world, seen) });
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.deepEqual(seen, [1, 2, 3], "the fix phase is the third phase");
  assert.equal(calls.length, 3);
  assert.match(calls[2]?.req.prompt ?? "", /id PM2-1: the counter crashes on an empty file[\s\S]*repro command: node repro\.mjs/, "the third call is told to check the earlier finding again");
  assert.match(await readFile(join(repo, "runs", RUN_ID, "spec", "PHASE_3_SPEC.md"), "utf8"), /pre-mortem fix phase/);
  const checks = await eventsOf(repo, "premortem_check");
  assert.deepEqual(checks.map((c) => [c["phase"], c["confirmed"], c["closed"], c["open"], c["suite"]]), [[1, 0, 0, 0, null], [2, 1, 0, 1, null], [3, 0, 1, 0, "passed"]]);
  assert.ok(!report.warnings.some((w) => /still open/.test(w)), report.warnings.join("; "));
  assert.equal(git(repo, "ls-files", "*BUILD_COMPLETE.md"), `runs/${RUN_ID}/BUILD_COMPLETE.md`);
});

test("a failed fix phase stops the build: the pre-mortem is not run after it, and no further fix phase is added", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld(repo, RUN_ID);
  const { textCall, calls } = agent((n) => (n === 1 ? EMPTY : finding("the counter crashes on an empty file")), { spec: FAKE_SPEC_REPLY });
  const seen: number[] = [];
  // The fix phase starts with a project that fails its tests, so its suite gate cannot pass.
  const hooks = {
    before: async (rc: RunConfig) => {
      if (rc.phase !== 3) return;
      await writeFile(join(repo, "bad.flag"), "x\n", "utf8");
      git(repo, "add", "--", "bad.flag");
      git(repo, "commit", "-q", "-m", "break the tests");
    },
  };
  const report = await specThenBuild(world, repo, configFor(await flagSuite()), FAKE_SPEC_REPLY, { textCall, sandboxFactory: sandboxFactory(), drive: drive(world, seen, hooks) });
  assert.equal(report.ok, false);
  assert.equal(report.build?.ok, false);
  assert.notEqual(report.build?.exit_code, ExitCode.OK);
  assert.match(report.problems.join("; "), /Phase 3/, "the stop names the fix phase");
  assert.ok((await eventsOf(repo, "test_suite_run")).some((e) => e["phase"] === 3 && e["result"] !== "passed"), "its tests did not pass at the gate");
  assert.deepEqual(seen, [1, 2, 3], "no fourth phase");
  assert.equal(calls.length, 2, "no pre-mortem after the failed fix phase");
  assert.equal((await eventsOf(repo, "premortem_fix_phase")).length, 1, "one fix phase was added, and no second one");
});

test("a fix phase that the token cap refuses stops the build; the pre-mortem's own tokens count toward that cap", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld(repo, RUN_ID);
  // The second pre-mortem reply is long (prose before its JSON), so its tokens alone take the run past the cap.
  const padding = `${"The build was read closely. ".repeat(12_000)}\n`;
  const { textCall, calls } = agent((n) => (n === 1 ? EMPTY : padding + finding("the counter crashes on an empty file")), { spec: FAKE_SPEC_REPLY });
  const seen: number[] = [];
  const config = OsaConfig.parse({
    providers: { pair: ["codex-cli", "claude-code"], maxRunTokens: 50_000 },
    agents: { application: false },
    memory: { global: { capture: false, reuse: { enabled: false } } },
    tests: { command: await flagSuite() },
  });
  const report = await specThenBuild(world, repo, config, FAKE_SPEC_REPLY, { textCall, sandboxFactory: sandboxFactory(), drive: drive(world, seen) });
  assert.equal(report.ok, false);
  assert.equal(report.build?.ok, false);
  assert.equal(calls.length, 2, "no pre-mortem after the refused fix phase");
  assert.equal((await eventsOf(repo, "premortem_fix_phase")).length, 1, "the fix phase was added");
  assert.ok(!world.log.some((r) => r.phase === 3), "its first turn never started");
  assert.match(report.problems.join("; "), /token/i);
});

test("a pre-mortem that fails outright only warns: every call errors, the build still finishes", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld(repo, RUN_ID);
  const { textCall, calls } = agent(() => new InternalError("the provider crashed"), { spec: FAKE_SPEC_REPLY });
  const report = await specThenBuild(world, repo, configFor(await flagSuite()), FAKE_SPEC_REPLY, { textCall, sandboxFactory: sandboxFactory(), drive: drive(world, []) });
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.equal(report.build?.phases_run, 2);
  assert.ok(calls.length >= 2);
  assert.equal(report.warnings.filter((w) => /could not be carried out/.test(w)).length, 2, report.warnings.join("; "));
});

test("a pre-mortem call that times out is not repeated", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld(repo, RUN_ID);
  const { textCall, calls } = agent(() => new TurnTimeoutError("the pre-mortem took too long", { failureKind: "timeout" }), { spec: FAKE_SPEC_REPLY });
  const report = await specThenBuild(world, repo, configFor(await flagSuite()), FAKE_SPEC_REPLY, { textCall, sandboxFactory: sandboxFactory(), drive: drive(world, []) });
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.equal(calls.length, 2, "one call per phase, none repeated");
});

test("the suite gate decides: a repro that passes does not close a finding when the project's tests fail at that commit", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld(repo, RUN_ID);
  const { textCall } = agent((n) => (n === 1 ? EMPTY : n === 2 ? finding("the counter crashes on an empty file") : fixed("PM2-1")), { spec: FAKE_SPEC_REPLY });
  // The fix phase passes its own gate; the project is broken right after it, so the gate cannot pass again at the commit the pre-mortem looks at.
  const hooks = {
    after: async (rc: RunConfig) => {
      if (rc.phase !== 3) return;
      await writeFile(join(repo, "bad.flag"), "x\n", "utf8");
      git(repo, "add", "--", "bad.flag");
      git(repo, "commit", "-q", "-m", "break the tests after the fix phase");
    },
  };
  const report = await specThenBuild(world, repo, configFor(await flagSuite(), { fixPhases: 1 }), FAKE_SPEC_REPLY, { textCall, sandboxFactory: sandboxFactory(), drive: drive(world, [], hooks) });
  const checks = await eventsOf(repo, "premortem_check");
  const last = checks.at(-1);
  assert.equal(last?.["phase"], 3);
  assert.equal(last?.["suite"], "failed");
  assert.equal(last?.["closed"], 0, "the finding stays open");
  assert.equal(last?.["open"], 1);
  assert.ok(report.warnings.some((w) => /Pre-mortem finding still open: the counter crashes on an empty file/.test(w)), report.warnings.join("; "));
});

test("evidence that looks like a secret is withheld whole: it is in no committed file, no event and no later prompt", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld(repo, RUN_ID);
  const { textCall, calls } = agent((n) => (n === 1 ? finding("the config loader prints the token", { command: "node show.mjs", output: `token=${SECRET}` }) : EMPTY), { spec: FAKE_SPEC_REPLY });
  const report = await specThenBuild(world, repo, configFor(await flagSuite(), { fixPhases: 0 }), FAKE_SPEC_REPLY, { textCall, sandboxFactory: sandboxFactory(), drive: drive(world, []) });
  assert.equal(report.ok, true, report.problems.join("; "));
  const phase1 = JSON.parse(await readFile(join(repo, "runs", RUN_ID, "premortem", "phase-1.json"), "utf8")) as { open: { command: string; output: string }[] };
  assert.deepEqual([phase1.open[0]?.command, phase1.open[0]?.output], [WITHHELD, WITHHELD], "command and output both");
  const tracked = git(repo, "ls-files").split("\n");
  for (const file of tracked) assert.ok(!(await readFile(join(repo, file), "utf8").catch(() => "")).includes(SECRET), `${file} holds no secret`);
  assert.ok(!(await readFile(eventsPath(repo, RUN_ID), "utf8")).includes(SECRET), "no event holds it");
  assert.ok(calls.every((c) => !c.req.prompt.includes(SECRET)), "no later prompt holds it");
  assert.ok(!report.warnings.join("\n").includes(SECRET));
});

test("a stopped build carried on keeps its findings and does not check a finished phase again", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld(repo, RUN_ID);
  const suite = await flagSuite();
  const first = agent((n) => (n === 1 ? finding("the counter crashes on an empty file") : EMPTY), { spec: FAKE_SPEC_REPLY });
  // Phase 2 is stopped before it starts, after phase 1 finished with its pre-mortem finding.
  const stopped = await specThenBuild(world, repo, configFor(suite), FAKE_SPEC_REPLY, { textCall: first.textCall, sandboxFactory: sandboxFactory(), drive: drive(world, [], { refuse: (rc) => rc.phase === 2 }) });
  assert.equal(stopped.ok, false);
  assert.equal(first.calls.length, 1, "phase 1 was checked once");
  assert.match(await readFile(join(repo, "runs", RUN_ID, "step14", "executor-context.md"), "utf8"), /Confirmed pre-mortem findings: fix these first[\s\S]*PM1-1/);

  const second = agent((n) => (n === 1 ? fixed("PM1-1") : EMPTY), { spec: FAKE_SPEC_REPLY });
  const seen: number[] = [];
  const resumed = await runOsaCommand(opts(repo, { fromDraft: true, fromSpec: true, resumeBuild: true, yes: true }), world.deps(configFor(suite), FAKE_SPEC_REPLY, { textCall: second.textCall, sandboxFactory: sandboxFactory(), gateIo: gate(), drive: drive(world, seen) }));
  assert.equal(resumed.ok, true, resumed.problems.join("; "));
  assert.deepEqual(seen, [2], "only the unfinished phase ran");
  assert.equal(second.calls.length, 1, "phase 2 only: phase 1 was not checked a second time");
  assert.match(second.calls[0]?.req.prompt ?? "", /id PM1-1: the counter crashes on an empty file/, "the finding came back with the carried-on build");
  const checks = await eventsOf(repo, "premortem_check");
  assert.deepEqual(checks.map((c) => [c["phase"], c["closed"]]), [[1, 0], [2, 1]]);
});

test("a build that had already finished is carried on with its last findings in the warnings, and no pre-mortem call", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld(repo, RUN_ID);
  const suite = await flagSuite();
  const config = configFor(suite, { fixPhases: 0 });
  const first = agent((n) => (n === 2 ? finding("the counter crashes on an empty file") : EMPTY), { spec: FAKE_SPEC_REPLY });
  const done = await specThenBuild(world, repo, config, FAKE_SPEC_REPLY, { textCall: first.textCall, sandboxFactory: sandboxFactory(), drive: drive(world, []) });
  assert.equal(done.ok, true, done.problems.join("; "));
  assert.ok(done.warnings.some((w) => /Pre-mortem finding still open: the counter crashes/.test(w)));

  const second = agent(() => finding("must not be asked"), { spec: FAKE_SPEC_REPLY });
  const seen: number[] = [];
  const resumed = await runOsaCommand(opts(repo, { fromDraft: true, fromSpec: true, resumeBuild: true, yes: true }), world.deps(config, FAKE_SPEC_REPLY, { textCall: second.textCall, sandboxFactory: sandboxFactory(), gateIo: gate(), drive: drive(world, seen) }));
  assert.equal(resumed.ok, true, resumed.problems.join("; "));
  assert.deepEqual(seen, [], "no phase ran");
  assert.equal(second.calls.length, 0, "the pre-mortem did not run twice");
  assert.ok(resumed.warnings.some((w) => /Pre-mortem finding still open: the counter crashes/.test(w)), resumed.warnings.join("; "));
});
