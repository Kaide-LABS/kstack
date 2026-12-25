// `build.parallel.overlapReview`: a part that finishes while another part is still building is reviewed at once, by the reviewer seat, in its own
// worktree, through the ordinary reviewer-only run. Real temporary git repositories; the providers are fake processes, and every ordering below is
// asserted from the order the fake providers were called in, never from wall time.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { InternalError, TurnTimeoutError } from "../domain/errors.ts";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import { writeHandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../domain/run.ts";
import { RunConfig as RunConfigSchema } from "../domain/run.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import { runProcess } from "../util/exec.ts";
import { sha256File } from "../util/hash.ts";
import { handoffPath } from "../util/paths.ts";
import { MemoryEventSink } from "../osa/events.ts";
import { combinedReviewNoteFor } from "../osa/parallel-phase.ts";
import { earlyReviewConflict, findingsOf } from "./part-early-review.ts";
import { runParts, type PartsRunDeps, type PartsRunInput } from "./parts-swarm.ts";
import { readTurnLedger } from "./turn-ledger.ts";
import { buildReviewerPrompt } from "./prompt.ts";

const GIT_TIMEOUT_MS = 120_000;
const OSA_RUN = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";
const RUN_A = "3fa85f64-5717-4562-b3fc-2c963f66afa1";
const RUN_B = "3fa85f64-5717-4562-b3fc-2c963f66afa2";
const TEMPLATE_RUN = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const RUN_IDS: Readonly<Record<string, string>> = { "p1-a": RUN_A, "p1-b": RUN_B };
type PartSpec = { readonly letter: "A" | "B"; readonly phaseRunId: string };
const PARTS: readonly PartSpec[] = [
  { letter: "A", phaseRunId: RUN_A },
  { letter: "B", phaseRunId: RUN_B },
];
const EXIT_OK: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };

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

const PAIR_LIMITS = { "claude-code": 1, "codex-cli": 1 } as const;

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
  readonly role: "executor" | "reviewer";
  /** The order this process started in, across every part. */
  readonly seq: number;
}

type Ok = (stdout?: string) => Promise<RawInvocationResult>;
type Script = (ctx: TurnCtx, ok: Ok) => Promise<RawInvocationResult>;

interface Harness {
  readonly runProcessFn: typeof runProcess;
  readonly log: readonly TurnCtx[];
  /** What the next reviewer turns answer: `questions` become the record's open_questions. */
  readonly review: { questions: string[]; status: "completed" | "blocked" };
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
  const review: Harness["review"] = { questions: [], status: "completed" };
  const inFlight = new Map<ProviderId, number>();
  const peaks = new Map<ProviderId, number>();
  const runProcessFn: typeof runProcess = async (o) => {
    const part = basename(o.cwd);
    const provider = o.args[0] as ProviderId;
    const n = counts.get(o.cwd) ?? 0;
    counts.set(o.cwd, n + 1);
    const prompt = o.stdin ?? "";
    const ctx: TurnCtx = { part, provider, n, cwd: o.cwd, prompt, role: prompt.includes("dispatched reviewer turn") ? "reviewer" : "executor", seq: log.length };
    log.push(ctx);
    const running = (inFlight.get(provider) ?? 0) + 1;
    inFlight.set(provider, running);
    peaks.set(provider, Math.max(peaks.get(provider) ?? 0, running));
    try {
      const ok: Ok = async (stdout) => {
        if (ctx.role === "reviewer") {
          const m = /runs\/([0-9a-f-]{36})\/handoff\/1\/(\d+)-reviewer-/.exec(prompt.replace(/\\/g, "/"));
          assert.ok(m, "the reviewer prompt names its record path");
          const reviewRunId = m[1] as string;
          const reads: FileRef[] = [
            { path: "baby_prd.md", sha256: await sha256File(join(o.cwd, "baby_prd.md")) },
            { path: "context.md", sha256: await sha256File(join(o.cwd, "context.md")) },
            { path: "PHASE_1_SPEC.md", sha256: await sha256File(join(o.cwd, "PHASE_1_SPEC.md")) },
          ];
          const prev = lastWritten.get(o.cwd);
          // A completed record needs one commit: the prompt asks a reviewer for exactly one empty one.
          await git(o.cwd, ["commit", "--quiet", "--allow-empty", "-m", "early review"]);
          const record: HandoffRecord = {
            ...draft(reviewRunId, prev ? [...reads, prev] : reads, []),
            role: "reviewer",
            provider,
            status: review.status,
            open_questions: [...review.questions],
            work_done: review.status === "blocked" ? "the part is wrong: its tests cannot pass" : "reviewed",
          } as HandoffRecord;
          await writeHandoffRecord(handoffPath(o.cwd, reviewRunId, 1, Number(m[2]), "reviewer", provider), record);
          return stdout === undefined ? EXIT_OK : { ...EXIT_OK, stdout };
        }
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
  return { runProcessFn, log, review, peak: (provider) => peaks.get(provider) ?? 0 };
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


const sleepUntil = async (flag: () => boolean, what: string): Promise<void> => until(() => Promise.resolve(flag()), what, 5);

/** Config whose builders are [codex-cli (part A), claude-code (part B)] and whose reviewer seat is therefore codex-cli. */
const CODEX_FIRST: RunConfig = RunConfigSchema.parse({ ...TEMPLATE, executor_providers: ["codex-cli", "claude-code"] });

function reviewerCalls(h: Harness): TurnCtx[] {
  return h.log.filter((c) => c.role === "reviewer");
}

test("overlapReview on: the finished part is reviewed in its own worktree while the other part is still building, and the review is ledgered", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    // Part B (codex) cannot finish until part A's early review (claude, the reviewer seat) has started: the order is decided by the fakes, not by time.
    let reviewStarted = false;
    let bFinishedSeq = -1;
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      if (ctx.role === "reviewer") {
        reviewStarted = true;
        return ok();
      }
      if (ctx.part === "p1-b") {
        await sleepUntil(() => reviewStarted, "the early review of part A to start");
        bFinishedSeq = h.log.length;
      }
      return ok();
    });
    const events = new MemoryEventSink();
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { secondPass: "never", overlapReview: true }), swarmDeps(h, { events }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    const calls = reviewerCalls(h);
    assert.equal(calls.length, 1, "one early review, of part A only: part B finished last, so nothing was still building for it");
    assert.equal(calls[0]?.part, "p1-a");
    assert.equal(calls[0]?.provider, "claude-code", "the reviewer seat");
    const bBuilder = h.log.find((c) => c.part === "p1-b" && c.role === "executor");
    assert.ok(bBuilder !== undefined && bBuilder.seq < (calls[0]?.seq ?? -1) + 1, "part B's builder started before or with the review");
    assert.ok(bFinishedSeq >= (calls[0]?.seq ?? 99) + 1, "part B's builder only finished after the early review had started");
    const names = events.names().filter((n) => n.startsWith("part_review") || n === "overlap_review_skipped");
    assert.deepEqual([...names].sort(), ["overlap_review_skipped", "part_review_done", "part_review_started"]);
    assert.ok(names.indexOf("part_review_started") < names.indexOf("part_review_done"));
    const early = out.earlyReviews ?? [];
    assert.equal(early.length, 2);
    const a = early.find((e) => e.part === "p1-a");
    assert.ok(a?.kind === "done" && a.complete && a.findings.length === 0, JSON.stringify(a));
    const b = early.find((e) => e.part === "p1-b");
    assert.ok(b?.kind === "skipped" && b.reason === "no other part was still building");
    assert.equal(typeof out.earlyOverlapMs, "number");
    const entries = (await readTurnLedger(out.parts[0]?.worktreePath as string, OSA_RUN))?.entries ?? [];
    const reviewEntry = entries.find((e) => e.archetype === "reviewer");
    assert.ok(reviewEntry !== undefined && reviewEntry.state === "completed" && reviewEntry.part === "p1-a", "the early review is in the same ledger, with the part's name");
    assert.notEqual(reviewEntry.phase_run_id, RUN_A, "under its own phase run id, so the part's builder records stay builder records only");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("overlapReview off (the default): no reviewer turn runs, nothing is emitted, and the result has no early-review fields", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const h = harness((part) => RUN_IDS[part] ?? RUN_A);
    const events = new MemoryEventSink();
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { secondPass: "never" }), swarmDeps(h, { events }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    assert.equal(reviewerCalls(h).length, 0);
    assert.equal(out.earlyReviews, undefined);
    assert.equal(out.earlyOverlapMs, undefined);
    assert.deepEqual(events.names().filter((n) => n.startsWith("part_review") || n === "overlap_review_skipped"), []);
    assert.equal(RunConfigSchema.safeParse(TEMPLATE).success, true);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a reviewer that would take turns with the other part's builder is not started early: the build goes on as with the switch off, and an event says why", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    // Part B builds on claude-code, part A on codex-cli, and the reviewer seat is codex-cli. B finishes first, while A (codex-cli) is still building,
    // and codex-cli allows one turn at a time: the early review would queue behind A's own builder.
    // A waits for the decision about B, not for the end of B's process: KStack still handles that turn then, and an A that is quicker would be the first
    // to finish, with nobody on codex-cli left to wait for.
    const events = new MemoryEventSink();
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      if (ctx.part === "p1-a") await sleepUntil(() => events.names().includes("overlap_review_skipped"), "the decision about part B's early review");
      return ok();
    });
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { secondPass: "never", baseConfig: CODEX_FIRST, overlapReview: true }), swarmDeps(h, { events }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    assert.equal(reviewerCalls(h).length, 0, "no early review ran");
    const skipped = events.events.filter((e) => e.event === "overlap_review_skipped");
    const why = skipped.map((e) => String(e.data.reason)).join(" | ");
    assert.match(why, /also building the other part and allows only 1 turn at a time/);
    assert.ok(out.earlyReviews?.every((e) => e.kind === "skipped"));
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("earlyReviewConflict: a reviewer provider with room for two turns, or not building the other part, is not a conflict", () => {
  assert.equal(earlyReviewConflict("claude-code", ["codex-cli"], PAIR_LIMITS), null);
  assert.equal(earlyReviewConflict("claude-code", ["claude-code"], { "claude-code": 2 }), null);
  assert.match(earlyReviewConflict("claude-code", ["claude-code"], PAIR_LIMITS) ?? "", /also building/);
  assert.match(earlyReviewConflict(null, [], PAIR_LIMITS) ?? "", /could not be worked out/);
});

test("an early review that fails to run leaves the part untouched and is reported as not complete", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    let reviewStarted = false;
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      if (ctx.role === "reviewer") {
        reviewStarted = true;
        return { ...EXIT_OK, exitCode: 1, stderr: "boom" };
      }
      if (ctx.part === "p1-b") await sleepUntil(() => reviewStarted, "the early review to start");
      return ok();
    });
    const events = new MemoryEventSink();
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { secondPass: "never", overlapReview: true }), swarmDeps(h, { events }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"], "a failed early review never fails the build");
    const a = out.earlyReviews?.find((e) => e.part === "p1-a");
    assert.ok(a?.kind === "done" && !a.complete && /did not complete/.test(a.reason ?? ""));
    const note = combinedReviewNoteFor(out.earlyReviews ?? []) ?? "";
    assert.match(note, /p1-a: its early review did NOT complete/);
    assert.match(note, /Review this part in full/);
    assert.match(note, /MUST still check the integration/);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("an early reviewer that changes the part is undone and invalidated: the part's tip is where its own records end, and the combined review covers it in full", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    let reviewStarted = false;
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      if (ctx.role === "reviewer") {
        reviewStarted = true;
        await commitFile(ctx.cwd, "sneaky.txt", "changed by the reviewer\n", "reviewer edit");
        return ok();
      }
      if (ctx.part === "p1-b") await sleepUntil(() => reviewStarted, "the early review to start");
      return ok();
    });
    const events = new MemoryEventSink();
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { secondPass: "never", overlapReview: true }), swarmDeps(h, { events }));
    const worktree = out.parts[0]?.worktreePath as string;
    const a = out.earlyReviews?.find((e) => e.part === "p1-a");
    assert.ok(a?.kind === "done" && !a.complete && /changed the part/.test(a.reason ?? ""));
    assert.ok(events.names().includes("part_review_invalidated"));
    const records = await readTurnLedger(worktree, OSA_RUN);
    const builderEnd = records?.entries.filter((e) => e.archetype === "executor").at(-1)?.head_after;
    assert.equal((await git(worktree, ["rev-parse", "HEAD"])).trim(), builderEnd, "the part is back on the commit its builder ended at");
    assert.equal((await git(worktree, ["status", "--porcelain", "--", ".", ":!.osa"])).trim(), "");
    assert.match(combinedReviewNoteFor(out.earlyReviews ?? []) ?? "", /Review this part in full/);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("an early review's findings are reported and reach the combined review as findings to handle the way any finding is", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    let reviewStarted = false;
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      if (ctx.role === "reviewer") {
        reviewStarted = true;
        return ok();
      }
      if (ctx.part === "p1-b") await sleepUntil(() => reviewStarted, "the early review to start");
      return ok();
    });
    h.review.questions = ["p1-a-0.txt: the parser accepts an empty list but the spec says it must refuse it"];
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { secondPass: "never", overlapReview: true }), swarmDeps(h, { events: new MemoryEventSink() }));
    const a = out.earlyReviews?.find((e) => e.part === "p1-a");
    assert.ok(a?.kind === "done" && a.complete, JSON.stringify(a));
    assert.deepEqual(a.findings, ["p1-a-0.txt: the parser accepts an empty list but the spec says it must refuse it"]);
    const note = combinedReviewNoteFor(out.earlyReviews ?? []) ?? "";
    assert.match(note, /p1-a: reviewed early by claude-code/);
    assert.match(note, /treat each one as a finding of your own review/);
    assert.match(note, /parser accepts an empty list/);
    assert.match(note, /MUST still check the integration/);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a blocked early review is not complete and its report is passed on", () => {
  const record = { status: "blocked", halt: null, work_done: "its tests cannot pass", open_questions: ["x"] } as unknown as HandoffRecord;
  assert.deepEqual(findingsOf(record), ["its tests cannot pass", "x"]);
});

test("combinedReviewNoteFor: null with no early review (the prompt stays as it was), and the note always demands the integration check", () => {
  assert.equal(combinedReviewNoteFor([]), null);
  assert.equal(combinedReviewNoteFor([{ kind: "skipped", letter: "A", part: "p1-a", reason: "x" }]), null);
  const note = combinedReviewNoteFor([
    { kind: "done", letter: "A", part: "p1-a", complete: true, reason: null, reviewer: "claude-code", runId: "r", findings: [], startedAt: 0, endedAt: 1 },
    { kind: "skipped", letter: "B", part: "p1-b", reason: "no other part was still building" },
  ]) ?? "";
  assert.match(note, /p1-a: reviewed early by claude-code\. It reported no problems\./);
  assert.match(note, /p1-b: NOT reviewed early \(no other part was still building\)\. Review it in full\./);
  assert.match(note, /mandatory/);
  assert.match(note, /interfaces and signatures they share/);
  assert.match(note, /combined tests/);
});

test("the reviewer prompt: a combined review's note is added after the combined-work paragraph; an early review's prompt asks for no next spec and no change", () => {
  const prior = { run_id: RUN_A, phase: 1, spec_ref: { path: "PHASE_1_SPEC.md", sha256: "0".repeat(64) }, provider: "claude-code", role: "executor", work_done: "w", next_steps: [], open_questions: [], artifacts_read: [], artifacts_written: [], repo: { branch: "b", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: [] }, status: "completed", halt: null } as unknown as HandoffRecord;
  const base = { specRepoRelPath: "PHASE_1_SPEC.md", handoffAbsPath: "/x/000-reviewer-claude-code.json", babyPrdRepoRelPath: "baby_prd.md", contextRepoRelPath: "context.md", priorRecord: prior, diff: "DIFF", expectedArtifactPath: "PHASE_2_SPEC.md", isFinalPhase: false, retryNote: null } as const;
  const plain = buildReviewerPrompt({ ...base, combinedWork: true });
  const noted = buildReviewerPrompt({ ...base, combinedWork: true, combinedReviewNote: "EARLY REVIEWS: NOTE" });
  assert.ok(!plain.includes("EARLY REVIEWS"));
  assert.ok(noted.includes("EARLY REVIEWS: NOTE"));
  assert.ok(noted.includes("PHASE_2_SPEC.md"), "the combined review still writes the next spec");
  const early = buildReviewerPrompt({ ...base, partReviewLetter: "A" });
  assert.ok(early.includes("EARLY REVIEW OF PART A"));
  assert.ok(!early.includes("PHASE_2_SPEC.md"), "an early review writes no next spec");
  assert.ok(/Do NOT change, add or delete any file/.test(early));
});

test("build.parallel.overlapReview is off by default (a default config gains no key) and accepts true", async () => {
  const { OsaConfig, defaultOsaConfig } = await import("../domain/osa-config.ts");
  assert.notEqual(defaultOsaConfig().build.parallel.overlapReview, true);
  assert.deepEqual(Object.keys(defaultOsaConfig().build.parallel).sort(), ["enabled", "maxParts", "secondPass"], "a default config gains no key");
  assert.equal(OsaConfig.parse({ build: { parallel: { overlapReview: true } } }).build.parallel.overlapReview, true);
});
