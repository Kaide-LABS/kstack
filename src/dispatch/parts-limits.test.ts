// SW5 build plan, step 8: the parts of one phase run at the same time under one scheduler, one token cap and one cancel signal, each part with
// its own limit fallback, and a takeover note that names the part and its worktree. Real temporary git repositories; the providers are fake
// adapters and fake processes. The one real process is a sleeping node child, used only where an abort must kill a running process.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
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
import { runParts, type PartsRunDeps, type PartsRunInput } from "./parts-swarm.ts";
import { runDispatch, type RunDispatchDeps, type RunResult } from "./run-loop.ts";
import { createScheduler, type Lease, type Scheduler } from "./scheduler.ts";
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

/** Stdout that makes the turn's estimate about `tokens`: the estimate counts the prompt too (`src/osa/tokens.ts`), so the rest is padding. */
function sized(prompt: string, tokens: number): string {
  return "x".repeat(Math.max(0, tokens * 4 - prompt.length));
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

function takeoverNoteOf(prompt: string): string {
  const start = prompt.indexOf("FALLBACK NOTICE:");
  const end = prompt.indexOf(TAKEOVER_SENTENCE, start);
  assert.ok(start >= 0 && end > start, "the backup attempt's prompt carries the takeover note");
  return prompt.slice(start, end + TAKEOVER_SENTENCE.length);
}

const FACTS: TakeoverFacts = { commits: [{ id: "abc1234", subject: "first step" }], files: ["foo.txt"] };

test("takeover note, no part label: the note is byte-identical to today's, with changes", () => {
  const note = buildTakeoverNote({ provider: "claude-code", failureKind: "cli_missing", facts: FACTS });
  assert.equal(
    note,
    [
      "FALLBACK NOTICE: claude-code stopped before it finished this turn (failure kind: cli_missing), so OSA ran the turn again on another provider.",
      "Commits the failed attempt made (id and first line of the message):",
      "- abc1234 first step",
      "Files changed in the working tree:",
      "- foo.txt",
      TAKEOVER_SENTENCE,
    ].join("\n"),
  );
});

test("takeover note, no part label: the note is byte-identical to today's when nothing changed", () => {
  const note = buildTakeoverNote({ provider: "codex-cli", failureKind: "rate_limit", facts: { commits: [], files: [] } });
  assert.equal(
    note,
    [
      "FALLBACK NOTICE: codex-cli stopped before it finished this turn (failure kind: rate_limit), so OSA ran the turn again on another provider.",
      "The failed attempt left no changes.",
      TAKEOVER_SENTENCE,
    ].join("\n"),
  );
});

test("takeover note, with a part label: the note names the part and its worktree, and stays within 2000 characters", () => {
  const worktree = "C:\\Users\\hp\\AppData\\Local\\Temp\\osa-worktrees\\p1-a";
  const note = buildTakeoverNote({ provider: "claude-code", failureKind: "rate_limit", facts: FACTS, partLabel: { name: "p1-a", worktree } });
  assert.match(note, /part p1-a/);
  assert.ok(note.includes(worktree), "the note carries the worktree path");
  assert.ok(note.length <= MAX_NOTE_CHARS, `the note is ${String(note.length)} characters`);
});

test("takeover note, with a part label: a very long worktree path and many files still keep the note within 2000 characters", () => {
  const worktree = `C:\\${"deep-folder\\".repeat(60)}p1-a`;
  const files = Array.from({ length: 150 }, (_, i) => `src/some/long/path/file-${String(i).padStart(3, "0")}.ts`);
  const note = buildTakeoverNote({ provider: "claude-code", failureKind: "rate_limit", facts: { commits: [], files }, partLabel: { name: "p1-a", worktree } });
  assert.ok(note.length <= MAX_NOTE_CHARS, `the note is ${String(note.length)} characters`);
  assert.match(note, /part p1-a/);
  assert.match(note, /left out/);
});

test("runDispatch with no partLabel: a fallback's takeover note is exactly the note with no part label", async () => {
  const { repoDir } = await makeRepo();
  try {
    const h = harness(() => RUN_A, (ctx, ok) => (ctx.n === 0 ? Promise.resolve(RATE_LIMIT) : ok()));
    const deps: RunDispatchDeps = { adapters: adapters(), runProcessFn: h.runProcessFn, preflightFn: healthyPreflight, scheduler: createScheduler({ limits: PAIR_LIMITS }), fallback: "auto", sleepFn: () => Promise.resolve(), networkRetryDelaysMs: [] };
    const config: RunConfig = { ...TEMPLATE, repo_dir: repoDir, run_id: RUN_A, builder_only: true, reviewer_provider: null, ledger_run_id: OSA_RUN };
    const result = await runDispatch(config, deps);
    assert.equal(result.ok, true, result.problems.join("; "));
    const backup = h.log[1]?.prompt ?? "";
    assert.equal(
      takeoverNoteOf(backup),
      [
        "FALLBACK NOTICE: claude-code stopped before it finished this turn (failure kind: rate_limit), so OSA ran the turn again on another provider.",
        "The failed attempt left no changes.",
        TAKEOVER_SENTENCE,
      ].join("\n"),
    );
  } finally {
    await cleanup(repoDir);
  }
});

test("runDispatch with a partLabel: the takeover note names the part and its worktree", async () => {
  const { repoDir } = await makeRepo();
  try {
    const h = harness(() => RUN_A, (ctx, ok) => (ctx.n === 0 ? Promise.resolve(RATE_LIMIT) : ok()));
    const deps: RunDispatchDeps = {
      adapters: adapters(),
      runProcessFn: h.runProcessFn,
      preflightFn: healthyPreflight,
      scheduler: createScheduler({ limits: PAIR_LIMITS }),
      fallback: "auto",
      sleepFn: () => Promise.resolve(),
      networkRetryDelaysMs: [],
      partLabel: { name: "p1-a", worktree: repoDir },
    };
    const config: RunConfig = { ...TEMPLATE, repo_dir: repoDir, run_id: RUN_A, builder_only: true, reviewer_provider: null, ledger_run_id: OSA_RUN };
    await runDispatch(config, deps);
    const note = takeoverNoteOf(h.log[1]?.prompt ?? "");
    assert.match(note, /part p1-a/);
    assert.ok(note.includes(repoDir), "the note carries the worktree path");
    assert.ok(note.length <= MAX_NOTE_CHARS);
  } finally {
    await cleanup(repoDir);
  }
});

test("two parts run at the same time when the pool has two free slots for each provider", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const meet = barrier(2, 60_000);
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      if (ctx.n === 0) {
        meet.arrive();
        await meet.wait();
      }
      return ok();
    });
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { baseConfig: ONE_SEAT }), swarmDeps(h, { limits: OPEN_LIMITS }));
    assert.equal(h.peak("claude-code"), 2, "both parts' first turns were running together");
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    assert.equal(out.halted, false);
    assert.equal(out.reason, null);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("two parts run one after the other when the pool allows one turn at a time for each provider", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const meet = barrier(2, 0);
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      if (ctx.n === 0) {
        meet.arrive();
        await meet.wait();
      }
      return ok();
    });
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { baseConfig: ONE_SEAT }), swarmDeps(h, { limits: PAIR_LIMITS }));
    assert.equal(h.peak("claude-code"), 1, "no two claude-code turns overlapped");
    assert.equal(h.log.every((c) => c.provider === "claude-code"), true, "both parts needed the one claude-code slot");
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    assert.equal(h.log.length, 4, "each part ran its two builder turns");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

/**
 * Two parts, one slot, a cap that the third turn crosses. The fourth turn is refused in one of two places, and both are right: when it already waits for
 * the slot as the cap is crossed, it is refused once it gets the slot (four requests); when its part is slow to start it, it is refused before it asks
 * (three requests). `holdForWaiter` keeps the crossing turn running until the fourth request is in, so the first case is certain; without it, timing decides.
 */
async function tokenCapIsOneTotal(holdForWaiter: boolean): Promise<void> {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    // The order in which the turns asked for the claude-code slot and the order in which the scheduler granted it, recorded around the real scheduler.
    const requested: number[] = [];
    const granted: number[] = [];
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      // Both first turns are in the queue before the first one ends, so one part cannot run both its turns before the other has asked at all.
      if (ctx.n === 0) await until(async () => requested.length >= 2, "both parts' first turns to ask for the slot");
      if (holdForWaiter && ctx.n === 1) await until(async () => requested.length === 4, "the other part's second turn to ask for the slot");
      return ok(sized(ctx.prompt, TURN_TOKENS));
    });
    const wrapScheduler = (inner: Scheduler): Scheduler => ({
      ...inner,
      async acquire(provider, opts): Promise<Lease> {
        const id = requested.length;
        requested.push(id);
        const lease = await inner.acquire(provider, opts);
        granted.push(id);
        return lease;
      },
    });
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { baseConfig: ONE_SEAT }), swarmDeps(h, { limits: PAIR_LIMITS, maxRunTokens: PART_CAP, wrapScheduler }));
    // With two parts and one slot at most one turn is ever waiting, so this test cannot see a last-in-first-out queue (the scheduler's own tests do);
    // it sees a slot granted out of order. The two parts' first turns ask for the one claude-code slot together, and the queue is first come, first served. Which part gets the slot first
    // is a race, and so is which part's second turn reaches the queue first: if the part that ran first is slow between its turns (a loaded runner),
    // the other part's second turn is queued before it and wins the slot. Both outcomes are right, so the parts are named by the outcome. What is not
    // a race is the link between the two: the slot is granted in the order it was asked for, so the part whose second turn asked first is the one whose
    // second turn runs (it is the third turn run), and it is the built one; the other part's second turn asked later, was granted last and was refused.
    assert.deepEqual(granted, requested, "the slot was granted in the order it was asked for");
    if (holdForWaiter) assert.equal(requested.length, 4, "four turns asked for the slot: two first turns and two second turns");
    else assert.ok(requested.length === 3 || requested.length === 4, `the refused turn asked for the slot or was refused before it, got ${String(requested.length)} requests`);
    const states = Object.fromEntries(out.parts.map((p) => [p.name, p.state]));
    const first = out.parts.find((p) => p.state === "built")?.name ?? "";
    const second = first === "p1-a" ? "p1-b" : "p1-a";
    const byName = (name: string) => out.parts.find((p) => p.name === name);
    assert.ok(first === "p1-a" || first === "p1-b", `exactly one part was built, got ${JSON.stringify(states)}`);
    assert.deepEqual(states, { [first]: "built", [second]: "stopped" });
    assert.equal(h.log[2]?.part, first, "the third turn run is the built part's second turn: it asked for the slot before the other part's second turn");
    assert.equal(h.log[2]?.n, 1, "that third turn is the built part's second");
    assert.equal(h.log.length, 3, "the first part's two turns and the other part's first turn ran; its second turn was refused");
    assert.equal(h.log.filter((c) => c.part === first).length, 2);
    assert.equal(h.log.filter((c) => c.part === second).length, 1);
    assert.equal(out.halted, true);
    assert.equal(out.resumable, true);
    assert.match(out.reason ?? "", /token cap of 10000 was reached/);
    assert.match(out.reason ?? "", /resum/);
    assert.equal(out.tokens.capReached, true);
    assert.equal(out.tokens.overshootTurns, 1, "the turn that crossed the cap is past it, so it is reported");
    assert.ok(out.tokens.overshootTokens > 0, `the tokens over the cap are reported, got ${String(out.tokens.overshootTokens)}`);
    assert.equal(out.tokens.overshootTokens, out.tokens.used - PART_CAP);
    assert.equal(out.tokens.startedAfterCap, 0);
    assert.match(byName(second)?.runResult?.stopReason ?? "", /token cap of 10000/);
    assert.equal(byName(first)?.runResult?.stopReason, undefined, "the first part was not stopped by the cap");
    for (const part of out.parts) assert.ok(part.worktreePath !== null && existsSync(part.worktreePath), `${part.name}'s worktree is kept`);
    assert.equal(await completedTurns(join(rootDir, "worktrees", second)), 1, "the other part's first turn is its only completed turn");
    assert.equal(await completedTurns(join(rootDir, "worktrees", first)), 2);
  } finally {
    await cleanup(repoDir, rootDir);
  }
}

test("the token cap is one total for the parts: each part stays under it while the total passes it, and the turn that waits for a slot after the cap is refused, so the run stops halted and resumable", { timeout: 120_000 }, () => tokenCapIsOneTotal(true));

test("the token cap is one total for the parts, with free timing: the last turn is refused whether it already waited for the slot or had not asked yet", { timeout: 120_000 }, () => tokenCapIsOneTotal(false));

test("four parts on one provider with a limit of one: the first turn crosses the cap, the three turns that were waiting start nothing, and the result reports the true overshoot", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    // Which of the four parts gets the one slot first is not fixed: the parts start together and race for it, so the crossing turn is whichever one starts first.
    let crosser: string | undefined;
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      crosser ??= ctx.part;
      if (ctx.part !== crosser) return ok(sized(ctx.prompt, TURN_TOKENS));
      // The crossing turn ends only once the other three turns have written their entries, so each of them is waiting for the one slot.
      const others = PARTS4.map((p) => `p1-${p.letter.toLowerCase()}`).filter((name) => name !== crosser);
      await until(async () => {
        for (const name of others) {
          if (((await readTurnLedger(join(rootDir, "worktrees", name), OSA_RUN).catch(() => null))?.entries ?? []).length === 0) return false;
        }
        return true;
      }, "the other three parts' first turns to be waiting for the slot", 100);
      return ok(sized(ctx.prompt, 2 * PART_CAP));
    });
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { parts: PARTS4, baseConfig: ONE_SEAT }), swarmDeps(h, { limits: PAIR_LIMITS, maxRunTokens: PART_CAP }));
    assert.ok(crosser !== undefined, "a part ran first");
    assert.deepEqual(h.log.map((c) => c.part), [crosser], "only the first turn ran; the three waiting turns started nothing");
    assert.deepEqual(out.parts.map((p) => p.state), ["stopped", "stopped", "stopped", "stopped"]);
    for (const part of out.parts) assert.match(part.runResult?.stopReason ?? "", /token cap of 10000/);
    assert.equal(out.tokens.startedAfterCap, 0);
    assert.equal(out.tokens.overshootTurns, 1);
    assert.ok(out.tokens.overshootTokens > 0);
    assert.equal(out.tokens.overshootTokens, out.tokens.used - PART_CAP);
    assert.match(out.reason ?? "", /finished past the cap, by \d+ tokens/);
    for (const part of PARTS4.map((p) => `p1-${p.letter.toLowerCase()}`).filter((name) => name !== crosser)) {
      const entries = (await readTurnLedger(join(rootDir, "worktrees", part), OSA_RUN))?.entries ?? [];
      assert.deepEqual(entries.map((e) => [e.state, e.failure_kind]), [["stopped", "token_cap"]], `part ${part}'s refused turn is stopped, not failed or completed`);
    }
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a run whose total stays under the cap reports no overshoot and no halt reason", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const h = harness((part) => RUN_IDS[part] ?? RUN_A);
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS, maxRunTokens: 10_000_000 }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    assert.equal(out.reason, null);
    assert.equal(out.tokens.capReached, false);
    assert.equal(out.tokens.overshootTurns, 0);
    assert.equal(out.tokens.overshootTokens, 0);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("three parts run at the same time, each in its own worktree with its own ledger", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const h = harness((part) => RUN_IDS[part] ?? RUN_A);
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { parts: PARTS3 }), swarmDeps(h, { limits: OPEN_LIMITS }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built", "built"]);
    assert.equal(h.log.length, 6);
    assert.equal(new Set(out.parts.map((p) => p.worktreePath)).size, 3);
    assert.equal(out.halted, false);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("four parts run at the same time, each in its own worktree with its own ledger", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const h = harness((part) => RUN_IDS[part] ?? RUN_A);
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { parts: PARTS4 }), swarmDeps(h, { limits: OPEN_LIMITS }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built", "built", "built"]);
    assert.equal(h.log.length, 8);
    assert.equal(new Set(out.parts.map((p) => p.worktreePath)).size, 4);
    assert.equal(out.halted, false);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("without a token cap, parts report no cap and no overshoot", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const h = harness((part) => RUN_IDS[part] ?? RUN_A);
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    assert.equal(out.tokens.cap, null);
    assert.equal(out.tokens.capReached, false);
    assert.equal(out.tokens.overshootTurns, 0);
    assert.equal(out.tokens.overshootTokens, 0);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("abort while a turn runs and another waits in the queue: the running process is killed, the queued turn is released with the cancel error, every unfinished part is stopped, nothing is deleted", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const controller = new AbortController();
    const started = barrier(1, 60_000);
    const killed: RawInvocationResult[] = [];
    // The two parts race for the one slot, so either may win it: the winner's turn hangs, and the other part is the queued one.
    let running: string | null = null;
    let queuedTurns = 0;
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx) => {
      if (running !== null) {
        queuedTurns += 1;
        return EXIT_OK;
      }
      running = ctx.part;
      started.arrive();
      const raw = await runProcess({ command: process.execPath, args: ["-e", "setTimeout(() => {}, 60000)"], cwd: ctx.cwd, timeoutMs: 60_000 });
      killed.push(raw);
      return raw;
    });
    const run = runParts(swarmInput(repoDir, baseSha, rootDir, { baseConfig: ONE_SEAT }), swarmDeps(h, { limits: PAIR_LIMITS, signal: controller.signal }));
    await started.wait();
    assert.ok(running !== null, "one part's turn started");
    const runningWorktree = join(rootDir, "worktrees", running);
    const queuedWorktree = join(rootDir, "worktrees", running === "p1-a" ? "p1-b" : "p1-a");
    await until(async () => ((await readTurnLedger(queuedWorktree, OSA_RUN))?.entries.length ?? 0) > 0, "the other part's turn to be waiting for a slot");
    await sleep(150);
    controller.abort();
    const out = await run;
    assert.deepEqual(out.parts.map((p) => p.state), ["stopped", "stopped"]);
    assert.equal(queuedTurns, 0, "the queued turn never reached its provider");
    assert.equal(killed.length, 1);
    assert.equal(killed[0]?.timedOut, false, "the process was killed by the cancel, not by its own timeout");
    assert.ok((killed[0]?.durationMs ?? Infinity) < 20_000, `the process was killed promptly, after ${String(killed[0]?.durationMs)} ms (its timeout is 60 s)`);
    assert.ok((killed[0]?.signal ?? null) !== null || (killed[0]?.exitCode ?? 0) !== 0, "the running process ended as killed");
    assert.equal(out.halted, true);
    assert.equal(out.resumable, true);
    assert.match(out.reason ?? "", /cancelled/);
    for (const part of out.parts) assert.ok(part.worktreePath !== null && existsSync(part.worktreePath), "the worktree is kept");
    assert.ok(((await readTurnLedger(runningWorktree, OSA_RUN))?.entries.length ?? 0) > 0, "the running part's ledger is kept");
    assert.ok(((await readTurnLedger(queuedWorktree, OSA_RUN))?.entries.length ?? 0) > 0, "the queued part's ledger is kept");
    const index = await readPartsIndex(repoDir, OSA_RUN);
    assert.deepEqual(index?.entries.map((e) => e.state), ["stopped", "stopped"]);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("one part fails with an ordinary error while the other is still running its turn: the failed part is retried once and fails again, the other finishes both its turns, nothing is merged", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const bStarted = barrier(1, 60_000);
    const aFailed = barrier(1, 60_000);
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      if (ctx.part === "p1-a") {
        await bStarted.wait();
        aFailed.arrive();
        return BOOM;
      }
      if (ctx.n === 0) {
        bStarted.arrive();
        await aFailed.wait();
      }
      return ok();
    });
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS }));
    assert.deepEqual(out.parts.map((p) => p.state), ["failed", "built"]);
    assert.equal(h.log.filter((c) => c.part === "p1-b").length, 2, "B's first turn overlapped A's failure, and B finished both its turns");
    assert.equal(h.log.filter((c) => c.part === "p1-a").length, 2, "the failed part was run again once, and never a third time");
    assert.equal(out.halted, true);
    assert.equal(out.resumable, false);
    assert.match(out.reason ?? "", /Part p1-a failed/);
    assert.equal(out.tokens.capReached, false);
    assert.equal((await git(repoDir, ["rev-parse", "HEAD"])).trim(), baseSha, "nothing was merged into the main repository");
    assert.deepEqual(await indexStates(repoDir), { "p1-a": "failed", "p1-b": "built" });
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("an error thrown by a part's run that was not cancelled: the part is recorded failed (not running), and the result names its worktree and branch", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const h = harness((part) => RUN_IDS[part] ?? RUN_A);
    const dispatchDeps: NonNullable<PartsRunDeps["dispatchDeps"]> = {
      adapters: adapters(),
      runProcessFn: h.runProcessFn,
      preflightFn: (dir: string) => (dir.endsWith("p1-a") ? Promise.reject(new Error("preflight exploded")) : healthyPreflight()),
      sleepFn: () => Promise.resolve(),
      networkRetryDelaysMs: [],
    };
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS, dispatchDeps }));
    assert.deepEqual(out.parts.map((p) => p.state), ["failed", "built"]);
    const partA = out.parts[0];
    assert.ok(partA?.worktreePath !== null && partA?.worktreePath !== undefined && existsSync(partA.worktreePath), "the worktree is named and kept");
    assert.equal(partA?.branch, `osa/${OSA_RUN.slice(0, 8)}/part-p1-a`);
    assert.match(partA?.reason ?? "", /preflight exploded/);
    assert.ok(out.reason?.includes(partA?.worktreePath ?? "\u0000"), "the halt reason names the worktree");
    assert.match(out.reason ?? "", /Its worktree .+ \(branch .+\) is kept/);
    assert.deepEqual(await indexStates(repoDir), { "p1-a": "failed", "p1-b": "built" });
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("an abort before any part starts: nothing is recorded, no worktree is created, and no turn runs", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const controller = new AbortController();
    controller.abort();
    const h = harness((part) => RUN_IDS[part] ?? RUN_A);
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: PAIR_LIMITS, signal: controller.signal }));
    assert.deepEqual(out.parts.map((p) => p.state), ["stopped", "stopped"]);
    assert.equal(h.log.length, 0);
    assert.equal(await readPartsIndex(repoDir, OSA_RUN), null, "no parts index was written");
    assert.equal(existsSync(join(rootDir, "worktrees")), false, "no worktree folder was created");
    assert.match(out.reason ?? "", /cancelled/);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("an abort while git worktree add runs: the part is stopped, the registry blocks nothing, and a rerun creates the worktree", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const controller = new AbortController();
    const input: PartRunInput = { repoDir, osaRunId: OSA_RUN, phaseRunId: RUN_A, phase: 1, letter: "A", baseSha, baseConfig: TEMPLATE, worktreeRoot: join(rootDir, "worktrees") };
    const dispatch = (): Promise<RunResult> => Promise.resolve({ ok: true, exitCode: ExitCode.OK, turns: [], halt: null, problems: [], warnings: [] });
    const stopped = await runCancelScope(controller.signal, () =>
      runPart(input, { runDispatchFn: dispatch, worktreeHooks: { afterIntent: async () => controller.abort() } }),
    );
    assert.equal(stopped.state, "stopped");
    assert.equal(stopped.worktreePath, null);
    assert.match(stopped.reason ?? "", /cancelled/);
    assert.equal(existsSync(join(rootDir, "worktrees", "p1-a")), false, "no folder was created");
    assert.deepEqual((await readWorktreeRegistry(repoDir, OSA_RUN))?.entries.map((e) => e.state), ["removed"], "the registry records that nothing was created");
    assert.equal(await readPartsIndex(repoDir, OSA_RUN), null);
    const rerun = await runPart(input, { runDispatchFn: dispatch });
    assert.equal(rerun.state, "built", rerun.reason ?? "the rerun was refused");
    assert.ok(rerun.worktreePath !== null && existsSync(rerun.worktreePath), "the rerun created the worktree");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a rate limit on part A's builder falls back to the backup inside A only: A's takeover note names A and its worktree; part B is unaffected", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, (ctx, ok) => (ctx.part === "p1-a" && ctx.n === 0 ? Promise.resolve(RATE_LIMIT) : ok()));
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS, fallback: "auto" }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    assert.deepEqual(h.log.filter((c) => c.part === "p1-a").map((c) => c.provider), ["claude-code", "codex-cli", "codex-cli"]);
    assert.deepEqual(h.log.filter((c) => c.part === "p1-b").map((c) => c.provider), ["codex-cli", "claude-code"]);
    const partA = out.parts[0];
    const note = takeoverNoteOf(h.log.filter((c) => c.part === "p1-a")[1]?.prompt ?? "");
    assert.match(note, /claude-code stopped/);
    assert.match(note, /rate_limit/);
    assert.match(note, /part p1-a/);
    assert.ok(partA?.worktreePath !== null && partA?.worktreePath !== undefined && note.includes(partA.worktreePath), "the note carries A's worktree");
    assert.ok(note.length <= MAX_NOTE_CHARS, `the note is ${String(note.length)} characters`);
    for (const ctx of h.log.filter((c) => c.part === "p1-b")) assert.equal(ctx.prompt.includes("FALLBACK NOTICE:"), false, "B's prompts carry no takeover note");
    assert.ok((partA?.runResult?.warnings ?? []).some((w) => /failed \(rate_limit\), so it was run again on codex-cli/.test(w)));
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("runParts refuses fewer than two parts, a duplicate letter, and a template for another phase, before anything is created", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const h = harness((part) => RUN_IDS[part] ?? RUN_A);
    await assert.rejects(runParts(swarmInput(repoDir, baseSha, rootDir, { parts: [PARTS[0] as (typeof PARTS)[number]] }), swarmDeps(h)), InternalError);
    await assert.rejects(runParts(swarmInput(repoDir, baseSha, rootDir, { parts: [PARTS[0] as (typeof PARTS)[number], { letter: "A", phaseRunId: RUN_B }] }), swarmDeps(h)), InternalError);
    await assert.rejects(runParts(swarmInput(repoDir, baseSha, rootDir, { phase: 2 }), swarmDeps(h)), InternalError);
    assert.equal(h.log.length, 0);
    assert.equal(await readPartsIndex(repoDir, OSA_RUN), null);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("runPart takes its worktree creation through the serialise hook when one is given, and runs the same otherwise", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    let gated = 0;
    const input: PartRunInput = { repoDir, osaRunId: OSA_RUN, phaseRunId: RUN_A, phase: 1, letter: "A", baseSha, baseConfig: TEMPLATE, worktreeRoot: join(rootDir, "worktrees") };
    const out = await runPart(input, {
      runDispatchFn: async () => ({ ok: true, exitCode: ExitCode.OK, turns: [], halt: null, problems: [], warnings: [] }) as RunResult,
      serializeWorktrees: async (fn) => {
        gated += 1;
        return fn();
      },
    });
    assert.equal(out.state, "built");
    assert.equal(gated, 1);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("parts create their worktrees one at a time: while one part's worktree is being created, no other part's creation has started", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const seen: number[] = [];
    const h = harness((part) => RUN_IDS[part] ?? RUN_A);
    const worktreeHooks = {
      afterIntent: async (): Promise<void> => {
        await sleep(150);
        seen.push(((await readWorktreeRegistry(repoDir, OSA_RUN))?.entries ?? []).filter((e) => e.state === "intended").length);
      },
    };
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS, worktreeHooks }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    assert.deepEqual(seen, [1, 1], "each creation was the only one in progress when its hook ran");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a stopped part reruns from its saved turn in its own worktree: the built part is not run again, and nothing is created twice", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const aWorktree = join(rootDir, "worktrees", "p1-a");
    const bWorktree = join(rootDir, "worktrees", "p1-b");
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      // B's first turn is big, and waits until A has finished both its turns: the cap is then passed by B's turn, and B's second turn is refused.
      if (ctx.part === "p1-b" && ctx.n === 0) {
        await until(async () => (await completedTurns(aWorktree)) === 2, "part A to finish both its turns", 100);
        return ok(sized(ctx.prompt, 2 * PART_CAP));
      }
      return ok(sized(ctx.prompt, TURN_TOKENS));
    });
    const first = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS, maxRunTokens: PART_CAP }));
    assert.deepEqual(first.parts.map((p) => p.state), ["built", "stopped"], first.parts.map((p) => p.reason ?? "").join(" | "));
    assert.equal(h.log.length, 3);

    const second = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS }));
    assert.deepEqual(second.parts.map((p) => p.state), ["built", "built"]);
    assert.equal(second.halted, false);
    assert.equal(second.reason, null);
    assert.deepEqual(h.log.filter((c) => c.part === "p1-a").map((c) => c.provider), ["claude-code", "codex-cli"], "A was built, so it was not run again");
    assert.deepEqual(h.log.filter((c) => c.part === "p1-b").map((c) => c.provider), ["codex-cli", "claude-code"], "B's second turn was the one that ran on rerun");
    assert.equal(h.log.length, 4);
    assert.equal(second.parts[1]?.worktreePath, bWorktree, "B continued in its own worktree");
    assert.deepEqual((await readTurnLedger(bWorktree, OSA_RUN))?.entries.map((e) => [e.turn_index, e.state]), [[0, "completed"], [1, "completed"]]);
    const registry = await readWorktreeRegistry(repoDir, OSA_RUN);
    // Which part's worktree is created first depends on which one gets the slot first, so the entries are compared in part order.
    assert.deepEqual(registry?.entries.map((e) => [e.part, e.state]).sort((x, y) => String(x[0]).localeCompare(String(y[0]))), [
      ["p1-a", "created"],
      ["p1-b", "created"],
    ], "each worktree was created once");
    assert.deepEqual(await indexStates(repoDir), { "p1-a": "built", "p1-b": "built" });
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a stopped part whose branch does not descend from the phase base is refused: nothing is run, recorded or changed", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const bWorktree = join(rootDir, "worktrees", "p1-b");
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      if (ctx.part === "p1-b" && ctx.n === 0) {
        await until(async () => (await completedTurns(join(rootDir, "worktrees", "p1-a"))) === 2, "part A to finish both its turns", 100);
        return ok(sized(ctx.prompt, 2 * PART_CAP));
      }
      return ok(sized(ctx.prompt, TURN_TOKENS));
    });
    const first = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS, maxRunTokens: PART_CAP }));
    assert.deepEqual(first.parts.map((p) => p.state), ["built", "stopped"]);
    const callsBefore = h.log.length;
    await git(repoDir, ["commit", "--quiet", "--allow-empty", "-m", "later work on main"]);
    const newer = (await git(repoDir, ["rev-parse", "HEAD"])).trim();
    const second = await runParts(swarmInput(repoDir, newer, rootDir), swarmDeps(h, { limits: OPEN_LIMITS }));
    assert.equal(second.parts[1]?.state, "failed");
    assert.match(second.parts[1]?.reason ?? "", /does not descend from the phase base/);
    assert.equal(h.log.length, callsBefore, "no turn was run for the refused part");
    assert.equal(second.parts[1]?.worktreePath, bWorktree, "the refused part names the worktree it keeps");
    assert.deepEqual(await indexStates(repoDir), { "p1-a": "built", "p1-b": "stopped" }, "the index is unchanged for the refused part");
    assert.equal(second.resumable, false);
    assert.equal(existsSync(bWorktree), true, "the worktree is kept");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a fallback onto a provider another part is using waits in the shared pool: the limit holds and the fallback runs after that turn", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const bCodex = barrier(1, 60_000);
    const aFailed = barrier(1, 60_000);
    const aWorktree = join(rootDir, "worktrees", "p1-a");
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      if (ctx.part === "p1-a" && ctx.n === 0) {
        await bCodex.wait();
        aFailed.arrive();
        return RATE_LIMIT;
      }
      if (ctx.part === "p1-b" && ctx.provider === "codex-cli") {
        bCodex.arrive();
        // A's ledger is read only from the moment A's first attempt has failed (A then writes it twice: the failed attempt, then the fallback's
        // entry just before it asks for the slot), and no more often than the writer's whole rename retry span (`writeDurably`, 5 tries 50 ms
        // apart). A read holds the file, and on Windows a rename onto a held file is refused, so a faster poll could refuse all five tries and
        // fail A's ledger write; at this pace one read can refuse at most one of them.
        await aFailed.wait();
        await until(async () => ((await readTurnLedger(aWorktree, OSA_RUN).catch(() => null))?.entries.length ?? 0) >= 2, "part A's fallback to be queued", 250);
      }
      return ok();
    });
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: { "claude-code": 2, "codex-cli": 1 }, fallback: "auto" }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"], out.parts.map((p) => `${p.name}: ${p.reason ?? "no reason"}`).join(" | "));
    assert.equal(h.peak("codex-cli"), 1, "codex-cli never had two processes at once");
    assert.deepEqual(h.log.filter((c) => c.provider === "codex-cli").map((c) => c.part), ["p1-b", "p1-a", "p1-a"], "A's fallback ran after B's codex turn, then A's own second turn");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

// With two builder turns in a part's worktree, both turns build that one part: the part's letter and declared files reach every builder prompt
// (found by the first real gate run: the second slot of each part was told it was the second builder and built Part B too).
test("every builder turn of a part is told its own part and files, never the other part's", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const files: Readonly<Record<string, readonly string[]>> = { A: ["src/clamp.ts", "src/clamp.test.ts"], B: ["src/edge.ts"] };
    const h = harness((part) => RUN_IDS[part] ?? RUN_A);
    const parts = PARTS.map((p) => ({ ...p, files: files[p.letter] ?? [] }));
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { parts }), swarmDeps(h, { limits: OPEN_LIMITS }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    for (const letter of ["A", "B"] as const) {
      const other = letter === "A" ? "B" : "A";
      const turns = h.log.filter((t) => t.part === `p1-${letter.toLowerCase()}`);
      assert.ok(turns.length >= 2, `part ${letter} ran its two builder turns`);
      for (const turn of turns) {
        assert.ok(turn.prompt.includes(`this worktree builds Part ${letter} of the spec ONLY`), `part ${letter} turn ${String(turn.n)}: names its own part`);
        for (const f of files[letter] ?? []) assert.ok(turn.prompt.includes(f), `part ${letter} turn ${String(turn.n)}: lists ${f}`);
        for (const f of files[other] ?? []) assert.ok(!turn.prompt.includes(f), `part ${letter} turn ${String(turn.n)}: does not list ${f}`);
        assert.ok(!turn.prompt.includes(`Part ${other}`), `part ${letter} turn ${String(turn.n)}: never names Part ${other}`);
      }
    }
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("parts given no declared files keep the slot wording, as before", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const h = harness((part) => RUN_IDS[part] ?? RUN_A);
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir), swarmDeps(h, { limits: OPEN_LIMITS }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    assert.ok(h.log.length >= 4);
    for (const turn of h.log) assert.ok(!turn.prompt.includes("this worktree builds Part"), "no part wording without declared files");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("by default parts on two one-slot providers run at the same time, one builder turn each", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const meet = barrier(2, 60_000);
    let met = 0;
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (_ctx, ok) => {
      meet.arrive();
      await meet.wait();
      met = Math.max(met, h.log.length);
      return ok();
    });
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { secondPass: "when-blocked" }), swarmDeps(h, { limits: PAIR_LIMITS }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    assert.equal(met, 2);
    assert.deepEqual(h.log.map((c) => `${c.part} ${c.provider}`).sort(), ["p1-a claude-code", "p1-b codex-cli"]);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});
