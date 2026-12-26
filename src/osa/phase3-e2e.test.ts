// Phase 3 through the real pipeline: one test-suite run per code state before each review, acceptance on the exact commit, the bounded fix turn,
// a stopped run carried on, the baseline label, runs with no command or no saved command, what stays out of the records, and the targeted-testing
// wording. Fake provider turns and fake test commands only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ClaudeCodeAdapter } from "../adapters/claude-code.ts";
import { buildProtocolInstructions } from "../dispatch/prompt.ts";
import { runDispatch } from "../dispatch/run-loop.ts";
import type { RunDispatchDeps } from "../dispatch/run-loop.ts";
import { readTurnLedger } from "../dispatch/turn-ledger.ts";
import { ExitCode, InternalError } from "../domain/errors.ts";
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
import { contextListedIds } from "./criteria-map.ts";
import { MemoryEventSink } from "./events.ts";
import type { GateIO } from "./lock.ts";
import type { OsaCommandOptions, OsaDeps, OsaRunReport } from "./pipeline.ts";
import { renderOsaRunReport, runOsaCommand } from "./pipeline.ts";
import { buildSpecPrompt } from "./spec.ts";
import { initialExecutorContext } from "./step14.ts";
import { readSuiteRuns } from "./test-runner.ts";
import { FAKE_SPEC_REPLY, fakeModel, researchFetch, tempGitRepo } from "./fixtures.test.ts";

const ALL_PROVIDERS: readonly ProviderId[] = ["claude-code", "codex-cli", "antigravity-cli", "opencode-cli", "copilot-cli"];
const RUN_ID = "efefefef-efef-4fef-8fef-efefefefefef";
const ONE_PHASE = FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2\n", "=== TOTAL_PHASES ===\n1\n");
const E2E_TEST_MS = 360_000;
const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const FULL_SHA = /^[0-9a-f]{40}$/;
const STDOUT_MARKER = "SECRET-MARKER-STDOUT-7731";
const STDERR_MARKER = "SECRET-MARKER-STDERR-7731";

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

/**
 * Fake provider turns that commit files and write hand-over records. A fix turn (the prompt carries the FIX NOTICE) commits `fixFile` when one is set and
 * otherwise a file that does not help, so a test can decide whether the fix works. `reviewerHeads` keeps the HEAD each phase's reviewer started from.
 */
class FakeWorld {
  readonly log: TurnRequest[] = [];
  readonly aRefs = new Map<number, FileRef>();
  readonly bRefs = new Map<number, FileRef>();
  /** What the last executor turn of each phase wrote: the reviewer reads it. */
  readonly lastWritten = new Map<number, FileRef>();
  readonly reviewerHeads = new Map<number, string>();
  readonly reviewerPrompts = new Map<number, string>();
  repo = "";
  fixFile: string | null = null;
  /** When set, the fix turn also leaves this file in the working tree, uncommitted. */
  fixLeaves: string | null = null;
  /** When set, a reviewer's first next spec leaves this criterion out of its mapping section (the corrective attempt puts it back). */
  dropCriterion: number | null = null;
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
      this.reviewerHeads.set(req.phase, git(this.repo, "rev-parse", "HEAD"));
      this.reviewerPrompts.set(req.phase, req.prompt);
      const contextText = await readFile(join(this.repo, req.contextPath), "utf8");
      const correcting = req.prompt.includes("SPEC MAPPING NOTICE");
      const priorSpec: FileRef[] = correcting ? [{ path: req.expectedArtifactPath as string, sha256: await sha256File(`${this.repo}/${req.expectedArtifactPath as string}`) }] : [];
      const dropped = correcting ? null : this.dropCriterion;
      const rows = [...contextListedIds(contextText)]
        .filter((n) => n !== dropped)
        .map((n) => `| AC${String(n)} | ${String(req.phase + 1)} |`)
        .join("\n");
      await this.commitFile(req.expectedArtifactPath as string, `# next\n\n## Acceptance-criteria mapping\n\n| Criterion | Phase |\n|---|---|\n${rows}\n`, `turn ${String(req.turnIndex)}`);
      const next = { path: req.expectedArtifactPath as string, sha256: await sha256File(`${this.repo}/${req.expectedArtifactPath as string}`) };
      await this.record(req, [...base, this.lastWritten.get(req.phase) as FileRef, ...priorSpec], [next]);
      return ok;
    }
    if (req.provider === "codex-cli") {
      await this.commitFile(`a-p${p}.txt`, "a\n", `turn ${String(req.turnIndex)}`);
      const aRef = { path: `a-p${p}.txt`, sha256: await sha256File(`${this.repo}/a-p${p}.txt`) };
      this.aRefs.set(req.phase, aRef);
      await this.record(req, base, [aRef]);
      return ok;
    }
    if (req.prompt.includes("FIX NOTICE")) {
      const bRef = this.bRefs.get(req.phase) as FileRef;
      const rel = this.fixFile ?? `not-a-fix-p${p}-t${String(req.turnIndex)}.txt`;
      await this.commitFile(rel, "fix\n", `fix turn ${String(req.turnIndex)}`);
      if (this.fixLeaves !== null) await writeFile(`${this.repo}/${this.fixLeaves}`, "half done\n", "utf8");
      const fixRef = { path: rel, sha256: await sha256File(`${this.repo}/${rel}`) };
      this.lastWritten.set(req.phase, fixRef);
      await this.record(req, [...base, { path: bRef.path, sha256: await sha256File(`${this.repo}/${bRef.path}`) }], [fixRef]);
      return ok;
    }
    await this.commitFile(`b-p${p}.txt`, `b ${String(req.turnIndex)}\n`, `turn ${String(req.turnIndex)}`);
    const bRef = { path: `b-p${p}.txt`, sha256: await sha256File(`${this.repo}/b-p${p}.txt`) };
    this.bRefs.set(req.phase, bRef);
    this.lastWritten.set(req.phase, bRef);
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

  deps(config: OsaConfig, spec: string, extra: Partial<OsaDeps> = {}): OsaDeps {
    return {
      events: new MemoryEventSink(RUN_ID),
      interactive: true,
      runId: RUN_ID,
      config,
      textCall: fakeModel({ spec }).call,
      research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
      trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
      drive: { runDispatchFn: this.dispatchFn as never, runProcessFn: this.runProcessFn },
      ...extra,
    };
  }
}

function gate(): GateIO {
  return { show: () => undefined, confirm: () => Promise.resolve(true) };
}

function opts(repoDir: string, extra: Partial<OsaCommandOptions> = {}): OsaCommandOptions {
  return { prompt: "make a word counter", files: [], repoDir, yes: false, json: false, ...extra };
}

type Mode = "ok" | "fail" | "flag" | "fail-after-first" | "noisy" | "writes" | "hang";

/** A fake test command: appends one line to the marker file on each run, then exits as its mode says. */
async function fakeSuite(mode: Mode): Promise<{ argv: string[]; marker: string }> {
  const dir = await mkdtemp(join(tmpdir(), "osa-suite3-"));
  const script = join(dir, "suite.cjs");
  const marker = join(dir, "runs.txt");
  const lines = [
    'const fs = require("node:fs");',
    "const [marker, mode] = process.argv.slice(2);",
    "const first = !fs.existsSync(marker);",
    'fs.appendFileSync(marker, "run\\n");',
    `if (mode === "noisy") { console.log("${STDOUT_MARKER}"); console.error("${STDERR_MARKER}"); }`,
    'if (mode === "writes") fs.writeFileSync("gen-" + Date.now() + "-" + Math.random().toString(36).slice(2) + ".txt", "x");',
    'const code = mode === "fail" ? 1 : mode === "flag" ? (fs.existsSync("gate.flag") ? 0 : 1) : mode === "fail-after-first" ? (first ? 0 : 1) : 0;',
    'if (mode === "hang") setInterval(() => {}, 1000);',
    'else { console.log(code === 0 ? "# pass 1" : "# fail 1"); process.exitCode = code; }',
    "",
  ];
  await writeFile(script, lines.join("\n"), "utf8");
  return { argv: [process.execPath, script, marker, mode], marker };
}

async function markerLines(marker: string): Promise<number> {
  return existsSync(marker) ? (await readFile(marker, "utf8")).split("\n").filter((l) => l !== "").length : 0;
}

async function writePackageJson(repo: string, scripts: Record<string, string>): Promise<void> {
  await writeFile(join(repo, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", scripts }, null, 2), "utf8");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "add package.json");
}

async function phaseNote(repo: string, phase: number): Promise<string> {
  return readFile(join(repo, "runs", RUN_ID, "step14", `phase-${String(phase)}-summary.md`), "utf8");
}

async function summaryText(repo: string, report: OsaRunReport): Promise<string> {
  assert.ok(report.summary_path !== null, "the run wrote a summary");
  return readFile(join(repo, report.summary_path), "utf8");
}

// ---- tests 1 and 2: AC7 and AC9, one two-phase run shared by both ----

interface TwoPhaseRun {
  repo: string;
  report: OsaRunReport;
  world: FakeWorld;
  marker: string;
}

let twoPhase: Promise<TwoPhaseRun> | null = null;

function twoPhaseRun(): Promise<TwoPhaseRun> {
  twoPhase ??= (async () => {
    const repo = await tempGitRepo();
    const suite = await fakeSuite("ok");
    const world = new FakeWorld();
    world.repo = repo;
    const report = await runOsaCommand(opts(repo), world.deps(configWith({ command: suite.argv }), FAKE_SPEC_REPLY, { gateIo: gate() }));
    return { repo, report, world, marker: suite.marker };
  })();
  return twoPhase;
}

test("AC7: the approved command runs once per code state for each phase, before its reviewer, and the result is shown to the reviewer", { timeout: E2E_TEST_MS }, async () => {
  const { repo, report, world, marker } = await twoPhaseRun();
  assert.equal(report.ok, true, report.problems.join("; "));
  // One baseline, one run in phase 1, and two in the final phase: its reviewer writes BUILD_COMPLETE.md at the root, which is a code change.
  assert.equal(await markerLines(marker), 4);

  const store = await readSuiteRuns(repo, RUN_ID);
  const phaseRuns = store?.runs.filter((r) => r.kind === "phase") ?? [];
  assert.deepEqual(phaseRuns.map((r) => r.phase), [1, 2, 2]);
  assert.ok(phaseRuns.every((r) => r.result === "passed"));
  for (const phase of [1, 2]) {
    const head = world.reviewerHeads.get(phase) as string;
    assert.match(head, FULL_SHA);
    const first = phaseRuns.find((r) => r.phase === phase);
    assert.equal(first?.tested_commit, head, `phase ${String(phase)} was tested at the HEAD its reviewer started from`);
    assert.ok((world.reviewerPrompts.get(phase) ?? "").includes(`OSA ran the project's test command on commit ${head}: passed`));
  }
  assert.notEqual(phaseRuns.at(-1)?.tested_commit, phaseRuns.find((r) => r.phase === 2)?.tested_commit, "the acceptance run is on the commit that added BUILD_COMPLETE.md");

  const record = MeasurementRecord.parse(JSON.parse(await readFile(measurementsPath(repo, RUN_ID), "utf8")));
  assert.equal(record.osa_process.per_phase_full_suite, true);
  assert.deepEqual(
    record.osa_suite_runs.filter((r) => r.kind === "phase").map((r) => r.id),
    phaseRuns.map((r) => r.id),
  );
  assert.ok(record.osa_suite_runs.filter((r) => r.kind === "phase").every((r) => r.duration_ms !== null));
});

test("AC9: step 14 and a reviewer that commits only under runs/ never cause a second run in the same phase", { timeout: E2E_TEST_MS }, async () => {
  const { repo, report } = await twoPhaseRun();
  assert.equal(report.ok, true, report.problems.join("; "));
  const store = await readSuiteRuns(repo, RUN_ID);
  assert.equal(store?.runs.filter((r) => r.kind === "phase" && r.phase === 1).length, 1);
  const record = MeasurementRecord.parse(JSON.parse(await readFile(measurementsPath(repo, RUN_ID), "utf8")));
  assert.equal(record.osa_suite_runs.filter((r) => r.kind === "phase" && r.phase === 1 && r.stale).length, 0, "phase 1's only run is still current");
  const phase2 = record.osa_suite_runs.filter((r) => r.kind === "phase" && r.phase === 2);
  assert.deepEqual(phase2.map((r) => r.stale), [true, false], "phase 2's first run went stale when BUILD_COMPLETE.md was added");
});

// ---- test 3: AC11 / AC34, a stopped run carried on ----

test("AC11: a failing suite stops the run after one fix turn, and carrying it on after a real fix completes with every attempt kept and no second fix turn", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite("flag");
  const world = new FakeWorld();
  world.repo = repo;
  const config = configWith({ command: suite.argv });
  const first = await runOsaCommand(opts(repo), world.deps(config, ONE_PHASE, { gateIo: gate() }));
  assert.equal(first.ok, false);
  assert.equal(first.build?.exit_code, ExitCode.TESTS_NOT_PASSED);
  assert.ok(first.problems.some((p) => p.includes("did not pass at")), first.problems.join("; "));
  assert.equal(world.log.filter((r) => r.prompt.includes("FIX NOTICE")).length, 1, "one fix turn");
  assert.equal(world.log.filter((r) => r.archetype === "reviewer").length, 1, "the reviewer still ran, and was told the suite failed");
  assert.ok(world.log.filter((r) => r.archetype === "reviewer").every((r) => r.prompt.includes("it did NOT pass")));
  const afterFirst = (await readSuiteRuns(repo, RUN_ID))?.runs ?? [];
  assert.deepEqual(afterFirst.map((r) => [r.kind, r.result]), [["baseline", "failed"], ["phase", "failed"], ["phase", "failed"], ["phase", "failed"]], "the last is the acceptance run after the reviewer's commits");

  // The person fixes the cause, and the run is carried on.
  await writeFile(join(repo, "gate.flag"), "fixed\n", "utf8");
  git(repo, "add", "gate.flag");
  git(repo, "commit", "-q", "-m", "fix the failing test by hand");
  // OSA cannot show that a commit made by hand while the run was stopped belongs to a turn, so the person names the HEAD they reviewed.
  const reviewed = git(repo, "rev-parse", "HEAD");
  const second = await runOsaCommand(opts(repo, { fromDraft: true, fromSpec: true, resumeBuild: true, resumeAcceptHead: reviewed }), world.deps(config, ONE_PHASE, { gateIo: gate() }));
  assert.equal(second.ok, true, second.problems.join("; "));

  assert.equal(world.log.filter((r) => r.prompt.includes("FIX NOTICE")).length, 1, "no second fix turn");
  const ledger = (await readTurnLedger(repo, RUN_ID))?.entries ?? [];
  assert.equal(ledger.filter((e) => e.purpose === "fix").length, 1);
  const all = (await readSuiteRuns(repo, RUN_ID))?.runs ?? [];
  assert.deepEqual(all.slice(0, 4).map((r) => r.result), ["failed", "failed", "failed", "failed"], "every earlier attempt is kept");
  assert.equal(all.length > 4 && all.slice(4).every((r) => r.result === "passed"), true);
  const record = MeasurementRecord.parse(JSON.parse(await readFile(measurementsPath(repo, RUN_ID), "utf8")));
  assert.deepEqual(record.osa_suite_runs.map((r) => r.id), all.map((r) => r.id));
});

// ---- test 4: AC12, the baseline label ----

test("AC12: a failure that was already there before the build is reported as pre-existing, in the phase note and in the problem", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite("fail");
  const world = new FakeWorld();
  world.repo = repo;
  const report = await runOsaCommand(opts(repo), world.deps(configWith({ command: suite.argv }), ONE_PHASE, { gateIo: gate() }));
  assert.equal(report.ok, false);
  // The fake suite prints no test names, so the failing tests cannot be compared with the baseline's: "could not compare", never "pre-existing" on a guess (SS3).
  assert.ok(report.problems.some((p) => p.includes("failed, could not compare")), report.problems.join("; "));
  assert.match(await phaseNote(repo, 1), /Tests: did not pass at [0-9a-f]{12} \(failed \(could not compare\)\)\./);
});

test("AC12: a failure that appeared during the build is reported as new", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite("fail-after-first");
  const world = new FakeWorld();
  world.repo = repo;
  const report = await runOsaCommand(opts(repo), world.deps(configWith({ command: suite.argv }), ONE_PHASE, { gateIo: gate() }));
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((p) => p.includes("failed, new")), report.problems.join("; "));
  assert.match(await phaseNote(repo, 1), /Tests: did not pass at [0-9a-f]{12} \(failed \(new\)\)\./);
});

// ---- Part A test 7 through the pipeline: results that are not a pass, each stopping the run with the work kept ----

const NOT_PASSED_CASES = [
  { name: "a command that runs past its limit", result: "timed_out", mode: "hang" as Mode },
] as const;

for (const c of NOT_PASSED_CASES) {
  test(`${c.name} is recorded as ${c.result}, never as a pass, and stops the run as unverified with all work kept`, { timeout: E2E_TEST_MS }, async () => {
    const repo = await tempGitRepo();
    const suite = await fakeSuite(c.mode);
    const world = new FakeWorld();
    world.repo = repo;
    world.fixLeaves = "scratch.txt";
    const tests = { command: suite.argv, timeoutMs: 10_000, baseline: false };
    const report = await runOsaCommand(opts(repo), world.deps(configWith(tests), ONE_PHASE, { gateIo: gate() }));
    assert.equal(report.ok, false);
    assert.equal(report.build?.exit_code, ExitCode.TESTS_NOT_PASSED);
    assert.equal(world.log.filter((r) => r.prompt.includes("FIX NOTICE")).length, 1, "one fix turn");
    assert.equal(world.log.filter((r) => r.archetype === "reviewer").length, 1, "a timed-out suite is still reviewed");
    const runs = (await readSuiteRuns(repo, RUN_ID))?.runs ?? [];
    assert.ok(runs.length >= 1 && runs.every((r) => r.result === c.result), JSON.stringify(runs.map((r) => r.result)));
    assert.ok(report.problems.some((p) => p.includes(c.result)), report.problems.join("; "));
    const subjects = git(repo, "log", "--format=%s");
    assert.ok(subjects.includes("fix turn"), "the fix turn's commit is kept");
    assert.ok(existsSync(join(repo, "a-p1.txt")) && existsSync(join(repo, "b-p1.txt")));
    assert.equal(await readFile(join(repo, "scratch.txt"), "utf8"), "half done\n", "the file the fix turn left uncommitted is still there");
  });
}

// The rule since docs/osa/FIRST_REAL_RUN_REVIEW.md: nobody can say then whether the tests pass, so it is told as that, and it stops nothing.
test("a program that does not exist is recorded as could_not_start, never as a pass or a failure: no fix turn, a review, and the run ends as unverified", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const world = new FakeWorld();
  world.repo = repo;
  const report = await runOsaCommand(opts(repo), world.deps(configWith({ command: ["osa-no-such-program-7731"], baseline: false }), ONE_PHASE, { gateIo: gate() }));
  assert.equal(report.ok, true, report.problems.join("; "));
  assert.equal(world.log.filter((r) => r.prompt.includes("FIX NOTICE")).length, 0, "there is nothing to fix");
  assert.equal(world.log.filter((r) => r.archetype === "reviewer").length, 1, "reviewer turns");
  const runs = (await readSuiteRuns(repo, RUN_ID))?.runs ?? [];
  assert.ok(runs.length >= 1 && runs.every((r) => r.result === "could_not_start"), JSON.stringify(runs.map((r) => r.result)));
  assert.equal(report.tests?.state, "unverified");
  assert.match(report.tests?.reason ?? "", /osa-no-such-program-7731.*not installed/);
  assert.match(renderOsaRunReport(report), /^harnessify run -- FINISHED, TESTS NOT VERIFIED/);
  assert.ok(existsSync(join(repo, "a-p1.txt")) && existsSync(join(repo, "b-p1.txt")));
});

// ---- test 5: AC19, no command ----

for (const kind of ["none", "unknown"] as const) {
  test(`AC19: a repository whose test command is "${kind}" finishes on the reviewer's verdict, says the tests are unverified, and runs nothing`, { timeout: E2E_TEST_MS }, async () => {
    const repo = await tempGitRepo();
    if (kind === "unknown") {
      await writePackageJson(repo, { test: "node --version" });
      await writeFile(join(repo, "go.mod"), "module fixture\n", "utf8");
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", "add go.mod");
    }
    const world = new FakeWorld();
    world.repo = repo;
    const report = await runOsaCommand(opts(repo), world.deps(configWith({}), ONE_PHASE, { gateIo: gate() }));
    assert.equal(report.ok, true, report.problems.join("; "));
    assert.equal(await readSuiteRuns(repo, RUN_ID), null, "nothing executed");
    assert.equal((await readdir(join(repo, ".osa", "runs", RUN_ID))).includes("suite-output"), false);

    const note = await phaseNote(repo, 1);
    assert.match(note, /Tests: unverified \(/);
    assert.equal(/Tests: passed|tests passed/i.test(note), false);
    const summary = await summaryText(repo, report);
    assert.match(summary, /unverified/i);
    assert.equal(/Tests: passed|: passed at/i.test(summary), false);
    assert.ok((world.reviewerPrompts.get(1) ?? "").includes("OSA did not run the project's tests for this phase"));
    assert.ok((world.reviewerPrompts.get(1) ?? "").includes("Treat the tests as unverified."));
  });
}

// ---- test 6: AC34, a run that predates the pin ----

test("AC34: a run saved before the pin existed runs with no gate: no suite runs, no suite paragraph for the reviewer, and the summary says the run started before test commands", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite("ok");
  const world = new FakeWorld();
  world.repo = repo;
  const config = configWith({ command: suite.argv });
  const first = await runOsaCommand(opts(repo, { stopAfterSpec: true }), world.deps(config, ONE_PHASE));
  assert.equal(first.ok, true, first.problems.join("; "));
  await unlink(testCommandPath(repo, RUN_ID));

  const second = await runOsaCommand(opts(repo, { fromDraft: true, fromSpec: true }), world.deps(config, ONE_PHASE, { gateIo: gate() }));
  assert.equal(second.ok, true, second.problems.join("; "));
  assert.equal(await markerLines(suite.marker), 0);
  assert.equal(existsSync(suiteRunsPath(repo, RUN_ID)), false);
  const prompt = world.reviewerPrompts.get(1) ?? "";
  assert.equal(prompt.includes("OSA ran the project's test command"), false);
  assert.equal(prompt.includes("OSA did not run the project's tests"), false);
  const summary = await summaryText(repo, second);
  assert.match(summary, /Tests unverified: this run started before KStack ran test commands\./);
  assert.equal(/: passed at/.test(summary), false);
  assert.match(await phaseNote(repo, 1), /Tests: unverified \(this run started before KStack ran test commands\)\./);
  const record = MeasurementRecord.parse(JSON.parse(await readFile(measurementsPath(repo, RUN_ID), "utf8")));
  assert.equal(record.osa_process.per_phase_full_suite, false);
});

// ---- test 7: AC3, nothing from the command's output reaches a record ----

test("AC3: text a test command prints reaches no measurement, store, event, warning, prompt or summary; it stays in the local output log", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite("noisy");
  const world = new FakeWorld();
  world.repo = repo;
  const events = new MemoryEventSink(RUN_ID);
  const report = await runOsaCommand(opts(repo), world.deps(configWith({ command: suite.argv }), ONE_PHASE, { events, gateIo: gate() }));
  assert.equal(report.ok, true, report.problems.join("; "));

  const surfaces: [string, string][] = [
    ["measurements.json", await readFile(measurementsPath(repo, RUN_ID), "utf8")],
    ["suite-runs.json", await readFile(suiteRunsPath(repo, RUN_ID), "utf8")],
    ["events", JSON.stringify(events.events)],
    ["warnings", JSON.stringify(report.warnings)],
    ["problems", JSON.stringify(report.problems)],
    ["agent prompts", JSON.stringify(world.log.map((r) => r.prompt))],
    ["summary", await summaryText(repo, report)],
    ["phase note", await phaseNote(repo, 1)],
  ];
  for (const [name, text] of surfaces) {
    assert.equal(text.includes(STDOUT_MARKER) || text.includes(STDERR_MARKER), false, `${name} holds test output`);
  }
  const logs = await readdir(join(repo, ".osa", "runs", RUN_ID, "suite-output"));
  const logText = (await Promise.all(logs.filter((f) => f.endsWith(".log")).map((f) => readFile(join(repo, ".osa", "runs", RUN_ID, "suite-output", f), "utf8")))).join("\n");
  assert.ok(logText.includes(STDOUT_MARKER), "the output is kept locally");
  assert.equal(git(repo, "status", "--porcelain").split("\n").filter((l) => l.includes("suite-output")).length, 0);
});

// ---- test 8: changed paths ----

test("a test command that writes files gives one warning per run with a count and no file name, for the baseline and for the phase", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite("writes");
  const world = new FakeWorld();
  world.repo = repo;
  const report = await runOsaCommand(opts(repo), world.deps(configWith({ command: suite.argv }), ONE_PHASE, { gateIo: gate() }));
  assert.equal(report.ok, true, report.problems.join("; "));
  const changed = report.warnings.filter((w) => w.includes("The test command changed"));
  assert.ok(changed.length === 2 || /\(2 times\)$/.test(changed[0] ?? ""), "one for the baseline and one for the phase gate");
  for (const w of changed) {
    assert.match(w, /changed \d+ file\(s\) outside \.osa\/ while it ran; they were left in place\./);
    assert.equal(w.includes("gen-"), false);
  }
});

// ---- test 9: AC6, the targeted-testing wording ----

test("AC6: the spec-author prompt, the protocol instructions and the first executor context tell agents to run targeted tests and never to run the full suite repeatedly", () => {
  const specPrompt = buildSpecPrompt({ prdMarkdown: "PRD", acceptanceCriteria: [], reportMarkdown: "REPORT", flaggedClaims: [], extraSections: [], docs: { sources: [], covered: [], uncovered: [] } });
  const protocol = buildProtocolInstructions({
    handoffAbsPath: "/repo/.osa/runs/abc/handoff/1/000-executor-claude-code.json",
    role: "executor",
    specRepoRelPath: "PHASE_1_SPEC.md",
    babyPrdRepoRelPath: "baby-prd.md",
    contextRepoRelPath: "context.md",
  });
  const context = initialExecutorContext();

  for (const [name, text] of [["spec prompt", specPrompt], ["protocol", protocol], ["executor context", context]] as const) {
    assert.match(text, /tests relevant to the files (you|they) (change|changed)/i, `${name} has the targeted rule`);
    assert.match(text, /depend/i, `${name} mentions dependents`);
    assert.match(text, /OSA runs (the project's full test suite|it)/, `${name} says OSA runs the full suite`);
    // Any sentence that mentions running a full or whole suite must be the OSA sentence or a prohibition.
    const sentences = text.split(/(?<=[.!?])\s+/);
    for (const sentence of sentences) {
      if (!/\b(full|whole) test suite\b/i.test(sentence) || !/\brun/i.test(sentence)) continue;
      assert.ok(/OSA runs/.test(sentence) || /\b(do not|don't|never)\b/i.test(sentence), `${name}: "${sentence}" must not tell agents to run the full suite`);
    }
  }
  assert.ok(protocol.includes("about two minutes"), "the two-minute foreground rule stays");
});

// ---- B3 (PHASE_4_SPEC.md): a reviewer that leaves a criterion out of the next spec ----

test("B3: a next spec that leaves AC2 unmapped gets one corrective reviewer attempt, the run is accepted, and spec_sizes holds byte counts only", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  const suite = await fakeSuite("ok");
  const world = new FakeWorld();
  world.repo = repo;
  world.dropCriterion = 2;
  const spec = FAKE_SPEC_REPLY.replace("| AC2 | 1 |", "| AC2 | 2 |").replace("- AC2: a missing file prints an error and exits non-zero (Part B test)\n", "");
  const report = await runOsaCommand(opts(repo), world.deps(configWith({ command: suite.argv }), spec, { gateIo: gate() }));

  assert.equal(report.ok, true, report.problems.join("; "));
  assert.equal(world.log.filter((r) => r.archetype === "reviewer" && r.prompt.includes("SPEC MAPPING NOTICE")).length, 1, "one corrective reviewer attempt");
  const ledger = (await readTurnLedger(repo, RUN_ID))?.entries ?? [];
  assert.equal(ledger.filter((e) => e.purpose === "spec_fix").length, 1);
  const raw = await readFile(measurementsPath(repo, RUN_ID), "utf8");
  const record = MeasurementRecord.parse(JSON.parse(raw));
  assert.deepEqual(record.spec_sizes?.map((s) => s.phase), [1, 2]);
  assert.ok((record.spec_sizes ?? []).every((s) => Number.isInteger(s.bytes) && s.bytes > 0));
  assert.equal(raw.includes("Build the counter."), false, "no spec text in the measurement record");
});
