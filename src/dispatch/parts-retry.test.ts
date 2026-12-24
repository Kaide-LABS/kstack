// A failed part is run again once in its kept worktree (SW reliability): the other part keeps its result, a second failure fails the phase with both
// reasons, and cancellation and tests-not-passed parts are never retried blindly. Fake providers and fake processes only; the helpers
// are those of parts-limits.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ExitCode, InternalError, TurnTimeoutError } from "../domain/errors.ts";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import { writeHandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../domain/run.ts";
import { RunConfig as RunConfigSchema } from "../domain/run.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import { runCancelScope, runProcess } from "../util/exec.ts";
import { sha256File } from "../util/hash.ts";
import { handoffPath } from "../util/paths.ts";
import { readPartsIndex } from "./parts-index.ts";
import { runPart, type PartRunInput } from "./parts-run.ts";
import { retryableCause, runParts, type PartsRunDeps, type PartsRunInput } from "./parts-swarm.ts";
import { runDispatch, type RunDispatchDeps, type RunResult } from "./run-loop.ts";
import { createScheduler } from "./scheduler.ts";
import { buildTakeoverNote, TAKEOVER_NOTE_MAX_CHARS, type TakeoverFacts } from "./takeover-note.ts";
import { readTurnLedger } from "./turn-ledger.ts";
import { readWorktreeRegistry } from "./worktree-registry.ts";

const GIT_TIMEOUT_MS = 120_000;
const OSA_RUN = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";
const RUN_A = "3fa85f64-5717-4562-b3fc-2c963f66afa1";
const RUN_B = "3fa85f64-5717-4562-b3fc-2c963f66afa2";
const RUN_C = "3fa85f64-5717-4562-b3fc-2c963f66afa3";
const RUN_D = "3fa85f64-5717-4562-b3fc-2c963f66afa4";
const TEMPLATE_RUN = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const CAP = 1000;
/** The run-wide cap of the cap tests: each turn is sized in tokens against it (see `sized`). */
const PART_CAP = 10_000;
/** One ordinary turn in the cap tests: two turns of one part stay under PART_CAP, three turns of two parts pass it. */
const TURN_TOKENS = 3_400;
const MAX_NOTE_CHARS = TAKEOVER_NOTE_MAX_CHARS;
const TAKEOVER_SENTENCE = "Their work is still in the working tree. Check it before you keep it, then finish your own part.";
const LONG_STDOUT = "x".repeat(8000);
const RUN_IDS: Readonly<Record<string, string>> = { "p1-a": RUN_A, "p1-b": RUN_B, "p1-c": RUN_C, "p1-d": RUN_D };
type PartSpec = { readonly letter: "A" | "B" | "C" | "D"; readonly phaseRunId: string };
const PARTS: readonly PartSpec[] = [
  { letter: "A", phaseRunId: RUN_A },
  { letter: "B", phaseRunId: RUN_B },
];
const PARTS3: readonly PartSpec[] = [...PARTS, { letter: "C", phaseRunId: RUN_C }];
const PARTS4: readonly PartSpec[] = [...PARTS3, { letter: "D", phaseRunId: RUN_D }];
const EXIT_OK: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
const RATE_LIMIT: RawInvocationResult = { exitCode: 1, signal: null, stdout: "", stderr: "rate limit reached for this account", durationMs: 1, timedOut: false };
const BOOM: RawInvocationResult = { exitCode: 1, signal: null, stdout: "", stderr: "boom", durationMs: 1, timedOut: false };

const TEMPLATE: RunConfig = RunConfigSchema.parse({
  run_id: TEMPLATE_RUN,
  repo_dir: "/template/unused",
  executor_providers: ["claude-code", "codex-cli"],
  turn_timeout_ms: 60_000,
  phase: 1,
  spec_path: "PHASE_1_SPEC.md",
  baby_prd_path: "baby_prd.md",
  context_path: "context.md",
});

/** Every builder turn of every part needs claude-code, so a limit of one really queues the parts. */
const ONE_SEAT: RunConfig = RunConfigSchema.parse({ ...TEMPLATE, role_pins: { "codex-cli": "reviewer" } });

const PAIR_LIMITS = { "claude-code": 1, "codex-cli": 1 } as const;
const OPEN_LIMITS = { "claude-code": 2, "codex-cli": 2 } as const;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Polls `check` until it is true. A poll reads a ledger, and a ledger rename on Windows fails while a reader holds the file, so a poll that is too
 * frequent can hold a writer off for its whole retry (`renameWithRetry`); the pace is set per wait.
 */
async function until(check: () => Promise<boolean>, what: string, pollMs = 10): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(pollMs);
  }
}

/** Resolves once `parties` have arrived, or after `waitMs`, whichever is first. */
function barrier(parties: number, waitMs: number) {
  let arrived = 0;
  let open: () => void = () => undefined;
  const all = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    arrive(): void {
      arrived += 1;
      if (arrived >= parties) open();
    },
    wait(): Promise<void> {
      return Promise.race([all, sleep(waitMs)]);
    },
  };
}

async function completedTurns(worktree: string): Promise<number> {
  return ((await readTurnLedger(worktree, OSA_RUN))?.entries ?? []).filter((e) => e.state === "completed").length;
}

/**
 * The parts index's state per part name. The index keeps entries in the order the parts first recorded themselves, and two parts started together
 * race for that, so the entries are compared by name.
 */
async function indexStates(repoDir: string): Promise<Record<string, string>> {
  const entries = (await readPartsIndex(repoDir, OSA_RUN))?.entries ?? [];
  return Object.fromEntries(entries.map((e) => [e.name, e.state]));
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ command: "git", args, cwd, timeoutMs: GIT_TIMEOUT_MS });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed (exit ${String(result.exitCode)}): ${result.stderr}`);
  return result.stdout;
}

async function commitFile(dir: string, relPath: string, content: string, message: string): Promise<void> {
  await writeFile(join(dir, relPath), content, "utf8");
  await git(dir, ["add", relPath]);
  await git(dir, ["commit", "--quiet", "-m", message]);
}

async function makeRepo(): Promise<{ repoDir: string; baseSha: string; rootDir: string }> {
  // The real path: macOS temp folders sit behind a symlink (/var -> /private/var) and Windows may give short names; git reports the real one.
  const repoDir = await realpath(await mkdtemp(join(tmpdir(), "osa-parts-limits-repo-")));
  const rootDir = await realpath(await mkdtemp(join(tmpdir(), "osa-parts-limits-root-")));
  await git(repoDir, ["init", "--quiet", "-b", "main"]);
  await git(repoDir, ["config", "user.email", "test@example.com"]);
  await git(repoDir, ["config", "user.name", "Test"]);
  await commitFile(repoDir, "PHASE_1_SPEC.md", "spec content\n", "add spec");
  await commitFile(repoDir, "baby_prd.md", "baby prd content\n", "add baby_prd.md");
  await commitFile(repoDir, "context.md", "context content\n", "add context.md");
  return { repoDir, baseSha: (await git(repoDir, ["rev-parse", "HEAD"])).trim(), rootDir };
}

async function cleanup(...dirs: string[]): Promise<void> {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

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
    return { command: "fake-cli", args: [req.provider], env: {}, cwd: req.repoDir, stdin: req.prompt };
  }
  interpretResult(raw: RawInvocationResult): TurnOutcome {
    if (raw.timedOut) return { ok: false, record: null, failure: new TurnTimeoutError("fake-cli timed out") };
    if (raw.exitCode !== 0) return { ok: false, record: null, failure: new InternalError(raw.stderr || "fake-cli failed") };
    return { ok: true, record: null, failure: null };
  }
}

function adapters(): Partial<Record<ProviderId, ProviderAdapter>> {
  return { "claude-code": new FakeAdapter("claude-code"), "codex-cli": new FakeAdapter("codex-cli") };
}

function draft(runId: string, reads: readonly FileRef[], written: readonly FileRef[]): HandoffRecord {
  return {
    schema_version: 1,
    run_id: runId,
    phase: 1,
    turn_index: 0,
    role: "executor",
    provider: "claude-code",
    model_tier: "high-volume-low-effort",
    started_at: "2026-08-16T10:00:00Z",
    completed_at: "2026-08-16T10:05:00Z",
    repo: { branch: "placeholder", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: ["1".repeat(40)] },
    spec_ref: { path: "PLACEHOLDER.md", sha256: "0".repeat(64) },
    artifacts_read: [...reads],
    artifacts_written: [...written],
    status: "completed",
    work_done: "did work",
    next_steps: [],
    open_questions: [],
    halt: null,
  };
}

interface TurnCtx {
  readonly part: string;
  readonly provider: ProviderId;
  /** The attempt's index within this worktree (0 for the first process a part starts). */
  readonly n: number;
  readonly cwd: string;
  readonly prompt: string;
}

type Ok = (stdout?: string) => Promise<RawInvocationResult>;
type Script = (ctx: TurnCtx, ok: Ok) => Promise<RawInvocationResult>;

interface Harness {
  readonly runProcessFn: typeof runProcess;
  readonly log: readonly TurnCtx[];
  /** The most provider processes of one provider that were running at once. */
  readonly peak: (provider: ProviderId) => number;
}

/**
 * A fake provider process: `script` decides the outcome; `ok()` commits one file in the worktree and writes the turn's handoff record, the same
 * shape the continuity checks accept in run-loop-takeover.test.ts. The provider is passed as the invocation's argument.
 */
function harness(runIdOf: (part: string) => string, script: Script = (_ctx, ok) => ok()): Harness {
  const counts = new Map<string, number>();
  const lastWritten = new Map<string, FileRef>();
  const log: TurnCtx[] = [];
  const inFlight = new Map<ProviderId, number>();
  const peaks = new Map<ProviderId, number>();
  const runProcessFn: typeof runProcess = async (o) => {
    const part = basename(o.cwd);
    const provider = o.args[0] as ProviderId;
    const n = counts.get(o.cwd) ?? 0;
    counts.set(o.cwd, n + 1);
    const ctx: TurnCtx = { part, provider, n, cwd: o.cwd, prompt: o.stdin ?? "" };
    log.push(ctx);
    const running = (inFlight.get(provider) ?? 0) + 1;
    inFlight.set(provider, running);
    peaks.set(provider, Math.max(peaks.get(provider) ?? 0, running));
    try {
      const ok: Ok = async (stdout) => {
        const file = `${part}-${String(n)}.txt`;
        await commitFile(o.cwd, file, `${String(n)}\n`, `${part} turn ${String(n)}`);
        const written: FileRef = { path: file, sha256: "a".repeat(64) };
        const reads: FileRef[] = [
          { path: "baby_prd.md", sha256: await sha256File(join(o.cwd, "baby_prd.md")) },
          { path: "context.md", sha256: await sha256File(join(o.cwd, "context.md")) },
          { path: "PHASE_1_SPEC.md", sha256: await sha256File(join(o.cwd, "PHASE_1_SPEC.md")) },
        ];
        const prev = lastWritten.get(o.cwd);
        await writeHandoffRecord(handoffPath(o.cwd, runIdOf(part), 1, n, "executor", provider), draft(runIdOf(part), prev ? [...reads, prev] : reads, [written]));
        lastWritten.set(o.cwd, written);
        return stdout === undefined ? EXIT_OK : { ...EXIT_OK, stdout };
      };
      return await script(ctx, ok);
    } finally {
      inFlight.set(provider, (inFlight.get(provider) ?? 1) - 1);
    }
  };
  return { runProcessFn, log, peak: (provider) => peaks.get(provider) ?? 0 };
}

function swarmInput(repoDir: string, baseSha: string, rootDir: string, overrides: Partial<PartsRunInput> = {}): PartsRunInput {
  return { repoDir, osaRunId: OSA_RUN, phase: 1, baseSha, baseConfig: TEMPLATE, worktreeRoot: join(rootDir, "worktrees"), parts: PARTS, secondPass: "always", ...overrides };
}

function swarmDeps(h: Harness, overrides: Partial<PartsRunDeps> = {}): PartsRunDeps {
  return {
    limits: PAIR_LIMITS,
    dispatchDeps: { adapters: adapters(), runProcessFn: h.runProcessFn, preflightFn: healthyPreflight, sleepFn: () => Promise.resolve(), networkRetryDelaysMs: [] },
    ...overrides,
  };
}

function recordingEvents(): { readonly sink: NonNullable<PartsRunDeps["events"]>; readonly emitted: { readonly event: string; readonly data: Readonly<Record<string, unknown>> | undefined }[] } {
  const emitted: { event: string; data: Readonly<Record<string, unknown>> | undefined }[] = [];
  return { sink: { emit: (event, data) => { emitted.push({ event, data }); return Promise.resolve(); } }, emitted };
}

test("a part that fails once is run again in its kept worktree: the phase is built, the other part keeps its result, and part_retried records why", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const events = recordingEvents();
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => (ctx.part === "p1-a" && ctx.n === 0 ? BOOM : ok()));
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS, events: events.sink }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    assert.equal(out.halted, false);
    assert.equal(out.parts[0]?.retry?.recovered, true);
    assert.equal(out.parts[1]?.retry, undefined, "the other part was not retried");
    assert.equal(h.log.filter((c) => c.part === "p1-b").length, 2, "the other part's own turns ran once each");
    assert.equal(h.log.filter((c) => c.part === "p1-a").length, 3, "the failed turn, its retry and the second slot");
    const retried = events.emitted.filter((e) => e.event === "part_retried");
    assert.equal(retried.length, 1);
    assert.equal(retried[0]?.data?.["part"], "p1-a");
    assert.match(String(retried[0]?.data?.["cause"]), /provider failed/);
    assert.deepEqual(await indexStates(repoDir), { "p1-a": "built", "p1-b": "built" });
    assert.equal((await git(repoDir, ["rev-parse", "HEAD"])).trim(), baseSha, "nothing was merged here");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a part whose hand-over record is invalid twice in its turn is failed by the turn, then retried once by the part and finishes", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const events = recordingEvents();
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      const raw = await ok();
      if (ctx.part === "p1-a" && ctx.n < 2) {
        const path = handoffPath(ctx.cwd, RUN_A, 1, ctx.n, "executor", ctx.provider);
        const record = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
        delete record["halt"];
        await writeFile(path, JSON.stringify(record), "utf8");
      }
      return raw;
    });
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS, events: events.sink }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"], out.reason ?? "");
    assert.match(String(events.emitted.find((e) => e.event === "part_retried")?.data?.["cause"]), /hand-over record/);
    const repairAsk = h.log.find((c) => c.part === "p1-a" && c.n === 1);
    assert.match(repairAsk?.prompt ?? "", /RETRY NOTICE: your prior attempt wrote a hand-over record that OSA could not accept/);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a part that fails twice fails the phase with both reasons, is never run a third time, and keeps its worktree; the other part stays built", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => (ctx.part === "p1-a" ? { ...BOOM, stderr: `boom number ${String(ctx.n)}` } : ok()));
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS }));
    assert.deepEqual(out.parts.map((p) => p.state), ["failed", "built"]);
    assert.equal(h.log.filter((c) => c.part === "p1-a").length, 2, "one turn and one retry, no more");
    assert.equal(out.halted, true);
    assert.equal(out.resumable, false);
    assert.match(out.reason ?? "", /Part p1-a failed/);
    assert.match(out.reason ?? "", /provider stopped with an error/, "the retry's reason is named");
    assert.match(out.reason ?? "", /had already failed once and was run again: .*provider stopped with an error/, "the first failure's reason is named too");
    assert.equal(out.parts[0]?.retry?.recovered, false);
    assert.ok(out.parts[0]?.worktreePath !== null && existsSync(out.parts[0]?.worktreePath ?? ""), "the worktree is kept");
    assert.deepEqual(await indexStates(repoDir), { "p1-a": "failed", "p1-b": "built" });
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("retryableCause: a part that ended on tests, acceptance, continuity or boundary is not retried; a hand-over, provider or timeout failure is", () => {
  const part = (exitCode: number) => ({ state: "failed" as const, worktreePath: "/w", runResult: { ok: false, exitCode, turns: [], halt: null, problems: ["x"], warnings: [] } as RunResult });
  for (const code of [ExitCode.TESTS_NOT_PASSED, ExitCode.ACCEPTANCE_INCOMPLETE, ExitCode.CONTINUITY_FAILED, ExitCode.BOUNDARY_VIOLATION, ExitCode.ISOLATION_LEAK, ExitCode.LIGHT_RISK_STOP, ExitCode.AC_MAPPING_INCOMPLETE]) {
    assert.equal(retryableCause(part(code)), null, `exit code ${String(code)}`);
  }
  for (const code of [ExitCode.RELAY_SCHEMA_INVALID, ExitCode.TURN_TIMEOUT, ExitCode.INTERNAL]) {
    assert.notEqual(retryableCause(part(code)), null, `exit code ${String(code)}`);
  }
  assert.equal(retryableCause({ state: "built", worktreePath: "/w", runResult: null }), null);
  assert.equal(retryableCause({ state: "stopped", worktreePath: "/w", runResult: null }), null);
  assert.equal(retryableCause({ state: "failed", worktreePath: null, runResult: null }), null, "no worktree, nothing to run again in");
});

test("cancelling while the retry runs kills it, stops the part, and starts nothing more", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const controller = new AbortController();
    const retryRunning = barrier(1, 60_000);
    const killed: RawInvocationResult[] = [];
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      if (ctx.part === "p1-b") return ok();
      if (ctx.n === 0) return BOOM;
      retryRunning.arrive();
      const raw = await runProcess({ command: process.execPath, args: ["-e", "setTimeout(() => {}, 60000)"], cwd: ctx.cwd, timeoutMs: 60_000 });
      killed.push(raw);
      return raw;
    });
    const run = runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS, signal: controller.signal }));
    await retryRunning.wait();
    await sleep(150);
    controller.abort();
    const out = await run;
    assert.equal(out.parts[0]?.state, "stopped");
    assert.equal(killed.length, 1);
    assert.equal(h.log.filter((c) => c.part === "p1-a").length, 2, "no third run after the cancel");
    assert.match(out.reason ?? "", /cancelled/);
    assert.equal(out.halted, true);
    assert.equal((await indexStates(repoDir))["p1-a"], "stopped");
    assert.notEqual(out.parts[1]?.state, "failed");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

