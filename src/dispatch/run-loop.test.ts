// Implements PHASE_3_SPEC.md §1.1 -- run-loop.test.ts
// End-to-end dispatch scenarios against real temporary git repositories (continuity.test.ts's own
// established pattern, Phase 1) plus an injected fake AdapterRegistry/runProcessFn standing in for
// a real provider CLI -- no test in this file spawns a real `claude` or `codex` process.
// Covers §8 acceptance criteria #12, #13, #14, #19, #20, #21, #23, #24, #29.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoundaryViolationError, ExitCode, InternalError, LooprArtifactBypassError, RunCancelledError, TurnTimeoutError } from "../domain/errors.ts";
import type { FileRef, HaltSignal, HandoffRecord } from "../domain/relay.ts";
import { readHandoffRecord, writeHandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../domain/run.ts";
import { ChatLogEntry } from "../domain/chat-log.ts";
import type { AdapterRegistry, Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import { runCancelScope, runProcess } from "../util/exec.ts";
import { acquireRunLock, readRunLock, releaseRunLock } from "../util/lock.ts";
import { chatLogPath, handoffPath } from "../util/paths.ts";
import { sha256File } from "../util/hash.ts";
import { revParse } from "../verify/git.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import { checkC5ArtifactAttestation, verifyContinuation } from "../verify/continuity.ts";
import { nextPhaseSpecPath } from "./artifacts.ts";
import type { VerifiedCombineRecord } from "./combine-record.ts";
import { planTurnSequence } from "./plan.ts";
import { createScheduler, type ProviderHealth, type Scheduler } from "./scheduler.ts";
import type { PhaseSpecCheck } from "./spec-check-types.ts";
import { runDispatch, type RunDispatchDeps } from "./run-loop.ts";
import type { PhaseSuiteGate, SuiteVerdict } from "./suite-gate-types.ts";
import { readTurnLedger, upsertTurnLedgerEntry } from "./turn-ledger.ts";
import { planTurnResumeFromLedger } from "./turn-resume.ts";

const GIT_TIMEOUT_MS = 120_000;
const RUN_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";

/**
 * A synthetic, always-healthy `PreflightSummary`, injected via `RunDispatchDeps.preflightFn`
 * (an AUTONOMOUS CRITIQUE addition to `RunDispatchDeps` -- see run-loop.ts's own doc comment on
 * that interface). The real `runPreflight()` shells out to the actual `claude`/`codex` binaries
 * with no injection seam of its own; this repo's own dev machine has Codex CLI installed but not
 * authenticated (confirmed live: `node src/cli/main.ts doctor --providers --json`), which would
 * otherwise make every scenario below fail at PREFLIGHT_FAILED before ever reaching the turn loop
 * under test -- directly defeating §8 acceptance criterion #30's requirement that no test in this
 * phase spawn a real `claude` or `codex` process.
 */
function fakeHealthyPreflight(): Promise<PreflightSummary> {
  return Promise.resolve({
    node: { found: true, version: "24.15.0", inRange: true },
    git: { found: true, version: "2.54.0", inRange: true },
    providers: [
      { provider: "claude-code", cliFound: true, version: "2.1.211", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] },
      { provider: "codex-cli", cliFound: true, version: "0.128.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] },
      { provider: "antigravity-cli", cliFound: true, version: "1.1.20", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] },
    ],
    ok: true,
    problems: [],
  });
}

async function git(repoDir: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ command: "git", args, cwd: repoDir, timeoutMs: GIT_TIMEOUT_MS });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed (exit ${String(result.exitCode)}): ${result.stderr}`);
  }
  return result.stdout;
}

async function initRepo(dir: string): Promise<void> {
  await git(dir, ["init", "--quiet", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test"]);
}

async function commitFile(dir: string, relPath: string, content: string, message: string): Promise<string> {
  await writeFile(`${dir}/${relPath}`, content, "utf8");
  await git(dir, ["add", relPath]);
  await git(dir, ["commit", "--quiet", "-m", message]);
  return (await git(dir, ["rev-parse", "HEAD"])).trim();
}

async function commitFiles(dir: string, files: Readonly<Record<string, string>>, message: string): Promise<string> {
  for (const [relPath, content] of Object.entries(files)) {
    await writeFile(`${dir}/${relPath}`, content, "utf8");
    await git(dir, ["add", relPath]);
  }
  await git(dir, ["commit", "--quiet", "-m", message]);
  return (await git(dir, ["rev-parse", "HEAD"])).trim();
}

async function freshRepoWithSpec(): Promise<string> {
  const dir = await mkdtemp(`${tmpdir()}/osa-run-loop-test-`);
  await initRepo(dir);
  await commitFile(dir, "PHASE_1_SPEC.md", "spec content\n", "add spec");
  await commitFile(dir, "baby_prd.md", "baby prd content\n", "add baby_prd.md");
  await commitFile(dir, "context.md", "context content\n", "add context.md");
  // Pre-exists so a later "revert" scenario reverts to a real recorded blob (not to
  // non-existence, which C3_NO_REVERT does not treat as a revert target).
  await commitFile(dir, "foo.txt", "v0\n", "add foo.txt");
  return dir;
}

function baseConfig(dir: string, overrides: Partial<RunConfig> = {}): RunConfig {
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
    ...overrides,
  };
}

/**
 * `FileRef`s for `freshRepoWithSpec()`'s own `baby_prd.md`/`context.md`/`PHASE_1_SPEC.md`, computed
 * from the real files on disk -- required in every turn's `artifacts_read` since Phase 4's
 * `assertLooprArtifactsReferenced()` now runs unconditionally, for every turn (PHASE_4_SPEC.md
 * §6.3).
 */
async function looprArtifactRefs(dir: string): Promise<{ babyPrd: FileRef; context: FileRef; spec: FileRef }> {
  return {
    babyPrd: { path: "baby_prd.md", sha256: await sha256File(`${dir}/baby_prd.md`) },
    context: { path: "context.md", sha256: await sha256File(`${dir}/context.md`) },
    spec: { path: "PHASE_1_SPEC.md", sha256: await sha256File(`${dir}/PHASE_1_SPEC.md`) },
  };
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
    if (raw.timedOut) {
      return { ok: false, record: null, failure: new TurnTimeoutError("fake-cli timed out") };
    }
    if (raw.exitCode !== 0) {
      return { ok: false, record: null, failure: new InternalError(raw.stderr || "fake-cli failed") };
    }
    return { ok: true, record: null, failure: null };
  }
}

/**
 * A schema-valid draft `HandoffRecord`. `run_id`/`phase`/`turn_index`/`role`/`provider`/
 * `model_tier`/`repo`/`spec_ref` values are placeholders -- `reconcileHandoffRecord` only ever
 * replaces `repo`/`spec_ref`/artifact hashes (§6.3), and none of Phase 3's own logic (continuity
 * checks, prompt assembly) ever reads the other bookkeeping fields, so any schema-valid placeholder
 * is sufficient for them.
 */
function draft(overrides: {
  readonly turnIndex?: number;
  readonly role?: "executor" | "reviewer";
  readonly artifactsRead?: readonly FileRef[];
  readonly artifactsWritten?: readonly FileRef[];
  readonly status?: "completed" | "blocked" | "halted";
  readonly halt?: HaltSignal | null;
} = {}): HandoffRecord {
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
    status: overrides.status ?? "completed",
    work_done: "did work",
    next_steps: [],
    open_questions: [],
    halt: overrides.halt ?? null,
  };
}

async function cleanup(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** Reads and parses every line of the chat log at `chatLogPath(dir, chatLogId)`, or `[]` if it does not exist yet. */
async function readChatLogEntriesForTest(dir: string, chatLogId: string): Promise<ChatLogEntry[]> {
  let raw: string;
  try {
    raw = await readFile(chatLogPath(dir, chatLogId), "utf8");
  } catch {
    return [];
  }
  return raw
    .trim()
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => ChatLogEntry.parse(JSON.parse(line) as unknown));
}

test("runDispatch: clean 3-turn run completes ok, honours model_overrides/timeoutMs/tier per turn, releases the lock", async () => {
  const dir = await freshRepoWithSpec();
  try {
    // z.record over a closed-enum key schema requires every enum member when the object is
    // present at all (verified live: a partial object fails RunConfig validation) -- so "one
    // provider overridden, the other not" isn't an expressible RunConfig; this instead proves each
    // provider is attributed its own distinct value, not the other's or a constant.
    const config = baseConfig(dir, {
      turn_timeout_ms: 60_000,
      model_overrides: { "claude-code": "operator-chosen-claude-override", "codex-cli": "operator-chosen-codex-override" }
    });
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      if (step === 0) {
        await commitFile(dir, "foo.txt", "v1\n", "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
            artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
          }),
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
        // The reviewer turn's Phase 4 responsibility: genuinely produce PHASE_2_SPEC.md (phase: 1,
        // is_final_phase: false) as part of this turn's own commit.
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
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
    assert.equal(result.turns.length, 3);
    assert.deepStrictEqual(
      result.turns.map((t) => [t.archetype, t.provider, t.status, t.continuityVerdict, t.retried]),
      [
        ["executor", "claude-code", "completed", null, false],
        ["executor", "codex-cli", "completed", "CONTINUED", false],
        ["reviewer", "claude-code", "completed", "CONTINUED", false],
      ],
    );

    // model_overrides/timeoutMs/tier passthrough (§8 #23, #24).
    assert.equal(claude.seenRequests[0]?.modelOverride, "operator-chosen-claude-override");
    assert.equal(codex.seenRequests[0]?.modelOverride, "operator-chosen-codex-override");
    for (const req of [...claude.seenRequests, ...codex.seenRequests]) {
      assert.equal(req.timeoutMs, 60_000);
    }
    assert.equal(claude.seenRequests[0]?.tier, "high-volume-low-effort");
    assert.equal(claude.seenRequests[1]?.tier, "verification-grade");

    assert.equal(await readRunLock(dir), null);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch (PHASE_10_SPEC.md §8.2 AC2-a) the chat log is appended incrementally: at the exact moment turn N is spawned, the log already contains 2N+1 entries", async () => {
  // Falsified by any implementation that buffers entries and flushes at the end -- this reads the
  // log FROM INSIDE the fake runProcessFn, at the moment each turn's process would be spawned,
  // which is strictly after capture point 1 (the prompt append) but strictly before capture point 2
  // (the response append) for that same turn. Proves incremental, ordered, before-the-end writing.
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    const observedCountsAtSpawn: number[] = [];
    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      observedCountsAtSpawn.push((await readChatLogEntriesForTest(dir, RUN_ID)).length);
      if (step === 0) {
        await commitFile(dir, "foo.txt", "v1\n", "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
            artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
          }),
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
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, true);
    // Turn 0 is spawned with the log empty except its own just-written prompt entry (1); turn 1 is
    // spawned once turn 0's complete pair (2) plus turn 1's own prompt entry (1) exist (3); turn 2
    // similarly sees 5.
    assert.deepStrictEqual(observedCountsAtSpawn, [1, 3, 5]);

    // And by the end, every turn's complete pair is present -- nothing was lost or double-written.
    const finalEntries = await readChatLogEntriesForTest(dir, RUN_ID);
    assert.equal(finalEntries.length, 6);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: a continuity failure retries exactly once and succeeds", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      if (step === 0) {
        await commitFile(dir, "foo.txt", "v1\n", "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
            artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
          }),
        );
      } else if (step === 1) {
        // Bad attempt: reverts foo.txt entirely -> C3_NO_REVERT fails all-reverted -> REDO.
        await commitFile(dir, "foo.txt", "v0\n", "turn1 (bad, reverts turn0)");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 1, "executor", "codex-cli"),
          draft({ artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }] }),
        );
      } else if (step === 2) {
        // Retry (turnIndex 2): restores foo.txt to turn0's content (undoing the bad revert) and
        // adds bar.txt -- genuinely does not revert any path turn0 touched.
        await commitFiles(dir, { "foo.txt": "v1\n", "bar.txt": "v1\n" }, "turn1 retry (good)");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 2, "executor", "codex-cli"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "bar.txt", sha256: "a".repeat(64) }],
          }),
        );
      } else {
        await commitFile(dir, "PHASE_2_SPEC.md", "phase 2 spec content\n", "turn2 (reviewer, turnIndex 3)");
        const nextSpecSha256 = await sha256File(`${dir}/PHASE_2_SPEC.md`);
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 3, "reviewer", "claude-code"),
          draft({
            role: "reviewer",
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "bar.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: nextSpecSha256 }],
          }),
        );
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    // With RunConfig.model_overrides entirely omitted, every turn falls back to null (§8 #24).
    assert.equal(claude.seenRequests[0]?.modelOverride, null);
    assert.equal(codex.seenRequests[0]?.modelOverride, null);

    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
    // §8 #29: "one extra" turn on a single successful retry.
    assert.equal(result.turns.length, 4);
    assert.deepStrictEqual(
      result.turns.map((t) => [t.turnIndex, t.status, t.continuityVerdict, t.retried]),
      [
        [0, "completed", null, false],
        [1, "completed", "REDO", false],
        [2, "completed", "CONTINUED", true],
        [3, "completed", "CONTINUED", false],
      ],
    );
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: a first turn that ends without its hand-over record is re-prompted once, keeps its work, and the reviewer still sees that work in the diff", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      if (step === 0) {
        // Does real work, then ends its turn without writing the hand-over record.
        await commitFile(dir, "foo.txt", "v1\n", "turn0 (no hand-over record)");
      } else if (step === 1) {
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 1, "executor", "claude-code"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
            artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
          }),
        );
      } else if (step === 2) {
        await commitFile(dir, "bar.txt", "v1\n", "turn2");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 2, "executor", "codex-cli"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "bar.txt", sha256: "a".repeat(64) }],
          }),
        );
      } else {
        await commitFile(dir, "PHASE_2_SPEC.md", "phase 2 spec content\n", "turn3");
        const nextSpecSha256 = await sha256File(`${dir}/PHASE_2_SPEC.md`);
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 3, "reviewer", "claude-code"),
          draft({
            role: "reviewer",
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "bar.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: nextSpecSha256 }],
          }),
        );
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, true);
    assert.deepStrictEqual(
      result.turns.map((t) => [t.turnIndex, t.status, t.retried]),
      [
        [0, "failed", false],
        [1, "completed", true],
        [2, "completed", false],
        [3, "completed", false],
      ],
    );

    // The re-prompt carries the notice; the first attempt did not.
    assert.ok(!claude.seenRequests[0]?.prompt.includes("RETRY NOTICE"));
    assert.ok(claude.seenRequests[1]?.prompt.includes("RETRY NOTICE"));
    assert.ok(claude.seenRequests[1]?.prompt.includes("background"));

    // The work the failed attempt committed was not rewound...
    assert.equal(await readFile(`${dir}/foo.txt`, "utf8"), "v1\n");
    // ...and the reviewer's diff still starts before it, not at the retry's own starting commit.
    const reviewerPrompt = claude.seenRequests[2]?.prompt ?? "";
    assert.ok(reviewerPrompt.includes("foo.txt"));
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: a first turn that ends without its hand-over record twice stops the run with HANDOFF_MISSING after exactly one re-prompt", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };

    let calls = 0;
    const runProcessFn: typeof runProcess = () => {
      calls += 1;
      return Promise.resolve({ exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false });
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(calls, 2);
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, ExitCode.RELAY_SCHEMA_INVALID);
    assert.deepStrictEqual(
      result.turns.map((t) => [t.turnIndex, t.status, t.retried]),
      [
        [0, "failed", false],
        [1, "failed", true],
      ],
    );
    assert.ok(result.problems[0]?.includes("hand-over record"));
    assert.equal(await readRunLock(dir), null);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch (PHASE_10_SPEC.md §8.3 AC3) a rejected continuity attempt's own real exchange survives resetHard under its own turn_index, and the retry gets a distinct turn_index carrying the RETRY NOTICE", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      if (step === 0) {
        await commitFile(dir, "foo.txt", "v1\n", "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
            artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
          }),
        );
      } else if (step === 1) {
        // Bad attempt: reverts foo.txt entirely -> C3_NO_REVERT fails all-reverted -> REDO.
        await commitFile(dir, "foo.txt", "v0\n", "turn1 (bad, reverts turn0)");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 1, "executor", "codex-cli"),
          draft({ artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }] }),
        );
      } else if (step === 2) {
        await commitFiles(dir, { "foo.txt": "v1\n", "bar.txt": "v1\n" }, "turn1 retry (good)");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 2, "executor", "codex-cli"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "bar.txt", sha256: "a".repeat(64) }],
          }),
        );
      } else {
        await commitFile(dir, "PHASE_2_SPEC.md", "phase 2 spec content\n", "turn2 (reviewer, turnIndex 3)");
        const nextSpecSha256 = await sha256File(`${dir}/PHASE_2_SPEC.md`);
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 3, "reviewer", "claude-code"),
          draft({
            role: "reviewer",
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "bar.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: nextSpecSha256 }],
          }),
        );
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, true);
    assert.deepStrictEqual(
      result.turns.map((t) => [t.turnIndex, t.continuityVerdict, t.retried]),
      [
        [0, null, false],
        [1, "REDO", false],
        [2, "CONTINUED", true],
        [3, "CONTINUED", false],
      ],
    );

    // `resetHard` took the rejected attempt's own commit off the branch, and it is kept under KStack's own ref...
    const log = await git(dir, ["log", "--oneline", "--branches"]);
    assert.ok(!log.includes("turn1 (bad, reverts turn0)"));
    assert.match(await git(dir, ["log", "--oneline", "--glob=refs/kstack/kept"]), /turn1 \(bad, reverts turn0\)/);
    assert.ok(result.warnings.some((w) => w.includes("cherry-pick --no-commit")), result.warnings.join("\n"));

    // ...yet the chat log -- living in an untracked, gitignored directory `resetHard` never
    // touches -- is the only remaining record of that attempt's real exchange, and it survived.
    const entries = await readChatLogEntriesForTest(dir, RUN_ID);
    assert.equal(entries.length, 8); // 4 turn attempts (0, 1 rejected, 2 retry, 3) x 2

    const byTurnIndex = (idx: number): ChatLogEntry[] => entries.filter((e) => e.turn_index === idx);

    const rejected = byTurnIndex(1);
    assert.equal(rejected.length, 2);
    const rejectedPrompt = rejected.find((e) => e.entry_kind === "prompt");
    const rejectedResponse = rejected.find((e) => e.entry_kind === "response");
    assert.ok(rejectedPrompt !== undefined && rejectedPrompt.transcript.prompt !== null && rejectedPrompt.transcript.prompt.length > 0);
    assert.ok(rejectedResponse !== undefined && rejectedResponse.outcome !== null && rejectedResponse.outcome.ok === true);

    const retry = byTurnIndex(2);
    assert.equal(retry.length, 2);
    const retryPrompt = retry.find((e) => e.entry_kind === "prompt");
    assert.ok(retryPrompt !== undefined && retryPrompt.transcript.prompt !== null);
    assert.ok(retryPrompt?.transcript.prompt?.includes("RETRY NOTICE:"));
    assert.notEqual(retryPrompt?.turn_index, rejectedPrompt?.turn_index);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch (PHASE_10_SPEC.md §8.3 AC3) a halted turn's own real exchange is present in the chat log", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const haltSignal: HaltSignal = { code: "BLOCKED_ON_HUMAN", message: "need operator input" };
    const artifacts = await looprArtifactRefs(dir);

    const runProcessFn: typeof runProcess = async () => {
      await commitFile(dir, "foo.txt", "v1\n", "turn0 (halted)");
      await writeHandoffRecord(
        handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
        draft({ status: "halted", halt: haltSignal, artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec] }),
      );
      return { exitCode: 0, signal: null, stdout: "halted stdout", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });
    assert.equal(result.ok, false);
    assert.equal(result.turns[0]?.status, "halted");

    const entries = await readChatLogEntriesForTest(dir, RUN_ID);
    assert.equal(entries.length, 2);
    const response = entries.find((e) => e.entry_kind === "response");
    assert.equal(response?.transcript.stdout, "halted stdout");
    assert.equal(response?.outcome?.ok, true); // runTurn's own adapter-level outcome; halted is a record-status decision one layer up.
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch (PHASE_10_SPEC.md §8.3 AC3) a failed (timed-out) turn's own real exchange is present in the chat log", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };

    const runProcessFn: typeof runProcess = async () => ({
      exitCode: null,
      signal: null,
      stdout: "partial output before the timeout",
      stderr: "",
      durationMs: 1,
      timedOut: true,
    });

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });
    assert.equal(result.ok, false);
    assert.equal(result.turns[0]?.status, "failed");

    const entries = await readChatLogEntriesForTest(dir, RUN_ID);
    assert.equal(entries.length, 2);
    const response = entries.find((e) => e.entry_kind === "response");
    assert.equal(response?.outcome?.ok, false);
    assert.equal(response?.outcome?.timed_out, true);
    assert.equal(response?.transcript.stdout, "partial output before the timeout");
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: before a retry is dispatched the repo is hard-reset to the last known-good commit, so a retry that re-reads AND modifies the prior turn's artifact still passes C5", async () => {
  // The third and final layer of today's live-run bug chain, and the one shape that was
  // *structurally* impossible to pass before the reset existed.
  //
  // `reconcileHandoffRecord()` reconciles `artifacts_read` against `ground.headBefore` -- the real
  // commit the turn started from -- while `verifyContinuation()` compares the retry against
  // `prevRecord`, the last *genuinely good* record. For a normal turn those are the same commit.
  // For a retry they were not: the failed attempt's commits were never undone, so the retry's real
  // `headBefore` was the failed attempt's `head_after`, and `artifacts_read` got hashed against the
  // bad content while C5 expected the last-good content. No retry agent behaviour could fix that.
  //
  // The fixture below is deliberately the read-then-modify shape (the retry reads `foo.txt` as
  // turn 0 wrote it and then appends to it), because that is what makes the two baselines produce
  // provably different hashes rather than coincidentally equal ones. Falsified by deleting the
  // `resetHard(config.repo_dir, prevRecord.repo.head_after)` call in `runTurnLoop`: this test then
  // fails with exitCode 6 (CONTINUITY_FAILED) and a retry verdict of IGNORED on C5.
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    const FOO_V1 = "v1\n";
    const FOO_RETRY = "v1\nappended by the retry\n";

    // Held on an object rather than in three `let`s: TypeScript's flow analysis narrows a `let`
    // that is only ever reassigned inside a callback back to its initialiser's type at the
    // assertion sites below, which would make every comparison here vacuous.
    const observed = { turn0HeadAfter: "", badAttemptHeadAfter: "", headSeenAtRetryDispatch: "" };

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      if (step === 0) {
        observed.turn0HeadAfter = await commitFile(dir, "foo.txt", FOO_V1, "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
            artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
          }),
        );
      } else if (step === 1) {
        // Bad attempt: reverts foo.txt entirely -> C3_NO_REVERT all-reverted -> REDO.
        observed.badAttemptHeadAfter = await commitFile(dir, "foo.txt", "v0\n", "turn1 (bad, reverts turn0)");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 1, "executor", "codex-cli"),
          draft({ artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }] }),
        );
      } else if (step === 2) {
        // The retry. Observed *inside* the spawn seam, i.e. at exactly the moment the retry agent's
        // own process would start -- this is the real git state the retry runs against, and the
        // same state `captureGroundTruthBefore()` has just recorded as its `headBefore`.
        observed.headSeenAtRetryDispatch = (await git(dir, ["rev-parse", "HEAD"])).trim();
        // Reads foo.txt as turn 0 left it and *modifies* it -- entirely legitimate work, and the
        // exact case the end-of-turn-disk reconciliation used to make unattestable.
        await commitFile(dir, "foo.txt", FOO_RETRY, "turn1 retry (good: extends turn0's file)");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 2, "executor", "codex-cli"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
          }),
        );
      } else {
        await commitFile(dir, "PHASE_2_SPEC.md", "phase 2 spec content\n", "turn2 (reviewer, turnIndex 3)");
        const nextSpecSha256 = await sha256File(`${dir}/PHASE_2_SPEC.md`);
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 3, "reviewer", "claude-code"),
          draft({
            role: "reviewer",
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: nextSpecSha256 }],
          }),
        );
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
    assert.deepStrictEqual(
      result.turns.map((t) => [t.turnIndex, t.continuityVerdict, t.retried]),
      [
        [0, null, false],
        [1, "REDO", false],
        [2, "CONTINUED", true],
        [3, "CONTINUED", false],
      ],
    );

    // (1) The real git state the retry started from. Not the failed attempt's commit -- the last
    // known-good one, which is precisely the record continuity compares the retry against.
    assert.notEqual(observed.badAttemptHeadAfter, observed.turn0HeadAfter);
    assert.equal(observed.headSeenAtRetryDispatch, observed.turn0HeadAfter);
    assert.notEqual(observed.headSeenAtRetryDispatch, observed.badAttemptHeadAfter);

    // (2) The same fact as the retry's own reconciled record sees it.
    const turn0Record = await readHandoffRecord(handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"));
    const retryRecord = await readHandoffRecord(handoffPath(dir, RUN_ID, 1, 2, "executor", "codex-cli"));
    assert.equal(retryRecord.repo.head_before, turn0Record.repo.head_after);

    // (3) The retry genuinely read turn 0's version of foo.txt and wrote a different one -- the
    // read-then-modify shape. If these two hashes were equal the test would prove nothing.
    const readFoo = retryRecord.artifacts_read.find((r) => r.path === "foo.txt");
    const writtenFoo = retryRecord.artifacts_written.find((r) => r.path === "foo.txt");
    assert.equal(readFoo?.sha256, turn0Record.artifacts_written.find((r) => r.path === "foo.txt")?.sha256);
    assert.notEqual(writtenFoo?.sha256, readFoo?.sha256);

    // (4) And C5/the full verdict pass on their own, re-run directly against the persisted records.
    assert.equal(checkC5ArtifactAttestation(turn0Record, retryRecord).passed, true);
    assert.equal((await verifyContinuation(dir, turn0Record, retryRecord)).verdict, "CONTINUED");

    // (5) The failed attempt's commit really is gone from the branch it was made on.
    const log = await git(dir, ["log", "--format=%H"]);
    assert.ok(log.includes(observed.turn0HeadAfter));
    assert.ok(!log.includes(observed.badAttemptHeadAfter));
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: a continuity failure on both the original and the retry halts at CONTINUITY_FAILED (6)", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      if (step === 0) {
        await commitFile(dir, "foo.txt", "v1\n", "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
            artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
          }),
        );
      } else if (step === 1) {
        // Original attempt (turnIndex 1) reverts foo.txt back to turn0's own pre-turn content.
        await commitFile(dir, "foo.txt", "v0\n", "turn1 attempt 1 (bad, reverts turn0)");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, step, "executor", "codex-cli"),
          draft({ artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }] }),
        );
      } else {
        // Retry (turnIndex 2): reverts foo.txt to its pre-turn0 content *again*, which is what it
        // now takes to stay a REDO. Merely not touching foo.txt is no longer enough: `runTurnLoop`
        // hard-resets the repository to turn0's own commit before dispatching the retry, so the
        // original attempt's revert has already been undone and the retry starts from a repo where
        // foo.txt is v1. It also commits an unrelated file, preserving this fixture's original
        // point that the attempt makes a real commit (R3) rather than an empty git operation.
        await commitFiles(
          dir,
          { "foo.txt": "v0\n", [`noise-${String(step)}.txt`]: "noise\n" },
          `turn1 attempt ${String(step)} (bad, reverts turn0 again)`,
        );
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, step, "executor", "codex-cli"),
          draft({ artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }] }),
        );
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 6);
    assert.equal(result.turns.length, 3);
    assert.deepStrictEqual(
      result.turns.map((t) => [t.turnIndex, t.continuityVerdict, t.retried]),
      [
        [0, null, false],
        [1, "REDO", false],
        [2, "REDO", true],
      ],
    );
    assert.equal(await readRunLock(dir), null);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: a HandoffRecord.status of \"halted\" stops the run immediately, before any continuity check, exitCode RUN_HALTED (11)", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const haltSignal: HaltSignal = { code: "BLOCKED_ON_HUMAN", message: "need operator input" };
    const artifacts = await looprArtifactRefs(dir);

    const runProcessFn: typeof runProcess = async () => {
      await commitFile(dir, "foo.txt", "v1\n", "turn0 (halted)");
      await writeHandoffRecord(
        handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
        draft({
          status: "halted",
          halt: haltSignal,
          artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
        }),
      );
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 11);
    assert.equal(result.turns.length, 1);
    assert.equal(result.turns[0]?.status, "halted");
    assert.equal(result.turns[0]?.continuityVerdict, null);
    assert.deepStrictEqual(result.halt, haltSignal);
    assert.equal(await readRunLock(dir), null);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: an adapter-reported failure (e.g. a timeout) on the first turn halts with zero retry", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };

    const runProcessFn: typeof runProcess = async () => ({
      exitCode: null,
      signal: null,
      stdout: "",
      stderr: "",
      durationMs: 1,
      timedOut: true,
    });

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 10);
    assert.equal(result.turns.length, 1);
    assert.equal(result.turns[0]?.status, "failed");
    assert.equal(result.turns[0]?.retried, false);
    assert.equal(await readRunLock(dir), null);
  } finally {
    await cleanup(dir);
  }
});

const CODEX_OUTAGE = "ERROR codex_models_manager: failed to refresh available models: unexpected status 502 Bad Gateway\nReconnecting... 5/5 (workspace routing discovery failed)";

test("runDispatch: a reviewer turn cut off by a network/provider outage is waited on and run again in place -- the run completes without redoing the executor turns", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);
    const sleeps: number[] = [];

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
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
      } else if (step === 2 || step === 3) {
        // the reviewer is cut off twice (the second wait is also inside the outage)
        return { exitCode: 1, signal: null, stdout: "", stderr: CODEX_OUTAGE, durationMs: 1, timedOut: false };
      } else {
        await commitFile(dir, "PHASE_2_SPEC.md", "phase 2 spec content\n", "turn4");
        const nextSpecSha256 = await sha256File(`${dir}/PHASE_2_SPEC.md`);
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 4, "reviewer", "claude-code"),
          draft({
            role: "reviewer",
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "bar.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: nextSpecSha256 }],
          }),
        );
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, {
      adapters,
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      sleepFn: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      networkRetryDelaysMs: [10, 20, 30],
    });

    assert.equal(result.ok, true);
    assert.equal(call, 5, "two executor turns, then the reviewer three times -- nothing re-run from scratch");
    assert.deepStrictEqual(sleeps, [10, 20]);
    assert.deepStrictEqual(
      result.turns.map((t) => [t.turnIndex, t.archetype, t.status]),
      [
        [0, "executor", "completed"],
        [1, "executor", "completed"],
        [2, "reviewer", "failed"],
        [3, "reviewer", "failed"],
        [4, "reviewer", "completed"],
      ],
    );
    assert.equal(result.warnings.filter((w) => w.includes("could not reach its provider")).length, 2);
    assert.ok(claude.seenRequests[claude.seenRequests.length - 1]?.prompt.includes("cut off by a network or provider outage"));
    assert.equal(await readRunLock(dir), null);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: an outage that outlasts every wait stops the run with the plain 'could not be reached' message after exactly the bounded number of re-runs", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    let calls = 0;
    const runProcessFn: typeof runProcess = () => {
      calls += 1;
      return Promise.resolve({ exitCode: 1, signal: null, stdout: "", stderr: "getaddrinfo ENOTFOUND api.anthropic.com", durationMs: 1, timedOut: false });
    };

    const result = await runDispatch(config, {
      adapters,
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      sleepFn: () => Promise.resolve(),
      networkRetryDelaysMs: [1, 1],
    });

    assert.equal(calls, 3, "the first attempt plus exactly two re-runs");
    assert.equal(result.ok, false);
    assert.ok(result.problems[0]?.includes("could not be reached"));
    assert.equal(await readRunLock(dir), null);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: failures that are NOT an outage (a rate limit, a plain error exit) are never re-run by the network retry", async () => {
  for (const stderr of ["429 Too Many Requests: usage limit reached", "error: unexpected argument --foo"]) {
    const dir = await freshRepoWithSpec();
    try {
      const claude = new RecordingFakeAdapter("claude-code");
      const codex = new RecordingFakeAdapter("codex-cli");
      const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
      let calls = 0;
      const runProcessFn: typeof runProcess = () => {
        calls += 1;
        return Promise.resolve({ exitCode: 1, signal: null, stdout: "", stderr, durationMs: 1, timedOut: false });
      };
      const result = await runDispatch(baseConfig(dir), {
        adapters,
        runProcessFn,
        preflightFn: fakeHealthyPreflight,
        sleepFn: () => Promise.reject(new Error("must not wait")),
        networkRetryDelaysMs: [1, 1],
      });
      assert.equal(calls, 1, stderr);
      assert.equal(result.ok, false);
    } finally {
      await cleanup(dir);
    }
  }
});

test("runDispatch: an unexpected throw (BoundaryViolationError from assertNeutralCommits) still releases the lock", async () => {
  // §8 acceptance criterion #12 explicitly requires lock release to be verified for "an
  // unexpected throw", not only for the modelled RunResult-returning exit paths. run-loop.ts's own
  // top-of-file comment states a `BoundaryViolationError` from `assertNeutralCommits` inside
  // `runTurn` is "deliberately never caught anywhere in this module" and is left to propagate out
  // of `runDispatch` itself -- so this is the one exit path where `runDispatch` throws rather than
  // returning a `RunResult`. FM6/I4 both depend on the lock still being released here: a leaked
  // lock on a boundary violation would deadlock every subsequent run against this repo.
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    const runProcessFn: typeof runProcess = async () => {
      // A commit carrying an AI-attribution trailer -- assertNeutralCommits (called inside
      // runTurn, after ground-truth reconciliation and after both new Phase 4 artifact guards)
      // must reject this with BoundaryViolationError. artifacts_read references all three loopr
      // artifacts so this turn clears the new guards and reaches assertNeutralCommits at all.
      await commitFile(dir, "foo.txt", "v1\n", "turn0 (dirty)\n\nCo-Authored-By: Claude <noreply@anthropic.com>");
      await writeHandoffRecord(
        handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
        draft({
          artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
          artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
        }),
      );
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    await assert.rejects(
      runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight }),
      (err: unknown) => {
        assert.ok(err instanceof BoundaryViolationError);
        return true;
      },
    );

    // The lock must be released even though runDispatch threw rather than returning a RunResult.
    assert.equal(await readRunLock(dir), null);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: osa_cancel (an abort of the cancel scope) while a turn's agent process is running kills it, ends the run, and releases the lock so the next run can start", async () => {
  // A leaked lock here would be held by a LIVE pid (the MCP server itself), which is never reclaimed: every later run in this repository would be
  // refused until the server was restarted.
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const adapters: Partial<AdapterRegistry> = { "claude-code": new RecordingFakeAdapter("claude-code"), "codex-cli": new RecordingFakeAdapter("codex-cli") };
    // The turn's agent is a real child process that would run for a minute; the adapter's own command is ignored.
    const stuck: typeof runProcess = (o) => runProcess({ command: process.execPath, args: ["-e", "setTimeout(() => undefined, 60000)"], cwd: o.cwd, timeoutMs: 120_000 });

    const controller = new AbortController();
    const began = Date.now();
    const settled = await runCancelScope(controller.signal, () => {
      const pending = runDispatch(config, { adapters, runProcessFn: stuck, preflightFn: fakeHealthyPreflight }).then(
        (r) => ({ threw: false as const, result: r }),
        (err: unknown) => ({ threw: true as const, err }),
      );
      setTimeout(() => controller.abort(), 700);
      return pending;
    });
    assert.ok(Date.now() - began < 30_000, "the run ended because of the cancel, not after the child's 60 s sleep or the turn timeout");
    assert.ok(settled.threw || !settled.result.ok, "a cancelled run is not reported as a success");
    assert.equal(await readRunLock(dir), null, "the run lock was released");

    // the next run in this repository can take the lock
    await acquireRunLock(dir, "22222222-2222-4222-8222-222222222222");
    await releaseRunLock(dir, "22222222-2222-4222-8222-222222222222");

    // a dispatch started after the abort stops at its first spawn and still leaves no lock behind
    const afterAbort = await runCancelScope(controller.signal, () =>
      runDispatch(config, { adapters, runProcessFn: runProcess, preflightFn: fakeHealthyPreflight }).then(
        (r) => ({ threw: false as const, result: r }),
        (err: unknown) => ({ threw: true as const, err }),
      ),
    );
    assert.ok(afterAbort.threw ? afterAbort.err instanceof RunCancelledError : !afterAbort.result.ok);
    assert.equal(await readRunLock(dir), null);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: lock contention returns LOCK_HELD (8) without dispatching any turn", async () => {
  const dir = await freshRepoWithSpec();
  try {
    await acquireRunLock(dir, "11111111-1111-1111-1111-111111111111");
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };

    let calls = 0;
    const runProcessFn: typeof runProcess = async () => {
      calls += 1;
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 8);
    assert.deepStrictEqual(result.turns, []);
    assert.equal(calls, 0);
  } finally {
    await releaseRunLock(dir, "11111111-1111-1111-1111-111111111111");
    await cleanup(dir);
  }
});

test("runDispatch: a missing spec_path fails preflight (exitCode 3) before acquiring the lock or touching .osa/runs/**", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { spec_path: "DOES_NOT_EXIST.md" });
    const adapters: Partial<AdapterRegistry> = {
      "claude-code": new RecordingFakeAdapter("claude-code"),
      "codex-cli": new RecordingFakeAdapter("codex-cli")
    };

    let calls = 0;
    const runProcessFn: typeof runProcess = async () => {
      calls += 1;
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 3);
    assert.deepStrictEqual(result.turns, []);
    assert.equal(calls, 0);
    assert.equal(await readRunLock(dir), null);
    assert.ok(result.problems.some((p) => p.includes("DOES_NOT_EXIST.md")));
  } finally {
    await cleanup(dir);
  }
});

// -------------------------------------------------------------------------------------------
// PHASE_4_SPEC.md §6.4 -- extended preflight for baby_prd_path/context_path, and the two new
// loopr-artifact guards' end-to-end wiring through runDispatch (§8 acceptance criteria #20, #21, #23)
// -------------------------------------------------------------------------------------------

test("runDispatch: a missing baby_prd_path fails preflight (exitCode 3) before acquiring the lock or dispatching any turn", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { baby_prd_path: "DOES_NOT_EXIST_BABY_PRD.md" });
    const adapters: Partial<AdapterRegistry> = {
      "claude-code": new RecordingFakeAdapter("claude-code"),
      "codex-cli": new RecordingFakeAdapter("codex-cli")
    };

    let calls = 0;
    const runProcessFn: typeof runProcess = async () => {
      calls += 1;
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 3);
    assert.deepStrictEqual(result.turns, []);
    assert.equal(calls, 0);
    assert.equal(await readRunLock(dir), null);
    assert.ok(result.problems.some((p) => p.includes("DOES_NOT_EXIST_BABY_PRD.md")));
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: a missing context_path fails preflight (exitCode 3) before acquiring the lock or dispatching any turn", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { context_path: "DOES_NOT_EXIST_CONTEXT.md" });
    const adapters: Partial<AdapterRegistry> = {
      "claude-code": new RecordingFakeAdapter("claude-code"),
      "codex-cli": new RecordingFakeAdapter("codex-cli")
    };

    let calls = 0;
    const runProcessFn: typeof runProcess = async () => {
      calls += 1;
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 3);
    assert.deepStrictEqual(result.turns, []);
    assert.equal(calls, 0);
    assert.equal(await readRunLock(dir), null);
    assert.ok(result.problems.some((p) => p.includes("DOES_NOT_EXIST_CONTEXT.md")));
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: a missing executor_prompt_path fails preflight (exitCode 3) before acquiring the lock or dispatching any turn", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { executor_prompt_path: "DOES_NOT_EXIST_STEP11.md" });
    const adapters: Partial<AdapterRegistry> = {
      "claude-code": new RecordingFakeAdapter("claude-code"),
      "codex-cli": new RecordingFakeAdapter("codex-cli")
    };

    let calls = 0;
    const runProcessFn: typeof runProcess = async () => {
      calls += 1;
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 3);
    assert.deepStrictEqual(result.turns, []);
    assert.equal(calls, 0);
    assert.equal(await readRunLock(dir), null);
    assert.ok(result.problems.some((p) => p.includes("DOES_NOT_EXIST_STEP11.md")));
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: a missing reviewer_prompt_path fails preflight (exitCode 3) before acquiring the lock or dispatching any turn; reviewer_prompt_path alone is checked without requiring executor_prompt_path", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { reviewer_prompt_path: "DOES_NOT_EXIST_STEP12.md" });
    const adapters: Partial<AdapterRegistry> = {
      "claude-code": new RecordingFakeAdapter("claude-code"),
      "codex-cli": new RecordingFakeAdapter("codex-cli")
    };

    let calls = 0;
    const runProcessFn: typeof runProcess = async () => {
      calls += 1;
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 3);
    assert.deepStrictEqual(result.turns, []);
    assert.equal(calls, 0);
    assert.equal(await readRunLock(dir), null);
    assert.ok(result.problems.some((p) => p.includes("DOES_NOT_EXIST_STEP12.md")));
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: executor_prompt_path/reviewer_prompt_path content, sanitized, reaches the actual executor/reviewer turns' prompts -- and only those turns", async () => {
  const dir = await freshRepoWithSpec();
  try {
    await commitFile(
      dir,
      "STEP11.md",
      ["---", "name: loopr-step11", "model: sonnet", "---", "", "STEP11 REAL METHODOLOGY MARKER"].join("\n"),
      "add STEP11.md",
    );
    await commitFile(
      dir,
      "STEP12.md",
      ["---", "name: loopr-step12", "model: sonnet", "---", "", "STEP12 REAL METHODOLOGY MARKER"].join("\n"),
      "add STEP12.md",
    );
    const config = baseConfig(dir, { executor_prompt_path: "STEP11.md", reviewer_prompt_path: "STEP12.md" });
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      if (step === 0) {
        await commitFile(dir, "foo.txt", "v1\n", "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
            artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
          }),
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
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });
    assert.equal(result.ok, true);

    // Both executor turns (claude-code turn 0, codex-cli turn 1) receive the sanitized Step 11
    // content, frontmatter stripped -- proving the content reaches whichever provider actually
    // executes the slot, not just the provider the file happens to be customized "for".
    assert.ok(claude.seenRequests[0]?.prompt.includes("STEP11 REAL METHODOLOGY MARKER"));
    assert.ok(codex.seenRequests[0]?.prompt.includes("STEP11 REAL METHODOLOGY MARKER"));
    for (const req of [claude.seenRequests[0], codex.seenRequests[0]]) {
      assert.ok(!req?.prompt.includes("name: loopr-step11"));
    }

    // The reviewer turn (claude-code turn 2) receives Step 12 content, never Step 11's.
    assert.ok(claude.seenRequests[1]?.prompt.includes("STEP12 REAL METHODOLOGY MARKER"));
    assert.ok(!claude.seenRequests[1]?.prompt.includes("STEP11 REAL METHODOLOGY MARKER"));
    assert.ok(!claude.seenRequests[1]?.prompt.includes("name: loopr-step12"));

    // And Step 12 content never leaks into an executor turn's prompt.
    assert.ok(!claude.seenRequests[0]?.prompt.includes("STEP12 REAL METHODOLOGY MARKER"));
    assert.ok(!codex.seenRequests[0]?.prompt.includes("STEP12 REAL METHODOLOGY MARKER"));
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: is_final_phase: true computes and enforces BUILD_COMPLETE.md as the reviewer's expected artifact path, instead of a PHASE_N_SPEC.md pattern", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { is_final_phase: true });
    assert.equal(nextPhaseSpecPath(config.spec_path, config.phase, config.is_final_phase), "BUILD_COMPLETE.md");

    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      if (step === 0) {
        await commitFile(dir, "foo.txt", "v1\n", "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
            artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
          }),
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
        // The reviewer turn's own final-phase responsibility: genuinely produce BUILD_COMPLETE.md,
        // never a PHASE_N_SPEC.md-shaped path.
        await commitFile(dir, "BUILD_COMPLETE.md", "build complete\n", "turn2 (final-phase reviewer)");
        const completeSha256 = await sha256File(`${dir}/BUILD_COMPLETE.md`);
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 2, "reviewer", "claude-code"),
          draft({
            role: "reviewer",
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "bar.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "BUILD_COMPLETE.md", sha256: completeSha256 }],
          }),
        );
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
    assert.equal(result.turns.length, 3);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: a LooprArtifactBypassError on the first turn propagates uncaught with zero retry -- the run halts at exit 12 on the very first occurrence, still releasing the lock", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };

    let calls = 0;
    const runProcessFn: typeof runProcess = async () => {
      calls += 1;
      // Real commit, but the draft never references any loopr artifact in artifacts_read.
      await commitFile(dir, "foo.txt", "v1\n", "turn0");
      await writeHandoffRecord(
        handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
        draft({ artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }] }),
      );
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    await assert.rejects(
      runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight }),
      (err: unknown) => {
        assert.ok(err instanceof LooprArtifactBypassError);
        assert.equal(err.exitCode, 12);
        return true;
      },
    );

    // Zero retry: runProcessFn was invoked exactly once, joining the same zero-retry bucket as
    // BoundaryViolationError/PreflightError/LockHeldError (PHASE_4_SPEC.md §7).
    assert.equal(calls, 1);
    assert.equal(await readRunLock(dir), null);
  } finally {
    await cleanup(dir);
  }
});

// -------------------------------------------------------------------------------------------
// PHASE_7_SPEC.md §8 acceptance criteria 1 and 3 -- role pinning, end-to-end through runDispatch.
// -------------------------------------------------------------------------------------------

test("runDispatch (AC1): role_pins: {A: executor, B: reviewer} produces clean role separation -- no turn has reviewer/A or executor/B, and warnings stays empty", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { role_pins: { "claude-code": "executor", "codex-cli": "reviewer" } });
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      if (step === 0) {
        await commitFile(dir, "foo.txt", "v1\n", "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
            artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
          }),
        );
      } else if (step === 1) {
        await commitFile(dir, "bar.txt", "v1\n", "turn1");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 1, "executor", "claude-code"),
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
          handoffPath(dir, RUN_ID, 1, 2, "reviewer", "codex-cli"),
          draft({
            turnIndex: 2,
            role: "reviewer",
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "bar.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: nextSpecSha256 }],
          }),
        );
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, true);
    assert.equal(result.turns.length, 3);
    assert.deepStrictEqual(
      result.turns.map((t) => [t.archetype, t.provider]),
      [
        ["executor", "claude-code"],
        ["executor", "claude-code"],
        ["reviewer", "codex-cli"],
      ],
    );
    assert.ok(!result.turns.some((t) => t.archetype === "reviewer" && t.provider === "claude-code"));
    assert.ok(!result.turns.some((t) => t.archetype === "executor" && t.provider === "codex-cli"));
    assert.deepStrictEqual(result.warnings, []);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch (AC3): a role_pins state that collapses the reviewer onto the diff-writer produces exactly one non-empty warning naming the provider", async () => {
  const dir = await freshRepoWithSpec();
  try {
    // §6.1 worked table row 2: {A: executor} only, A === executor_providers[0] -- the naive
    // reviewer default (otherProviderId(executor_providers[1]) === A) is banned, so the reviewer
    // slot falls back to executor_providers[1] itself: it reviews the diff it just wrote.
    const config = baseConfig(dir, { role_pins: { "claude-code": "executor" } });
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      if (step === 0) {
        await commitFile(dir, "foo.txt", "v1\n", "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
            artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
          }),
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
          handoffPath(dir, RUN_ID, 1, 2, "reviewer", "codex-cli"),
          draft({
            turnIndex: 2,
            role: "reviewer",
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "bar.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: nextSpecSha256 }],
          }),
        );
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, true);
    assert.deepStrictEqual(
      result.turns.map((t) => [t.archetype, t.provider]),
      [
        ["executor", "claude-code"],
        ["executor", "codex-cli"],
        ["reviewer", "codex-cli"],
      ],
    );
    assert.equal(result.warnings.length, 1);
    assert.ok(result.warnings[0]?.includes("codex-cli"));
    assert.ok(result.warnings[0]?.toLowerCase().includes("own prior work"));
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch: RunResult.warnings is [] for a config with no role_pins (pre-Phase-7 fixture shape, unaffected by this phase)", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      if (step === 0) {
        await commitFile(dir, "foo.txt", "v1\n", "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec],
            artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }],
          }),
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
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

    assert.equal(result.ok, true);
    assert.deepStrictEqual(result.warnings, []);
  } finally {
    await cleanup(dir);
  }
});




const PASS_SHA = "a".repeat(40);

function passed(commit: string): SuiteVerdict {
  return { kind: "passed", testedCommit: commit, reused: false, entryId: "entry-pass", durationMs: 1200 };
}

function failed(commit: string): SuiteVerdict {
  return {
    kind: "not_passed",
    testedCommit: commit,
    result: "failed",
    entryId: "entry-fail",
    logPath: ".osa/runs/x/suite-output/y.log",
    baseline: "pre_existing",
  };
}

// Hands out the scripted verdicts per gate point, in order; the last one repeats.
function scriptedGate(answers: { readonly before_review: readonly SuiteVerdict[]; readonly acceptance: readonly SuiteVerdict[] }): {
  gate: PhaseSuiteGate;
  points: string[];
} {
  const points: string[] = [];
  const used = { before_review: 0, acceptance: 0 };
  const gate: PhaseSuiteGate = {
    verify: async ({ point }) => {
      points.push(point);
      const list = answers[point];
      const verdict = list[Math.min(used[point], list.length - 1)];
      used[point] += 1;
      if (verdict === undefined) throw new Error(`no scripted verdict for ${point}`);
      return verdict;
    },
  };
  return { gate, points };
}

// Three-slot fake run: executor claude (foo.txt), executor codex (bar.txt), then `third` runs as step 2.
test("runDispatch with a suite gate: the gate runs before review and at acceptance, and the reviewer is told the result", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { turn_timeout_ms: 60_000 });
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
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
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const { gate, points } = scriptedGate({ before_review: [passed(PASS_SHA)], acceptance: [passed(PASS_SHA)] });
    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight, suiteGate: gate });

    assert.equal(result.ok, true);
    assert.deepEqual(points, ["before_review", "acceptance"]);
    assert.deepEqual(result.tests, { state: "passed", commit: PASS_SHA, reason: null });
    const reviewerPrompt = claude.seenRequests[1]?.prompt ?? "";
    assert.ok(reviewerPrompt.includes(`OSA ran the project's test command on commit ${PASS_SHA}: passed`), "the reviewer prompt names the tested commit and the result");
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch with a suite gate: a failing suite gets exactly one fix turn, then passes and review continues", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { turn_timeout_ms: 60_000 });
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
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
      } else if (step === 2) {
        await commitFile(dir, "fix.txt", "fixed\n", "fix");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 2, "executor", "codex-cli"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "bar.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "fix.txt", sha256: "a".repeat(64) }],
          }),
        );
      } else {
        await commitFile(dir, "PHASE_2_SPEC.md", "phase 2 spec content\n", "turn3");
        const nextSpecSha256 = await sha256File(`${dir}/PHASE_2_SPEC.md`);
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 3, "reviewer", "claude-code"),
          draft({
            role: "reviewer",
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "fix.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: nextSpecSha256 }],
          }),
        );
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const { gate, points } = scriptedGate({
      before_review: [failed("b".repeat(40)), passed("c".repeat(40))],
      acceptance: [passed("c".repeat(40))],
    });
    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight, suiteGate: gate });

    assert.equal(result.ok, true, result.problems.join("; "));
    assert.deepEqual(points, ["before_review", "before_review", "acceptance"]);
    assert.equal(result.turns.length, 4);
    assert.equal(codex.seenRequests.length, 2, "the fix turn is one more attempt of the last executor slot");
    const fixPrompt = codex.seenRequests[1]?.prompt ?? "";
    assert.ok(fixPrompt.includes("FIX NOTICE: OSA ran the project's test command at commit " + "b".repeat(40) + " and it failed."));
    assert.ok(fixPrompt.includes(".osa/runs/x/suite-output/y.log"));
    const ledger = await readTurnLedger(dir, RUN_ID);
    assert.deepEqual(
      ledger?.entries.filter((entry) => entry.purpose === "fix").map((entry) => entry.turn_index),
      [2],
    );
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch with a suite gate: a suite that still fails after the fix turn is still reviewed (SS1), and the phase ends as TESTS_NOT_PASSED", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { turn_timeout_ms: 60_000 });
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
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
      } else if (step === 3) {
        await commitFile(dir, "PHASE_2_SPEC.md", "phase 2 spec content\n", "reviewer");
        const nextSpecSha256 = await sha256File(`${dir}/PHASE_2_SPEC.md`);
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 3, "reviewer", "claude-code"),
          draft({
            role: "reviewer",
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "fix.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: nextSpecSha256 }],
          }),
        );
      } else {
        await commitFile(dir, "fix.txt", "still broken\n", "fix");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 2, "executor", "codex-cli"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "bar.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "fix.txt", sha256: "a".repeat(64) }],
          }),
        );
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const failing: SuiteVerdict = { ...(failed("b".repeat(40)) as Extract<SuiteVerdict, { kind: "not_passed" }>), failedTests: ["parses empty input", "counts words"], newFailures: ["counts words"], rerunNote: "Only the failed tests were run again and they failed again." };
    const { gate, points } = scriptedGate({ before_review: [failing], acceptance: [failing] });
    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight, suiteGate: gate });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, ExitCode.TESTS_NOT_PASSED);
    assert.equal(result.exitCode, 26);
    assert.equal(claude.seenRequests.length, 2, "the reviewer turn is dispatched after the fix turn, with the failure told to it");
    assert.equal(codex.seenRequests.length, 2, "one fix turn only");
    const reviewerPrompt = claude.seenRequests[1]?.prompt ?? "";
    assert.match(reviewerPrompt, /it did NOT pass, even after one fix attempt/);
    assert.match(reviewerPrompt, /Failing tests \(2\): "parses empty input", "counts words"/);
    assert.match(reviewerPrompt, /Not failing in the baseline run \(new\): "counts words"/);
    assert.match(reviewerPrompt, /treat the tests as NOT verified/);
    assert.deepEqual(points, ["before_review", "before_review", "acceptance"]);
    assert.equal(result.turns.some((t) => t.archetype === "reviewer" && t.status === "completed"), true, "the review is recorded");
    assert.ok(result.problems[0]?.includes("did not pass at bbbbbbbbbbbb (failed, pre-existing; new failing test(s): counts words)"));
    assert.ok(result.problems[0]?.includes("The reviewer still reviewed the work"));
    assert.deepEqual(result.tests, { state: "not_passed", commit: "b".repeat(40), reason: "failed (pre-existing; new: counts words)" });
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch with a suite gate: a failure at acceptance stops as TESTS_NOT_PASSED and gets no fix turn", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { turn_timeout_ms: 60_000 });
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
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
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const { gate, points } = scriptedGate({ before_review: [passed(PASS_SHA)], acceptance: [failed("d".repeat(40))] });
    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight, suiteGate: gate });

    assert.equal(result.exitCode, ExitCode.TESTS_NOT_PASSED);
    assert.deepEqual(points, ["before_review", "acceptance"]);
    assert.equal(codex.seenRequests.length, 1, "no fix turn at acceptance");
    assert.equal(result.tests?.state, "not_passed");
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch without a suite gate: no suite paragraph reaches the reviewer and the result has no tests field", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { turn_timeout_ms: 60_000 });
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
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
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });
    assert.equal(result.ok, true);
    assert.equal("tests" in result, false);
    const reviewerPrompt = claude.seenRequests[1]?.prompt ?? "";
    assert.equal(reviewerPrompt.includes("OSA ran the project's test command"), false);
    assert.equal(reviewerPrompt.includes("OSA did not run the project's tests"), false);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch with a suite gate: a failing suite gets no fix turn when the last executor slot already used its continuity retry, and is still reviewed", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      if (step === 0) {
        await commitFile(dir, "foo.txt", "v1\n", "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({ artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec], artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }] }),
        );
      } else if (step === 1) {
        // Bad attempt: reverts foo.txt entirely, so the continuity check asks for a redo.
        await commitFile(dir, "foo.txt", "v0\n", "turn1 (bad, reverts turn0)");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 1, "executor", "codex-cli"),
          draft({ artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }] }),
        );
      } else if (step === 3) {
        await commitFile(dir, "PHASE_2_SPEC.md", "phase 2 spec content\n", "reviewer");
        const nextSpecSha256 = await sha256File(`${dir}/PHASE_2_SPEC.md`);
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 3, "reviewer", "claude-code"),
          draft({
            role: "reviewer",
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "bar.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: nextSpecSha256 }],
          }),
        );
      } else {
        await commitFiles(dir, { "foo.txt": "v1\n", "bar.txt": "v1\n" }, "turn1 retry (good)");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 2, "executor", "codex-cli"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "bar.txt", sha256: "a".repeat(64) }],
          }),
        );
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const { gate, points } = scriptedGate({ before_review: [failed("b".repeat(40))], acceptance: [failed("b".repeat(40))] });
    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight, suiteGate: gate });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, ExitCode.TESTS_NOT_PASSED);
    assert.deepEqual(points, ["before_review", "acceptance"]);
    assert.equal(codex.seenRequests.length, 2, "the original attempt and its continuity retry only; no fix turn");
    assert.equal(claude.seenRequests.length, 2, "the reviewer turn still runs and is told the suite failed");
    assert.match(claude.seenRequests[1]?.prompt ?? "", /it did NOT pass/);
    const ledger = await readTurnLedger(dir, RUN_ID);
    assert.equal(ledger?.entries.some((entry) => entry.purpose === "fix"), false);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch with a suite gate: a cancel during the suite run is not a pass, ends the run as a cancelled turn does, keeps the work and releases the lock", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { turn_timeout_ms: 60_000 });
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);
    const controller = new AbortController();

    let call = 0;
    const runProcessFn: typeof runProcess = async (options) => {
      const step = call;
      call += 1;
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
        // The fix turn: a real spawn inside the aborted cancel scope stops at once, as any turn would.
        return runProcess({ command: process.execPath, args: ["-e", "0"], cwd: options.cwd, timeoutMs: 30_000 });
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const cancelledVerdict: SuiteVerdict = {
      kind: "not_passed",
      testedCommit: "c".repeat(40),
      result: "cancelled",
      entryId: "entry-cancelled",
      logPath: null,
      baseline: "cannot_tell",
    };
    const points: string[] = [];
    const gate: PhaseSuiteGate = {
      verify: async ({ point }) => {
        points.push(point);
        controller.abort();
        return cancelledVerdict;
      },
    };

    const headBefore = await revParse(dir, "HEAD");
    const settled = await runCancelScope(controller.signal, () =>
      runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight, suiteGate: gate }).then(
        (r) => ({ threw: false as const, result: r }),
        (err: unknown) => ({ threw: true as const, err }),
      ),
    );

    if (settled.threw) assert.ok(settled.err instanceof RunCancelledError, "the cancel surfaces as a cancelled turn does");
    else assert.equal(settled.result.ok, false, "a cancelled suite run is never reported as a success");
    assert.deepEqual(points, ["before_review"], "the suite was never accepted at any other point");
    assert.equal(claude.seenRequests.length, 1, "no reviewer turn is dispatched");
    assert.notEqual(await revParse(dir, "HEAD"), headBefore, "the executors' commits are still there");
    assert.equal(await readRunLock(dir), null, "the run lock was released");
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch with a suite gate: a slot whose continuity retry is already spent in the ledger gets no fix turn and is still reviewed", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const config = baseConfig(dir, { turn_timeout_ms: 60_000 });
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
    const artifacts = await looprArtifactRefs(dir);
    for (const turnIndex of [90, 91]) {
      await upsertTurnLedgerEntry(dir, RUN_ID, {
        phase: 1,
        phase_run_id: RUN_ID,
        turn_index: turnIndex,
        slot_index: 1,
        archetype: "executor",
        provider: "codex-cli",
        session: { support: "none", id: null, mode: "none" },
        state: "completed",
        head_before: "0".repeat(40),
        commits: [],
        handoff_path: `.osa/runs/${RUN_ID}/handoff/1/${String(turnIndex)}-executor-codex-cli.json`,
        failure_kind: null,
        started_at: "2026-08-16T10:00:00.000Z",
        ended_at: "2026-08-16T10:05:00.000Z",
      });
    }

    let call = 0;
    const runProcessFn: typeof runProcess = async () => {
      const step = call;
      call += 1;
      if (step === 0) {
        await commitFile(dir, "foo.txt", "v1\n", "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({ artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec], artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }] }),
        );
      } else if (step === 2) {
        await commitFile(dir, "PHASE_2_SPEC.md", "phase 2 spec content\n", "reviewer");
        const nextSpecSha256 = await sha256File(`${dir}/PHASE_2_SPEC.md`);
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 2, "reviewer", "claude-code"),
          draft({
            role: "reviewer",
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "bar.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: nextSpecSha256 }],
          }),
        );
      } else {
        await commitFile(dir, "bar.txt", "v1\n", "turn1");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 1, "executor", "codex-cli"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }],
            artifactsWritten: [{ path: "bar.txt", sha256: "a".repeat(64) }],
          }),
        );
      }
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const { gate, points } = scriptedGate({ before_review: [failed("b".repeat(40))], acceptance: [failed("b".repeat(40))] });
    const result = await runDispatch(config, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight, suiteGate: gate });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, ExitCode.TESTS_NOT_PASSED);
    assert.deepEqual(points, ["before_review", "acceptance"]);
    assert.equal(codex.seenRequests.length, 1, "no fix turn: the slot already spent its continuity retry in the ledger");
    assert.equal(claude.seenRequests.length, 2, "the reviewer turn ran");
  } finally {
    await cleanup(dir);
  }
});

// SW5 combine review (`reviewer_only`, `RunDispatchDeps.combineSeed`). The seed built here is a test double: the cast stands in for `sealCombineSeed`.
const OK_RAW: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };

/** The merge commit HEAD on `dir`, with `base` as its base and `written` as the combined artifacts. */
async function combineSeedFor(dir: string, base: string, spec: FileRef, written: readonly FileRef[]): Promise<VerifiedCombineRecord> {
  const merge = (await git(dir, ["rev-parse", "HEAD"])).trim();
  const record = draft({ role: "executor", artifactsWritten: [...written] });
  return {
    ...record,
    provider: "claude-code",
    repo: { branch: "main", head_before: base, head_after: merge, commits: [merge] },
    spec_ref: spec,
    work_done: "COMBINE-SEED-MARKER",
  } as VerifiedCombineRecord;
}

/** The reviewer's turn: a new PHASE_2_SPEC.md (and `extraFile`, when given), then its hand-over record reading `reads` back. */
async function reviewerWrites(dir: string, artifacts: { babyPrd: FileRef; context: FileRef; spec: FileRef }, reads: readonly FileRef[], turnIndex: number, step: number, extraFile?: string): Promise<void> {
  if (extraFile !== undefined) await commitFile(dir, extraFile, "extra\n", "reviewer extra");
  await commitFile(dir, "PHASE_2_SPEC.md", `phase 2 spec ${String(step)}\n`, "reviewer");
  await writeHandoffRecord(
    handoffPath(dir, RUN_ID, 1, turnIndex, "reviewer", "claude-code"),
    draft({
      role: "reviewer",
      artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, ...reads],
      artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: await sha256File(`${dir}/PHASE_2_SPEC.md`) }],
    }),
  );
}

/** The executor fix turn on the codex-cli seat: one new file, read back `reads`. */
async function fixWrites(dir: string, artifacts: { babyPrd: FileRef; context: FileRef; spec: FileRef }, reads: readonly FileRef[]): Promise<void> {
  await commitFile(dir, "fix.txt", "fixed\n", "fix");
  await writeHandoffRecord(
    handoffPath(dir, RUN_ID, 1, 0, "executor", "codex-cli"),
    draft({
      artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, ...reads],
      artifactsWritten: [{ path: "fix.txt", sha256: await sha256File(`${dir}/fix.txt`) }],
    }),
  );
}

/** Runs one scripted step per provider call, in order. */
function scriptedSteps(steps: readonly (() => Promise<void>)[]): { runProcessFn: typeof runProcess; calls: () => number } {
  let call = 0;
  const runProcessFn: typeof runProcess = async () => {
    const step = steps[call];
    call += 1;
    if (step === undefined) throw new Error(`unexpected provider call ${String(call)}`);
    await step();
    return OK_RAW;
  };
  return { runProcessFn, calls: () => call };
}

test("runDispatch reviewer_only: refused without a combine seed, before any turn runs", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const claude = new RecordingFakeAdapter("claude-code");
    let calls = 0;
    const runProcessFn: typeof runProcess = async () => {
      calls += 1;
      return OK_RAW;
    };
    await assert.rejects(runDispatch(baseConfig(dir, { reviewer_only: true }), { adapters: { "claude-code": claude }, runProcessFn, preflightFn: fakeHealthyPreflight }), InternalError);
    assert.equal(calls, 0);
    assert.equal(claude.seenRequests.length, 0);
  } finally {
    await cleanup(dir);
  }
});

// Only tsc enforces the brand: the @ts-expect-error below is a compile-time check, and at run time this test only asserts the value it was given.
test("runDispatch reviewer_only: an unbranded record is refused as the combine seed at compile time (only sealCombineSeed makes one)", () => {
  const plain = draft({ role: "executor" });
  // @ts-expect-error a plain HandoffRecord lacks the verified-combine brand, so it cannot be the seed
  const deps: RunDispatchDeps = { combineSeed: plain };
  assert.equal(deps.combineSeed, plain);
});

test("runDispatch reviewer_only: the reviewer is checked against the combine seed, and its prompt carries the seed and the combined-work sentence", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const base = (await git(dir, ["rev-parse", "HEAD"])).trim();
    await commitFile(dir, "combined.txt", "COMBINED-LINE\n", "combined");
    const artifacts = await looprArtifactRefs(dir);
    const combined: FileRef = { path: "combined.txt", sha256: await sha256File(`${dir}/combined.txt`) };
    const seed = await combineSeedFor(dir, base, artifacts.spec, [combined]);
    const claude = new RecordingFakeAdapter("claude-code");
    const { runProcessFn } = scriptedSteps([() => reviewerWrites(dir, artifacts, [combined], 0, 1)]);

    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      combineSeed: seed,
    });

    assert.equal(result.ok, true);
    assert.equal(result.turns[0]?.continuityVerdict, "CONTINUED");
    const prompt = claude.seenRequests[0]?.prompt ?? "";
    assert.ok(prompt.includes("COMBINE-SEED-MARKER"), "the reviewer's prior record is the combine seed");
    assert.ok(prompt.includes("COMBINED work of several parts"), "the reviewer is told it reviews the combined work");
    assert.ok(prompt.includes("+COMBINED-LINE"), "the diff under review runs from the seed's base to the merge");
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only: the seed is the continuity comparison, so a reviewer that does not read the combined artifacts fails it", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const base = (await git(dir, ["rev-parse", "HEAD"])).trim();
    await commitFile(dir, "combined.txt", "COMBINED-LINE\n", "combined");
    const artifacts = await looprArtifactRefs(dir);
    const combined: FileRef = { path: "combined.txt", sha256: await sha256File(`${dir}/combined.txt`) };
    const seed = await combineSeedFor(dir, base, artifacts.spec, [combined]);
    const claude = new RecordingFakeAdapter("claude-code");
    const { runProcessFn } = scriptedSteps([
      () => reviewerWrites(dir, artifacts, [], 0, 1),
      () => reviewerWrites(dir, artifacts, [], 1, 2),
    ]);

    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      combineSeed: seed,
    });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, ExitCode.CONTINUITY_FAILED);
    assert.equal(claude.seenRequests.length, 2, "the one bounded continuity retry, then the run stops");
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only: the reviewer prompt has no combined-work sentence and the seed is not used when reviewer_only is absent", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const artifacts = await looprArtifactRefs(dir);
    const base = (await git(dir, ["rev-parse", "HEAD"])).trim();
    const seed = await combineSeedFor(dir, base, artifacts.spec, []);
    const { runProcessFn } = scriptedSteps([
      async () => {
        await commitFile(dir, "foo.txt", "v1\n", "turn0");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
          draft({ artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec], artifactsWritten: [{ path: "foo.txt", sha256: await sha256File(`${dir}/foo.txt`) }] }),
        );
      },
      async () => {
        await commitFile(dir, "bar.txt", "v1\n", "turn1");
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 1, "executor", "codex-cli"),
          draft({
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: await sha256File(`${dir}/foo.txt`) }],
            artifactsWritten: [{ path: "bar.txt", sha256: await sha256File(`${dir}/bar.txt`) }],
          }),
        );
      },
      () => reviewerWrites(dir, artifacts, [{ path: "foo.txt", sha256: "0".repeat(64) }, { path: "bar.txt", sha256: "0".repeat(64) }], 2, 1),
    ]);

    const result = await runDispatch(baseConfig(dir, { turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude, "codex-cli": codex },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      combineSeed: seed,
    });

    assert.equal(result.ok, true);
    const reviewerPrompt = claude.seenRequests[1]?.prompt ?? "";
    assert.equal(reviewerPrompt.includes("COMBINED work of several parts"), false);
    assert.equal(reviewerPrompt.includes("COMBINE-SEED-MARKER"), false, "the normal run's reviewer reads its own predecessor, not the seed");
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only: resuming with a combine seed carries on at the unfinished reviewer turn", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const base = (await git(dir, ["rev-parse", "HEAD"])).trim();
    await commitFile(dir, "combined.txt", "COMBINED-LINE\n", "combined");
    const artifacts = await looprArtifactRefs(dir);
    const combined: FileRef = { path: "combined.txt", sha256: await sha256File(`${dir}/combined.txt`) };
    const seed = await combineSeedFor(dir, base, artifacts.spec, [combined]);
    const claude = new RecordingFakeAdapter("claude-code");
    const { runProcessFn } = scriptedSteps([() => reviewerWrites(dir, artifacts, [combined], 0, 1)]);

    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      combineSeed: seed,
      turnResume: {
        phase: 1,
        phaseRunId: RUN_ID,
        completed: [],
        unfinished: { slotIndex: 0, lastAttempt: null, reopen: null, cutOffReason: "the run stopped", notReopenedReason: null },
        nextTurnIndex: 0,
        // The ledger's value for a reviewer-only run is the merge itself (its first entry starts there); the diff must still start at the record's base.
        firstSlotHeadBefore: seed.repo.head_after,
      },
    });

    assert.equal(result.ok, true);
    assert.equal(claude.seenRequests.length, 1);
    assert.ok((claude.seenRequests[0]?.prompt ?? "").includes("COMBINE-SEED-MARKER"));
    assert.ok((claude.seenRequests[0]?.prompt ?? "").includes("+COMBINED-LINE"), "the diff runs from the seed's head_before, not from the ledger's value");
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only: a failing suite gets one fix turn on the executor seat that wrote the combined work, then the review runs", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const base = (await git(dir, ["rev-parse", "HEAD"])).trim();
    await commitFile(dir, "combined.txt", "COMBINED-LINE\n", "combined");
    const artifacts = await looprArtifactRefs(dir);
    const combined: FileRef = { path: "combined.txt", sha256: await sha256File(`${dir}/combined.txt`) };
    const seed = await combineSeedFor(dir, base, artifacts.spec, [combined]);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const fixRef: FileRef = { path: "fix.txt", sha256: "0".repeat(64) };
    const { runProcessFn } = scriptedSteps([
      () => fixWrites(dir, artifacts, [combined]),
      () => reviewerWrites(dir, artifacts, [combined, fixRef], 1, 1),
    ]);
    const points: string[] = [];
    const gate: PhaseSuiteGate = {
      verify: async ({ point }) => {
        points.push(point);
        const head = (await git(dir, ["rev-parse", "HEAD"])).trim();
        return points.length === 1 ? failed(seed.repo.head_after) : passed(head);
      },
    };

    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude, "codex-cli": codex },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      suiteGate: gate,
      combineSeed: seed,
    });

    assert.equal(result.ok, true);
    assert.deepEqual(points, ["before_review", "before_review"]);
    assert.deepEqual(
      result.turns.map((t) => [t.archetype, t.provider]),
      [
        ["executor", "codex-cli"],
        ["reviewer", "claude-code"],
      ],
    );
    assert.equal(codex.seenRequests.length, 1);
    assert.equal(claude.seenRequests.length, 1);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only: a suite that still fails after the one fix turn is still reviewed, then stops as not passed", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const base = (await git(dir, ["rev-parse", "HEAD"])).trim();
    await commitFile(dir, "combined.txt", "COMBINED-LINE\n", "combined");
    const artifacts = await looprArtifactRefs(dir);
    const combined: FileRef = { path: "combined.txt", sha256: await sha256File(`${dir}/combined.txt`) };
    const seed = await combineSeedFor(dir, base, artifacts.spec, [combined]);
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const fixRef: FileRef = { path: "fix.txt", sha256: "0".repeat(64) };
    const { runProcessFn } = scriptedSteps([() => fixWrites(dir, artifacts, [combined]), () => reviewerWrites(dir, artifacts, [combined, fixRef], 1, 1)]);
    const { gate, points } = scriptedGate({ before_review: [failed(seed.repo.head_after)], acceptance: [failed(seed.repo.head_after)] });

    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude, "codex-cli": codex },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      suiteGate: gate,
      combineSeed: seed,
    });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, ExitCode.TESTS_NOT_PASSED);
    assert.deepEqual(points, ["before_review", "before_review", "acceptance"]);
    assert.equal(codex.seenRequests.length, 1);
    assert.equal(claude.seenRequests.length, 1, "the combined review still ran and was told the suite failed");
    assert.match(claude.seenRequests[0]?.prompt ?? "", /it did NOT pass/);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only: the suite runs once before review, and acceptance reuses that verdict when the reviewer committed only its next-phase spec", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const base = (await git(dir, ["rev-parse", "HEAD"])).trim();
    await commitFile(dir, "combined.txt", "COMBINED-LINE\n", "combined");
    const artifacts = await looprArtifactRefs(dir);
    const combined: FileRef = { path: "combined.txt", sha256: await sha256File(`${dir}/combined.txt`) };
    const seed = await combineSeedFor(dir, base, artifacts.spec, [combined]);
    const claude = new RecordingFakeAdapter("claude-code");
    const { runProcessFn } = scriptedSteps([() => reviewerWrites(dir, artifacts, [combined], 0, 1)]);
    const { gate, points } = scriptedGate({ before_review: [passed(seed.repo.head_after)], acceptance: [] });

    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      suiteGate: gate,
      combineSeed: seed,
    });

    assert.equal(result.ok, true);
    assert.deepEqual(points, ["before_review"]);
    assert.deepEqual(result.tests, { state: "passed", commit: seed.repo.head_after, reason: null });
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only: a reviewer that changes more than its next-phase spec gets the suite run again on the new HEAD, and the phase passes when it passes", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const base = (await git(dir, ["rev-parse", "HEAD"])).trim();
    await commitFile(dir, "combined.txt", "COMBINED-LINE\n", "combined");
    const artifacts = await looprArtifactRefs(dir);
    const combined: FileRef = { path: "combined.txt", sha256: await sha256File(`${dir}/combined.txt`) };
    const seed = await combineSeedFor(dir, base, artifacts.spec, [combined]);
    const claude = new RecordingFakeAdapter("claude-code");
    const { runProcessFn } = scriptedSteps([() => reviewerWrites(dir, artifacts, [combined], 0, 1, "extra.txt")]);
    const { gate, points } = scriptedGate({ before_review: [passed(seed.repo.head_after)], acceptance: [passed("after-review")] });
    const events: { event: string; data: Readonly<Record<string, unknown>> }[] = [];

    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      suiteGate: gate,
      combineSeed: seed,
      onReviewDuringSuite: async (event, data) => {
        events.push({ event, data });
      },
    });

    assert.equal(result.ok, true);
    assert.deepEqual(points, ["before_review", "acceptance"], "the suite ran again on the new HEAD");
    assert.deepEqual(events.map((e) => e.event), ["combined_review_suite_rerun"]);
    assert.deepEqual(events[0]?.data.changed, ["extra.txt"]);
    assert.ok(!result.problems.join(" ").includes("does not run them again"));
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only: when the rerun after the reviewer's changes fails, the phase ends as tests not passed through the normal gate, not as a mid-run stop", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const base = (await git(dir, ["rev-parse", "HEAD"])).trim();
    await commitFile(dir, "combined.txt", "COMBINED-LINE\n", "combined");
    const artifacts = await looprArtifactRefs(dir);
    const combined: FileRef = { path: "combined.txt", sha256: await sha256File(`${dir}/combined.txt`) };
    const seed = await combineSeedFor(dir, base, artifacts.spec, [combined]);
    const claude = new RecordingFakeAdapter("claude-code");
    const { runProcessFn } = scriptedSteps([() => reviewerWrites(dir, artifacts, [combined], 0, 1, "extra.txt")]);
    const { gate, points } = scriptedGate({ before_review: [passed(seed.repo.head_after)], acceptance: [failed("after-review")] });
    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      suiteGate: gate,
      combineSeed: seed,
    });
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, ExitCode.TESTS_NOT_PASSED);
    assert.deepEqual(points, ["before_review", "acceptance"]);
    assert.ok(!result.problems.join(" ").includes("does not run them again"), result.problems.join(" "));
  } finally {
    await cleanup(dir);
  }
});

// SW5 combined review, review round 2. Each test names the review item it covers.

const UNVERIFIED: SuiteVerdict = { kind: "unverified", reason: "no_command" };

/** A repository with the spec, a base commit, and one combined file on top of it; `seed` is the record of that merge. */
async function combinedRepo(): Promise<{
  dir: string;
  artifacts: { babyPrd: FileRef; context: FileRef; spec: FileRef };
  combined: FileRef;
  seed: VerifiedCombineRecord;
}> {
  const dir = await freshRepoWithSpec();
  const base = (await git(dir, ["rev-parse", "HEAD"])).trim();
  await commitFile(dir, "combined.txt", "COMBINED-LINE\n", "combined");
  const artifacts = await looprArtifactRefs(dir);
  const combined: FileRef = { path: "combined.txt", sha256: await sha256File(`${dir}/combined.txt`) };
  const seed = await combineSeedFor(dir, base, artifacts.spec, [combined]);
  return { dir, artifacts, combined, seed };
}

test("runDispatch reviewer_only, item 1: a reviewer cut off and resumed with the seed diffs from the record's head_before to the merge", async () => {
  const { dir, artifacts, combined, seed } = await combinedRepo();
  try {
    const config = baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 });
    const claude = new RecordingFakeAdapter("claude-code");
    const cut = await runDispatch(config, {
      adapters: { "claude-code": claude },
      runProcessFn: async () => ({ ...OK_RAW, timedOut: true }),
      preflightFn: fakeHealthyPreflight,
      combineSeed: seed,
    });
    assert.equal(cut.ok, false);
    const resume = await planTurnResumeFromLedger({ repoDir: dir, osaRunId: RUN_ID, phase: 1, plan: planTurnSequence(config) });
    if (resume === null || "refused" in resume) throw new Error(`expected a resume plan, got ${JSON.stringify(resume)}`);
    assert.equal(resume.firstSlotHeadBefore, seed.repo.head_after, "the ledger holds the merge as the reviewer's start");
    const { runProcessFn } = scriptedSteps([() => reviewerWrites(dir, artifacts, [combined], resume.nextTurnIndex, 2)]);

    const result = await runDispatch(config, {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      combineSeed: seed,
      turnResume: resume,
    });

    assert.equal(result.ok, true);
    assert.ok((claude.seenRequests.at(-1)?.prompt ?? "").includes("+COMBINED-LINE"), "the resumed reviewer sees the combined change, not an empty diff");
  } finally {
    await cleanup(dir);
  }
});

/**
 * A reviewer turn that really ran and completed, then the resume plan the ledger gives for it: its one finished slot is a reconciled record, as a
 * real resume reads it. Returns the plan.
 */
async function completedReviewerPlan(dir: string, artifacts: { babyPrd: FileRef; context: FileRef; spec: FileRef }, combined: FileRef, seed: VerifiedCombineRecord) {
  const config = baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 });
  const first = await runDispatch(config, {
    adapters: { "claude-code": new RecordingFakeAdapter("claude-code") },
    runProcessFn: scriptedSteps([() => reviewerWrites(dir, artifacts, [combined], 0, 1)]).runProcessFn,
    preflightFn: fakeHealthyPreflight,
    combineSeed: seed,
  });
  assert.equal(first.ok, true);
  const plan = await planTurnResumeFromLedger({ repoDir: dir, osaRunId: RUN_ID, phase: 1, plan: planTurnSequence(config) });
  if (plan === null || "refused" in plan) throw new Error(`expected a resume plan, got ${JSON.stringify(plan)}`);
  assert.equal(plan.completed.length, 1, "the reviewer turn is the one finished slot");
  return plan;
}

test("runDispatch reviewer_only, item 1: a finished reviewer record that does not continue the seed is refused on resume, and nothing runs", async () => {
  const { dir, artifacts, combined, seed } = await combinedRepo();
  try {
    const plan = await completedReviewerPlan(dir, artifacts, combined, seed);
    const done = plan.completed[0] as (typeof plan.completed)[number];
    const claude = new RecordingFakeAdapter("claude-code");
    await assert.rejects(
      runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
        adapters: { "claude-code": claude },
        runProcessFn: async () => OK_RAW,
        preflightFn: fakeHealthyPreflight,
        combineSeed: seed,
        turnResume: {
          ...plan,
          completed: [{ ...done, record: { ...done.record, artifacts_read: done.record.artifacts_read.filter((r) => r.path !== combined.path) } }],
        },
      }),
      InternalError,
    );
    assert.equal(claude.seenRequests.length, 0);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only, item 1: a finished reviewer record that continues the seed is accepted on resume, with nothing run", async () => {
  const { dir, artifacts, combined, seed } = await combinedRepo();
  try {
    const plan = await completedReviewerPlan(dir, artifacts, combined, seed);
    const claude = new RecordingFakeAdapter("claude-code");
    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn: async () => OK_RAW,
      preflightFn: fakeHealthyPreflight,
      combineSeed: seed,
      turnResume: plan,
    });
    assert.equal(result.ok, true);
    assert.equal(claude.seenRequests.length, 0);
  } finally {
    await cleanup(dir);
  }
});

/** A combined review cut off after its one fix turn, then resumed: the resume must be refused and nothing run. */
async function cutOffAfterFix(processLevel: "full" | "light"): Promise<void> {
  const { dir, artifacts, combined, seed } = await combinedRepo();
  try {
    const config = baseConfig(dir, { reviewer_only: true, process_level: processLevel, turn_timeout_ms: 60_000 });
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    let call = 0;
    const cut = await runDispatch(config, {
      adapters: { "claude-code": claude, "codex-cli": codex },
      runProcessFn: async () => {
        call += 1;
        if (call === 1) {
          await fixWrites(dir, artifacts, [combined]);
          return OK_RAW;
        }
        return { ...OK_RAW, timedOut: true };
      },
      preflightFn: fakeHealthyPreflight,
      suiteGate: scriptedGate({ before_review: [failed(seed.repo.head_after), passed(seed.repo.head_after)], acceptance: [] }).gate,
      combineSeed: seed,
    });
    assert.equal(cut.ok, false);
    assert.equal(codex.seenRequests.length, 1, "the one fix turn ran");
    assert.equal(claude.seenRequests.length, 1, "the reviewer was cut off");

    let calls = 0;
    const gate = scriptedGate({ before_review: [passed(seed.repo.head_after)], acceptance: [] });
    const again = await runDispatch(config, {
      adapters: { "claude-code": claude, "codex-cli": codex },
      runProcessFn: async () => {
        calls += 1;
        return OK_RAW;
      },
      preflightFn: fakeHealthyPreflight,
      suiteGate: gate.gate,
      combineSeed: seed,
    });
    assert.equal(again.ok, false);
    assert.ok(
      again.problems.join(" ").includes("A combined review that was cut off after its fix turn cannot be resumed; start the review again from the merge commit"),
      again.problems.join(" "),
    );
    assert.equal(calls, 0, "no provider call");
    assert.deepEqual(gate.points, [], "no suite run");
    assert.equal(codex.seenRequests.length, 1);
    assert.equal(claude.seenRequests.length, 1);
  } finally {
    await cleanup(dir);
  }
}

test("runDispatch reviewer_only, item 2, full mode: a review cut off after its fix turn is refused on resume, and nothing runs", async () => {
  await cutOffAfterFix("full");
});

test("runDispatch reviewer_only, item 2, light mode: a review cut off after its fix turn is refused on resume, and nothing runs", async () => {
  await cutOffAfterFix("light");
});

test("runDispatch reviewer_only, item 3: a reviewer fallback never lands on a provider that wrote a part (extraWriterProviders)", async () => {
  const { dir, seed } = await combinedRepo();
  try {
    const claude = new RecordingFakeAdapter("claude-code");
    const codex = new RecordingFakeAdapter("codex-cli");
    const real = createScheduler({ limits: { "claude-code": 1, "codex-cli": 1 } });
    const healthSeen: ProviderHealth[] = [];
    const scheduler: Scheduler = {
      ...real,
      pickBackup: (failed, kind, health) => {
        healthSeen.push(health);
        return real.pickBackup(failed, kind, health);
      },
    };
    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude, "codex-cli": codex },
      // The reviewer's process fails with a usage limit, which the fallback classifies as rate_limit (failure-kind.ts).
      runProcessFn: async () => ({ ...OK_RAW, exitCode: 1, stderr: "usage limit reached" }),
      preflightFn: fakeHealthyPreflight,
      combineSeed: seed,
      scheduler,
      fallback: "auto",
      extraWriterProviders: ["codex-cli"],
    });
    assert.equal(result.ok, false);
    assert.equal(healthSeen.length, 1, "the reviewer's failure asked for a backup once");
    assert.equal(healthSeen[0]?.["codex-cli"], "unhealthy", "the provider that wrote a part is excluded from the backups");
    assert.equal(codex.seenRequests.length, 0, "the reviewer did not move onto the builder's provider");
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only, item 3: the reviewer's own-work warning fires when its provider is in extraWriterProviders", async () => {
  const { dir, artifacts, combined, seed } = await combinedRepo();
  try {
    const claude = new RecordingFakeAdapter("claude-code");
    const { runProcessFn } = scriptedSteps([() => reviewerWrites(dir, artifacts, [combined], 0, 1)]);
    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      combineSeed: seed,
      extraWriterProviders: ["claude-code"],
    });
    assert.equal(result.ok, true);
    assert.ok(result.warnings.some((w) => w.includes("is reviewing its own prior work")), result.warnings.join(" | "));
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only, item 3: no extraWriterProviders means no own-work warning for a reviewer on another provider", async () => {
  const { dir, artifacts, combined, seed } = await combinedRepo();
  try {
    const claude = new RecordingFakeAdapter("claude-code");
    const { runProcessFn } = scriptedSteps([() => reviewerWrites(dir, artifacts, [combined], 0, 1)]);
    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      combineSeed: seed,
    });
    assert.equal(result.ok, true);
    assert.equal(result.warnings.some((w) => w.includes("is reviewing its own prior work")), false);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only, item 4a: an unverified suite does not skip acceptance: a reviewer that changed src/ is refused by the gate", async () => {
  const { dir, artifacts, combined, seed } = await combinedRepo();
  try {
    const claude = new RecordingFakeAdapter("claude-code");
    const { runProcessFn } = scriptedSteps([
      async () => {
        await mkdir(`${dir}/src`, { recursive: true });
        await reviewerWrites(dir, artifacts, [combined], 0, 1, "src/x.ts");
      },
    ]);
    const { gate, points } = scriptedGate({ before_review: [UNVERIFIED], acceptance: [failed(seed.repo.head_after)] });
    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      suiteGate: gate,
      combineSeed: seed,
    });
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, ExitCode.TESTS_NOT_PASSED);
    assert.deepEqual(points, ["before_review", "acceptance"], "acceptance ran the gate itself");
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only, item 4a golden: an unverified suite with a spec-only reviewer still gets acceptance from the gate", async () => {
  const { dir, artifacts, combined, seed } = await combinedRepo();
  try {
    const claude = new RecordingFakeAdapter("claude-code");
    const { runProcessFn } = scriptedSteps([() => reviewerWrites(dir, artifacts, [combined], 0, 1)]);
    const { gate, points } = scriptedGate({ before_review: [UNVERIFIED], acceptance: [passed(seed.repo.head_after)] });
    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      suiteGate: gate,
      combineSeed: seed,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(points, ["before_review", "acceptance"]);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only, item 4b: a reviewer that renames a file into the next-phase spec path counts as changing the old name, so the suite runs again", async () => {
  const { dir, artifacts, combined, seed } = await combinedRepo();
  try {
    const claude = new RecordingFakeAdapter("claude-code");
    const { runProcessFn } = scriptedSteps([
      async () => {
        await git(dir, ["mv", "foo.txt", "PHASE_2_SPEC.md"]);
        await git(dir, ["commit", "--quiet", "-m", "reviewer rename"]);
        await writeHandoffRecord(
          handoffPath(dir, RUN_ID, 1, 0, "reviewer", "claude-code"),
          draft({
            role: "reviewer",
            artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, combined],
            artifactsWritten: [{ path: "PHASE_2_SPEC.md", sha256: await sha256File(`${dir}/PHASE_2_SPEC.md`) }],
          }),
        );
      },
    ]);
    const { gate, points } = scriptedGate({ before_review: [passed(seed.repo.head_after)], acceptance: [failed("after-review")] });
    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      suiteGate: gate,
      combineSeed: seed,
    });
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, ExitCode.TESTS_NOT_PASSED);
    assert.deepEqual(points, ["before_review", "acceptance"], "the suite ran again");
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only, item 4c: a reviewer that commits a file under runs/ other than its next-phase spec gets the suite run again", async () => {
  const { dir, artifacts, combined, seed } = await combinedRepo();
  try {
    const claude = new RecordingFakeAdapter("claude-code");
    const { runProcessFn } = scriptedSteps([
      async () => {
        await mkdir(`${dir}/runs`, { recursive: true });
        await reviewerWrites(dir, artifacts, [combined], 0, 1, "runs/notes.txt");
      },
    ]);
    const { gate, points } = scriptedGate({ before_review: [passed(seed.repo.head_after)], acceptance: [passed("after-review")] });
    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      suiteGate: gate,
      combineSeed: seed,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(points, ["before_review", "acceptance"]);
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch reviewer_only, item 4d: an uncommitted edit left after the reviewer's turn is committed and the suite runs again", async () => {
  const { dir, artifacts, combined, seed } = await combinedRepo();
  try {
    const claude = new RecordingFakeAdapter("claude-code");
    const { runProcessFn } = scriptedSteps([() => reviewerWrites(dir, artifacts, [combined], 0, 1)]);
    const specCheck: PhaseSpecCheck = {
      check: async () => {
        await writeFile(`${dir}/left-over.txt`, "uncommitted\n", "utf8");
        return { ok: true };
      },
    };
    const { gate, points } = scriptedGate({ before_review: [passed(seed.repo.head_after)], acceptance: [passed("after-review")] });
    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, turn_timeout_ms: 60_000 }), {
      adapters: { "claude-code": claude },
      runProcessFn,
      preflightFn: fakeHealthyPreflight,
      suiteGate: gate,
      combineSeed: seed,
      specCheck,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(points, ["before_review", "acceptance"], "the leftover was committed and the suite ran on the new HEAD");
    assert.equal((await git(dir, ["status", "--porcelain", "--", "left-over.txt"])).trim(), "", "the leftover is committed");
  } finally {
    await cleanup(dir);
  }
});

test("runDispatch, item 5c: builder_only and reviewer_only together return a refusal result, not a throw, and run nothing", async () => {
  const { dir, seed } = await combinedRepo();
  try {
    let calls = 0;
    const result = await runDispatch(baseConfig(dir, { reviewer_only: true, builder_only: true }), {
      combineSeed: seed,
      preflightFn: fakeHealthyPreflight,
      runProcessFn: async () => {
        calls += 1;
        return OK_RAW;
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, ExitCode.USAGE);
    assert.ok(result.problems.join(" ").includes("reviewer_only and builder_only"), result.problems.join(" "));
    assert.equal(calls, 0);
  } finally {
    await cleanup(dir);
  }
});

for (const [what, missing] of [["a turn is done again", false], ["a turn without its hand-over record is run again", true]] as const) {
  test(`runDispatch moves no branch that the person switched to while a turn ran (${what})`, async () => {
    const dir = await freshRepoWithSpec();
    try {
      await git(dir, ["branch", "older"]);
      const older = (await git(dir, ["rev-parse", "older"])).trim();
      // Where a turn is done again the person makes a branch of their own at the tip, so that only the branch tells the reset to stop.
      const theirs = missing ? "older" : "mine";
      let before = older;
      const build = (await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
      const claude = new RecordingFakeAdapter("claude-code");
      const codex = new RecordingFakeAdapter("codex-cli");
      const adapters: Partial<AdapterRegistry> = { "claude-code": claude, "codex-cli": codex };
      const artifacts = await looprArtifactRefs(dir);
      let call = 0;
      const runProcessFn: typeof runProcess = async () => {
        const step = call;
        call += 1;
        if (step === 0) {
          await commitFile(dir, "foo.txt", "v1\n", "turn0");
          await writeHandoffRecord(
            handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
            draft({ artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec], artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }] }),
          );
        } else if (step === 1) {
          if (!missing) {
            await commitFile(dir, "foo.txt", "v0\n", "turn1 (bad, reverts turn0)");
            await writeHandoffRecord(
              handoffPath(dir, RUN_ID, 1, 1, "executor", "codex-cli"),
              draft({ artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec, { path: "foo.txt", sha256: "a".repeat(64) }] }),
            );
          }
          await git(dir, ["checkout", "--quiet", ...(missing ? [] : ["-b"]), theirs]);
          before = (await git(dir, ["rev-parse", "HEAD"])).trim();
        }
        return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
      };

      const result = await runDispatch(baseConfig(dir), { adapters, runProcessFn, preflightFn: fakeHealthyPreflight });

      assert.equal((await git(dir, ["rev-parse", theirs])).trim(), before, result.problems.join("\n"));
      assert.equal(result.ok, false);
      const said = result.problems.join("\n");
      assert.ok(said.includes(`branch ${theirs}`), said);
      assert.ok(said.includes(build) && /git -C [^`]* switch /.test(said), said);
    } finally {
      await cleanup(dir);
    }
  });
}

test("runDispatch commits none of the person's edits on a branch that they switched to while a turn ran", async () => {
  const dir = await freshRepoWithSpec();
  try {
    const build = (await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    const claude = new RecordingFakeAdapter("claude-code");
    const artifacts = await looprArtifactRefs(dir);
    let before = "";
    const runProcessFn: typeof runProcess = async () => {
      // Only the first turn does anything.
      if (before !== "") return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
      await commitFile(dir, "foo.txt", "v1\n", "turn0");
      await writeHandoffRecord(
        handoffPath(dir, RUN_ID, 1, 0, "executor", "claude-code"),
        draft({ artifactsRead: [artifacts.babyPrd, artifacts.context, artifacts.spec], artifactsWritten: [{ path: "foo.txt", sha256: "a".repeat(64) }] }),
      );
      await git(dir, ["checkout", "--quiet", "-b", "mine"]);
      before = (await git(dir, ["rev-parse", "HEAD"])).trim();
      await writeFile(join(dir, "foo.txt"), "the person's edit\n", "utf8");
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    };

    const result = await runDispatch(baseConfig(dir), { adapters: { "claude-code": claude }, runProcessFn, preflightFn: fakeHealthyPreflight });

    const said = result.problems.join("\n");
    assert.equal(result.ok, false);
    assert.equal((await git(dir, ["rev-parse", "mine"])).trim(), before, said);
    assert.match(await git(dir, ["status", "--porcelain", "--", "foo.txt"]), /^ M foo\.txt/);
    assert.ok(said.includes("branch mine") && said.includes(build) && /committed nothing/.test(said), said);
  } finally {
    await cleanup(dir);
  }
});
