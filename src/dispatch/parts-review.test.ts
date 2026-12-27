// The combined review (SW5 build plan, step 7): one suite run and one review of the combined work, in the main folder. Real temporary git
// repositories; the providers, the preflight and the suite gate are fakes, so no provider is spawned and no test suite is run.

import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ExitCode } from "../domain/errors.ts";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import { readHandoffRecord, writeHandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../domain/run.ts";
import type { AdapterRegistry, Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import { runProcess } from "../util/exec.ts";
import { sha256Bytes, sha256File } from "../util/hash.ts";
import { combineHashPath, combinePath, handoffPath } from "../util/paths.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import { commitsBetween } from "../verify/git.ts";
import { sealCombineSeed } from "./combine-record.ts";
import { runCombinedReview, type CombinedReviewInput } from "./parts-review.ts";
import type { PhaseSuiteGate, SuiteVerdict } from "./suite-gate-types.ts";

const GIT_TIMEOUT_MS = 120_000;
const RUN_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const OTHER_RUN_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const OK_RAW: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };

function fakeHealthyPreflight(): Promise<PreflightSummary> {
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

class RecordingFakeAdapter implements ProviderAdapter {
  readonly id: ProviderId;
  readonly seenRequests: TurnRequest[] = [];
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
    this.seenRequests.push(req);
    return { command: "fake-cli", args: [], env: {}, cwd: req.repoDir, stdin: req.prompt };
  }
  interpretResult(raw: RawInvocationResult): TurnOutcome {
    if (raw.exitCode !== 0) return { ok: false, record: null, failure: null };
    return { ok: true, record: null, failure: null };
  }
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ command: "git", args, cwd, timeoutMs: GIT_TIMEOUT_MS });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function commitFile(dir: string, relPath: string, content: string, message: string): Promise<void> {
  await writeFile(join(dir, relPath), content, "utf8");
  await git(dir, ["add", relPath]);
  await git(dir, ["commit", "--quiet", "-m", message]);
}

function draft(overrides: { readonly role?: "executor" | "reviewer"; readonly artifactsRead?: readonly FileRef[]; readonly artifactsWritten?: readonly FileRef[] }): HandoffRecord {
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
    artifacts_read: [...(overrides.artifactsRead ?? [])],
    artifacts_written: [...(overrides.artifactsWritten ?? [])],
    status: "completed",
    work_done: "did work",
    next_steps: [],
    open_questions: [],
    halt: null,
  };
}

/** The SHA-256 of a file's stored bytes at `rev`, as the combine record hashes them. A merge checkout can write CRLF on Windows (core.autocrlf), so a working-tree hash would differ. */
async function blobSha(dir: string, rev: string, path: string): Promise<string> {
  const result = await runProcess({ command: "git", args: ["cat-file", "blob", `${rev}:${path}`], cwd: dir, timeoutMs: GIT_TIMEOUT_MS, binaryStdout: true });
  return sha256Bytes(Buffer.from(result.stdout, "latin1"));
}

interface Fixture {
  readonly dir: string;
  readonly base: string;
  readonly merge: string;
  readonly artifacts: { readonly babyPrd: FileRef; readonly context: FileRef; readonly spec: FileRef };
  readonly parts: readonly FileRef[];
}

/**
 * A main repository whose HEAD is a merge of two part branches (a.txt and b.txt), with the combine record of that merge written to its place under
 * `.osa/` with its sidecar, exactly as `writeCombineRecord` leaves it.
 */
async function mergedRepo(): Promise<Fixture> {
  const dir = await mkdtemp(join(tmpdir(), "osa-parts-review-"));
  await git(dir, ["init", "--quiet", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test"]);
  await commitFile(dir, "PHASE_1_SPEC.md", "spec content\n", "add spec");
  await commitFile(dir, "baby_prd.md", "baby prd content\n", "add baby_prd.md");
  await commitFile(dir, "context.md", "context content\n", "add context.md");
  await commitFile(dir, "foo.txt", "v0\n", "add foo.txt");
  const base = await git(dir, ["rev-parse", "HEAD"]);
  await git(dir, ["checkout", "--quiet", "-b", "part-a"]);
  await commitFile(dir, "a.txt", "A-LINE\n", "part a");
  await git(dir, ["checkout", "--quiet", "main"]);
  await git(dir, ["checkout", "--quiet", "-b", "part-b"]);
  await commitFile(dir, "b.txt", "B-LINE\n", "part b");
  await git(dir, ["checkout", "--quiet", "main"]);
  await git(dir, ["merge", "--quiet", "--no-ff", "-m", "merge parts", "part-a", "part-b"]);
  const merge = await git(dir, ["rev-parse", "HEAD"]);
  const artifacts = {
    babyPrd: { path: "baby_prd.md", sha256: await sha256File(join(dir, "baby_prd.md")) },
    context: { path: "context.md", sha256: await sha256File(join(dir, "context.md")) },
    spec: { path: "PHASE_1_SPEC.md", sha256: await sha256File(join(dir, "PHASE_1_SPEC.md")) },
  };
  const parts: FileRef[] = [
    { path: "a.txt", sha256: await blobSha(dir, merge, "a.txt") },
    { path: "b.txt", sha256: await blobSha(dir, merge, "b.txt") },
  ];
  const record = {
    ...draft({ artifactsWritten: parts }),
    provider: "claude-code",
    repo: { branch: "main", head_before: base, head_after: merge, commits: await commitsBetween(dir, base, merge) },
    spec_ref: artifacts.spec,
    work_done: "COMBINE-RECORD-MARKER",
  } as HandoffRecord;
  const path = combinePath(dir, RUN_ID, 1);
  await writeHandoffRecord(path, record);
  await writeFile(combineHashPath(dir, RUN_ID, 1), `${await sha256File(path)}\n`, "utf8");
  return { dir, base, merge, artifacts, parts };
}

function config(dir: string): RunConfig {
  return {
    run_id: RUN_ID,
    repo_dir: dir,
    executor_providers: ["claude-code", "codex-cli"],
    reviewer_provider: null,
    turn_timeout_ms: 60_000,
    phase: 1,
    spec_path: "PHASE_1_SPEC.md",
    baby_prd_path: "baby_prd.md",
    context_path: "context.md",
    is_final_phase: false,
    chat_log_gitignored: true,
  };
}

/** The review's input for `f`: the phase's own config, the OSA run the record is stored under, and the base and merge it was made for. */
function input(f: Fixture, overrides: Partial<CombinedReviewInput> = {}): CombinedReviewInput {
  return { config: config(f.dir), osaRunId: RUN_ID, baseSha: f.base, mergeSha: f.merge, extraWriterProviders: [], ...overrides };
}

async function fixWrites(f: Fixture, reads: readonly FileRef[]): Promise<void> {
  await commitFile(f.dir, "fix.txt", "fixed\n", "fix");
  await writeHandoffRecord(
    handoffPath(f.dir, RUN_ID, 1, 0, "executor", "codex-cli"),
    draft({
      artifactsRead: [f.artifacts.babyPrd, f.artifacts.context, f.artifacts.spec, ...reads],
      artifactsWritten: [{ path: "fix.txt", sha256: await sha256File(join(f.dir, "fix.txt")) }],
    }),
  );
}

async function reviewerWrites(f: Fixture, reads: readonly FileRef[], turnIndex: number, step: number): Promise<void> {
  await commitFile(f.dir, "PHASE_2_SPEC.md", `phase 2 spec ${String(step)}\n`, "reviewer");
  await writeHandoffRecord(
    handoffPath(f.dir, RUN_ID, 1, turnIndex, "reviewer", "claude-code"),
    draft({
      role: "reviewer",
      artifactsRead: [f.artifacts.babyPrd, f.artifacts.context, f.artifacts.spec, ...reads],
      artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: await sha256File(join(f.dir, "PHASE_2_SPEC.md")) }],
    }),
  );
}

/** One scripted step per provider call, in order; every call is logged in `order`. */
function scripted(order: string[], steps: readonly { readonly name: string; readonly run: () => Promise<void> }[]): typeof runProcess {
  let call = 0;
  return async () => {
    const step = steps[call];
    call += 1;
    if (step === undefined) throw new Error(`unexpected provider call ${String(call)}`);
    order.push(step.name);
    await step.run();
    return OK_RAW;
  };
}

function passed(commit: string): SuiteVerdict {
  return { kind: "passed", testedCommit: commit, reused: false, entryId: "entry-pass", durationMs: 1200 };
}

function failed(commit: string): SuiteVerdict {
  return { kind: "not_passed", testedCommit: commit, result: "failed", entryId: "entry-fail", logPath: null, baseline: "pre_existing" };
}

/** A suite gate that logs each run in `order`; `verdict` is given the call number and the HEAD of `dir`. */
function suiteGate(dir: string, order: string[], verdict: (call: number, head: string) => SuiteVerdict): PhaseSuiteGate {
  let calls = 0;
  return {
    verify: async () => {
      calls += 1;
      order.push("suite");
      return verdict(calls, await git(dir, ["rev-parse", "HEAD"]));
    },
  };
}

async function cleanup(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

test("runCombinedReview refuses, and runs nothing, when the main repository's HEAD is not the merge commit", async () => {
  const f = await mergedRepo();
  try {
    await commitFile(f.dir, "later.txt", "later\n", "later work");
    const order: string[] = [];
    const claude = new RecordingFakeAdapter("claude-code");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude };
    const result = await runCombinedReview(input(f), {
      suiteGate: suiteGate(f.dir, order, () => passed(f.merge)),
      dispatchDeps: { adapters, runProcessFn: scripted(order, []), preflightFn: fakeHealthyPreflight },
    });
    assert.equal(result.ok, false);
    assert.ok(result.reason?.includes("not the merge commit"));
    assert.equal(result.suite, null);
    assert.equal(result.review, null);
    assert.deepEqual(order, []);
    assert.equal(claude.seenRequests.length, 0);
  } finally {
    await cleanup(f.dir);
  }
});

test("runCombinedReview: the suite passes first time, so there is no fix turn and the reviewer runs once", async () => {
  const f = await mergedRepo();
  try {
    const order: string[] = [];
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const result = await runCombinedReview(input(f), {
      suiteGate: suiteGate(f.dir, order, () => passed(f.merge)),
      dispatchDeps: {
        adapters,
        runProcessFn: scripted(order, [{ name: "review", run: () => reviewerWrites(f, f.parts, 0, 1) }]),
        preflightFn: fakeHealthyPreflight,
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.fixTurnUsed, false);
    assert.equal(result.suite?.kind, "passed");
    assert.equal(result.review?.ok, true);
    assert.equal(result.reason, null);
    assert.deepEqual(order, ["suite", "review"]);
    assert.equal(codex.seenRequests.length, 0);
    assert.equal(claude.seenRequests.length, 1);
  } finally {
    await cleanup(f.dir);
  }
});

test("runCombinedReview: a failing suite gets one fix turn, the suite runs again and passes, then the review runs", async () => {
  const f = await mergedRepo();
  try {
    const order: string[] = [];
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const result = await runCombinedReview(input(f), {
      suiteGate: suiteGate(f.dir, order, (call, head) => (call === 1 ? failed(f.merge) : passed(head))),
      dispatchDeps: {
        adapters,
        runProcessFn: scripted(order, [
          { name: "fix", run: () => fixWrites(f, f.parts) },
          { name: "review", run: () => reviewerWrites(f, [...f.parts, { path: "fix.txt", sha256: "0".repeat(64) }], 1, 1) },
        ]),
        preflightFn: fakeHealthyPreflight,
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.fixTurnUsed, true);
    assert.equal(result.suite?.kind, "passed");
    assert.equal(result.review?.ok, true);
    assert.deepEqual(order, ["suite", "fix", "suite", "review"]);
    assert.equal(codex.seenRequests.length, 1, "one fix turn, on the executor seat that wrote the combined work");
    assert.equal(claude.seenRequests.length, 1);
  } finally {
    await cleanup(f.dir);
  }
});

test("runCombinedReview: a suite that fails twice is still reviewed after one fix turn, and the review is told the tests failed", async () => {
  const f = await mergedRepo();
  try {
    const order: string[] = [];
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const result = await runCombinedReview(input(f), {
      suiteGate: suiteGate(f.dir, order, () => failed(f.merge)),
      dispatchDeps: {
        adapters,
        runProcessFn: scripted(order, [
          { name: "fix", run: () => fixWrites(f, f.parts) },
          { name: "review", run: () => reviewerWrites(f, [...f.parts, { path: "fix.txt", sha256: "0".repeat(64) }], 1, 1) },
        ]),
        preflightFn: fakeHealthyPreflight,
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.fixTurnUsed, true);
    assert.equal(result.suite?.kind, "not_passed");
    assert.notEqual(result.review, null, "the review ran and is recorded");
    assert.equal(result.reason !== null, true);
    assert.deepEqual(order, ["suite", "fix", "suite", "review", "suite"]);
    assert.equal(claude.seenRequests.length, 1, "the review ran");
    assert.match(claude.seenRequests[0]?.prompt ?? "", /it did NOT pass/);
  } finally {
    await cleanup(f.dir);
  }
});

test("runCombinedReview: a reviewer whose turn fails the continuity check against the combine record returns ok false with its result", async () => {
  const f = await mergedRepo();
  try {
    const order: string[] = [];
    const claude = new RecordingFakeAdapter("claude-code");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude };
    const result = await runCombinedReview(input(f), {
      suiteGate: suiteGate(f.dir, order, () => passed(f.merge)),
      dispatchDeps: {
        adapters,
        runProcessFn: scripted(order, [
          { name: "review", run: () => reviewerWrites(f, [], 0, 1) },
          { name: "review", run: () => reviewerWrites(f, [], 1, 2) },
        ]),
        preflightFn: fakeHealthyPreflight,
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.review?.ok, false);
    assert.equal(result.review?.exitCode, ExitCode.CONTINUITY_FAILED);
    assert.notEqual(result.reason, null);
    assert.deepEqual(order, ["suite", "review", "review"]);
    assert.equal(claude.seenRequests.length, 2);
  } finally {
    await cleanup(f.dir);
  }
});

test("runCombinedReview seals the record itself: a record changed after an earlier seal is refused, and nothing runs", async () => {
  const f = await mergedRepo();
  try {
    const path = combinePath(f.dir, RUN_ID, 1);
    const earlier = await sealCombineSeed({ repoDir: f.dir, osaRunId: RUN_ID, record: await readHandoffRecord(path), expectedRunId: RUN_ID, baseSha: f.base });
    assert.equal(earlier.ok, true);
    await writeFile(path, (await readFile(path, "utf8")).replace("COMBINE-RECORD-MARKER", "TAMPERED"), "utf8");
    const order: string[] = [];
    const claude = new RecordingFakeAdapter("claude-code");
    const result = await runCombinedReview(input(f), {
      suiteGate: suiteGate(f.dir, order, () => passed(f.merge)),
      dispatchDeps: { adapters: { "claude-code": claude }, runProcessFn: scripted(order, []), preflightFn: fakeHealthyPreflight },
    });
    assert.equal(result.ok, false);
    assert.ok(result.reason?.includes("does not match its sidecar"), result.reason ?? "");
    assert.deepEqual(order, []);
    assert.equal(claude.seenRequests.length, 0);
  } finally {
    await cleanup(f.dir);
  }
});

test("runCombinedReview refuses a record whose head_after is not the merge it was given", async () => {
  const f = await mergedRepo();
  try {
    const order: string[] = [];
    const claude = new RecordingFakeAdapter("claude-code");
    const result = await runCombinedReview(input(f, { mergeSha: f.base }), {
      suiteGate: suiteGate(f.dir, order, () => passed(f.merge)),
      dispatchDeps: { adapters: { "claude-code": claude }, runProcessFn: scripted(order, []), preflightFn: fakeHealthyPreflight },
    });
    assert.equal(result.ok, false);
    assert.ok(result.reason?.includes("is for merge"), result.reason ?? "");
    assert.deepEqual(order, []);
    assert.equal(claude.seenRequests.length, 0);
  } finally {
    await cleanup(f.dir);
  }
});

test("runCombinedReview refuses a record whose run id is not this run's, and runs nothing", async () => {
  const f = await mergedRepo();
  try {
    const order: string[] = [];
    const claude = new RecordingFakeAdapter("claude-code");
    const result = await runCombinedReview(input(f, { config: { ...config(f.dir), run_id: OTHER_RUN_ID } }), {
      suiteGate: suiteGate(f.dir, order, () => passed(f.merge)),
      dispatchDeps: { adapters: { "claude-code": claude }, runProcessFn: scripted(order, []), preflightFn: fakeHealthyPreflight },
    });
    assert.equal(result.ok, false);
    assert.ok(result.reason?.includes("not to this run"), result.reason ?? "");
    assert.deepEqual(order, []);
    assert.equal(claude.seenRequests.length, 0);
  } finally {
    await cleanup(f.dir);
  }
});

test("runCombinedReview refuses a record whose phase is not this phase, and runs nothing", async () => {
  const f = await mergedRepo();
  try {
    // A phase-1 record filed under phase 2's name, with its own sidecar: only the phase check can refuse it.
    const phase1 = combinePath(f.dir, RUN_ID, 1);
    const phase2 = combinePath(f.dir, RUN_ID, 2);
    await mkdir(dirname(phase2), { recursive: true });
    await copyFile(phase1, phase2);
    await copyFile(combineHashPath(f.dir, RUN_ID, 1), combineHashPath(f.dir, RUN_ID, 2));
    const order: string[] = [];
    const claude = new RecordingFakeAdapter("claude-code");
    const result = await runCombinedReview(input(f, { config: { ...config(f.dir), phase: 2 } }), {
      suiteGate: suiteGate(f.dir, order, () => passed(f.merge)),
      dispatchDeps: { adapters: { "claude-code": claude }, runProcessFn: scripted(order, []), preflightFn: fakeHealthyPreflight },
    });
    assert.equal(result.ok, false);
    assert.ok(result.reason?.includes("belongs to phase 1"), result.reason ?? "");
    assert.deepEqual(order, []);
    assert.equal(claude.seenRequests.length, 0);
  } finally {
    await cleanup(f.dir);
  }
});

test("runCombinedReview with builder_only and reviewer_only both set returns a refusal and runs nothing", async () => {
  const f = await mergedRepo();
  try {
    const order: string[] = [];
    const claude = new RecordingFakeAdapter("claude-code");
    const result = await runCombinedReview(input(f, { config: { ...config(f.dir), builder_only: true } }), {
      suiteGate: suiteGate(f.dir, order, () => passed(f.merge)),
      dispatchDeps: { adapters: { "claude-code": claude }, runProcessFn: scripted(order, []), preflightFn: fakeHealthyPreflight },
    });
    assert.equal(result.ok, false);
    assert.ok(result.reason?.includes("builder_only"), result.reason ?? "");
    assert.deepEqual(order, []);
    assert.equal(claude.seenRequests.length, 0);
  } finally {
    await cleanup(f.dir);
  }
});

test("runCombinedReview passes extraWriterProviders on: a reviewer whose provider wrote a part is warned", async () => {
  const f = await mergedRepo();
  try {
    const order: string[] = [];
    const claude = new RecordingFakeAdapter("claude-code");
    const result = await runCombinedReview(input(f, { extraWriterProviders: ["claude-code"] }), {
      suiteGate: suiteGate(f.dir, order, () => passed(f.merge)),
      dispatchDeps: {
        adapters: { "claude-code": claude },
        runProcessFn: scripted(order, [{ name: "review", run: () => reviewerWrites(f, f.parts, 0, 1) }]),
        preflightFn: fakeHealthyPreflight,
      },
    });
    const combinedReviewPassed: boolean = result.ok;
    assert.equal(combinedReviewPassed, true);
    const ownWorkWarnings: string[] = [...(result.review?.warnings ?? [])];
    assert.ok(ownWorkWarnings.some((w) => w.includes("is reviewing its own prior work")), ownWorkWarnings.join(" | "));
  } finally {
    await cleanup(f.dir);
  }
});

test("a reviewer whose provider wrote a part with ANOTHER model does not review its own work, and is not warned; on the same model it is", async () => {
  for (const [wrote, warned] of [["model-that-builds", false], ["model-that-reviews", true]] as const) {
    const f = await mergedRepo();
    try {
      const order: string[] = [];
      const given = input(f, { extraWriterProviders: ["claude-code"], extraWriterModels: { "claude-code": [wrote] } });
      const result = await runCombinedReview({ ...given, config: { ...given.config, reviewer_model: "model-that-reviews" } }, {
        suiteGate: suiteGate(f.dir, order, () => passed(f.merge)),
        dispatchDeps: {
          adapters: { "claude-code": new RecordingFakeAdapter("claude-code") },
          runProcessFn: scripted(order, [{ name: "review", run: () => reviewerWrites(f, f.parts, 0, 1) }]),
          preflightFn: fakeHealthyPreflight,
        },
      });
      assert.equal(result.ok, true, result.reason ?? "");
      assert.equal(result.review?.warnings.some((w) => w.includes("is reviewing its own prior work")), warned, wrote);
    } finally {
      await cleanup(f.dir);
    }
  }
});

test("one-turn parts written by two providers: the review runs once, and either writer reviewing is warned", async () => {
  const f = await mergedRepo();
  try {
    const order: string[] = [];
    const claude = new RecordingFakeAdapter("claude-code");
    const result = await runCombinedReview(input(f, { extraWriterProviders: ["claude-code", "codex-cli"] }), {
      suiteGate: suiteGate(f.dir, order, () => passed(f.merge)),
      dispatchDeps: {
        adapters: { "claude-code": claude },
        runProcessFn: scripted(order, [{ name: "review", run: () => reviewerWrites(f, f.parts, 0, 1) }]),
        preflightFn: fakeHealthyPreflight,
      },
    });
    assert.equal(result.ok, true, result.reason ?? "");
    assert.equal(claude.seenRequests.length, 1);
    assert.ok(result.review?.warnings.some((w) => w.includes("is reviewing its own prior work")));
  } finally {
    await cleanup(f.dir);
  }
});

test("the combined review is still run, and still demanded, when parts were reviewed early: its prompt carries the early-review note; without a note the prompt has none", async () => {
  const note = "EARLY REVIEWS: some parts of this phase were reviewed on their own.\n- p1-a: reviewed early by claude-code. It reported no problems.\nThis combined review is mandatory and the early reviews do not replace it. You MUST still check the integration of the parts.";
  for (const withNote of [true, false]) {
    const f = await mergedRepo();
    try {
      const order: string[] = [];
      const claude = new RecordingFakeAdapter("claude-code");
      const result = await runCombinedReview(input(f), {
        suiteGate: suiteGate(f.dir, order, () => passed(f.merge)),
        dispatchDeps: {
          adapters: { "claude-code": claude },
          runProcessFn: scripted(order, [{ name: "review", run: () => reviewerWrites(f, f.parts, 0, 1) }]),
          preflightFn: fakeHealthyPreflight,
          ...(withNote ? { combinedReviewNote: note } : {}),
        },
      });
      assert.equal(result.ok, true, result.reason ?? "");
      assert.deepEqual(order, ["suite", "review"], "the suite and the combined review run, early reviews or not");
      const prompt = claude.seenRequests[0]?.prompt ?? "";
      assert.equal(prompt.includes("p1-a: reviewed early by claude-code"), withNote);
      assert.equal(prompt.includes("MUST still check the integration"), withNote);
      assert.ok(prompt.includes("COMBINED work of several parts"), "the combined-work paragraph is there either way");
    } finally {
      await cleanup(f.dir);
    }
  }
});
