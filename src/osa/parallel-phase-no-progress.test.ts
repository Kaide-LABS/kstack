// The combined review of a phase built in parts when one of its turns is stopped by a no-progress window (the hang of the benchmark run: the turn after
// the parts sat on a command that used CPU for 2 hours). The stopped review gets ONE more attempt of its own, told why the last was stopped; it is not
// run again when the stopped turn committed, when the run was cancelled, or for any other failure, and a second stop ends the phase as before. Real git
// worktrees and a real combine; the review is a fake (no provider). The fixture is that of parallel-phase.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode } from "../domain/errors.ts";
import { writeHandoffRecord, type HandoffRecord } from "../domain/relay.ts";
import { RunConfig, type NoProgressStop } from "../domain/run.ts";
import { partName, upsertPart, type PartLetter } from "../dispatch/parts-index.ts";
import type { PartOutcome, PartsRunInput, PartsRunResult } from "../dispatch/parts-swarm.ts";
import type { PartReviewOutcome } from "../dispatch/part-reviewer.ts";
import type { TurnAttemptSummary } from "../dispatch/run-loop.ts";
import { createPartWorktree } from "../verify/worktree.ts";
import { runCancelScope } from "../util/exec.ts";
import { sha256String } from "../util/hash.ts";
import { partsIndexPath, combineHashPath, combinePath, combineReviewPath, handoffPath, worktreeRegistryPath } from "../util/paths.ts";
import type { PhaseSuiteGate } from "../dispatch/suite-gate-types.ts";
import { MemoryEventSink } from "./events.ts";
import { runParallelPhase, type ParallelPhaseDeps, type ParallelPhaseInput } from "./parallel-phase.ts";
import type { runCombinedReview } from "../dispatch/parts-review.ts";

const OSA_RUN = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";
const REVIEW_RUN = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
const SPEC = "runs/6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e/spec/PHASE_1_SPEC.md";
const GIT_TIMEOUT = 120_000;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }, timeout: GIT_TIMEOUT }).trim();
}

const TEMPLATE = RunConfig.parse({
  run_id: REVIEW_RUN,
  repo_dir: "/template/unused",
  executor_providers: ["codex-cli", "claude-code"],
  turn_timeout_ms: 60_000,
  phase: 1,
  spec_path: SPEC,
  baby_prd_path: "runs/x/baby-prd.md",
  context_path: "runs/x/spec/context.md",
});

interface Harness {
  readonly repo: string;
  readonly root: string;
  readonly base: string;
  readonly worktrees: Record<PartLetter, { readonly path: string; readonly branch: string }>;
}

interface Options {
  /** Part B also writes a file its declared set does not name. */
  readonly undeclaredInB?: boolean;
}

/** A repository with one commit, and one real part worktree per part (created with the parts' own names, as runPart creates them). */
async function harness(t: { after: (fn: () => Promise<void>) => void }, opts: { readonly baseIsMerge?: boolean } = {}): Promise<Harness> {
  const repo = await mkdtemp(join(tmpdir(), "osa-pp-repo-"));
  const root = await mkdtemp(join(tmpdir(), "osa-pp-root-"));
  t.after(async () => {
    await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  git(repo, "init", "-q", "-b", "main");
  await writeFile(join(repo, "README.md"), "# fixture\n", "utf8");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "base");
  if (opts.baseIsMerge === true) {
    git(repo, "checkout", "-q", "-b", "upstream");
    git(repo, "commit", "-q", "--allow-empty", "-m", "upstream work");
    git(repo, "checkout", "-q", "main");
    git(repo, "merge", "--no-ff", "-q", "-m", "merge upstream", "upstream");
  }
  const base = git(repo, "rev-parse", "HEAD");
  const worktrees = {} as Record<PartLetter, { path: string; branch: string }>;
  for (const letter of ["A", "B"] as const) {
    const created = await createPartWorktree({ repoDir: repo, root: join(root, "wt"), runId: OSA_RUN, part: partName(1, letter).toLowerCase(), baseSha: base });
    if (!created.created) throw new Error(`the test worktree was not created: ${created.reason}`);
    worktrees[letter] = { path: created.path, branch: created.branch };
  }
  return { repo, root, base, worktrees };
}

/** The fake builder of one part: commits its declared file (and, for B with `undeclaredInB`, one more), and writes its own hand-over record. */
async function buildPart(h: Harness, letter: PartLetter, phaseRunId: string, opts: Options): Promise<void> {
  const wt = h.worktrees[letter].path;
  const file = letter === "A" ? "src/a.ts" : "src/b.ts";
  const files = [file, ...(letter === "B" && opts.undeclaredInB === true ? ["src/extra.ts"] : [])];
  for (const f of files) {
    await mkdir(join(wt, "src"), { recursive: true });
    await writeFile(join(wt, f), `export const ${f.replace(/[^a-z]/g, "")} = 1;\n`, "utf8");
  }
  git(wt, "add", "--", ...files);
  git(wt, "commit", "-q", "-m", `part ${letter}`);
  const tip = git(wt, "rev-parse", "HEAD");
  const artifacts = await Promise.all(files.map(async (f) => ({ path: f, sha256: sha256String(await readFile(join(wt, f), "utf8")) })));
  const record: HandoffRecord = {
    schema_version: 1,
    run_id: phaseRunId,
    phase: 1,
    turn_index: 0,
    role: "executor",
    provider: "codex-cli",
    model_tier: "high-volume-low-effort",
    started_at: "2026-12-01T10:00:00Z",
    completed_at: "2026-12-01T10:05:00Z",
    repo: { branch: h.worktrees[letter].branch, head_before: h.base, head_after: tip, commits: [tip] },
    spec_ref: { path: SPEC, sha256: sha256String("spec") },
    artifacts_read: [],
    artifacts_written: artifacts.filter((a) => a.path === file),
    status: "completed",
    work_done: `built part ${letter}`,
    next_steps: [],
    open_questions: [],
    halt: null,
  };
  await writeHandoffRecord(handoffPath(wt, phaseRunId, 1, 0, "executor", "codex-cli"), record);
}

function turn(archetype: "executor" | "reviewer", provider: "codex-cli" | "claude-code"): TurnAttemptSummary {
  return { turnIndex: 0, archetype, provider, status: "completed", continuityVerdict: null, retried: false };
}

function builtResult(letter: PartLetter, name: string, worktreePath: string, branch: string): PartOutcome {
  return {
    letter,
    name,
    state: "built",
    worktreePath,
    branch,
    runResult: { ok: true, exitCode: ExitCode.OK, turns: [turn("executor", "codex-cli")], halt: null, problems: [], warnings: [] },
    reason: null,
  };
}

function partsRun(parts: readonly PartOutcome[], halted: string | null): PartsRunResult {
  return {
    parts,
    halted: halted !== null,
    resumable: halted !== null && !parts.some((p) => p.state === "failed"),
    reason: halted,
   
  };
}

const NO_GATE = { verify: () => Promise.reject(new Error("the suite gate is not used by these tests")) } as unknown as PhaseSuiteGate;

interface Fakes {
  readonly partsCalls: { readonly ids: readonly string[]; readonly installCommand: readonly string[] | undefined; readonly files: readonly (readonly string[] | undefined)[] }[];
  readonly reviewCalls: { readonly runId: string; readonly mergeSha: string; readonly writers: readonly string[] }[];
  readonly combined: { headBefore: string; headAfter: string; runId: string }[];
  readonly asked: { letter: string; name: string; problem: string }[];
  /** What each combined review was told: its note and whether it is the short seam check. */
  readonly reviewPrompts: { readonly note: string | undefined; readonly seam: boolean }[];
}

interface Scenario {
  readonly undeclaredInB?: boolean;
  /** The part that does not finish, and the reason it gave. */
  readonly stopPart?: { readonly letter: PartLetter; readonly state: "failed" | "stopped"; readonly reason: string };
  /** The combined review's result: a failure reason, or none for a pass. */
  readonly reviewFails?: string;
  /** Resume: the parts were built by an earlier run, so the fake reports them built without building them again. */
  readonly alreadyBuilt?: boolean;
  readonly installCommand?: readonly string[];
  /** Part B's record is left without its `halt` key, as an agent that ignored the schema leaves it. */
  readonly breakRecordB?: boolean;
  /** What the combine-time second ask does: write the field ("fixes"), or leave the record as it was ("leaves"). Default: it is not expected to be asked. */
  readonly secondAsk?: "fixes" | "leaves";
  /** `build.parallel.partReviewers`: what the parts runner reports each part's reviewer ended as. Absent = the setting is off and the result has no `partReviews`. */
  readonly partReviews?: readonly PartReviewOutcome[];
}

function input(h: Harness, sink: MemoryEventSink, scenario: Scenario, fakes: Fakes, ids: Map<PartLetter, string>): { input: ParallelPhaseInput; deps: ParallelPhaseDeps } {
  const runConfig = RunConfig.parse({ ...TEMPLATE, repo_dir: h.repo });
  const phaseInput: ParallelPhaseInput = {
    repoDir: h.repo,
    osaRunId: OSA_RUN,
    runConfig,
    parts: [
      { letter: "A", files: ["src/a.ts"] },
      { letter: "B", files: ["src/b.ts"] },
    ],
    worktreeRoot: join(h.root, "wt"),
    limits: { "codex-cli": 1, "claude-code": 1 },
    partDeps: {},
    review: { suiteGate: NO_GATE, dispatchDeps: {} },
    events: sink,
    ...(scenario.partReviews !== undefined ? { partReviewers: true } : {}),
    ...(scenario.installCommand !== undefined ? { installCommand: scenario.installCommand } : {}),
  };
  const deps: ParallelPhaseDeps = {
    runPartsFn: async (partsInput: PartsRunInput) => {
      fakes.partsCalls.push({ ids: partsInput.parts.map((p) => p.phaseRunId), installCommand: partsInput.installCommand, files: partsInput.parts.map((p) => p.files) });
      const outcomes: PartOutcome[] = [];
      for (const part of partsInput.parts) {
        ids.set(part.letter, part.phaseRunId);
        const dir = h.worktrees[part.letter];
        if (scenario.stopPart?.letter === part.letter) {
          outcomes.push({ letter: part.letter, name: partName(1, part.letter), state: scenario.stopPart.state, worktreePath: dir.path, branch: dir.branch, runResult: null, reason: scenario.stopPart.reason });
          continue;
        }
        if (scenario.alreadyBuilt !== true) await buildPart(h, part.letter, part.phaseRunId, { ...(scenario.undeclaredInB !== undefined ? { undeclaredInB: scenario.undeclaredInB } : {}) });
        if (scenario.breakRecordB === true && part.letter === "B") {
          const path = handoffPath(dir.path, part.phaseRunId, 1, 0, "executor", "codex-cli");
          const raw = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
          delete raw["halt"];
          await writeFile(path, JSON.stringify(raw, null, 2), "utf8");
        }
        outcomes.push(builtResult(part.letter, partName(1, part.letter), dir.path, dir.branch));
      }
      const halted = outcomes.find((o) => o.state !== "built");
      const run = partsRun(outcomes, halted === undefined ? null : `Part ${halted.name} ${halted.state}: ${halted.reason ?? ""}`);
      return scenario.partReviews !== undefined ? { ...run, partReviews: scenario.partReviews } : run;
    },
    repairPartRecordFn: async (ask) => {
      fakes.asked.push({ letter: ask.unreadable.letter, name: ask.unreadable.name, problem: ask.unreadable.problem });
      if (scenario.secondAsk === "fixes") {
        const raw = JSON.parse(await readFile(ask.unreadable.path, "utf8")) as Record<string, unknown>;
        raw["halt"] = null;
        await writeFile(ask.unreadable.path, JSON.stringify(raw, null, 2), "utf8");
        return { ok: true, provider: "codex-cli" };
      }
      return { ok: false, reason: "the second ask of the codex-cli executor for the record failed: it wrote no halt" };
    },
    runCombinedReviewFn: async (review, reviewDeps) => {
      fakes.reviewCalls.push({ runId: review.config.run_id, mergeSha: review.mergeSha, writers: review.extraWriterProviders });
      fakes.reviewPrompts.push({ note: reviewDeps?.dispatchDeps?.combinedReviewNote, seam: reviewDeps?.dispatchDeps?.seamCheck !== undefined });
      if (scenario.reviewFails !== undefined) return { ok: false, suite: null, fixTurnUsed: true, review: null, reason: scenario.reviewFails };
      return { ok: true, suite: null, fixTurnUsed: false, review: { ok: true, exitCode: ExitCode.OK, turns: [turn("reviewer", "claude-code")], halt: null, problems: [], warnings: [] }, reason: null };
    },
    onCombined: (combine, runId) => {
      fakes.combined.push({ headBefore: combine.headBefore, headAfter: combine.headAfter, runId });
    },
  };
  return { input: phaseInput, deps };
}

function fakes(): Fakes {
  return { partsCalls: [], reviewCalls: [], combined: [], asked: [], reviewPrompts: [] };
}

const NO_PROGRESS: NoProgressStop = {
  cause: "cpu",
  setting: "providers.turnBusyChildMs",
  windowMs: 2_400_000,
  sinceMs: 2_400_000,
  lastProgress: null,
  pids: [27396, 27714, 27717],
};
const STOPPED_REASON = "kiro-cli: The build turn made no real progress: its child processes kept using CPU (pids 27396, 27714, 27717) for 40m 0s.";

const PASSED = (): Awaited<ReturnType<typeof runCombinedReview>> => ({
  ok: true,
  suite: null,
  fixTurnUsed: false,
  review: { ok: true, exitCode: ExitCode.OK, turns: [turn("reviewer", "claude-code")], halt: null, problems: [], warnings: [] },
  reason: null,
});
const STOPPED = (): Awaited<ReturnType<typeof runCombinedReview>> => ({
  ok: false,
  suite: null,
  fixTurnUsed: false,
  review: { ok: false, exitCode: ExitCode.TURN_TIMEOUT, turns: [{ ...turn("reviewer", "claude-code"), status: "failed" }], halt: null, problems: [STOPPED_REASON], warnings: ["earlier attempt warning"], noProgress: NO_PROGRESS },
  reason: STOPPED_REASON,
  noProgress: NO_PROGRESS,
});

/** A review whose answers are scripted per call; `during` runs inside the call (a commit or a cancel made by the stopped turn). */
function scripted(f: Fakes, answers: readonly (() => Awaited<ReturnType<typeof runCombinedReview>>)[], during?: (call: number, h: Harness) => void, h?: Harness) {
  const notes: (string | undefined)[] = [];
  const fn: NonNullable<ParallelPhaseDeps["runCombinedReviewFn"]> = async (review, reviewDeps) => {
    const call = f.reviewCalls.length;
    f.reviewCalls.push({ runId: review.config.run_id, mergeSha: review.mergeSha, writers: review.extraWriterProviders });
    notes.push((reviewDeps?.dispatchDeps as { turnNote?: string } | undefined)?.turnNote);
    if (h !== undefined) during?.(call, h);
    const answer = answers[Math.min(call, answers.length - 1)] as () => Awaited<ReturnType<typeof runCombinedReview>>;
    return answer();
  };
  return { fn, notes };
}

test("a review stopped on a no-progress window gets one more attempt with its own run id and a note saying why; the phase then passes", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const sink = new MemoryEventSink(OSA_RUN);
  const { input: phaseInput, deps } = input(h, sink, {}, f, new Map());
  const review = scripted(f, [STOPPED, PASSED]);
  const result = await runParallelPhase(phaseInput, { ...deps, runCombinedReviewFn: review.fn });
  assert.equal(result.ok, true, result.problems.join("; "));
  assert.equal(f.reviewCalls.length, 2);
  assert.equal(f.reviewCalls[0]?.runId, REVIEW_RUN);
  assert.notEqual(f.reviewCalls[1]?.runId, REVIEW_RUN, "the second attempt has a fresh run id and a fresh ledger");
  assert.equal(f.reviewCalls[1]?.mergeSha, f.reviewCalls[0]?.mergeSha, "it reviews the same merge");
  assert.equal(review.notes[0], undefined, "the first attempt is told nothing new");
  assert.match(review.notes[1] ?? "", /WHY THE LAST ATTEMPT WAS STOPPED/);
  const attempts = JSON.parse(await readFile(combineReviewPath(h.repo, OSA_RUN, 1), "utf8")) as { attempts: { state: string }[] };
  assert.deepEqual(attempts.attempts.map((a) => a.state), ["failed", "passed"]);
  const retried = sink.events.filter((e) => e.event === "combined_review_retried");
  assert.equal(retried.length, 1);
  assert.equal(retried[0]?.data["reason"], STOPPED_REASON);
  assert.equal(retried[0]?.data["window_ms"], 2_400_000);
  assert.deepEqual(retried[0]?.data["killed_pids"], [27396, 27714, 27717]);
  assert.equal(f.combined.length, 1, "step 14 reads the attempt that passed");
  assert.equal(f.combined[0]?.runId, f.reviewCalls[1]?.runId);
  assert.ok(result.turns.length >= 3, "the stopped attempt's turn stays in the result: two parts' builders, the stopped turn, the passing review");
  assert.ok(result.warnings.includes("earlier attempt warning"));
});

test("a review stopped twice ends the phase as it did before, with the second reason; the merge and every part are kept and no third attempt runs", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const { input: phaseInput, deps } = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const review = scripted(f, [STOPPED]);
  const result = await runParallelPhase(phaseInput, { ...deps, runCombinedReviewFn: review.fn });
  assert.equal(result.ok, false);
  assert.equal(f.reviewCalls.length, 2);
  assert.match(String(result.stopReason), /made no real progress/);
  assert.equal(result.exitCode, ExitCode.TURN_TIMEOUT);
  assert.equal(existsSync(join(h.repo, "src/a.ts")), true, "the merge is kept");
  assert.equal(existsSync(h.worktrees.A.path) && existsSync(h.worktrees.B.path), true, "the part worktrees are kept");
  assert.equal(f.combined.length, 0);
});

test("a stopped review whose turn committed to main is not run again: the run stops with the reason and why there was no second review", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const { input: phaseInput, deps } = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const review = scripted(
    f,
    [STOPPED],
    (_call, hh) => {
      writeFileSync(join(hh.repo, "next.md"), "next phase spec\n");
      git(hh.repo, "add", "next.md");
      git(hh.repo, "commit", "-q", "-m", "spec for the next phase");
    },
    h,
  );
  const result = await runParallelPhase(phaseInput, { ...deps, runCombinedReviewFn: review.fn });
  assert.equal(result.ok, false);
  assert.equal(f.reviewCalls.length, 1, "no second review over a main that moved");
  assert.match(String(result.stopReason), /made no real progress/);
  assert.match(String(result.stopReason), /not run again/);
});

test("a review stopped as the run is cancelled is not run again", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const controller = new AbortController();
  const { input: phaseInput, deps } = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const review = scripted(f, [STOPPED], () => controller.abort(), h);
  const result = await runCancelScope(controller.signal, () => runParallelPhase(phaseInput, { ...deps, runCombinedReviewFn: review.fn }));
  assert.equal(result.ok, false);
  assert.equal(f.reviewCalls.length, 1);
  assert.equal(result.exitCode, ExitCode.RUN_CANCELLED);
});

test("a review stopped on the plain stall rule (no no-progress mark) is not run again by the phase: only a no-progress stop is", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const { input: phaseInput, deps } = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const plain = (): Awaited<ReturnType<typeof runCombinedReview>> => ({ ...STOPPED(), review: { ...(STOPPED().review as object), noProgress: undefined } as never, reason: "kiro-cli: The build turn stalled", noProgress: undefined as never });
  const review = scripted(f, [plain]);
  const result = await runParallelPhase(phaseInput, { ...deps, runCombinedReviewFn: review.fn });
  assert.equal(result.ok, false);
  assert.equal(f.reviewCalls.length, 1);
});
