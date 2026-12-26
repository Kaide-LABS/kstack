// SW2 step 5b: a builder attempt whose provider fails with cli_missing, auth or rate_limit is retried once on a backup provider from the pool
// when providers.fallback is "auto". Fake providers and fake processes only: no real provider CLI is spawned.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { InternalError, TurnTimeoutError } from "../domain/errors.ts";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import { writeHandoffRecord } from "../domain/relay.ts";
import type { ProcessStop, ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../domain/run.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import { MemoryEventSink } from "../osa/events.ts";
import { withLiveContext } from "./live-turn.ts";
import { runProcess } from "../util/exec.ts";
import { sha256File } from "../util/hash.ts";
import { handoffPath, toRepoRelPosix } from "../util/paths.ts";
import { revParse } from "../verify/git.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import type { TurnPlan } from "./plan.ts";
import type { RunResult } from "./run-loop.ts";
import { runDispatch, slotsWithSpentRetry } from "./run-loop.ts";
import { createScheduler } from "./scheduler.ts";
import { planTurnResumeFromLedger } from "./turn-resume.ts";
import type { TurnLedgerEntry } from "./turn-ledger.ts";
import { readTurnLedger, upsertTurnLedgerEntry } from "./turn-ledger.ts";

const RUN_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const GIT_TIMEOUT_MS = 120_000;
const SESSION_FAILED = "00000000-0000-4000-8000-0000000000a1";
const SESSION_CUT_OFF = "00000000-0000-4000-8000-0000000000b2";

const EXIT_OK: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
const CLI_MISSING: RawInvocationResult = { exitCode: null, signal: null, stdout: "", stderr: "spawn fake-cli ENOENT", durationMs: 1, timedOut: false };
const AUTH: RawInvocationResult = { exitCode: 1, signal: null, stdout: "", stderr: "401 Unauthorized", durationMs: 1, timedOut: false };
const RATE_LIMIT: RawInvocationResult = { exitCode: 1, signal: null, stdout: "", stderr: "429 Too Many Requests: usage limit reached", durationMs: 1, timedOut: false };
const NETWORK: RawInvocationResult = { exitCode: 1, signal: null, stdout: "", stderr: "getaddrinfo ENOTFOUND api.anthropic.com", durationMs: 1, timedOut: false };
const TIMEOUT: RawInvocationResult = { exitCode: null, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: true };
const STALL: ProcessStop = { reason: "stall", startedAt: 0, stoppedAt: 600_001, stallMs: 600_000, ceilingMs: 7_200_000, lastActivity: null, probeErrors: [] };
const STALLED: RawInvocationResult = { exitCode: null, signal: "SIGTERM", stdout: "", stderr: "", durationMs: 1, timedOut: true, stop: STALL };
const MALFORMED: RawInvocationResult = { exitCode: 0, signal: null, stdout: "<<<not a hand-over>>>", stderr: "", durationMs: 1, timedOut: false };

const PAIR = { "claude-code": 1, "codex-cli": 1 } as const;

/** Decides how one attempt's provider process ends: the failure to return, or null for a turn that succeeds. `earlier` are the attempts before it. */
type Inject = (req: TurnRequest, earlier: readonly TurnRequest[]) => RawInvocationResult | null;

interface World {
  lastReq: TurnRequest | null;
  executorsDone: number;
  readonly calls: TurnRequest[];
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
  const dir = await mkdtemp(`${tmpdir()}/osa-run-loop-fallback-test-`);
  await git(dir, ["init", "--quiet", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test"]);
  await commitFile(dir, "PHASE_1_SPEC.md", "spec content\n", "add spec");
  await commitFile(dir, "baby_prd.md", "baby prd content\n", "add baby_prd.md");
  await commitFile(dir, "context.md", "context content\n", "add context.md");
  await commitFile(dir, "foo.txt", "v0\n", "add foo.txt");
  return dir;
}

async function cleanup(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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

/** The fake provider: it records the request it was built for, so the fake process knows which attempt it is serving. */
class ProviderFake implements ProviderAdapter {
  readonly id: ProviderId;
  readonly world: World;
  constructor(id: ProviderId, world: World) {
    this.id = id;
    this.world = world;
  }
  preflight(): Promise<PreflightReport> {
    return Promise.resolve({ provider: this.id, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] });
  }
  resolveEffort(): string {
    return "low";
  }
  buildInvocation(req: TurnRequest): Invocation {
    this.world.lastReq = req;
    return { command: "fake-cli", args: [], env: {}, cwd: req.repoDir, stdin: req.prompt };
  }
  interpretResult(raw: RawInvocationResult): TurnOutcome {
    if (raw.timedOut) return { ok: false, record: null, failure: new TurnTimeoutError("fake-cli timed out") };
    if (raw.exitCode !== 0) return { ok: false, record: null, failure: new InternalError(raw.stderr || "fake-cli failed") };
    if (raw.stdout !== "") return { ok: false, record: null, failure: new InternalError("fake-cli reply is not a hand-over") };
    return { ok: true, record: null, failure: null };
  }
}

/** A turn that succeeds: the executor writes foo.txt then bar.txt, the reviewer writes PHASE_2_SPEC.md (the same chain as run-loop-scheduler.test.ts). */
async function succeed(dir: string, world: World, req: TurnRequest): Promise<void> {
  const refs = {
    babyPrd: { path: "baby_prd.md", sha256: await sha256File(`${dir}/baby_prd.md`) },
    context: { path: "context.md", sha256: await sha256File(`${dir}/context.md`) },
    spec: { path: "PHASE_1_SPEC.md", sha256: await sha256File(`${dir}/PHASE_1_SPEC.md`) },
  };
  const foo: FileRef = { path: "foo.txt", sha256: "a".repeat(64) };
  const bar: FileRef = { path: "bar.txt", sha256: "a".repeat(64) };
  const handoff = handoffPath(dir, RUN_ID, 1, req.turnIndex, req.archetype, req.provider);
  if (req.archetype === "reviewer") {
    await commitFile(dir, "PHASE_2_SPEC.md", "phase 2 spec content\n", "reviewer turn");
    const nextSpec: FileRef = { path: "PHASE_2_SPEC.md", sha256: await sha256File(`${dir}/PHASE_2_SPEC.md`) };
    await writeHandoffRecord(handoff, draft({ role: "reviewer", artifactsRead: [refs.babyPrd, refs.context, refs.spec, bar], artifactsWritten: [nextSpec] }));
    return;
  }
  if (world.executorsDone === 0) {
    await commitFile(dir, "foo.txt", "v1\n", "executor turn");
    world.executorsDone = 1;
    await writeHandoffRecord(handoff, draft({ artifactsRead: [refs.babyPrd, refs.context, refs.spec], artifactsWritten: [foo] }));
    return;
  }
  await commitFile(dir, "bar.txt", "v1\n", "executor turn");
  world.executorsDone = 2;
  await writeHandoffRecord(handoff, draft({ artifactsRead: [refs.babyPrd, refs.context, refs.spec, foo], artifactsWritten: [bar] }));
}

/** Runs one dispatch with fake providers for every provider in `limits` (also the scheduler's pool), and returns its result, its calls and its ledger. */
async function dispatch(
  dir: string,
  limits: Partial<Record<ProviderId, number>>,
  fallback: "off" | "auto",
  inject: Inject,
  more: Partial<RunConfig> = {},
): Promise<{ result: RunResult; calls: TurnRequest[]; ledger: TurnLedgerEntry[] }> {
  const world: World = { lastReq: null, executorsDone: 0, calls: [] };
  const adapters: Partial<Record<ProviderId, ProviderAdapter>> = {};
  for (const id of Object.keys(limits) as ProviderId[]) adapters[id] = new ProviderFake(id, world);
  const runProcessFn: typeof runProcess = async () => {
    const req = world.lastReq as TurnRequest;
    const earlier = [...world.calls];
    world.calls.push(req);
    const failure = inject(req, earlier);
    if (failure !== null) return failure;
    await succeed(dir, world, req);
    return EXIT_OK;
  };
  const result = await runDispatch({ ...baseConfig(dir), ...more }, {
    adapters,
    runProcessFn,
    preflightFn: healthyPreflight,
    scheduler: createScheduler({ limits }),
    fallback,
    sleepFn: () => Promise.resolve(),
    networkRetryDelaysMs: [],
  });
  return { result, calls: world.calls, ledger: (await readTurnLedger(dir, RUN_ID))?.entries ?? [] };
}

/** Fails the first attempt on `provider` with `raw`; every later attempt succeeds. */
function failFirstOn(provider: ProviderId, raw: RawInvocationResult): Inject {
  return (req, earlier) => (req.provider === provider && !earlier.some((c) => c.provider === provider) ? raw : null);
}

/** The (turn index, provider) of each attempt, in order. */
function callsOf(calls: readonly TurnRequest[]): [number, ProviderId][] {
  return calls.map((c) => [c.turnIndex, c.provider]);
}

function attemptEntry(
  dir: string,
  o: { turn_index: number; slot_index: number; provider: ProviderId; session: string; state: TurnLedgerEntry["state"]; failure_kind: string | null; head: string; started_at: string },
): TurnLedgerEntry {
  return {
    phase: 1,
    phase_run_id: RUN_ID,
    turn_index: o.turn_index,
    slot_index: o.slot_index,
    archetype: "executor",
    provider: o.provider,
    session: { support: "caller-chosen", id: o.session, mode: "create" },
    state: o.state,
    head_before: o.head,
    commits: [],
    handoff_path: toRepoRelPosix(dir, handoffPath(dir, RUN_ID, 1, o.turn_index, "executor", o.provider)),
    failure_kind: o.failure_kind,
    started_at: o.started_at,
    ended_at: o.state === "started" ? null : o.started_at,
  };
}

test("fallback off: a cli_missing builder failure is not retried on a backup provider", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const { result, calls } = await dispatch(dir, { "claude-code": 1, "codex-cli": 1 }, "off", failFirstOn("claude-code", CLI_MISSING));
    assert.equal(result.ok, false);
    assert.deepEqual(callsOf(calls), [[0, "claude-code"]]);
  } finally {
    await cleanup(dir);
  }
});

test("fallback auto: a cli_missing builder failure is retried once on the backup, as a new turn index in the same slot", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const { result, calls, ledger } = await dispatch(dir, { ...PAIR }, "auto", failFirstOn("claude-code", CLI_MISSING));
    assert.equal(result.ok, true, result.problems.join("; "));
    assert.deepEqual(callsOf(calls), [
      [0, "claude-code"],
      [1, "codex-cli"],
      [2, "codex-cli"],
      [3, "claude-code"],
    ]);
    const backup = ledger.find((e) => e.turn_index === 1);
    assert.equal(backup?.provider, "codex-cli");
    assert.equal(backup?.slot_index, 0, "the fallback keeps the slot of the attempt it replaces");
    assert.equal(backup?.state, "completed");
  } finally {
    await cleanup(dir);
  }
});

test("fallback auto: the backup runs on the model the settings name for it, not on its tool's own default, and the warning names it", async (t) => {
  const dir = await freshRepoWithSpec();
  t.after(() => cleanup(dir));
  const { result, calls } = await dispatch(dir, { ...PAIR }, "auto", failFirstOn("claude-code", CLI_MISSING), { backup_models: Object.fromEntries(Object.keys(PAIR).map((p) => [p, `${p}-cheap`])) });
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  const backup = calls[1] as TurnRequest;
  assert.equal(backup.modelOverride, `${backup.provider}-cheap`);
  assert.ok(result.warnings.some((w) => w.includes(`run again on ${backup.provider} (${backup.provider}-cheap) as turn`)), result.warnings.join("\n"));
});

test("fallback auto: the failed attempt stays in the ledger as failed, with failure_kind cli_missing", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const { ledger } = await dispatch(dir, { ...PAIR }, "auto", failFirstOn("claude-code", CLI_MISSING));
    const failed = ledger.find((e) => e.turn_index === 0);
    assert.equal(failed?.provider, "claude-code");
    assert.equal(failed?.slot_index, 0);
    assert.equal(failed?.state, "failed");
    assert.equal(failed?.failure_kind, "cli_missing");
  } finally {
    await cleanup(dir);
  }
});

test("fallback auto: auth and rate_limit failures trigger the same single fallback", async () => {
  const cases: readonly [string, RawInvocationResult][] = [
    ["auth", AUTH],
    ["rate_limit", RATE_LIMIT],
  ];
  for (const [kind, raw] of cases) {
    const dir = await freshRepoWithSpec();
    try {
      const { ledger, calls } = await dispatch(dir, { ...PAIR }, "auto", failFirstOn("claude-code", raw));
      assert.deepEqual(callsOf(calls).slice(0, 2), [[0, "claude-code"], [1, "codex-cli"]], kind);
      assert.equal(ledger.find((e) => e.turn_index === 0)?.failure_kind, kind);
    } finally {
      await cleanup(dir);
    }
  }
});

test("fallback auto: the backup is never the reviewer's provider; with the reviewer's provider as the only candidate, no fallback happens", async () => {
  const dirA = await freshRepoWithSpec();
  const dirB = await freshRepoWithSpec();
  try {
    // The reviewer is claude-code (the seat that did not write the diff). The pool lists it first, then antigravity-cli, then codex-cli:
    // the codex-cli builder fails, so the first candidate is claude-code, which must be skipped in favour of antigravity-cli.
    const first = await dispatch(dirA, { "claude-code": 1, "antigravity-cli": 1, "codex-cli": 1 }, "auto", failFirstOn("codex-cli", CLI_MISSING));
    assert.deepEqual(callsOf(first.calls), [
      [0, "claude-code"],
      [1, "codex-cli"],
      [2, "antigravity-cli"],
      [3, "claude-code"],
    ]);

    // Only the reviewer's provider is left as a candidate: no fallback, and the turn fails as it does today.
    const second = await dispatch(dirB, { ...PAIR }, "auto", failFirstOn("codex-cli", CLI_MISSING));
    assert.equal(second.result.ok, false);
    assert.deepEqual(callsOf(second.calls), [[0, "claude-code"], [1, "codex-cli"]]);
    assert.equal(second.ledger.length, 2);
  } finally {
    await cleanup(dirA);
    await cleanup(dirB);
  }
});

test("fallback auto: timeout, stalled, network and malformed_output failures do not trigger a fallback", async () => {
  const cases: readonly [string, RawInvocationResult][] = [
    ["timeout", TIMEOUT],
    ["stalled", STALLED],
    ["network", NETWORK],
    ["malformed_output", MALFORMED],
  ];
  for (const [kind, raw] of cases) {
    const dir = await freshRepoWithSpec();
    try {
      const { result, calls, ledger } = await dispatch(dir, { ...PAIR }, "auto", failFirstOn("claude-code", raw));
      assert.equal(result.ok, false, kind);
      assert.deepEqual(callsOf(calls), [[0, "claude-code"]], kind);
      assert.equal(
        ledger.some((e) => e.provider === "codex-cli"),
        false,
        kind,
      );
    } finally {
      await cleanup(dir);
    }
  }
});

test("fallback auto: a fallback attempt that also fails is not retried again", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const inject: Inject = (req, earlier) => {
      if (req.provider === "codex-cli") return CLI_MISSING;
      return earlier.some((c) => c.provider === "claude-code") ? null : CLI_MISSING;
    };
    const { result, calls, ledger } = await dispatch(dir, { ...PAIR }, "auto", inject);
    assert.equal(result.ok, false);
    assert.deepEqual(callsOf(calls), [[0, "claude-code"], [1, "codex-cli"]], "one fallback, then the turn fails");
    assert.deepEqual(
      ledger.map((e) => [e.turn_index, e.provider, e.state]),
      [
        [0, "claude-code", "failed"],
        [1, "codex-cli", "failed"],
      ],
    );
  } finally {
    await cleanup(dir);
  }
});

type Attempt = Parameters<typeof slotsWithSpentRetry>[0][number];

test("slotsWithSpentRetry: a fallback attempt does not spend the slot's retry, and a normal retry after it does", () => {
  const failed: Attempt = { phase_run_id: RUN_ID, slot_index: 0, purpose: undefined, turn_index: 0, provider: "claude-code", failure_kind: "cli_missing" };
  const backup: Attempt = { phase_run_id: RUN_ID, slot_index: 0, purpose: undefined, turn_index: 1, provider: "codex-cli", failure_kind: null };
  const retry: Attempt = { ...backup, turn_index: 2 };
  assert.equal(slotsWithSpentRetry([failed, backup], RUN_ID).size, 0, "the fallback is the slot's first real attempt, so its retry is still available");
  assert.deepEqual([...slotsWithSpentRetry([failed, backup, retry], RUN_ID)], [0], "a normal retry after the fallback spends the budget");
  const first: Attempt = { phase_run_id: RUN_ID, slot_index: 1, purpose: undefined, turn_index: 3, provider: "claude-code", failure_kind: null };
  assert.deepEqual([...slotsWithSpentRetry([first, { ...first, turn_index: 4 }], RUN_ID)], [1], "two ordinary attempts without a fallback still spend it");
});

test("resume after a fallback reruns the turn in a new session and never reopens the failed provider's conversation", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const head = await revParse(dir, "HEAD");
    await upsertTurnLedgerEntry(
      dir,
      RUN_ID,
      attemptEntry(dir, { turn_index: 0, slot_index: 0, provider: "claude-code", session: SESSION_FAILED, state: "failed", failure_kind: "cli_missing", head, started_at: "2026-08-16T10:00:00.000Z" }),
    );
    await upsertTurnLedgerEntry(
      dir,
      RUN_ID,
      attemptEntry(dir, { turn_index: 1, slot_index: 0, provider: "codex-cli", session: SESSION_CUT_OFF, state: "started", failure_kind: null, head, started_at: "2026-08-16T10:01:00.000Z" }),
    );
    const plan: readonly TurnPlan[] = [
      { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
      { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
      { archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false },
    ];
    const resume = await planTurnResumeFromLedger({ repoDir: dir, osaRunId: RUN_ID, phase: 1, plan });
    assert.ok(resume !== null && "unfinished" in resume, "a resume plan exists");
    assert.equal(resume.unfinished?.slotIndex, 0);
    assert.equal(resume.unfinished?.reopen, null, "the fallback's conversation is not reopened on the slot's provider");
    assert.match(resume.unfinished?.notReopenedReason ?? "", /now runs on claude-code, not codex-cli/);
  } finally {
    await cleanup(dir);
  }
});

test("fallback auto: after a mid-turn failure that committed, the fallback starts from the rewind target, not from the failed attempt's commit", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const start = await revParse(dir, "HEAD");
    const world: World = { lastReq: null, executorsDone: 0, calls: [] };
    const adapters: Partial<Record<ProviderId, ProviderAdapter>> = { "claude-code": new ProviderFake("claude-code", world), "codex-cli": new ProviderFake("codex-cli", world) };
    const runProcessFn: typeof runProcess = async () => {
      const req = world.lastReq as TurnRequest;
      const first = world.calls.length === 0;
      world.calls.push(req);
      if (first) {
        await commitFile(dir, "foo.txt", "half done\n", "failed attempt");
        return CLI_MISSING;
      }
      await succeed(dir, world, req);
      return EXIT_OK;
    };
    await runDispatch(baseConfig(dir), {
      adapters,
      runProcessFn,
      preflightFn: healthyPreflight,
      scheduler: createScheduler({ limits: { ...PAIR } }),
      fallback: "auto",
      sleepFn: () => Promise.resolve(),
      networkRetryDelaysMs: [],
    });
    const ledger = (await readTurnLedger(dir, RUN_ID))?.entries ?? [];
    assert.deepEqual(callsOf(world.calls).slice(0, 2), [[0, "claude-code"], [1, "codex-cli"]]);
    assert.equal(ledger.find((e) => e.turn_index === 1)?.head_before, start);
  } finally {
    await cleanup(dir);
  }
});

test("live view: a failed attempt and its fallback are reported as turn_failed and turn_retried events", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const events = new MemoryEventSink();
    const { result } = await withLiveContext({ repoDir: dir, osaRunId: RUN_ID, events, stallSeconds: 120, noTimers: true }, () => dispatch(dir, { ...PAIR }, "auto", failFirstOn("claude-code", CLI_MISSING)));
    assert.equal(result.ok, true, result.problems.join("; "));
    const failed = events.events.filter((e) => e.event === "turn_failed");
    assert.equal(failed.length, 1);
    assert.equal(failed[0]?.data["provider"], "claude-code");
    assert.equal(failed[0]?.data["reason"], "cli_missing");
    assert.ok(String(failed[0]?.data["error"]).length > 0 && !String(failed[0]?.data["error"]).includes("\n"));
    const retried = events.events.filter((e) => e.event === "turn_retried");
    assert.equal(retried.length, 1);
    assert.equal(retried[0]?.data["provider"], "codex-cli");
    assert.equal(retried[0]?.data["attempt"], 2);
    assert.match(String(retried[0]?.data["reason"]), /fallback from claude-code \(cli_missing\)/);
  } finally {
    await cleanup(dir);
  }
});
