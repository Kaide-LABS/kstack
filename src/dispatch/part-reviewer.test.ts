// `build.parallel.partReviewers`: each part gets its own reviewer as soon as its builder finishes, in the part's own worktree, on a provider other than
// the part's builder. Real temporary git repositories; the providers are fake processes, and every ordering below is asserted from the order the fake
// providers were called in, never from wall time.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import { partReviewersReviewFor } from "../osa/parallel-phase.ts";
import { choosePartReviewer, insideDeclared } from "./part-reviewer.ts";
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
const PARTS: readonly (PartSpec & { readonly files: readonly string[] })[] = [
  { letter: "A", phaseRunId: RUN_A, files: ["p1-a-0.txt", "a-src"] },
  { letter: "B", phaseRunId: RUN_B, files: ["p1-b-0.txt", "b-src"] },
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
  readonly review: { questions: string[]; status: "completed" | "blocked"; edit?: (ctx: { readonly part: string; readonly cwd: string }) => Promise<void> };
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
          // A reviewer that fixes something commits its fix; a completed record needs one commit, so otherwise it makes one empty commit.
          if (review.edit !== undefined) {
            await review.edit({ part, cwd: o.cwd });
            await git(o.cwd, ["add", "-A", ":(top)"]);
            await git(o.cwd, ["reset", "--quiet", "--", ".osa"]);
          }
          await git(o.cwd, ["commit", "--quiet", "--allow-empty", "-m", "part review"]);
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


const BIG_LIMITS = { "claude-code": 2, "codex-cli": 2 } as const;
const names = (events: MemoryEventSink): string[] => events.names().filter((n) => n.startsWith("part_review") || n === "part_reviewer_skipped" || n === "overlap_review_skipped");

test("choosePartReviewer: never the part's builder; never a provider that would take turns behind a running turn; the reasons are named", () => {
  const cfg = RunConfigSchema.parse({ ...TEMPLATE, executor_providers: ["claude-code", "codex-cli"] });
  // Part A was written by claude-code: codex-cli reviews it when it has a free slot.
  assert.deepEqual(choosePartReviewer({ baseConfig: cfg, builders: ["claude-code"], busy: [], limits: PAIR_LIMITS }), { ok: true, provider: "codex-cli" });
  assert.deepEqual(choosePartReviewer({ baseConfig: cfg, builders: ["claude-code"], busy: ["codex-cli"], limits: BIG_LIMITS }), { ok: true, provider: "codex-cli" }, "a limit of two leaves a free slot");
  const queued = choosePartReviewer({ baseConfig: cfg, builders: ["claude-code"], busy: ["codex-cli"], limits: PAIR_LIMITS });
  assert.ok(!queued.ok && /codex-cli is running another turn now and allows only 1 turn at a time/.test(queued.reason) && /claude-code wrote this part/.test(queued.reason), JSON.stringify(queued));
  const both = choosePartReviewer({ baseConfig: cfg, builders: ["claude-code", "codex-cli"], busy: [], limits: BIG_LIMITS });
  assert.ok(!both.ok && /would review its own work/.test(both.reason));
});

test("insideDeclared: a declared file or a file in a declared folder, case ignored; anything else, or an unreadable path, is outside", () => {
  assert.equal(insideDeclared("src/a.ts", ["src/a.ts"]), true);
  assert.equal(insideDeclared("SRC/lib/x.ts", ["src/lib"]), true);
  assert.equal(insideDeclared("src/library/x.ts", ["src/lib"]), false);
  assert.equal(insideDeclared("src/b.ts", ["src/a.ts"]), false);
  assert.equal(insideDeclared("../x", ["src"]), false);
});

test("partReviewers on: each part gets its own reviewer, on the other provider, in its own worktree, at the same time as each other and as the other part's builder; a fix to the part's own file is kept", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const started = new Set<string>();
    let bBuilderDoneAfterReviewOfA = false;
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      if (ctx.role === "reviewer") {
        started.add(ctx.part);
        // Neither reviewer can finish until both have started: they run at the same time, or this waits forever (and fails).
        await sleepUntil(() => started.has("p1-a") && started.has("p1-b"), "both part reviewers to start");
        return ok();
      }
      if (ctx.part === "p1-b") {
        await sleepUntil(() => started.has("p1-a"), "the reviewer of part A to start");
        bBuilderDoneAfterReviewOfA = true;
      }
      return ok();
    });
    h.review.edit = async ({ part, cwd }) => {
      if (part === "p1-a") await writeFile(join(cwd, "p1-a-0.txt"), "fixed by the reviewer\n", "utf8");
    };
    const events = new MemoryEventSink();
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { secondPass: "never", partReviewers: true }), swarmDeps(h, { events, limits: BIG_LIMITS }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    assert.ok(bBuilderDoneAfterReviewOfA, "part B's builder was still building while part A's reviewer ran");
    const calls = reviewerCalls(h);
    assert.equal(calls.length, 2, "one reviewer per part");
    const a = calls.find((c) => c.part === "p1-a");
    const b = calls.find((c) => c.part === "p1-b");
    const builderOf = (part: string) => h.log.find((c) => c.part === part && c.role === "executor")?.provider;
    assert.notEqual(a?.provider, builderOf("p1-a"), "part A is not reviewed by its own builder");
    assert.notEqual(b?.provider, builderOf("p1-b"), "part B is not reviewed by its own builder");
    assert.ok(a?.cwd !== b?.cwd && a?.cwd === out.parts[0]?.worktreePath && b?.cwd === out.parts[1]?.worktreePath, "each reviewer ran in its own part's worktree");
    const reviews = out.partReviews ?? [];
    assert.equal(reviews.length, 2);
    const ra = reviews.find((r) => r.part === "p1-a");
    assert.ok(ra?.kind === "done" && ra.complete && ra.fixed.join() === "p1-a-0.txt", JSON.stringify(ra));
    const rb = reviews.find((r) => r.part === "p1-b");
    assert.ok(rb?.kind === "done" && rb.complete && rb.fixed.length === 0, JSON.stringify(rb));
    // The fix stays on part A's branch; part B's tip is where its own builder left it (the empty review commit was dropped).
    assert.equal((await git(out.parts[0]?.worktreePath as string, ["show", "HEAD:p1-a-0.txt"])).trim(), "fixed by the reviewer");
    assert.equal((await git(out.parts[1]?.worktreePath as string, ["log", "--format=%s", `${baseSha}..HEAD`])).trim(), "p1-b turn 0", "no empty review commit is left on part B");
    assert.equal(h.peak("claude-code") + h.peak("codex-cli") >= 3, true, "at least three provider processes overlapped in one provider or across both");
    const ledger = (await readTurnLedger(out.parts[0]?.worktreePath as string, OSA_RUN))?.entries ?? [];
    assert.ok(ledger.some((e) => e.archetype === "reviewer" && e.part === "p1-a" && e.phase_run_id !== RUN_A), "the review is ledgered under its own phase run id");
    assert.deepEqual(names(events).filter((n) => n === "part_review_started").length, 2);
    assert.deepEqual(events.names().filter((n) => n === "overlap_review_skipped"), []);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("partReviewers: a reviewer that changes a file the part did not declare is undone, and the review does not count (the part gets the full combined review)", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const h = harness((part) => RUN_IDS[part] ?? RUN_A);
    h.review.edit = async ({ part, cwd }) => {
      if (part === "p1-b") await writeFile(join(cwd, "p1-a-0.txt"), "the other part's file\n", "utf8");
      else await writeFile(join(cwd, "a-src-note.txt"), "not declared either\n", "utf8");
    };
    const events = new MemoryEventSink();
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { secondPass: "never", partReviewers: true }), swarmDeps(h, { events, limits: BIG_LIMITS }));
    for (const r of out.partReviews ?? []) {
      assert.ok(r.kind === "done" && !r.complete && /outside the part's declared files/.test(r.reason ?? ""), JSON.stringify(r));
    }
    for (const p of out.parts) {
      assert.equal((await git(p.worktreePath as string, ["log", "--format=%s", `${baseSha}..HEAD`])).trim().split("\n").length, 1, "the part is back on the tip its builder left");
      assert.equal((await git(p.worktreePath as string, ["status", "--porcelain", "--", ":!.osa"])).trim(), "");
    }
    assert.equal(events.names().filter((n) => n === "part_review_invalidated").length, 2);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("partReviewers with one slot per provider: a part finished while the other builds is not reviewed behind that builder (skipped, with the reason); the later part is reviewed", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const events = new MemoryEventSink();
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => {
      if (ctx.part === "p1-b" && ctx.role === "executor") await sleepUntil(() => events.names().includes("part_reviewer_skipped"), "part A's review to be skipped");
      return ok();
    });
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { secondPass: "never", partReviewers: true }), swarmDeps(h, { events }));
    assert.deepEqual(out.parts.map((p) => p.state), ["built", "built"]);
    const reviews = out.partReviews ?? [];
    const a = reviews.find((r) => r.part === "p1-a");
    assert.ok(a?.kind === "skipped" && /codex-cli is running another turn now and allows only 1 turn at a time/.test(a.reason), JSON.stringify(a));
    const b = reviews.find((r) => r.part === "p1-b");
    assert.ok(b?.kind === "done" && b.complete, JSON.stringify(b));
    assert.equal(reviewerCalls(h).length, 1, "no review took turns behind a running builder");
    // A skipped part leaves the full combined review to cover it.
    const review = partReviewersReviewFor(reviews, PARTS);
    assert.equal(review.seamCheck, undefined);
    assert.match(review.note, /Part A: NOT reviewed on its own[\s\S]*Review this part in full/);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("partReviewers with a part that is not built: no reviewer for it, and the others are still reviewed", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const h = harness((part) => RUN_IDS[part] ?? RUN_A, async (ctx, ok) => (ctx.part === "p1-b" && ctx.role === "executor" ? { ...EXIT_OK, exitCode: 1, stderr: "boom" } : ok()));
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { secondPass: "never", partReviewers: true }), swarmDeps(h, { limits: BIG_LIMITS }));
    assert.equal(out.parts[1]?.state, "failed");
    assert.deepEqual((out.partReviews ?? []).map((r) => r.part), ["p1-a"]);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("partReviewers off (the default): no reviewer runs and the result has no part-review field; with overlapReview and partReviewers both set, partReviewers wins", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const off = harness((part) => RUN_IDS[part] ?? RUN_A);
    const outOff = await runParts(swarmInput(repoDir, baseSha, rootDir, { secondPass: "never" }), swarmDeps(off));
    assert.equal(reviewerCalls(off).length, 0);
    assert.equal(outOff.partReviews, undefined);
  } finally {
    await cleanup(repoDir, rootDir);
  }
  const second = await makeRepo();
  try {
    const both = harness((part) => RUN_IDS[part] ?? RUN_A);
    const events = new MemoryEventSink();
    const out = await runParts(swarmInput(second.repoDir, second.baseSha, second.rootDir, { secondPass: "never", partReviewers: true, overlapReview: true }), swarmDeps(both, { events, limits: BIG_LIMITS }));
    assert.equal(out.earlyReviews, undefined, "the early review is not used");
    assert.equal(out.partReviews?.length, 2);
    assert.equal(events.names().filter((n) => n === "overlap_review_skipped").length, 0);
  } finally {
    await cleanup(second.repoDir, second.rootDir);
  }
});

test("partReviewersReviewFor: every part reviewed gives the seam check; a missing or incomplete part gives the full review", () => {
  const done = (letter: "A" | "B", over: object = {}) => ({ kind: "done" as const, letter, part: `p1-${letter.toLowerCase()}`, complete: true, reason: null, reviewer: "codex-cli" as const, runId: "r", findings: [], fixed: [], startedAt: 0, endedAt: 1, ...over });
  const all = partReviewersReviewFor([done("A"), done("B")], PARTS);
  assert.deepEqual(all.seamCheck?.parts.map((p) => p.letter), ["A", "B"]);
  assert.equal(partReviewersReviewFor([done("A")], PARTS).seamCheck, undefined, "a part with no outcome at all is not covered");
  assert.equal(partReviewersReviewFor([done("A"), done("B", { complete: false, reason: "x" })], PARTS).seamCheck, undefined);
});

test("the seam check prompt is limited to the seams: it names the contract and the parts' files, and leaves out the diff (the parts' internals)", () => {
  const prior = { run_id: RUN_A, phase: 1, spec_ref: { path: "PHASE_1_SPEC.md", sha256: "0".repeat(64) }, provider: "claude-code", role: "executor", work_done: "w", next_steps: [], open_questions: [], artifacts_read: [], artifacts_written: [], repo: { branch: "b", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: [] }, status: "completed", halt: null } as unknown as HandoffRecord;
  const base = { specRepoRelPath: "PHASE_1_SPEC.md", handoffAbsPath: "/x/000-reviewer-claude-code.json", babyPrdRepoRelPath: "baby_prd.md", contextRepoRelPath: "context.md", priorRecord: prior, diff: "+INTERNAL_DETAIL_OF_PART_A();", expectedArtifactPath: "PHASE_2_SPEC.md", isFinalPhase: false, retryNote: null, combinedWork: true } as const;
  const full = buildReviewerPrompt(base);
  const seam = buildReviewerPrompt({ ...base, seamCheck: { parts: [{ letter: "A", files: ["src/a.ts"] }, { letter: "B", files: ["src/b.ts"] }] } });
  assert.ok(full.includes("INTERNAL_DETAIL_OF_PART_A"), "the full combined review reads the diff");
  assert.ok(!seam.includes("INTERNAL_DETAIL_OF_PART_A"), "the seam check does not get the parts' internals");
  assert.match(seam, /SEAM CHECK/);
  assert.match(seam, /Do NOT re-review the inside of any part/);
  assert.match(seam, /Contract between parts/);
  assert.match(seam, /Part A: src\/a\.ts; Part B: src\/b\.ts/);
  assert.match(seam, /the test suite runs again on it/);
  assert.ok(seam.includes("PHASE_2_SPEC.md"), "the seam check still writes the next phase's spec");
});

test("the part reviewer prompt: only the part's files, against the spec and the contract, fixes allowed there, tests run, no next spec", () => {
  const prior = { run_id: RUN_A, phase: 1, spec_ref: { path: "PHASE_1_SPEC.md", sha256: "0".repeat(64) }, provider: "claude-code", role: "executor", work_done: "w", next_steps: [], open_questions: [], artifacts_read: [], artifacts_written: [], repo: { branch: "b", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: [] }, status: "completed", halt: null } as unknown as HandoffRecord;
  const base = { specRepoRelPath: "PHASE_1_SPEC.md", handoffAbsPath: "/x/000-reviewer-claude-code.json", babyPrdRepoRelPath: "baby_prd.md", contextRepoRelPath: "context.md", priorRecord: prior, diff: "DIFF", expectedArtifactPath: "PHASE_2_SPEC.md", isFinalPhase: false, retryNote: null } as const;
  const p = buildReviewerPrompt({ ...base, partReviewLetter: "A", partReviewer: { letter: "A", files: ["src/a.ts", "src/a.test.ts"] } });
  assert.match(p, /REVIEW OF PART A/);
  assert.match(p, /Review ONLY these files: src\/a\.ts, src\/a\.test\.ts/);
  assert.match(p, /Contract between parts/);
  assert.match(p, /You may fix problems you find, but ONLY in the files named above/);
  assert.match(p, /Run the part's tests/);
  assert.ok(!p.includes("PHASE_2_SPEC.md"), "a part reviewer writes no next spec");
  assert.ok(!/Do NOT change, add or delete any file/.test(p), "unlike the early review it may fix its part");
});

test("build.parallel.partReviewers is off by default (a default config gains no key) and accepts true", async () => {
  const { OsaConfig, defaultOsaConfig } = await import("../domain/osa-config.ts");
  assert.notEqual(defaultOsaConfig().build.parallel.partReviewers, true);
  assert.deepEqual(Object.keys(defaultOsaConfig().build.parallel).sort(), ["enabled", "maxParts", "secondPass"]);
  assert.equal(OsaConfig.parse({ build: { parallel: { partReviewers: true } } }).build.parallel.partReviewers, true);
  assert.equal(OsaConfig.safeParse({ build: { parallel: { partReviewers: "yes" } } }).success, false);
});

test("partReviewers: a reviewer whose commit carries no mark of KStack's is undone all the same (the part folder is KStack's own)", { timeout: 120_000 }, async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const h = harness((part) => RUN_IDS[part] ?? RUN_A);
    // As a tool that hides KStack's variables from git, or a repository without git's log of the branch.
    h.review.edit = async ({ cwd }) => {
      await writeFile(join(cwd, "not-declared.txt"), "x\n", "utf8");
      const env: Record<string, string | undefined> = { ...process.env };
      delete env["GIT_REFLOG_ACTION"];
      for (const args of [["add", "not-declared.txt"], ["commit", "-q", "-m", "no mark"]]) execFileSync("git", args, { cwd, env });
    };
    const out = await runParts(swarmInput(repoDir, baseSha, rootDir, { secondPass: "never", partReviewers: true }), swarmDeps(h, { limits: BIG_LIMITS }));
    for (const r of out.partReviews ?? []) assert.ok(r.kind === "done" && /outside the part's declared files; the change was undone/.test(r.reason ?? ""), JSON.stringify(r));
    for (const p of out.parts) assert.equal((await git(p.worktreePath as string, ["log", "--format=%s", `${baseSha}..HEAD`])).trim().split("\n").length, 1);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});
