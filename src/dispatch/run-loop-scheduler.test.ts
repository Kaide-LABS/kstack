// SW2 step 5a: the dispatch scheduler wired into one run. Every provider attempt takes a provider slot and gives it back; the baseline and
// the phase test runs go through the shared test queue. Fake providers, fake processes and fake test runs only: no real provider CLI and no
// real test-suite run.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { InternalError, TurnTimeoutError } from "../domain/errors.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import { writeHandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../domain/run.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import { MinIntervalLimiter } from "../research/net/http.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { runProcess } from "../util/exec.ts";
import { handoffPath } from "../util/paths.ts";
import { sha256File } from "../util/hash.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import { MemoryEventSink } from "../osa/events.ts";
import { fakeModel, researchFetch, tempGitRepo } from "../osa/fixtures.test.ts";
import type { OsaDeps } from "../osa/pipeline.ts";
import { runOsaCommand } from "../osa/pipeline.ts";
import type { TestSuiteOutcome } from "../osa/test-runner.ts";
import { readSuiteRuns } from "../osa/test-runner.ts";
import type { RunTestSuiteInput } from "../osa/test-runner.ts";
import { runDispatch } from "./run-loop.ts";
import type { RunResult } from "./run-loop.ts";
import { createScheduler } from "./scheduler.ts";
import type { Scheduler } from "./scheduler.ts";
import { readTurnLedger } from "./turn-ledger.ts";

const RUN_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const PIPELINE_RUN_ID = "5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a";
const GIT_TIMEOUT_MS = 120_000;
const QUEUE_TIMEOUT_MESSAGE = "Another test run held the test queue for 30m; this phase's tests were not run.";

function healthyPreflight(): Promise<PreflightSummary> {
  return Promise.resolve({
    node: { found: true, version: "24.15.0", inRange: true },
    git: { found: true, version: "2.54.0", inRange: true },
    providers: [
      { provider: "claude-code", cliFound: true, version: "2.1.211", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] },
      { provider: "codex-cli", cliFound: true, version: "0.128.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] },
    ],
    ok: true,
    problems: [],
  });
}

async function git(repoDir: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ command: "git", args, cwd: repoDir, timeoutMs: GIT_TIMEOUT_MS });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed (exit ${String(result.exitCode)}): ${result.stderr}`);
  return result.stdout;
}

async function commitFile(dir: string, relPath: string, content: string, message: string): Promise<void> {
  await writeFile(`${dir}/${relPath}`, content, "utf8");
  await git(dir, ["add", relPath]);
  await git(dir, ["commit", "--quiet", "-m", message]);
}

async function freshRepoWithSpec(): Promise<string> {
  const dir = await mkdtemp(`${tmpdir()}/osa-run-loop-scheduler-test-`);
  await git(dir, ["init", "--quiet", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test"]);
  await commitFile(dir, "PHASE_1_SPEC.md", "spec content\n", "add spec");
  await commitFile(dir, "baby_prd.md", "baby prd content\n", "add baby_prd.md");
  await commitFile(dir, "context.md", "context content\n", "add context.md");
  await commitFile(dir, "foo.txt", "v0\n", "add foo.txt");
  return dir;
}

function baseConfig(dir: string): RunConfig {
  return {
    run_id: RUN_ID,
    repo_dir: dir,
    executor_providers: ["claude-code", "codex-cli"],
    reviewer_provider: null,
    turn_timeout_ms: 1_800_000,
    phase: 1,
    spec_path: "PHASE_1_SPEC.md",
    baby_prd_path: "baby_prd.md",
    context_path: "context.md",
    is_final_phase: false,
    chat_log_gitignored: true,
  };
}

async function looprArtifactRefs(dir: string): Promise<{ babyPrd: FileRef; context: FileRef; spec: FileRef }> {
  return {
    babyPrd: { path: "baby_prd.md", sha256: await sha256File(`${dir}/baby_prd.md`) },
    context: { path: "context.md", sha256: await sha256File(`${dir}/context.md`) },
    spec: { path: "PHASE_1_SPEC.md", sha256: await sha256File(`${dir}/PHASE_1_SPEC.md`) },
  };
}

class FakeAdapter implements ProviderAdapter {
  readonly id: ProviderId;
  constructor(id: ProviderId) {
    this.id = id;
  }
  preflight(): Promise<PreflightReport> {
    return Promise.resolve({ provider: this.id, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] });
  }
  resolveEffort(): string {
    return "low";
  }
  buildInvocation(req: TurnRequest): Invocation {
    return { command: "fake-cli", args: [], env: {}, cwd: req.repoDir, stdin: req.prompt };
  }
  interpretResult(raw: RawInvocationResult): TurnOutcome {
    if (raw.timedOut) return { ok: false, record: null, failure: new TurnTimeoutError("fake-cli timed out") };
    if (raw.exitCode !== 0) return { ok: false, record: null, failure: new InternalError(raw.stderr || "fake-cli failed") };
    return { ok: true, record: null, failure: null };
  }
}

function adapters() {
  return { "claude-code": new FakeAdapter("claude-code"), "codex-cli": new FakeAdapter("codex-cli") };
}

function draft(overrides: { readonly role?: "executor" | "reviewer"; readonly artifactsRead?: readonly FileRef[]; readonly artifactsWritten?: readonly FileRef[] } = {}): HandoffRecord {
  return {
    schema_version: 1,
    run_id: RUN_ID,
    phase: 1,
    turn_index: 0,
    role: overrides.role ?? "executor",
    provider: "claude-code",
    model_tier: "high-volume-low-effort",
    started_at: "2026-08-16T10:00:00Z",
    completed_at: "2026-08-16T10:05:00Z",
    repo: { branch: "placeholder", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: ["1".repeat(40)] },
    spec_ref: { path: "PLACEHOLDER.md", sha256: "0".repeat(64) },
    artifacts_read: overrides.artifactsRead ? [...overrides.artifactsRead] : [],
    artifacts_written: overrides.artifactsWritten ? [...overrides.artifactsWritten] : [],
    status: "completed",
    work_done: "did work",
    next_steps: [],
    open_questions: [],
    halt: null,
  };
}

const EXIT_OK: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
const EXIT_FAILED: RawInvocationResult = { exitCode: 1, signal: null, stdout: "", stderr: "boom", durationMs: 1, timedOut: false };

/** A three-turn clean run (claude executor, codex executor, claude reviewer), the same shape as run-loop.test.ts's first scenario. */
function threeTurnProcess(dir: string, artifacts: Awaited<ReturnType<typeof looprArtifactRefs>>, calls: string[]): typeof runProcess {
  return async () => {
    const step = calls.length;
    calls.push(`turn ${String(step)}`);
    if (step === 0) {
      await commitFile(dir, "foo.txt", "v1\n", "turn0");
      await writeHandoffRecord(
        handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
        draft({ artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec], artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }] }),
      );
    } else if (step === 1) {
      await commitFile(dir, "bar.txt", "v1\n", "turn1");
      await writeHandoffRecord(
        handoffPath(dir, RUN_ID, 1, 1, "executor", "codex-cli"),
        draft({
          artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }],
          artifactsWritten: [{ path: "bar.txt", sha256: "a".repeat(64) }],
        }),
      );
    } else {
      await commitFile(dir, "PHASE_2_SPEC.md", "phase 2 spec content\n", "turn2");
      const nextSpecSha256 = await sha256File(`${dir}/PHASE_2_SPEC.md`);
      await writeHandoffRecord(
        handoffPath(dir, RUN_ID, 1, 2, "reviewer", "claude-code"),
        draft({
          role: "reviewer",
          artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "bar.txt", sha256: "a".repeat(64) }],
          artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: nextSpecSha256 }],
        }),
      );
    }
    return EXIT_OK;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

/** A scheduler that counts how many baseline or phase test runs asked for the test queue. */
function countingScheduler(limits: Partial<Record<ProviderId, number>>, counter: { queued: number }): Scheduler {
  const real = createScheduler({ limits });
  return {
    ...real,
    runTests: <T>(fn: () => Promise<T>, waitMs: number, opts?: { signal?: AbortSignal }) => {
      counter.queued += 1;
      return real.runTests(fn, waitMs, opts);
    },
  };
}

test("no scheduler: a three-turn run makes one attempt per turn and writes one ledger entry per turn", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const artifacts = await looprArtifactRefs(dir);
    const calls: string[] = [];
    const result: RunResult = await runDispatch(baseConfig(dir), { adapters: adapters(), runProcessFn: threeTurnProcess(dir, artifacts, calls), preflightFn: healthyPreflight });
    assert.equal(result.ok, true, result.problems.join("; "));
    assert.equal(calls.length, 3);
    assert.deepEqual(result.turns.map((t) => t.turnIndex), [0, 1, 2]);
    assert.equal((await readTurnLedger(dir, RUN_ID))?.entries.length, 3);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a scheduler with limit 1 for a provider serialises two runs' attempts on it: they never overlap", async () => {
  const scheduler = createScheduler({ limits: { "claude-code": 1 } });
  const dirA = await freshRepoWithSpec();
  const dirB = await freshRepoWithSpec();
  try {
    const log: string[] = [];
    let active = 0;
    let maxActive = 0;
    const runProcessFn: typeof runProcess = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      log.push("start");
      await sleep(40);
      active -= 1;
      log.push("end");
      return EXIT_FAILED;
    };
    await Promise.all(
      [dirA, dirB].map((dir) => runDispatch(baseConfig(dir), { adapters: adapters(), runProcessFn, preflightFn: healthyPreflight, scheduler })),
    );
    assert.equal(maxActive, 1);
    assert.ok(log.filter((entry) => entry === "start").length >= 2, `both runs should have attempted a turn, log: ${log.join(",")}`);
    assert.ok(log.every((entry, i) => entry === (i % 2 === 0 ? "start" : "end")), `attempts overlapped, log: ${log.join(",")}`);
  } finally {
    await rm(dirA, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await rm(dirB, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a slot is given back when its attempt throws, so the next attempt on that provider is not blocked", async () => {
  const scheduler = createScheduler({ limits: { "claude-code": 1 } });
  const dirA = await freshRepoWithSpec();
  const dirB = await freshRepoWithSpec();
  try {
    const thrower: typeof runProcess = () => Promise.reject(new Error("spawn exploded"));
    await assert.rejects(runDispatch(baseConfig(dirA), { adapters: adapters(), runProcessFn: thrower, preflightFn: healthyPreflight, scheduler }), /spawn exploded/);

    let reached = false;
    const next: typeof runProcess = async () => {
      reached = true;
      return EXIT_FAILED;
    };
    await withTimeout(
      runDispatch(baseConfig(dirB), { adapters: adapters(), runProcessFn: next, preflightFn: healthyPreflight, scheduler }),
      10_000,
      "the second attempt was blocked: the slot of the attempt that threw was never given back",
    );
    assert.equal(reached, true);
  } finally {
    await rm(dirA, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await rm(dirB, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

/** Pipeline run with a build of two phases, the fake per-phase dispatch of build-stage.test.ts, and no real test command. */
function pipelineDeps(repoDir: string, extra: Partial<OsaDeps>): OsaDeps {
  const dispatch = async (rc: RunConfig): Promise<RunResult> => {
    const specDir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
    await mkdir(`${repoDir}/${specDir}`, { recursive: true });
    await writeFile(rc.is_final_phase ? `${repoDir}/BUILD_COMPLETE.md` : `${repoDir}/${specDir}PHASE_${String(rc.phase + 1)}_SPEC.md`, "next\n", "utf8");
    return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
  };
  return {
    events: new MemoryEventSink(PIPELINE_RUN_ID),
    io: { show: () => undefined, choose: () => Promise.resolve("lock"), edit: () => Promise.resolve() },
    interactive: true,
    runId: PIPELINE_RUN_ID,
    config: OsaConfig.parse({ tests: { command: [process.execPath, "-e", "console.log('# pass 1')"] }, agents: { application: false }, memory: { global: { capture: false, reuse: { enabled: false } } } }),
    textCall: fakeModel().call,
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
    drive: { runDispatchFn: dispatch as never },
    ...extra,
  };
}

const PIPELINE_OPTS = (repoDir: string) => ({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false });

function fakeBaselineSuite(calls: { count: number }): (input: RunTestSuiteInput) => Promise<TestSuiteOutcome> {
  return async (input) => {
    calls.count += 1;
    return {
      entry: {
        id: RUN_ID,
        kind: input.kind,
        phase: input.phase,
        phase_run_id: null,
        tested_commit: "a".repeat(40),
        result: "passed",
        exit_code: 0,
        duration_ms: 5,
        started_at: "2026-08-16T10:00:00Z",
        ended_at: "2026-08-16T10:00:01Z",
        command_sha256: null,
        output_log: null,
      },
      changedPaths: 0,
    };
  };
}

test("the baseline and the run on the finished files each go through the shared test queue exactly once", async () => {
  const repoDir = await tempGitRepo();
  const queue = { queued: 0 };
  const suite = { count: 0 };
  const scheduler = countingScheduler({}, queue);
  const report = await runOsaCommand(PIPELINE_OPTS(repoDir), pipelineDeps(repoDir, { scheduler, runTestSuiteFn: fakeBaselineSuite(suite) }));
  assert.equal(report.stage, "done", report.problems.join("; "));
  assert.equal(queue.queued, 2);
  assert.equal(suite.count, 2);
});

test("a queue timeout at the baseline records no passed baseline, and the build goes on without it", async () => {
  const repoDir = await tempGitRepo();
  const real = createScheduler({ limits: {} });
  const timedOut: Scheduler = { ...real, runTests: () => Promise.reject(new Error(QUEUE_TIMEOUT_MESSAGE)) };
  const suite = { count: 0 };
  const report = await runOsaCommand(PIPELINE_OPTS(repoDir), pipelineDeps(repoDir, { scheduler: timedOut, runTestSuiteFn: fakeBaselineSuite(suite) }));
  assert.equal(suite.count, 0, "the test command must not run when the queue timed out");
  const store = await readSuiteRuns(repoDir, PIPELINE_RUN_ID);
  assert.equal((store?.runs ?? []).filter((r) => r.kind === "baseline" && r.result === "passed").length, 0);
  assert.ok(report.warnings.some((w) => w.includes("The baseline test run could not be recorded")), report.warnings.join(" | "));
});

test("pipeline wiring: with no providers.pool, the scheduler's limit for each pair seat is 1", async () => {
  const { schedulerLimitsFor } = await import("../osa/pipeline.ts");
  const plan = { pair: ["claude-code", "codex-cli"] as const, seatModels: [null, null] as const };
  const limits = schedulerLimitsFor(OsaConfig.parse({}), plan);
  assert.equal(limits["claude-code"], 1);
  assert.equal(limits["codex-cli"], 1);
});

for (const [label, letters, expected] of [
  ["the first turns of parts A and B, on two providers with one slot each, are held at once", [0, 1], 2],
  ["two first turns that need the same one-slot provider queue", [0, 2], 1],
] as const) {
  test(label, async () => {
    const scheduler = createScheduler({ limits: { "claude-code": 1, "codex-cli": 1 } });
    const dirs = [await freshRepoWithSpec(), await freshRepoWithSpec()];
    try {
      let active = 0;
      let maxActive = 0;
      const runProcessFn: typeof runProcess = async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        // Waits for the other attempt for a bounded time, so overlap is observed whenever the slots allow it.
        for (let i = 0; i < 100 && maxActive < 2; i += 1) await sleep(20);
        active -= 1;
        return EXIT_FAILED;
      };
      await Promise.all(
        dirs.map((dir, i) =>
          runDispatch(
            { ...baseConfig(dir), builder_only: true, part_plan: { letter_index: letters[i] as number, second_pass: "when-blocked" } },
            { adapters: adapters(), runProcessFn, preflightFn: healthyPreflight, scheduler },
          ),
        ),
      );
      assert.equal(maxActive, expected);
    } finally {
      for (const dir of dirs) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}
