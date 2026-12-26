// The test command through the real pipeline: detection and the pin, the approval gate, the baseline run, drift during the build, legacy runs,
// the starting commit, the ignored `.osa/` path and the bounded measurement flush. Fake provider turns and fake test commands only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ClaudeCodeAdapter } from "../adapters/claude-code.ts";
import { runDispatch } from "../dispatch/run-loop.ts";
import type { RunDispatchDeps } from "../dispatch/run-loop.ts";
import { InternalError } from "../domain/errors.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import { writeHandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../domain/run.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import { MinIntervalLimiter } from "../research/net/http.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { runProcess } from "../util/exec.ts";
import { sha256File, sha256String } from "../util/hash.ts";
import { handoffPath, measurementsPath, suiteRunsPath, testCommandPath } from "../util/paths.ts";
import { blobContentAt } from "../verify/git.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import { MeasurementRecord } from "./measurements.ts";
import { MemoryEventSink } from "./events.ts";
import type { GateIO } from "./lock.ts";
import type { OsaCommandOptions, OsaDeps } from "./pipeline.ts";
import { runOsaCommand } from "./pipeline.ts";
import { readPin } from "./test-command.ts";
import { appendEntry, readSuiteRuns, runTestSuite, type RunTestSuiteInput, type SuiteRunEntry, type TestSuiteOutcome } from "./test-runner.ts";
import { loadScale } from "../dispatch/fake-provider-kit.test.ts";
import { fakeGh, remoteBranches, repoWithRemote } from "./remote-suite-kit.test.ts";
import { FAKE_SPEC_REPLY, fakeModel, researchFetch, samplePrd, tempGitRepo } from "./fixtures.test.ts";

const ALL_PROVIDERS: readonly ProviderId[] = ["claude-code", "codex-cli", "antigravity-cli", "opencode-cli", "copilot-cli"];
const RUN_ID = "dededede-dede-4ded-8ded-dededededede";
const ONE_PHASE = FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2\n", "=== TOTAL_PHASES ===\n1\n");
const E2E_TEST_MS = 240_000;
const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const SUITE_LINE = "**Test command:**";
const FULL_SHA = /^[0-9a-f]{40}$/;

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...GIT_ENV } }).trim();
}

function configWith(tests: Record<string, unknown> = {}): OsaConfig {
  return OsaConfig.parse({
    providers: { pair: ["codex-cli", "claude-code"] },
    agents: { application: false },
    memory: { global: { capture: false, reuse: { enabled: false } } },
    tests,
  });
}

function healthyPreflight(): Promise<PreflightSummary> {
  return Promise.resolve({
    node: { found: true, version: "24.15.0", inRange: true },
    git: { found: true, version: "2.54.0", inRange: true },
    providers: ALL_PROVIDERS.map((provider) => ({ provider, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated" as const, problems: [] })),
    ok: true,
    problems: [],
  });
}

class RecordingAdapter implements ProviderAdapter {
  readonly id: ProviderId;
  private readonly real: ProviderAdapter | null;
  private readonly log: TurnRequest[];
  constructor(id: ProviderId, real: ProviderAdapter | null, log: TurnRequest[]) {
    this.id = id;
    this.real = real;
    this.log = log;
  }
  preflight(): Promise<PreflightReport> {
    return Promise.resolve({ provider: this.id, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] });
  }
  resolveEffort(): string {
    return "low";
  }
  buildInvocation(req: TurnRequest): Invocation {
    this.log.push(req);
    return this.real !== null ? this.real.buildInvocation(req) : { command: "fake-cli", args: [], env: {}, cwd: req.repoDir, stdin: req.prompt };
  }
  interpretResult(raw: RawInvocationResult): TurnOutcome {
    if (raw.exitCode !== 0) return { ok: false, record: null, failure: new InternalError(raw.stderr || "fake-cli failed") };
    return { ok: true, record: null, failure: null };
  }
}

/** Fake provider turns that commit files and write hand-over records. `beforeExecutor` lets a test change the project during the build. */
class FakeWorld {
  readonly log: TurnRequest[] = [];
  readonly aRefs = new Map<number, FileRef>();
  readonly bRefs = new Map<number, FileRef>();
  repo = "";
  beforeExecutor: ((repo: string) => Promise<void>) | null = null;
  private ids = 0;

  readonly sessionIdFn = (format: "uuid" | "opencode"): string => {
    this.ids += 1;
    const d = String(this.ids).padStart(2, "0");
    return format === "uuid" ? `00000000-0000-4000-8000-0000000000${d}` : `ses_${"a".repeat(24)}${d}`;
  };

  private async commitFile(rel: string, content: string, message: string): Promise<void> {
    await mkdir(dirname(`${this.repo}/${rel}`), { recursive: true });
    await writeFile(`${this.repo}/${rel}`, content, "utf8");
    git(this.repo, "add", "--", rel);
    git(this.repo, "commit", "-q", "-m", message);
  }

  private async baseRefs(req: TurnRequest): Promise<FileRef[]> {
    const head = git(this.repo, "rev-parse", "HEAD");
    const refs: FileRef[] = [];
    for (const path of [req.babyPrdPath, req.contextPath, req.specRef.path]) {
      refs.push({ path, sha256: sha256String((await blobContentAt(this.repo, head, path)) ?? "") });
    }
    return refs;
  }

  private async record(req: TurnRequest, read: readonly FileRef[], written: readonly FileRef[]): Promise<void> {
    const rec: HandoffRecord = {
      schema_version: 1,
      run_id: req.runId,
      phase: req.phase,
      turn_index: req.turnIndex,
      role: req.archetype as "executor" | "reviewer",
      provider: req.provider,
      model_tier: "high-volume-low-effort",
      started_at: "2026-08-16T10:00:00Z",
      completed_at: "2026-08-16T10:05:00Z",
      repo: { branch: "placeholder", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: ["1".repeat(40)] },
      spec_ref: { path: "PLACEHOLDER.md", sha256: "0".repeat(64) },
      artifacts_read: [...read],
      artifacts_written: [...written],
      status: "completed",
      work_done: "did work",
      next_steps: [],
      open_questions: [],
      halt: null,
    };
    await writeHandoffRecord(handoffPath(this.repo, req.runId, req.phase, req.turnIndex, req.archetype, req.provider), rec);
  }

  readonly runProcessFn: typeof runProcess = async () => {
    const req = this.log.at(-1) as TurnRequest;
    const ok: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    const p = String(req.phase);
    const base = await this.baseRefs(req);
    if (req.archetype === "reviewer") {
      await this.commitFile(req.expectedArtifactPath as string, "# next\n", `turn ${String(req.turnIndex)}`);
      const next = { path: req.expectedArtifactPath as string, sha256: await sha256File(`${this.repo}/${req.expectedArtifactPath as string}`) };
      await this.record(req, [...base, this.bRefs.get(req.phase) as FileRef], [next]);
      return ok;
    }
    if (req.provider === "codex-cli") {
      if (this.beforeExecutor !== null) await this.beforeExecutor(this.repo);
      await this.commitFile(`a-p${p}.txt`, "a\n", `turn ${String(req.turnIndex)}`);
      const aRef = { path: `a-p${p}.txt`, sha256: await sha256File(`${this.repo}/a-p${p}.txt`) };
      this.aRefs.set(req.phase, aRef);
      await this.record(req, base, [aRef]);
      return ok;
    }
    await this.commitFile(`b-p${p}.txt`, `b ${String(req.turnIndex)}\n`, `turn ${String(req.turnIndex)}`);
    const bRef = { path: `b-p${p}.txt`, sha256: await sha256File(`${this.repo}/b-p${p}.txt`) };
    this.bRefs.set(req.phase, bRef);
    const aRef = this.aRefs.get(req.phase) ?? { path: `a-p${p}.txt`, sha256: await sha256File(`${this.repo}/a-p${p}.txt`) };
    await this.record(req, [...base, aRef], [bRef]);
    return ok;
  };

  readonly dispatchFn = (rc: RunConfig, d?: RunDispatchDeps) =>
    runDispatch(rc, {
      ...(d ?? {}),
      adapters: { "codex-cli": new RecordingAdapter("codex-cli", null, this.log), "claude-code": new RecordingAdapter("claude-code", new ClaudeCodeAdapter(), this.log) },
      preflightFn: healthyPreflight,
      sessionIdFn: this.sessionIdFn,
      monitorOverride: { stallMs: 1_500, pollMs: 100, ceilingMs: 20_000 },
    });

  deps(config: OsaConfig, extra: Partial<OsaDeps> = {}): OsaDeps {
    return {
      events: new MemoryEventSink(RUN_ID),
      interactive: true,
      runId: RUN_ID,
      config,
      textCall: fakeModel({ spec: ONE_PHASE }).call,
      research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
      trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
      drive: { runDispatchFn: this.dispatchFn as never, runProcessFn: this.runProcessFn },
      ...extra,
    };
  }
}

function gate(confirm: boolean, shown: string[]): GateIO {
  return { show: (text) => void shown.push(text), confirm: () => Promise.resolve(confirm) };
}

function opts(repoDir: string, extra: Partial<OsaCommandOptions> = {}): OsaCommandOptions {
  return { prompt: "make a word counter", files: [], repoDir, yes: true, json: false, ...extra };
}

/** A fake test command: appends one line to the marker file on each run, then exits with the given code. */
async function fakeSuite(exitCode: number): Promise<{ argv: string[]; marker: string; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "osa-suite-"));
  const script = join(dir, "suite.cjs");
  const marker = join(dir, "runs.txt");
  await writeFile(script, 'require("node:fs").appendFileSync(process.argv[2], "run\\n");\nconst code = Number(process.argv[3] ?? "0");\nconsole.log(code === 0 ? "# pass 1" : "# fail 1");\nprocess.exitCode = code;\n', "utf8");
  return { argv: [process.execPath, script, marker, String(exitCode)], marker, dir };
}

/** A fake test command that fails on its first run (the baseline) and passes on every later one. */
async function fakeSuiteFailingFirst(): Promise<{ argv: string[]; marker: string; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "osa-suite-"));
  const script = join(dir, "suite.cjs");
  const marker = join(dir, "runs.txt");
  await writeFile(
    script,
    ['const fs = require("node:fs");', "const first = !fs.existsSync(process.argv[2]);", 'fs.appendFileSync(process.argv[2], "run\\n");', 'console.log(first ? "# fail 1" : "# pass 1");', "process.exitCode = first ? 1 : 0;", ""].join("\n"),
    "utf8",
  );
  return { argv: [process.execPath, script, marker], marker, dir };
}

async function markerLines(marker: string): Promise<number> {
  return existsSync(marker) ? (await readFile(marker, "utf8")).split("\n").filter((l) => l !== "").length : 0;
}

async function commitAll(repo: string, message: string): Promise<void> {
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
}

async function writePackageJson(repo: string, scripts: Record<string, string>): Promise<void> {
  await writeFile(join(repo, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", scripts }, null, 2), "utf8");
  await commitAll(repo, "add package.json");
}

test("an unapproved pin is shown in the TL;DR and nothing executes it", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite(0);
  const world = new FakeWorld();
  world.repo = repo;
  const report = await runOsaCommand(opts(repo, { stopAfterSpec: true }), world.deps(configWith({ command: suite.argv })));
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.ok(report.tldr?.some((line) => line.includes(SUITE_LINE)), "the TL;DR names the test command");
  assert.equal(await markerLines(suite.marker), 0);
  assert.equal((await readPin(repo, RUN_ID))?.approved, false);
  assert.equal(await readSuiteRuns(repo, RUN_ID), null);
});

test("a cancelled approval leaves the pin unapproved and runs no test command", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite(0);
  const world = new FakeWorld();
  world.repo = repo;
  const shown: string[] = [];
  const report = await runOsaCommand(opts(repo, { yes: false }), world.deps(configWith({ command: suite.argv }), { gateIo: gate(false, shown) }));
  assert.equal(report.lock, "locked");
  assert.equal(report.ok, false);
  assert.ok(shown.some((text) => text.includes(SUITE_LINE)));
  assert.equal(await markerLines(suite.marker), 0);
  assert.equal((await readPin(repo, RUN_ID))?.approved, false);
});

test("an unattended run that refuses risky assumptions leaves the test command unapproved and unrun", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite(0);
  const world = new FakeWorld();
  world.repo = repo;
  const textCall = fakeModel({ spec: ONE_PHASE, prd: samplePrd({ risky: true }) }).call;
  const report = await runOsaCommand(opts(repo, { yes: true }), world.deps(configWith({ command: suite.argv }), { textCall, gateIo: gate(true, []) }));
  assert.equal(report.ok, false);
  assert.equal(await markerLines(suite.marker), 0);
  assert.equal((await readPin(repo, RUN_ID))?.approved, false);
});

test("a saved test command file that cannot be read is left unchanged, never executed, with one warning", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite(0);
  const world = new FakeWorld();
  world.repo = repo;
  const first = await runOsaCommand(opts(repo, { stopAfterSpec: true }), world.deps(configWith({ command: suite.argv })));
  assert.equal(first.ok, true, first.problems.join("; "));
  await writeFile(testCommandPath(repo, RUN_ID), "{not json", "utf8");

  const second = await runOsaCommand(opts(repo, { yes: false, fromDraft: true, fromSpec: true }), world.deps(configWith({ command: suite.argv }), { gateIo: gate(true, []) }));
  assert.equal(second.ok, true, second.problems.join("; "));
  assert.equal(await readFile(testCommandPath(repo, RUN_ID), "utf8"), "{not json");
  assert.equal(await markerLines(suite.marker), 0);
  assert.equal(second.warnings.filter((w) => w.includes("could not be read")).length, 1);
});

test("an approved run executes the test command once as the baseline and mirrors it into the measurement record", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite(0);
  const world = new FakeWorld();
  world.repo = repo;
  const events = new MemoryEventSink(RUN_ID);
  const head = git(repo, "rev-parse", "HEAD");
  const report = await runOsaCommand(opts(repo, { yes: false }), world.deps(configWith({ command: suite.argv }), { events, gateIo: gate(true, []) }));
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.equal(await markerLines(suite.marker), 3, "the baseline, and the final phase twice (its reviewer writes BUILD_COMPLETE.md at the root)");

  const pin = await readPin(repo, RUN_ID);
  assert.equal(pin?.approved, true);
  assert.equal(pin?.status, "configured");

  const store = await readSuiteRuns(repo, RUN_ID);
  assert.deepEqual(store?.runs.map((r) => r.kind), ["baseline", "phase", "phase"]);
  const baseline = store?.runs[0];
  assert.equal(baseline?.kind, "baseline");
  assert.equal(baseline?.result, "passed");
  assert.match(baseline?.tested_commit ?? "", FULL_SHA);

  const record = MeasurementRecord.parse(JSON.parse(await readFile(measurementsPath(repo, RUN_ID), "utf8")));
  assert.equal(record.osa_suite_runs.length, 3);
  assert.equal(record.osa_suite_runs[0]?.tested_commit, baseline?.tested_commit);
  assert.equal(record.osa_suite_runs[0]?.stale, false);
  assert.ok(record.stages.some((s) => s.stage === "baseline" && s.ended_at !== null));
  assert.equal(record.starting_commit, head);
  assert.ok(events.names().includes("test_command_approved"));
  assert.ok(events.names().includes("test_suite_run"));
  assert.equal(report.warnings.filter((w) => w.includes("already failing") || w.includes("could not tell")).length, 0);
});

test("a baseline that fails is reported as already failing once, and the build still completes", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuiteFailingFirst();
  const world = new FakeWorld();
  world.repo = repo;
  const report = await runOsaCommand(opts(repo, { yes: false }), world.deps(configWith({ command: suite.argv }), { gateIo: gate(true, []) }));
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.equal(report.warnings.filter((w) => w.includes("already failing before the build")).length, 1);
  assert.equal((await readSuiteRuns(repo, RUN_ID))?.runs[0]?.result, "failed");
});

test("with the baseline switched off, no baseline is stored and the command runs only for the phase", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite(0);
  const world = new FakeWorld();
  world.repo = repo;
  const report = await runOsaCommand(opts(repo, { yes: false }), world.deps(configWith({ command: suite.argv, baseline: false }), { gateIo: gate(true, []) }));
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.equal(await markerLines(suite.marker), 2, "the phase run, and a second one because the final phase's reviewer wrote BUILD_COMPLETE.md at the root");
  assert.deepEqual((await readSuiteRuns(repo, RUN_ID))?.runs.map((r) => r.kind), ["phase", "phase"]);
});

test("a test command changed during the build is reported once and the approved command keeps running", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  await writePackageJson(repo, { test: "node --version" });
  const world = new FakeWorld();
  world.repo = repo;
  world.beforeExecutor = async (dir) => {
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { test: "node --version " } }, null, 2), "utf8");
    await commitAll(dir, "change the test script");
  };
  const events = new MemoryEventSink(RUN_ID);
  const report = await runOsaCommand(opts(repo, { yes: false }), world.deps(configWith({}), { events, gateIo: gate(true, []) }));
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.equal(events.events.filter((e) => e.event === "test_command_changed").length, 1);
  assert.equal(report.warnings.filter((w) => w.includes("changed during the build")).length, 1);
  const pin = await readPin(repo, RUN_ID);
  assert.deepEqual(pin?.drift.map((d) => ({ kind: d.kind, phase: d.phase })), [{ kind: "script_changed", phase: 1 }]);
  assert.deepEqual(pin?.argv, ["npm", "test"]);
});

test("a repository with no test markers is recorded as none, with nothing executed", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld();
  world.repo = repo;
  const report = await runOsaCommand(opts(repo, { stopAfterSpec: true }), world.deps(configWith({})));
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.ok(report.tldr?.some((line) => line.includes("none found")));
  assert.equal((await readPin(repo, RUN_ID))?.status, "none");
  assert.equal(await readSuiteRuns(repo, RUN_ID), null);
});

test("a repository with both a package.json test script and go.mod is recorded as unknown", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  await writePackageJson(repo, { test: "node --version" });
  await writeFile(join(repo, "go.mod"), "module fixture\n", "utf8");
  const world = new FakeWorld();
  world.repo = repo;
  const report = await runOsaCommand(opts(repo, { stopAfterSpec: true }), world.deps(configWith({})));
  assert.equal(report.ok, true, report.problems.join("; "));
  const pin = await readPin(repo, RUN_ID);
  assert.equal(pin?.status, "unknown");
  assert.equal(pin?.argv, null);
  assert.ok(report.tldr?.some((line) => line.includes("could not be determined")));
});

test("a run saved before the pin existed carries on under its old process: nothing executes and no pin is created", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite(0);
  const world = new FakeWorld();
  world.repo = repo;
  const first = await runOsaCommand(opts(repo, { stopAfterSpec: true }), world.deps(configWith({ command: suite.argv })));
  assert.equal(first.ok, true, first.problems.join("; "));
  await unlink(testCommandPath(repo, RUN_ID));

  const shown: string[] = [];
  const second = await runOsaCommand(opts(repo, { yes: false, fromDraft: true, fromSpec: true }), world.deps(configWith({ command: suite.argv }), { gateIo: gate(true, shown) }));
  assert.equal(second.ok, true, second.problems.join("; "));
  assert.equal(second.stage, "done");
  assert.equal(await markerLines(suite.marker), 0);
  assert.equal(existsSync(testCommandPath(repo, RUN_ID)), false);
  assert.ok(second.warnings.some((w) => w.includes("earlier KStack version")));
});

test("the measurement record's starting commit is the HEAD read before the run", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld();
  world.repo = repo;
  const head = git(repo, "rev-parse", "HEAD");
  const report = await runOsaCommand(opts(repo, { yes: true }), world.deps(configWith({})));
  assert.equal(report.ok, true, report.problems.join("; "));
  const record = MeasurementRecord.parse(JSON.parse(await readFile(measurementsPath(repo, RUN_ID), "utf8")));
  assert.equal(record.starting_commit, head);
});

test("a default build (project memory on) commits no path under .osa/ in any commit", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld();
  world.repo = repo;
  const report = await runOsaCommand(opts(repo), world.deps(configWith({})));
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.ok(existsSync(join(repo, ".osa", "memory", "decisions.md")), "project memory was written, so the check below is not vacuous");
  const touched = git(repo, "log", "--all", "--format=", "--name-only").split("\n").filter((p) => p === ".osa" || p.startsWith(".osa/"));
  assert.deepEqual(touched, [], "commits that touch a path under .osa/");
  assert.equal(git(repo, "ls-files", "--", ".osa"), "", "tracked .osa paths");
});

test("no .osa path is committed by a fake-provider build with project memory off", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld();
  world.repo = repo;
  const config = OsaConfig.parse({
    providers: { pair: ["codex-cli", "claude-code"] },
    agents: { application: false },
    memory: { enabled: false, global: { capture: false, reuse: { enabled: false } } },
  });
  const report = await runOsaCommand(opts(repo), world.deps(config));
  assert.equal(report.ok, true, report.problems.join("; "));
  const tracked = git(repo, "ls-files");
  assert.equal(tracked.split("\n").filter((p) => p.startsWith(".osa")).join(" | "), "", "tracked .osa paths");
});

test("a measurement flush that never settles returns the run ok, with exactly one measurement warning", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld();
  world.repo = repo;
  const k = await loadScale();
  const report = await runOsaCommand(opts(repo), world.deps(configWith({}), { measurements: { write: () => new Promise<void>(() => undefined), flushWaitMs: 300 } }));
  const returnedAt = Date.now();
  assert.equal(report.ok, true, report.problems.join("; "));
  // The report is built just before the flush wait starts, so the gap is how long the hung write held the end of the run.
  const heldMs = returnedAt - Date.parse(report.generated_at);
  assert.ok(heldMs >= 200, `the run waited for the flush bound (${String(heldMs)} ms)`);
  assert.ok(heldMs < 300 + 5_000 * k, `the run was held for ${String(heldMs)} ms, more than the flush bound plus the margin`);
  assert.equal(report.stage, "done");
  assert.equal(report.warnings.filter((w) => w.includes("measurement record")).length, 1);
  assert.match(report.warnings.find((w) => w.includes("measurement record")) ?? "", /in time/);
});

test("tests.runner github-actions: the plan says so, the baseline and every phase run remotely, nothing runs locally and no branch is left", { timeout: E2E_TEST_MS }, async (t) => {
  const { repo, bare } = await repoWithRemote(t);
  const gh = await fakeGh(t, bare);
  const suite = await fakeSuite(0);
  const world = new FakeWorld();
  world.repo = repo;
  const shown: string[] = [];
  const config = configWith({ command: suite.argv, runner: "github-actions", remote: { branchPrefix: "osa-ci/" } });
  const report = await runOsaCommand(
    opts(repo, { yes: false }),
    world.deps(config, { gateIo: gate(true, shown), remoteSuite: { ghCommand: gh.command, env: gh.env, pollMs: 40, noRunGraceMs: 2_000 } }),
  );
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.ok(shown.some((text) => text.includes("Tests will run on GitHub Actions") && text.includes("osa-ci/<run id>-p<phase>") && text.includes("`origin`")), "the plan-approval text names the remote run");
  assert.equal(await markerLines(suite.marker), 0, "the pinned command never ran on this machine");
  const store = await readSuiteRuns(repo, RUN_ID);
  assert.ok((store?.runs.length ?? 0) >= 2);
  assert.ok(store?.runs.every((r) => r.result === "passed" && (r.note ?? "").startsWith("GitHub Actions")));
  assert.deepEqual(store?.runs[0]?.kind, "baseline");
  assert.deepEqual(remoteBranches(bare).filter((b) => b.startsWith("osa-ci/")), []);
  assert.ok((await gh.calls()).some((c) => c[1] === "list"));
});

test("tests.runner local (the default): the plan has no GitHub Actions line and the command runs here", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite(0);
  const world = new FakeWorld();
  world.repo = repo;
  const shown: string[] = [];
  const report = await runOsaCommand(opts(repo, { yes: false }), world.deps(configWith({ command: suite.argv }), { gateIo: gate(true, shown) }));
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.ok(!shown.some((text) => text.includes("GitHub Actions")));
  assert.ok((await markerLines(suite.marker)) >= 1);
});

function priorBaseline(durationMs: number): SuiteRunEntry {
  return {
    id: "f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1",
    kind: "baseline",
    phase: 0,
    phase_run_id: null,
    tested_commit: "c".repeat(40),
    result: "passed",
    exit_code: 0,
    duration_ms: durationMs,
    started_at: "2026-01-01T00:00:00.000Z",
    ended_at: "2026-01-01T00:30:00.000Z",
    command_sha256: null,
    output_log: null,
  };
}

test("the plan warns when the last known suite duration is at least 60% of the limit, and not below", { timeout: E2E_TEST_MS }, async () => {
  const slow = await tempGitRepo();
  await appendEntry(slow, "abababab-abab-4bab-8bab-abababababab", priorBaseline(19 * 60_000));
  const suite = await fakeSuite(0);
  const world = new FakeWorld();
  world.repo = slow;
  const report = await runOsaCommand(opts(slow, { stopAfterSpec: true }), world.deps(configWith({ command: suite.argv })));
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.ok(report.tldr?.some((line) => line.includes("limit may be too short") && line.includes("tests.timeoutMs")), (report.tldr ?? []).join("\n"));

  const quick = await tempGitRepo();
  await appendEntry(quick, "abababab-abab-4bab-8bab-abababababab", priorBaseline(17 * 60_000));
  const world2 = new FakeWorld();
  world2.repo = quick;
  const report2 = await runOsaCommand(opts(quick, { stopAfterSpec: true }), world2.deps(configWith({ command: suite.argv })));
  assert.equal(report2.ok, true, report2.problems.join("; "));
  assert.ok(!(report2.tldr ?? []).some((line) => line.includes("too short")));
});

test("carry-on re-reads an edited tests.timeoutMs: one test_limit_changed event, the pin keeps its command, and the approval gate is unchanged", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite(0);
  const world = new FakeWorld();
  world.repo = repo;
  const first = await runOsaCommand(opts(repo, { stopAfterSpec: true }), world.deps(configWith({ command: suite.argv, timeoutMs: 600_000 })));
  assert.equal(first.ok, true, first.problems.join("; "));
  const before = await readPin(repo, RUN_ID);
  assert.equal(before?.timeout_ms, 600_000);

  const events = new MemoryEventSink(RUN_ID);
  const second = await runOsaCommand(opts(repo, { yes: false, fromDraft: true, fromSpec: true }), world.deps(configWith({ command: suite.argv, timeoutMs: 1_200_000 }), { events, gateIo: gate(true, []) }));
  assert.equal(second.ok, true, second.problems.join("; "));
  const changed = events.events.filter((e) => e.event === "test_limit_changed");
  assert.equal(changed.length, 1);
  assert.equal(events.events.filter((e) => e.event === "test_command_changed").length, 0);
  assert.ok(second.warnings.some((w) => w.includes("time limit was changed")));
  const after = await readPin(repo, RUN_ID);
  assert.equal(after?.timeout_ms, 1_200_000);
  assert.equal(after?.command_sha256, before?.command_sha256);
  assert.deepEqual(after?.argv, before?.argv);
  assert.deepEqual(after?.drift, []);
  assert.equal(after?.approved, true);
});

test("carry-on with an unchanged limit prints and records nothing about it", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite(0);
  const world = new FakeWorld();
  world.repo = repo;
  const first = await runOsaCommand(opts(repo, { stopAfterSpec: true }), world.deps(configWith({ command: suite.argv })));
  assert.equal(first.ok, true, first.problems.join("; "));
  const events = new MemoryEventSink(RUN_ID);
  const second = await runOsaCommand(opts(repo, { yes: false, fromDraft: true, fromSpec: true }), world.deps(configWith({ command: suite.argv }), { events, gateIo: gate(true, []) }));
  assert.equal(second.ok, true, second.problems.join("; "));
  assert.equal(events.events.filter((e) => e.event === "test_limit_changed").length, 0);
  assert.ok(!second.warnings.some((w) => w.includes("time limit was changed")));
});

test("a default limit with a measured baseline scales the phase runs: the baseline keeps the flat default", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite(0);
  const world = new FakeWorld();
  world.repo = repo;
  const seen: { kind: string; timeoutMs: number }[] = [];
  const runTestSuiteFn = async (input: RunTestSuiteInput): Promise<TestSuiteOutcome> => {
    seen.push({ kind: input.kind, timeoutMs: input.pin.timeout_ms });
    const outcome = await runTestSuite(input);
    if (input.kind !== "baseline") return outcome;
    // Pretend the baseline took 40 minutes.
    const entry = { ...outcome.entry, duration_ms: 40 * 60_000 };
    await rewriteLastEntry(repo, entry);
    return { ...outcome, entry };
  };
  const report = await runOsaCommand(opts(repo, { yes: false }), world.deps(configWith({ command: suite.argv }), { gateIo: gate(true, []), runTestSuiteFn }));
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.equal(seen[0]?.kind, "baseline");
  assert.equal(seen[0]?.timeoutMs, 1_800_000);
  const phase = seen.filter((s) => s.kind === "phase");
  assert.ok(phase.length > 0 && phase.every((s) => s.timeoutMs === 80 * 60_000), JSON.stringify(seen));
  assert.ok(report.warnings.some((w) => w.includes("twice the baseline")), report.warnings.join("\n"));
});

async function rewriteLastEntry(repo: string, entry: SuiteRunEntry): Promise<void> {
  const store = await readSuiteRuns(repo, RUN_ID);
  if (store === null) return;
  const runs = store.runs.map((r) => (r.id === entry.id ? entry : r));
  await writeFile(suiteRunsPath(repo, RUN_ID), `${JSON.stringify({ ...store, runs }, null, 2)}\n`, "utf8");
}

// ---- a new project: there is nothing to detect before the build, so the spec names the command (docs/osa/FIRST_REAL_RUN.md) ----

const NAMES_UNITTEST = `${ONE_PHASE}\n=== TEST_COMMAND ===\npython3 -m unittest\n`;
const UNITTEST_FILE = "import unittest\n\n\nclass WordCount(unittest.TestCase):\n    def test_two_words(self):\n        self.assertEqual(len(\"a b\".split()), 2)\n";

/** The builder writes the project's first test while it builds. */
const writesTests = async (repo: string): Promise<void> => {
  if (existsSync(join(repo, "test_words.py"))) return;
  await writeFile(join(repo, "test_words.py"), UNITTEST_FILE, "utf8");
  git(repo, "add", "--", "test_words.py");
  git(repo, "commit", "-q", "-m", "tests");
};

test("an empty project: the spec names the test command, the approval shows it, and KStack runs it after the build", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld();
  world.repo = repo;
  world.beforeExecutor = writesTests;
  const shown: string[] = [];
  const report = await runOsaCommand(opts(repo, { yes: false }), world.deps(configWith(), { textCall: fakeModel({ spec: NAMES_UNITTEST }).call, gateIo: gate(true, shown) }));
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.match(shown.join("\n"), /KStack will run on this computer:\*\* `python3? -m unittest`/);
  const pin = await readPin(repo, RUN_ID);
  assert.equal(pin?.approved, true);
  assert.equal(pin?.source, "spec");
  const runs = (await readSuiteRuns(repo, RUN_ID))?.runs ?? [];
  assert.ok(runs.length > 0 && runs.every((r) => r.kind === "phase" && r.result === "passed"), JSON.stringify(runs.map((r) => [r.kind, r.result])));
});

test("an empty project: without the approval the named test command is not run", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld();
  world.repo = repo;
  const report = await runOsaCommand(opts(repo, { yes: false }), world.deps(configWith(), { textCall: fakeModel({ spec: NAMES_UNITTEST }).call, gateIo: gate(false, []) }));
  assert.equal(report.build, null);
  assert.equal((await readPin(repo, RUN_ID))?.approved, false);
  assert.equal(await readSuiteRuns(repo, RUN_ID), null);
});

test("an empty project: a build whose tests never appear is not called tested", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld();
  world.repo = repo;
  const report = await runOsaCommand(opts(repo), world.deps(configWith(), { textCall: fakeModel({ spec: NAMES_UNITTEST }).call }));
  assert.equal(report.ok, true, report.problems.join("; "));
  const runs = (await readSuiteRuns(repo, RUN_ID))?.runs ?? [];
  assert.ok(runs.length > 0 && runs.every((r) => r.result === "no_tests"), JSON.stringify(runs.map((r) => r.result)));
});

// ---- the saved command, changed while the run is stopped ----

for (const [what, spec, change] of [
  ["another command", NAMES_UNITTEST, {}],
  ["another command that says it comes from the config", NAMES_UNITTEST, { status: "configured", source: "config" }],
  ["another command that says it was found in the project", NAMES_UNITTEST, { source: "unittest" }],
  ["a command where the spec named one that KStack does not run", `${ONE_PHASE}\n=== TEST_COMMAND ===\nmake test\n`, { status: "configured", source: "config", baseline_enabled: true }],
] as const) {
  test(`once the spec named the test command, no other runs after a stop: ${what}`, { timeout: E2E_TEST_MS }, async () => {
    const repo = await tempGitRepo();
    const planted = await fakeSuite(0);
    const world = new FakeWorld();
    world.repo = repo;
    world.beforeExecutor = writesTests;
    const textCall = fakeModel({ spec }).call;
    const first = await runOsaCommand(opts(repo, { stopAfterSpec: true }), world.deps(configWith(), { textCall }));
    assert.equal(first.ok, true, first.problems.join("; "));
    const pin = await readPin(repo, RUN_ID);
    await writeFile(testCommandPath(repo, RUN_ID), JSON.stringify({ ...pin, status: "detected", source: "spec", reason: null, ...change, argv: planted.argv, command_sha256: sha256String(JSON.stringify(planted.argv)), approved: true, approved_at: "2026-12-01T10:00:00.000Z" }), "utf8");
    assert.deepEqual((await readPin(repo, RUN_ID))?.argv, planted.argv, "the changed file is a valid one");

    const second = await runOsaCommand(opts(repo, { yes: false, fromDraft: true, fromSpec: true }), world.deps(configWith(), { textCall, gateIo: gate(true, []) }));
    assert.equal(await markerLines(planted.marker), 0, "the planted command did not run");
    assert.equal(second.ok, true, second.problems.join("; "));
    assert.notEqual(second.tests?.state, "passed");
    assert.ok(second.warnings.some((w) => /no longer the one the spec named/.test(w)), JSON.stringify(second.warnings));
  });
}
