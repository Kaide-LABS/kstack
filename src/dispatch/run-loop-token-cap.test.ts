// SW2 step 6: the per-run token cap (`providers.maxRunTokens`) wired into one run. A turn's estimate (`src/osa/tokens.ts`) is recorded after the
// turn ends; a NEW turn is not started once the recorded total reaches the cap. A turn already running is never stopped. Fake providers and
// fake processes only: no real provider CLI is spawned.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { ExitCode, InternalError, TurnTimeoutError } from "../domain/errors.ts";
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
import { runDispatch } from "./run-loop.ts";
import type { RunDispatchDeps, RunResult } from "./run-loop.ts";
import { createScheduler } from "./scheduler.ts";
import type { Scheduler } from "./scheduler.ts";
import { readTurnLedger } from "./turn-ledger.ts";

const RUN_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const PIPELINE_RUN_ID = "5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a";
const GIT_TIMEOUT_MS = 120_000;
const CAP = 1000;
const LONG_STDOUT = "x".repeat(8000);
const SESSION_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa7";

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
  const dir = await mkdtemp(`${tmpdir()}/osa-run-loop-token-cap-test-`);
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

/** A Claude-named process, so the turn's estimate goes through the Claude transcript reader. */
class ClaudeNamedAdapter extends FakeAdapter {
  override buildInvocation(req: TurnRequest): Invocation {
    return { command: "claude", args: [], env: {}, cwd: req.repoDir, stdin: req.prompt };
  }
}

function adapters(claudeAdapter: ProviderAdapter = new FakeAdapter("claude-code")) {
  return { "claude-code": claudeAdapter, "codex-cli": new FakeAdapter("codex-cli") };
}

function draft(overrides: { readonly turnIndex?: number; readonly role?: "executor" | "reviewer"; readonly artifactsRead?: readonly FileRef[]; readonly artifactsWritten?: readonly FileRef[] } = {}): HandoffRecord {
  return {
    schema_version: 1,
    run_id: RUN_ID,
    phase: 1,
    turn_index: overrides.turnIndex ?? 0,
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

/** A three-turn clean run (claude executor, codex executor, claude reviewer), the same shape as run-loop-scheduler.test.ts's. */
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
          turnIndex: 1,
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
          turnIndex: 2,
          role: "reviewer",
          artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "bar.txt", sha256: "a".repeat(64) }],
          artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: nextSpecSha256 }],
        }),
      );
    }
    return EXIT_OK;
  };
}

/** A scheduler that also records every usage figure it is given. */
function spyScheduler(tokenCap: number | undefined, recorded: number[]): Scheduler {
  const real = createScheduler({ limits: {}, ...(tokenCap !== undefined ? { tokenCap } : {}) });
  return {
    ...real,
    recordUsage: (tokens) => {
      recorded.push(tokens);
      real.recordUsage(tokens);
    },
  };
}

/** Runs `work` with the home directory (and so the Claude projects directory) pointed at `home`. */
async function withHome<T>(home: string, work: () => Promise<T>): Promise<T> {
  const saved = { HOME: process.env["HOME"], USERPROFILE: process.env["USERPROFILE"] };
  process.env["HOME"] = home;
  process.env["USERPROFILE"] = home;
  try {
    return await work();
  } finally {
    for (const key of ["HOME", "USERPROFILE"] as const) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function capDeps(scheduler: Scheduler, extra: Partial<RunDispatchDeps> = {}): RunDispatchDeps {
  return { adapters: adapters(), preflightFn: healthyPreflight, scheduler, maxRunTokens: CAP, ...extra };
}

const CAP_MESSAGE = `The run stopped before turn 1: the token cap of ${String(CAP)} was reached.`;

test("(a) maxRunTokens absent: the run finishes as before, with the same turns and ledger, and records no usage", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const artifacts = await looprArtifactRefs(dir);
    const calls: string[] = [];
    const recorded: number[] = [];
    const result: RunResult = await runDispatch(baseConfig(dir), {
      adapters: adapters(),
      runProcessFn: threeTurnProcess(dir, artifacts, calls),
      preflightFn: healthyPreflight,
      scheduler: spyScheduler(undefined, recorded),
    });
    assert.equal(result.ok, true, result.problems.join("; "));
    assert.equal(calls.length, 3);
    assert.deepEqual(result.turns.map((t) => t.turnIndex), [0, 1, 2]);
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(recorded, []);
    assert.deepEqual((await readTurnLedger(dir, RUN_ID))?.entries.map((e) => e.state), ["completed", "completed", "completed"]);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("(b) maxRunTokens set high enough: the run finishes as before, and each finished turn's estimate is recorded", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const artifacts = await looprArtifactRefs(dir);
    const calls: string[] = [];
    const recorded: number[] = [];
    const result = await runDispatch(baseConfig(dir), capDeps(spyScheduler(1_000_000, recorded), { runProcessFn: threeTurnProcess(dir, artifacts, calls), maxRunTokens: 1_000_000 }));
    assert.equal(result.ok, true, result.problems.join("; "));
    assert.equal(calls.length, 3);
    assert.deepEqual(result.turns.map((t) => t.turnIndex), [0, 1, 2]);
    assert.deepEqual(result.warnings, []);
    assert.equal(recorded.length, 3);
    assert.ok(recorded.every((tokens) => tokens > 0), `each turn should record a positive estimate, got ${recorded.join(",")}`);
    assert.equal((await readTurnLedger(dir, RUN_ID))?.entries.length, 3);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("(c) cap reached after turn 1: turn 2 is not started, writes no ledger entry, and the run stops with the cap message", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const artifacts = await looprArtifactRefs(dir);
    const calls: string[] = [];
    const inner = threeTurnProcess(dir, artifacts, calls);
    const runProcessFn: typeof runProcess = async (o) => ({ ...(await inner(o)), stdout: LONG_STDOUT });
    const result = await runDispatch(baseConfig(dir), capDeps(spyScheduler(CAP, []), { runProcessFn }));
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, ExitCode.RUN_HALTED);
    assert.deepEqual(result.problems, [CAP_MESSAGE]);
    assert.deepEqual(result.turns.map((t) => [t.turnIndex, t.status]), [[0, "completed"]]);
    assert.equal(calls.length, 1, "the refused turn must never reach its provider");
    const entries = (await readTurnLedger(dir, RUN_ID))?.entries ?? [];
    assert.deepEqual(entries.map((e) => e.turn_index), [0], "no ledger entry is written for the refused turn");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("(c2) the cap stop carries its own reason, the cap message, as stopReason", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const artifacts = await looprArtifactRefs(dir);
    const calls: string[] = [];
    const inner = threeTurnProcess(dir, artifacts, calls);
    const runProcessFn: typeof runProcess = async (o) => ({ ...(await inner(o)), stdout: LONG_STDOUT });
    const result = await runDispatch(baseConfig(dir), capDeps(spyScheduler(CAP, []), { runProcessFn }));
    assert.equal(result.stopReason, CAP_MESSAGE);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("(i) no cap set: a scheduler that reports the cap reached stops no turn, before or after its provider slot is granted", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const artifacts = await looprArtifactRefs(dir);
    const calls: string[] = [];
    const scheduler: Scheduler = { ...spyScheduler(undefined, []), capReached: () => true };
    const result = await runDispatch(baseConfig(dir), { adapters: adapters(), runProcessFn: threeTurnProcess(dir, artifacts, calls), preflightFn: healthyPreflight, scheduler });
    assert.equal(result.ok, true, result.problems.join("; "));
    assert.equal(calls.length, 3, "all three turns ran");
    assert.deepEqual(result.turns.map((t) => t.turnIndex), [0, 1, 2]);
    assert.deepEqual((await readTurnLedger(dir, RUN_ID))?.entries.map((e) => e.state), ["completed", "completed", "completed"]);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("(d) a turn already running when the cap is passed still finishes and is recorded; only the next turn is refused", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const artifacts = await looprArtifactRefs(dir);
    const calls: string[] = [];
    const recorded: number[] = [];
    const scheduler = spyScheduler(CAP, recorded);
    const inner = threeTurnProcess(dir, artifacts, calls);
    const runProcessFn: typeof runProcess = async (o) => {
      if (calls.length === 0) scheduler.recordUsage(CAP * 5);
      return inner(o);
    };
    const result = await runDispatch(baseConfig(dir), capDeps(scheduler, { runProcessFn }));
    assert.equal(result.ok, false);
    assert.deepEqual(result.problems, [CAP_MESSAGE]);
    assert.deepEqual(result.turns.map((t) => [t.turnIndex, t.status]), [[0, "completed"]]);
    assert.equal(calls.length, 1);
    const entries = (await readTurnLedger(dir, RUN_ID))?.entries ?? [];
    assert.deepEqual(entries.map((e) => [e.turn_index, e.state]), [[0, "completed"]]);
    assert.equal(recorded.length, 2, "the usage recorded during the turn, then the turn's own estimate");
    assert.ok(recorded[1] !== undefined && recorded[1] > 0);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("(e) a turn whose token estimate cannot be measured adds one warning and records no number for it", async () => {
  const dir = await freshRepoWithSpec();
  const home = await mkdtemp(`${tmpdir()}/osa-token-cap-home-`);
  try {
    // The Claude transcript the estimate reads is a directory, so it cannot be read: the estimate for a Claude turn is unavailable.
    await mkdir(`${home}/.claude/projects/proj/${SESSION_ID}.jsonl`, { recursive: true });
    const artifacts = await looprArtifactRefs(dir);
    const calls: string[] = [];
    const inner = threeTurnProcess(dir, artifacts, calls);
    const runProcessFn: typeof runProcess = async (o) => {
      const raw = await inner(o);
      return o.command === "claude" ? { ...raw, stdout: JSON.stringify({ session_id: SESSION_ID }) } : raw;
    };
    const recorded: number[] = [];
    const result = await withHome(home, () =>
      runDispatch(baseConfig(dir), capDeps(spyScheduler(1_000_000, recorded), { adapters: adapters(new ClaudeNamedAdapter("claude-code")), runProcessFn, maxRunTokens: 1_000_000 })),
    );
    assert.equal(result.ok, true, result.problems.join("; "));
    assert.equal(calls.length, 3);
    const unmeasured = result.warnings.filter((w) => w.includes("could not be measured"));
    assert.deepEqual(unmeasured, [
      "Token usage for turn 0 could not be measured, so the run token cap may not hold.",
      "Token usage for turn 2 could not be measured, so the run token cap may not hold.",
    ]);
    assert.equal(recorded.length, 1, "only the codex turn has a measurable estimate");
    assert.ok(recorded[0] !== undefined && recorded[0] > 0);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("(g) a retry is a new turn and is refused the same way: the missing hand-over retry is not started once the cap is reached", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const scheduler = spyScheduler(CAP, []);
    const calls: string[] = [];
    const runProcessFn: typeof runProcess = async () => {
      calls.push("turn");
      scheduler.recordUsage(CAP * 2);
      return { ...EXIT_OK, stdout: LONG_STDOUT };
    };
    const result = await runDispatch(baseConfig(dir), capDeps(scheduler, { runProcessFn }));
    assert.equal(calls.length, 1, "the first attempt ends without a hand-over record; its retry must not start");
    assert.equal(result.ok, false);
    assert.deepEqual(result.problems, [CAP_MESSAGE]);
    const entries = (await readTurnLedger(dir, RUN_ID))?.entries ?? [];
    assert.deepEqual(entries.map((e) => e.turn_index), [0]);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("(h) a fallback is a new turn and is refused the same way: a cli_missing builder failure does not start the backup attempt once the cap is reached", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const scheduler = createScheduler({ limits: { "claude-code": 1, "codex-cli": 1 }, tokenCap: CAP });
    const calls: string[] = [];
    const cliMissing: RawInvocationResult = { exitCode: null, signal: null, stdout: "", stderr: "spawn fake-cli ENOENT", durationMs: 1, timedOut: false };
    const runProcessFn: typeof runProcess = async () => {
      calls.push("turn");
      if (calls.length === 1) await commitFile(dir, "foo.txt", "v1\n", "failed attempt");
      scheduler.recordUsage(CAP * 2);
      return cliMissing;
    };
    const result = await runDispatch(baseConfig(dir), capDeps(scheduler, { runProcessFn, fallback: "auto" }));
    assert.equal(calls.length, 1, "the backup attempt must not start");
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, ExitCode.RUN_HALTED);
    assert.deepEqual(result.problems, [CAP_MESSAGE]);
    assert.equal((await git(dir, ["log", "-1", "--format=%s"])).trim(), "failed attempt", "a refused backup must not reset the failed attempt's commit");
    const entries = (await readTurnLedger(dir, RUN_ID))?.entries ?? [];
    assert.deepEqual(entries.map((e) => e.turn_index), [0], "no ledger entry is written for the refused backup turn");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

/** Pipeline run with a build of one phase, as run-loop-scheduler.test.ts does; the dispatch is faked and records the deps it receives. */
function pipelineDeps(repoDir: string, extra: Partial<OsaDeps>): OsaDeps {
  return {
    events: new MemoryEventSink(PIPELINE_RUN_ID),
    io: { show: () => undefined, choose: () => Promise.resolve("lock"), edit: () => Promise.resolve() },
    interactive: true,
    runId: PIPELINE_RUN_ID,
    config: OsaConfig.parse({ tests: { command: [process.execPath, "-e", "console.log('# pass 1')"] }, agents: { application: false }, memory: { global: { capture: false, reuse: { enabled: false } } } }),
    textCall: fakeModel().call,
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
    ...extra,
  };
}

const PIPELINE_OPTS = (repoDir: string) => ({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false });

// The cap is large enough that the spec stage's own (fake) text calls stay under it: those calls now count too, and this test is about the build stage.
const WIRING_CAP = 1_000_000;
test("(f) pipeline wiring: providers.maxRunTokens reaches the run's scheduler as its cap and the dispatch it runs with", async () => {
  const seen: { maxRunTokens: number | undefined; capped: boolean | undefined }[] = [];
  const dispatch = async (rc: RunConfig, deps?: RunDispatchDeps): Promise<RunResult> => {
    deps?.scheduler?.recordUsage(WIRING_CAP);
    seen.push({ maxRunTokens: deps?.maxRunTokens, capped: deps?.scheduler?.capReached() });
    const specDir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
    await mkdir(`${rc.repo_dir}/${specDir}`, { recursive: true });
    await writeFile(rc.is_final_phase ? `${rc.repo_dir}/BUILD_COMPLETE.md` : `${rc.repo_dir}/${specDir}PHASE_${String(rc.phase + 1)}_SPEC.md`, "next\n", "utf8");
    return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
  };
  const repoDir = await tempGitRepo();
  const withCap = OsaConfig.parse({ providers: { maxRunTokens: WIRING_CAP }, tests: { command: [process.execPath, "-e", "console.log('# pass 1')"] }, agents: { application: false }, memory: { global: { capture: false, reuse: { enabled: false } } } });
  await runOsaCommand(PIPELINE_OPTS(repoDir), pipelineDeps(repoDir, { config: withCap, drive: { runDispatchFn: dispatch } }));
  assert.ok(seen.length >= 1, "the fake dispatch should have run");
  assert.deepEqual(seen[0], { maxRunTokens: WIRING_CAP, capped: true });

  seen.length = 0;
  const uncapped = await tempGitRepo();
  await runOsaCommand(PIPELINE_OPTS(uncapped), pipelineDeps(uncapped, { drive: { runDispatchFn: dispatch } }));
  assert.ok(seen.length >= 1, "the fake dispatch should have run");
  assert.deepEqual(seen[0], { maxRunTokens: undefined, capped: false });
});
