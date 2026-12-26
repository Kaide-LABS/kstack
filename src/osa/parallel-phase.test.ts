// One phase built in parts (SW5 step 10): runParallelPhase over real git worktrees, a real combine, commit, combine record and seal. The part runs and the
// combined review are fakes (no provider), and every fake builder commits its declared file and writes its own hand-over record, as a turn does.
// Covered: the happy path, every stop (a part not built, a token-cap stop, a combine refusal, a review that fails), resume (the parts keep their run ids,
// a stored combine record is re-sealed) and a tampered combine record (refused at the re-seal).

import { pastMending } from "../acp/past-mending.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode } from "../domain/errors.ts";
import { writeHandoffRecord, type HandoffRecord } from "../domain/relay.ts";
import { RunConfig } from "../domain/run.ts";
import { partName, upsertPart, type PartLetter } from "../dispatch/parts-index.ts";
import type { PartOutcome, PartsRunInput, PartsRunResult } from "../dispatch/parts-swarm.ts";
import type { PartReviewOutcome } from "../dispatch/part-reviewer.ts";
import type { TurnAttemptSummary } from "../dispatch/run-loop.ts";
import { createPartWorktree } from "../verify/worktree.ts";
import { afterApproval, runCancelScope } from "../util/exec.ts";
import { sha256String } from "../util/hash.ts";
import { partsIndexPath, combineHashPath, combinePath, combineReviewPath, handoffPath, worktreeRegistryPath } from "../util/paths.ts";
import type { PhaseSuiteGate } from "../dispatch/suite-gate-types.ts";
import { MemoryEventSink } from "./events.ts";
import { runParallelPhase as parallelPhase, skipHandoffCommits, type ParallelPhaseDeps, type ParallelPhaseInput } from "./parallel-phase.ts";
import { gatherPhaseFacts, mergeInProgressProblem } from "./step14.ts";

/** A phase is built after the approval, so the commit hooks of these tests run. */
const runParallelPhase: typeof parallelPhase = (i, d) => afterApproval(() => parallelPhase(i, d));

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
    tokens: { cap: null, used: 0, capReached: false, overshootTurns: 0, overshootTokens: 0, startedAfterCap: 0 },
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

test("a two-part phase: both parts are built, combined into the main repository, committed, recorded and sealed, reviewed, and step 14's base is the record", async (t) => {
  const h = await harness(t);
  const sink = new MemoryEventSink(OSA_RUN);
  const f = fakes();
  const ids = new Map<PartLetter, string>();
  const { input: phaseInput, deps } = input(h, sink, {}, f, ids);
  const result = await runParallelPhase(phaseInput, deps);

  assert.equal(result.ok, true, result.problems.join("; "));
  const head = git(h.repo, "rev-parse", "HEAD");
  assert.equal(git(h.repo, "rev-list", "--parents", "-n", "1", head).split(" ").length, 4, "the main repository's HEAD is a merge: the commit, the base and the two parts' tips");
  assert.equal(git(h.repo, "status", "--porcelain", "--untracked-files=no"), "", "no tracked change is left uncommitted");
  assert.equal(existsSync(join(h.repo, "src/a.ts")) && existsSync(join(h.repo, "src/b.ts")), true, "both parts' files are in the main repository");

  const record = JSON.parse(await readFile(combinePath(h.repo, OSA_RUN, 1), "utf8")) as HandoffRecord;
  assert.equal(record.repo.head_before, h.base);
  assert.equal(record.repo.head_after, head);
  assert.equal(record.run_id, REVIEW_RUN);
  assert.equal(existsSync(combineHashPath(h.repo, OSA_RUN, 1)), true, "the sidecar is written");
  assert.ok(existsSync(join(h.repo, ".osa", "runs", OSA_RUN, "parts", partName(1, "A"), "handoff", "1")), "part A's records are copied");

  assert.deepEqual(f.combined, [{ headBefore: h.base, headAfter: head, runId: REVIEW_RUN }]);
  assert.equal(f.reviewCalls.length, 1);
  assert.equal(f.reviewCalls[0]?.mergeSha, head);
  assert.equal(f.reviewCalls[0]?.runId, REVIEW_RUN);
  assert.deepEqual(f.reviewCalls[0]?.writers, ["codex-cli"]);
  assert.deepEqual(sink.names(), ["parts_started", "parts_finished", "parts_balance", "combine_done", "parallel_tail", "combined_review_done"]);
  assert.deepEqual(sink.events[1]?.data, { phase: 1, states: { [partName(1, "A")]: "built", [partName(1, "B")]: "built" }, overshoot: 0 });
  assert.equal(result.turns.length, 3, "two part turns and the review turn");
});

test("a part that is not built stops the phase: nothing is combined, every part is kept, and the run is not retried", async (t) => {
  const h = await harness(t);
  const sink = new MemoryEventSink(OSA_RUN);
  const f = fakes();
  const ids = new Map<PartLetter, string>();
  const { input: phaseInput, deps } = input(h, sink, { stopPart: { letter: "B", state: "failed", reason: "the builder exited with code 1" } }, f, ids);
  const result = await runParallelPhase(phaseInput, deps);

  assert.equal(result.ok, false);
  assert.equal(result.exitCode, ExitCode.RUN_HALTED);
  assert.match(result.stopReason ?? "", /built in parts and not every part finished, so the build stopped with every part kept and nothing combined/);
  assert.match(result.stopReason ?? "", /the builder exited with code 1/);
  assert.equal(git(h.repo, "rev-parse", "HEAD"), h.base, "the main repository is untouched");
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false);
  assert.equal(f.reviewCalls.length, 0);
  assert.equal(f.partsCalls.length, 1, "the parts ran once");
  assert.equal(existsSync(h.worktrees.A.path) && existsSync(h.worktrees.B.path), true, "every worktree is kept");
  assert.equal(git(h.repo, "rev-parse", "--verify", "--quiet", `refs/heads/${h.worktrees.A.branch}`).length, 40, "every branch is kept");
  assert.deepEqual(sink.names(), ["parts_started", "parts_finished", "parts_balance"]);
});

test("a part stopped by the token cap stops the phase as a halt that can be resumed", async (t) => {
  const h = await harness(t);
  const sink = new MemoryEventSink(OSA_RUN);
  const f = fakes();
  const reason = "The token cap of 5000 was reached, so the run is halted and can be resumed.";
  const { input: phaseInput, deps } = input(h, sink, { stopPart: { letter: "A", state: "stopped", reason } }, f, new Map());
  const result = await runParallelPhase(phaseInput, deps);
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, ExitCode.RUN_HALTED);
  assert.match(result.stopReason ?? "", /token cap of 5000 was reached/);
  assert.equal(f.reviewCalls.length, 0);
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false);
});

test("a part that changed a file outside its declared set is refused by the combine: nothing is merged and every part is kept", async (t) => {
  const h = await harness(t);
  const sink = new MemoryEventSink(OSA_RUN);
  const f = fakes();
  const { input: phaseInput, deps } = input(h, sink, { undeclaredInB: true }, f, new Map());
  const result = await runParallelPhase(phaseInput, deps);
  assert.equal(result.ok, false);
  assert.match(result.stopReason ?? "", /changed src\/extra\.ts, which is not among its declared files/);
  assert.equal(git(h.repo, "rev-parse", "HEAD"), h.base, "no merge was made");
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false);
  assert.equal(f.reviewCalls.length, 0);
  assert.deepEqual(sink.names(), ["parts_started", "parts_finished", "parts_balance", "combine_stopped"]);
  assert.equal(existsSync(h.worktrees.B.path), true);
});

test("a combined review whose suite fails after its one fix turn stops the phase: the merge and every part are kept", async (t) => {
  const h = await harness(t);
  const sink = new MemoryEventSink(OSA_RUN);
  const f = fakes();
  const { input: phaseInput, deps } = input(h, sink, { reviewFails: "The test suite still fails after the one fix turn." }, f, new Map());
  const result = await runParallelPhase(phaseInput, deps);
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, ExitCode.RUN_HALTED);
  assert.equal(result.stopReason, "The test suite still fails after the one fix turn.");
  assert.equal(f.reviewCalls.length, 1, "the review was asked once");
  assert.notEqual(git(h.repo, "rev-parse", "HEAD"), h.base, "the merge is kept");
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), true, "the combine record is kept");
  assert.deepEqual(sink.events.at(-1)?.data, { phase: 1, ok: false, fixTurnUsed: true });
});

test("each part's declared files reach the parts run, so its builder turns are told which files are its own", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const run = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  await runParallelPhase(run.input, run.deps);
  assert.deepEqual(f.partsCalls[0]?.files, [["src/a.ts"], ["src/b.ts"]]);
});

test("the install command reaches the parts run as its argv, and is absent when none is configured", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const argv = ["npm", "ci"];
  const withInstall = input(h, new MemoryEventSink(OSA_RUN), { installCommand: argv }, f, new Map());
  await runParallelPhase(withInstall.input, withInstall.deps);
  assert.deepEqual(f.partsCalls[0]?.installCommand, argv);
  const without = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  await runParallelPhase(without.input, without.deps);
  assert.equal(f.partsCalls[1]?.installCommand, undefined);
});

test("resume: the parts keep their phase run ids, and a stored combine record is re-sealed before the review runs", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const ids = new Map<PartLetter, string>();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, ids);
  await upsertPart(h.repo, OSA_RUN, { phase: 1, part: "A", name: partName(1, "A"), phase_run_id: "9a9a9a9a-9a9a-4a9a-8a9a-9a9a9a9a9a9a", state: "pending", turn_plan: { second_pass: "when-blocked", providers: ["codex-cli", "claude-code"] }, updated_at: "2026-12-01T10:00:00.000Z" });
  await upsertPart(h.repo, OSA_RUN, { phase: 1, part: "B", name: partName(1, "B"), phase_run_id: "8b8b8b8b-8b8b-4b8b-8b8b-8b8b8b8b8b8b", state: "pending", turn_plan: { second_pass: "when-blocked", providers: ["claude-code", "codex-cli"] }, updated_at: "2026-12-01T10:00:00.000Z" });
  const stopped = await runParallelPhase(first.input, { ...first.deps, runCombinedReviewFn: async () => ({ ok: false, suite: null, fixTurnUsed: false, review: null, reason: "stopped for the test" }) });
  assert.equal(stopped.ok, false);
  const storedIds = [...ids.values()];

  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const resumed = await runParallelPhase(again.input, again.deps);
  assert.equal(resumed.ok, true, resumed.problems.join("; "));
  assert.deepEqual(f.partsCalls[1]?.ids, storedIds, "the resumed parts keep the run ids they were given");
  const attempts = JSON.parse(await readFile(combineReviewPath(h.repo, OSA_RUN, 1), "utf8")) as { attempts: { run_id: string }[] };
  assert.equal(attempts.attempts[0]?.run_id, REVIEW_RUN, "the first attempt carries the run id of the record it reviews");
  assert.notEqual(f.reviewCalls.at(-1)?.runId, REVIEW_RUN, "a later attempt has its own run id, so its ledger never collides with the first attempt's");
});

test("a combined review that throws is a halt with the attempt marked failed, never a throw, and a resume runs a new attempt", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const stopped = await runParallelPhase(first.input, {
    ...first.deps,
    runCombinedReviewFn: async () => {
      throw new Error("the review blew up for the test");
    },
  });
  assert.equal(stopped.ok, false);
  assert.match(String(stopped.stopReason), /blew up for the test/);
  const attempts = JSON.parse(await readFile(combineReviewPath(h.repo, OSA_RUN, 1), "utf8")) as { attempts: { state: string }[] };
  assert.equal(attempts.attempts[0]?.state, "failed", "the attempt that threw is marked failed, not left started");

  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const resumed = await runParallelPhase(again.input, again.deps);
  assert.equal(resumed.ok, true, resumed.problems.join("; "));
});

test("resume: a combine record changed after it was written is refused at the re-seal, and the review does not run", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), { reviewFails: "The review stopped for the test." }, f, new Map());
  const stopped = await runParallelPhase(first.input, first.deps);
  assert.equal(stopped.ok, false);
  assert.equal(f.reviewCalls.length, 1);

  const path = combinePath(h.repo, OSA_RUN, 1);
  const tampered = JSON.parse(await readFile(path, "utf8")) as HandoffRecord;
  await writeFile(path, JSON.stringify({ ...tampered, work_done: "changed after it was written" }, null, 2), "utf8");

  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const refused = await runParallelPhase(again.input, again.deps);
  assert.equal(refused.ok, false);
  assert.match(refused.stopReason ?? "", /did not pass its check/);
  assert.match(refused.stopReason ?? "", /sidecar/);
  assert.equal(f.reviewCalls.length, 1, "the review did not run again");
});

test("a combine record that cannot be read stops the phase before any part runs", async (t) => {
  const h = await harness(t);
  const f = fakes();
  await mkdir(join(h.repo, ".osa", "runs", OSA_RUN, "combine"), { recursive: true });
  await writeFile(combinePath(h.repo, OSA_RUN, 1), "{ not a record", "utf8");
  const { input: phaseInput, deps } = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const result = await runParallelPhase(phaseInput, deps);
  assert.equal(result.ok, false);
  assert.match(result.stopReason ?? "", /could not be read/);
  assert.equal(f.partsCalls.length, 0);
});

test("a pre-commit hook that rejects the combine's commit: the merge is aborted, the run halts, every part is kept, and nothing is staged", async (t) => {
  const h = await harness(t);
  const hook = join(h.repo, ".git", "hooks", "commit-msg");
  await writeFile(hook, "#!/bin/sh\ngrep -q 'combine the parts' \"$1\" && { echo 'rejected by the hook' >&2; exit 1; }\nexit 0\n", "utf8");
  await chmod(hook, 0o755);
  const f = fakes();
  const { input: phaseInput, deps } = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const result = await runParallelPhase(phaseInput, deps);
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, ExitCode.RUN_HALTED);
  assert.match(result.stopReason ?? "", /rejected by the hook/);
  assert.match(result.stopReason ?? "", /The merge was aborted/);
  assert.equal(existsSync(join(h.repo, ".git", "MERGE_HEAD")), false, "no merge is left in progress");
  assert.equal(git(h.repo, "rev-parse", "HEAD"), h.base, "the main repository is as it was");
  assert.equal(git(h.repo, "diff", "--cached", "--name-only"), "", "nothing is staged");
  assert.equal(f.reviewCalls.length, 0, "no review runs");
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false, "no combine record");
  assert.equal(existsSync(h.worktrees.A.path) && existsSync(h.worktrees.B.path), true, "every worktree is kept");
  assert.equal(git(h.repo, "rev-parse", "--verify", "--quiet", `refs/heads/${h.worktrees.A.branch}`).length, 40, "every branch is kept");
  assert.equal(git(h.repo, "rev-parse", "--verify", "--quiet", `refs/heads/${h.worktrees.B.branch}`).length, 40, "every branch is kept");
});

test("step 14's commit refuses while a merge is in progress, names the merge, and stages nothing", async (t) => {
  const h = await harness(t);
  await buildPart(h, "A", "5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a", {});
  git(h.repo, "merge", "--no-ff", "--no-commit", h.worktrees.A.branch);
  const before = git(h.repo, "diff", "--cached", "--name-only");
  const problem = await mergeInProgressProblem(h.repo);
  assert.match(problem ?? "", /merge is in progress/);
  assert.equal(git(h.repo, "diff", "--cached", "--name-only"), before, "the check stages nothing");
  git(h.repo, "merge", "--abort");
  assert.equal(await mergeInProgressProblem(h.repo), null, "with no merge in progress, the commit may go ahead");
});

test("a cancel during a parallel phase stops the parts: they are stopped, nothing is deleted, and the run reports a cancel, not a failure", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const sink = new MemoryEventSink(OSA_RUN);
  const { input: phaseInput } = input(h, sink, {}, f, new Map());
  const controller = new AbortController();
  controller.abort();
  const result = await runCancelScope(controller.signal, () => runParallelPhase(phaseInput, { onCombined: () => undefined }));
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, ExitCode.RUN_CANCELLED, "a cancel is reported as a cancel");
  assert.match(result.stopReason ?? "", /cancelled/);
  assert.deepEqual(sink.events.find((e) => e.event === "parts_finished")?.data, { phase: 1, states: { [partName(1, "A")]: "stopped", [partName(1, "B")]: "stopped" }, overshoot: 0 });
  assert.equal(git(h.repo, "rev-parse", "HEAD"), h.base, "no merge was made");
  assert.equal(existsSync(h.worktrees.A.path) && existsSync(h.worktrees.B.path), true, "nothing was deleted");
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false);
});

test("the halt says a part resumes from its own record only when that part can resume: a failed part makes no such promise", async (t) => {
  const failedHarness = await harness(t);
  const failed = input(failedHarness, new MemoryEventSink(OSA_RUN), { stopPart: { letter: "B", state: "failed", reason: "the builder exited with code 1" } }, fakes(), new Map());
  const failedResult = await runParallelPhase(failed.input, failed.deps);
  assert.doesNotMatch(failedResult.stopReason ?? "", /resumes from its own record/);
  const stoppedHarness = await harness(t);
  const stopped = input(stoppedHarness, new MemoryEventSink(OSA_RUN), { stopPart: { letter: "B", state: "stopped", reason: "the token cap of 5000 was reached" } }, fakes(), new Map());
  const stoppedResult = await runParallelPhase(stopped.input, stopped.deps);
  assert.match(stoppedResult.stopReason ?? "", /resumes from its own record/);
});

test("a combined review that crashed before any reviewer commit: the resume starts a fresh attempt with its own run id, and one review passes in the end", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const halted = await runParallelPhase(first.input, {
    ...first.deps,
    runCombinedReviewFn: async (review) => {
      f.reviewCalls.push({ runId: review.config.run_id, mergeSha: review.mergeSha, writers: review.extraWriterProviders });
      throw new Error("the process was killed during the review");
    },
  });
  assert.equal(halted.ok, false);
  assert.match(String(halted.stopReason), /killed/);
  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const resumed = await runParallelPhase(again.input, again.deps);
  assert.equal(resumed.ok, true, resumed.problems.join("; "));
  assert.equal(f.reviewCalls.length, 2);
  assert.equal(f.reviewCalls[0]?.runId, REVIEW_RUN);
  assert.notEqual(f.reviewCalls[1]?.runId, REVIEW_RUN, "the fresh attempt has a fresh run id");
  const attempts = JSON.parse(await readFile(combineReviewPath(h.repo, OSA_RUN, 1), "utf8")) as { attempts: { state: string }[] };
  assert.deepEqual(attempts.attempts.map((a) => a.state), ["failed", "passed"]);
});

test("a combined review that crashed after its reviewer committed: the resume is refused with what happened, and no second review runs", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const halted = await runParallelPhase(first.input, {
    ...first.deps,
    runCombinedReviewFn: async (review) => {
      f.reviewCalls.push({ runId: review.config.run_id, mergeSha: review.mergeSha, writers: review.extraWriterProviders });
      git(h.repo, "commit", "-q", "--allow-empty", "-m", "reviewer work");
      throw new Error("the process was killed after the reviewer committed");
    },
  });
  assert.equal(halted.ok, false);
  assert.match(String(halted.stopReason), /killed/);
  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const refused = await runParallelPhase(again.input, again.deps);
  assert.equal(refused.ok, false);
  assert.match(refused.stopReason ?? "", /committed/);
  assert.match(refused.stopReason ?? "", /decide/);
  assert.equal(f.reviewCalls.length, 1, "no second review ran");
});

const PIN_A = "9a9a9a9a-9a9a-4a9a-8a9a-9a9a9a9a9a9a";
const PIN_B = "8b8b8b8b-8b8b-4b8b-8b8b-8b8b8b8b8b8b";

/** Fixes the part run ids in the parts index, so a resume in the same repository finds the records the parts wrote. */
async function pinPartIds(h: Harness): Promise<void> {
  await upsertPart(h.repo, OSA_RUN, { phase: 1, part: "A", name: partName(1, "A"), phase_run_id: PIN_A, state: "pending", turn_plan: { second_pass: "when-blocked", providers: ["codex-cli", "claude-code"] }, updated_at: "2026-12-01T10:00:00.000Z" });
  await upsertPart(h.repo, OSA_RUN, { phase: 1, part: "B", name: partName(1, "B"), phase_run_id: PIN_B, state: "pending", turn_plan: { second_pass: "when-blocked", providers: ["claude-code", "codex-cli"] }, updated_at: "2026-12-01T10:00:00.000Z" });
}

test("a cancel right after the parts are combined, before the merge is committed: the merge is aborted, the run reports a cancel, and a resume proceeds", async (t) => {
  const h = await harness(t);
  await pinPartIds(h);
  const f = fakes();
  const controller = new AbortController();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const result = await runCancelScope(controller.signal, () => runParallelPhase(first.input, { ...first.deps, beforeCommit: () => controller.abort() }));
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, ExitCode.RUN_CANCELLED);
  assert.equal(existsSync(join(h.repo, ".git", "MERGE_HEAD")), false, "the merge is aborted, not left open");
  assert.equal(git(h.repo, "rev-parse", "HEAD"), h.base, "the main repository is as it was");
  assert.equal(existsSync(h.worktrees.A.path) && existsSync(h.worktrees.B.path), true, "every worktree is kept");
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false, "no combine record");
  assert.equal(f.reviewCalls.length, 0);

  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const resumed = await runParallelPhase(again.input, again.deps);
  assert.equal(resumed.ok, true, resumed.problems.join("; "));
});

test("a cancel during the merge of the parts: the merge is aborted and the run reports a cancel, not a halt", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const controller = new AbortController();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const result = await runCancelScope(controller.signal, () => runParallelPhase(first.input, { ...first.deps, combineDeps: { afterMerge: () => controller.abort() } }));
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, ExitCode.RUN_CANCELLED);
  assert.equal(existsSync(join(h.repo, ".git", "MERGE_HEAD")), false, "the merge is aborted");
  assert.equal(git(h.repo, "rev-parse", "HEAD"), h.base);
  assert.equal(existsSync(h.worktrees.A.path) && existsSync(h.worktrees.B.path), true, "every worktree is kept");
  assert.equal(f.reviewCalls.length, 0);
});

test("a cancel during the combined review: the run reports a cancel, not a halt, and keeps the merge, the record and every part", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const controller = new AbortController();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const result = await runCancelScope(controller.signal, () =>
    runParallelPhase(first.input, {
      ...first.deps,
      runCombinedReviewFn: async (review) => {
        f.reviewCalls.push({ runId: review.config.run_id, mergeSha: review.mergeSha, writers: review.extraWriterProviders });
        controller.abort();
        return { ok: false, suite: null, fixTurnUsed: false, review: null, reason: "The run was cancelled before the reviewer ran." };
      },
    }),
  );
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, ExitCode.RUN_CANCELLED);
  assert.notEqual(git(h.repo, "rev-parse", "HEAD"), h.base, "the merge is kept");
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), true, "the combine record is kept");
  assert.equal(existsSync(h.worktrees.A.path) && existsSync(h.worktrees.B.path), true, "every worktree is kept");
});

test("a crash after the merge commit and before its combine record: the resume records that merge, and the review runs once", async (t) => {
  const h = await harness(t);
  await pinPartIds(h);
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  await assert.rejects(
    runParallelPhase(first.input, {
      ...first.deps,
      afterCommit: () => {
        throw new Error("the process was killed after the commit");
      },
    }),
    /killed/,
  );
  const merge = git(h.repo, "rev-parse", "HEAD");
  assert.notEqual(merge, h.base, "the merge was committed");
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false, "no record was written");

  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const resumed = await runParallelPhase(again.input, again.deps);
  assert.equal(resumed.ok, true, resumed.problems.join("; "));
  const record = JSON.parse(await readFile(combinePath(h.repo, OSA_RUN, 1), "utf8")) as HandoffRecord;
  assert.equal(record.repo.head_after, merge, "the record is of the committed merge");
  assert.equal(f.reviewCalls.length, 1, "the review ran once, after the recovery");
  assert.equal(f.reviewCalls[0]?.mergeSha, merge);
});

test("a cancel after the merge commit and before its combine record: the run reports a cancel, and a resume records that merge", async (t) => {
  const h = await harness(t);
  await pinPartIds(h);
  const f = fakes();
  const controller = new AbortController();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const result = await runCancelScope(controller.signal, () => runParallelPhase(first.input, { ...first.deps, afterCommit: () => controller.abort() }));
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, ExitCode.RUN_CANCELLED);
  assert.equal(existsSync(join(h.repo, ".git", "MERGE_HEAD")), false);
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false);

  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const resumed = await runParallelPhase(again.input, again.deps);
  assert.equal(resumed.ok, true, resumed.problems.join("; "));
  assert.equal(f.reviewCalls.length, 1);
});

test("a merge at HEAD that no combine record holds and whose parents are not the base and the parts' tips is refused on resume, and nothing changes", async (t) => {
  const h = await harness(t);
  await pinPartIds(h);
  git(h.repo, "checkout", "-q", "-b", "side", h.base);
  git(h.repo, "commit", "-q", "--allow-empty", "-m", "side work");
  git(h.repo, "checkout", "-q", "main");
  git(h.repo, "merge", "--no-ff", "-q", "-m", "an unrelated merge", "side");
  const head = git(h.repo, "rev-parse", "HEAD");
  await buildPart(h, "A", PIN_A, {});
  await buildPart(h, "B", PIN_B, {});
  const f = fakes();
  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const refused = await runParallelPhase(again.input, again.deps);
  assert.equal(refused.ok, false);
  assert.match(refused.stopReason ?? "", /parents are not the base/);
  assert.equal(git(h.repo, "rev-parse", "HEAD"), head, "HEAD is as it was");
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false, "no record was written");
  assert.equal(f.reviewCalls.length, 0);
});

test("a later combined-review attempt reports its own run id, so step 14 reads the attempt that produced the verdict", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const halted = await runParallelPhase(first.input, {
    ...first.deps,
    runCombinedReviewFn: async (review) => {
      f.reviewCalls.push({ runId: review.config.run_id, mergeSha: review.mergeSha, writers: review.extraWriterProviders });
      throw new Error("the process was killed during the review");
    },
  });
  assert.equal(halted.ok, false);
  assert.match(String(halted.stopReason), /killed/);
  const reported: { runId: string; combine: { headBefore: string; headAfter: string; commits: readonly string[] } }[] = [];
  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const resumed = await runParallelPhase(again.input, {
    ...again.deps,
    onCombined: (combine, runId) => reported.push({ runId, combine }),
    runCombinedReviewFn: async (review) => {
      f.reviewCalls.push({ runId: review.config.run_id, mergeSha: review.mergeSha, writers: review.extraWriterProviders });
      git(h.repo, "commit", "-q", "--allow-empty", "-m", "fix: the reviewer's fix");
      const fixHead = git(h.repo, "rev-parse", "HEAD");
      const verdict: HandoffRecord = {
        schema_version: 1,
        run_id: review.config.run_id,
        phase: 1,
        turn_index: 1,
        role: "reviewer",
        provider: "claude-code",
        model_tier: "high-volume-low-effort",
        started_at: "2026-12-01T10:10:00Z",
        completed_at: "2026-12-01T10:12:00Z",
        repo: { branch: "main", head_before: review.mergeSha, head_after: fixHead, commits: [fixHead] },
        spec_ref: { path: SPEC, sha256: sha256String("spec") },
        artifacts_read: [],
        artifacts_written: [],
        status: "completed",
        work_done: "Reviewed the phase: verdict passed.",
        next_steps: [],
        open_questions: [],
        halt: null,
      };
      await writeHandoffRecord(handoffPath(h.repo, review.config.run_id, 1, 1, "reviewer", "claude-code"), verdict);
      return { ok: true, suite: null, fixTurnUsed: true, review: { ok: true, exitCode: ExitCode.OK, turns: [turn("reviewer", "claude-code")], halt: null, problems: [], warnings: [] }, reason: null };
    },
  });
  assert.equal(resumed.ok, true, resumed.problems.join("; "));
  const attemptRunId = f.reviewCalls.at(-1)?.runId ?? "";
  assert.notEqual(attemptRunId, REVIEW_RUN);
  const last = reported.at(-1);
  assert.equal(last?.runId, attemptRunId, "the report names the attempt that passed");
  const facts = await gatherPhaseFacts(h.repo, attemptRunId, 1, resumed, [], last?.combine ?? null);
  assert.deepEqual(facts.work.map((w) => w.workDone), ["Reviewed the phase: verdict passed."]);
  assert.ok(facts.commitSubjects.includes("fix: the reviewer's fix"), facts.commitSubjects.join(", "));
});

test("a combined review that passed, then the run stopped before the phase was recorded: the resume is refused, and no second review runs", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const passed = await runParallelPhase(first.input, first.deps);
  assert.equal(passed.ok, true, passed.problems.join("; "));
  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const refused = await runParallelPhase(again.input, again.deps);
  assert.equal(refused.ok, false);
  assert.match(refused.stopReason ?? "", /passed in an earlier attempt/);
  assert.equal(f.reviewCalls.length, 1, "the review did not run again");
});

// ---- Round 3: stops that keep everything, and resumes that must still work after them ----

/** A commit made only by step 14: its handoff files under runs/<id>/step14, with step 14's own message. */
async function step14Commit(h: Harness, phase = 1): Promise<string> {
  const dir = join(h.repo, "runs", OSA_RUN, "step14");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `phase-${String(phase)}-handoff.md`), "handoff\n", "utf8");
  git(h.repo, "add", "--", `runs/${OSA_RUN}/step14`);
  git(h.repo, "commit", "-q", "-m", `chore: step 14 handoff for phase ${String(phase)} of OSA run ${OSA_RUN}`);
  return git(h.repo, "rev-parse", "HEAD");
}

/** Runs the first attempt of a phase that crashes right after its merge commit: the merge is at HEAD, and no combine record exists. */
async function crashAfterMerge(h: Harness, f: Fakes): Promise<string> {
  await pinPartIds(h);
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  await assert.rejects(
    runParallelPhase(first.input, {
      ...first.deps,
      afterCommit: () => {
        throw new Error("the process was killed after the commit");
      },
    }),
    /killed/,
  );
  return git(h.repo, "rev-parse", "HEAD");
}

test("a commit hook that adds attribution to the combine's commit: the first run refuses it, and the resume refuses that same merge, records nothing and runs no review", async (t) => {
  const h = await harness(t);
  await pinPartIds(h);
  const hook = join(h.repo, ".git", "hooks", "commit-msg");
  await writeFile(hook, "#!/bin/sh\nprintf '\\nCo-Authored-By: Claude <noreply@anthropic.com>\\n' >> \"$1\"\nexit 0\n", "utf8");
  await chmod(hook, 0o755);
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const stopped = await runParallelPhase(first.input, first.deps);
  assert.equal(stopped.ok, false);
  assert.match(stopped.stopReason ?? "", /Remove that commit yourself/);
  const merge = git(h.repo, "rev-parse", "HEAD");
  assert.notEqual(merge, h.base, "the merge was committed, and is kept");
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false);

  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const refused = await runParallelPhase(again.input, again.deps);
  assert.equal(refused.ok, false);
  assert.match(refused.stopReason ?? "", /Remove that commit yourself/);
  assert.equal(git(h.repo, "rev-parse", "HEAD"), merge, "HEAD is as it was");
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false, "no combine record was written for it");
  assert.equal(f.reviewCalls.length, 0, "no review ran");
});

test("a merge at HEAD with the right parents whose parts changed files outside their declared sets is refused on resume: the part checks run again", async (t) => {
  const h = await harness(t);
  await pinPartIds(h);
  await buildPart(h, "A", PIN_A, {});
  await buildPart(h, "B", PIN_B, { undeclaredInB: true });
  git(h.repo, "merge", "--no-ff", "-q", "-m", "combine by hand", h.worktrees.A.branch, h.worktrees.B.branch);
  const merge = git(h.repo, "rev-parse", "HEAD");
  const f = fakes();
  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const refused = await runParallelPhase(again.input, again.deps);
  assert.equal(refused.ok, false);
  assert.match(refused.stopReason ?? "", /changed src\/extra\.ts, which is not among its declared files/);
  assert.equal(git(h.repo, "rev-parse", "HEAD"), merge);
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false, "no combine record was written");
  assert.equal(f.reviewCalls.length, 0);
});

test("a merge at HEAD with no base in the worktree registry is refused on resume, and nothing is recorded", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const merge = await crashAfterMerge(h, f);
  await rm(worktreeRegistryPath(h.repo, OSA_RUN), { force: true });
  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const refused = await runParallelPhase(again.input, again.deps);
  assert.equal(refused.ok, false);
  assert.match(refused.stopReason ?? "", /registry/);
  assert.equal(git(h.repo, "rev-parse", "HEAD"), merge);
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false);
  assert.equal(f.reviewCalls.length, 0);
});

test("a phase whose base is itself a merge commit is built normally: only a HEAD that differs from the base is looked at as a possible recovered merge", async (t) => {
  const h = await harness(t, { baseIsMerge: true });
  assert.equal(git(h.repo, "rev-list", "--parents", "-n", "1", "HEAD").split(" ").length, 3, "the base is a merge");
  const f = fakes();
  const { input: phaseInput, deps } = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const result = await runParallelPhase(phaseInput, deps);
  assert.equal(result.ok, true, result.problems.join("; "));
  const record = JSON.parse(await readFile(combinePath(h.repo, OSA_RUN, 1), "utf8")) as HandoffRecord;
  assert.equal(record.repo.head_before, h.base);
  assert.equal(f.reviewCalls.length, 1);
});

test("a cancel while git commits the merge does not interrupt the commit: the merge is committed, no lock or merge is left, and a resume records it", async (t) => {
  const h = await harness(t);
  await pinPartIds(h);
  const hook = join(h.repo, ".git", "hooks", "commit-msg");
  await writeFile(hook, "#!/bin/sh\ntouch .git/hook-started\nsleep 2\nexit 0\n", "utf8");
  await chmod(hook, 0o755);
  const marker = join(h.repo, ".git", "hook-started");
  const controller = new AbortController();
  const poll = setInterval(() => {
    if (existsSync(marker)) controller.abort();
  }, 20);
  t.after(() => clearInterval(poll));
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const result = await runCancelScope(controller.signal, () => runParallelPhase(first.input, first.deps));
  clearInterval(poll);
  assert.equal(controller.signal.aborted, true, "the cancel arrived while the commit ran");
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, ExitCode.RUN_CANCELLED);
  assert.equal(existsSync(join(h.repo, ".git", "index.lock")), false, "no index lock is left");
  assert.equal(existsSync(join(h.repo, ".git", "MERGE_HEAD")), false, "no merge is left in progress");
  assert.equal(git(h.repo, "status", "--porcelain", "--untracked-files=no"), "");
  const merge = git(h.repo, "rev-parse", "HEAD");
  assert.notEqual(merge, h.base, "the commit was left to finish");

  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const resumed = await runParallelPhase(again.input, again.deps);
  assert.equal(resumed.ok, true, resumed.problems.join("; "));
  assert.equal(f.reviewCalls[0]?.mergeSha, merge);
});

test("a crash between the combine record and its sidecar: the resume restores the sidecar from the record, which verifies against git, and the review runs", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), { reviewFails: "stopped for the test" }, f, new Map());
  await runParallelPhase(first.input, first.deps);
  const before = await readFile(combinePath(h.repo, OSA_RUN, 1), "utf8");
  const hash = (await readFile(combineHashPath(h.repo, OSA_RUN, 1), "utf8")).trim();
  await rm(combineHashPath(h.repo, OSA_RUN, 1));

  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const resumed = await runParallelPhase(again.input, again.deps);
  assert.equal(resumed.ok, true, resumed.problems.join("; "));
  assert.equal(await readFile(combinePath(h.repo, OSA_RUN, 1), "utf8"), before, "the record was not rewritten");
  assert.equal((await readFile(combineHashPath(h.repo, OSA_RUN, 1), "utf8")).trim(), hash, "the sidecar holds the hash of the record's bytes");
  assert.equal(f.reviewCalls.length, 2);
});

test("a combine record without its sidecar that does not verify against git is refused: no sidecar is written, the record is not overwritten, and no review runs", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), { reviewFails: "stopped for the test" }, f, new Map());
  await runParallelPhase(first.input, first.deps);
  const path = combinePath(h.repo, OSA_RUN, 1);
  const record = JSON.parse(await readFile(path, "utf8")) as HandoffRecord;
  const listed = record.artifacts_written[0];
  if (listed === undefined) throw new Error("the combine record lists no file");
  const altered = JSON.stringify({ ...record, artifacts_written: [{ ...listed, sha256: "0".repeat(64) }, ...record.artifacts_written.slice(1)] }, null, 2);
  await writeFile(path, altered, "utf8");
  await rm(combineHashPath(h.repo, OSA_RUN, 1));

  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const refused = await runParallelPhase(again.input, again.deps);
  assert.equal(refused.ok, false);
  assert.match(refused.stopReason ?? "", /no sidecar/);
  assert.equal(existsSync(combineHashPath(h.repo, OSA_RUN, 1)), false, "no sidecar was written");
  assert.equal(await readFile(path, "utf8"), altered, "the record was not overwritten");
  assert.equal(f.reviewCalls.length, 1, "no review ran");
});

test("a review that did not pass reports nothing to step 14; a refused attempt reports nothing either; only a review that passed reports", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const failed = input(h, new MemoryEventSink(OSA_RUN), { reviewFails: "stopped for the test" }, f, new Map());
  await runParallelPhase(failed.input, failed.deps);
  assert.deepEqual(f.combined, [], "a failed review reports nothing");

  const passing = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const passed = await runParallelPhase(passing.input, passing.deps);
  assert.equal(passed.ok, true, passed.problems.join("; "));
  assert.equal(f.combined.length, 1, "a passed review reports once");

  const refusedRun = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const refused = await runParallelPhase(refusedRun.input, refusedRun.deps);
  assert.equal(refused.ok, false);
  assert.match(refused.stopReason ?? "", /passed in an earlier attempt/);
  assert.equal(f.combined.length, 1, "a refused attempt reports nothing to step 14");
});

test("a cancel at the seal stop is reported as a cancel, not a halt", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), { reviewFails: "stopped for the test" }, f, new Map());
  await runParallelPhase(first.input, first.deps);
  const path = combinePath(h.repo, OSA_RUN, 1);
  const tampered = JSON.parse(await readFile(path, "utf8")) as HandoffRecord;
  await writeFile(path, JSON.stringify({ ...tampered, work_done: "changed after it was written" }, null, 2), "utf8");
  const controller = new AbortController();
  controller.abort();
  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const result = await runCancelScope(controller.signal, () => runParallelPhase(again.input, again.deps));
  assert.equal(result.ok, false);
  assert.match(result.stopReason ?? "", /did not pass its check/);
  assert.equal(result.exitCode, ExitCode.RUN_CANCELLED);
  assert.equal(f.reviewCalls.length, 1);
});

test("a cancel that arrives as a review attempt is refused is reported as a cancel, not a halt", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const passed = await runParallelPhase(first.input, first.deps);
  assert.equal(passed.ok, true, passed.problems.join("; "));
  const controller = new AbortController();
  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const result = await runCancelScope(controller.signal, () => runParallelPhase(again.input, { ...again.deps, afterSeal: () => controller.abort() }));
  assert.equal(result.ok, false);
  assert.match(result.stopReason ?? "", /passed in an earlier attempt/);
  assert.equal(result.exitCode, ExitCode.RUN_CANCELLED);
  assert.equal(f.reviewCalls.length, 1);
});

test("a cancel that arrives while the phase's base is read is reported as a cancel, not a failure", async (t) => {
  const h = await harness(t);
  await rm(worktreeRegistryPath(h.repo, OSA_RUN), { force: true });
  const controller = new AbortController();
  controller.abort();
  const f = fakes();
  const { input: phaseInput, deps } = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const result = await runCancelScope(controller.signal, () => runParallelPhase(phaseInput, deps));
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, ExitCode.RUN_CANCELLED);
  assert.equal(f.partsCalls.length, 0, "no part was started");
});

test("a merge that only step 14's commit sits on top of is still recognised on resume: the merge is recorded, and the review is refused with what is true", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const merge = await crashAfterMerge(h, f);
  const top = await step14Commit(h);
  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const refused = await runParallelPhase(again.input, again.deps);
  const record = JSON.parse(await readFile(combinePath(h.repo, OSA_RUN, 1), "utf8")) as HandoffRecord;
  assert.equal(record.repo.head_after, merge, "the record is of the merge, not of step 14's commit");
  assert.equal(refused.ok, false);
  assert.match(refused.stopReason ?? "", /step 14/);
  assert.doesNotMatch(refused.stopReason ?? "", /earlier combined-review attempt/);
  assert.equal(git(h.repo, "rev-parse", "HEAD"), top, "nothing was changed");
  assert.equal(f.reviewCalls.length, 0);
});

test("a combined review that failed with no reviewer commit, then a commit made only by step 14: the resume says what is true, and runs no review over a moved main", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const first = input(h, new MemoryEventSink(OSA_RUN), { reviewFails: "stopped for the test" }, f, new Map());
  await runParallelPhase(first.input, first.deps);
  const top = await step14Commit(h);
  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true }, f, new Map());
  const refused = await runParallelPhase(again.input, again.deps);
  assert.equal(refused.ok, false);
  assert.match(refused.stopReason ?? "", /step 14/);
  assert.doesNotMatch(refused.stopReason ?? "", /earlier combined-review attempt/);
  assert.equal(git(h.repo, "rev-parse", "HEAD"), top);
  assert.equal(f.reviewCalls.length, 1, "no second review ran");
});

test("skipHandoffCommits walks back over commits made only by step 14, and stops at a commit of any other kind", async (t) => {
  const h = await harness(t);
  assert.equal(await skipHandoffCommits(h.repo, OSA_RUN, h.base), h.base, "a commit that is not step 14's is returned as it is");
  await step14Commit(h, 1);
  const two = await step14Commit(h, 2);
  assert.equal(await skipHandoffCommits(h.repo, OSA_RUN, two), h.base, "both of step 14's commits are walked back over");

  await mkdir(join(h.repo, "runs", OSA_RUN, "step14"), { recursive: true });
  await writeFile(join(h.repo, "runs", OSA_RUN, "step14", "phase-3-handoff.md"), "handoff\n", "utf8");
  await writeFile(join(h.repo, "other.txt"), "not step 14's\n", "utf8");
  git(h.repo, "add", "--", `runs/${OSA_RUN}/step14`, "other.txt");
  git(h.repo, "commit", "-q", "-m", `chore: step 14 handoff for phase 3 of OSA run ${OSA_RUN}`);
  const mixed = git(h.repo, "rev-parse", "HEAD");
  assert.equal(await skipHandoffCommits(h.repo, OSA_RUN, mixed), mixed, "a commit with step 14's message that also changes another file is not skipped");

  await writeFile(join(h.repo, "runs", OSA_RUN, "step14", "phase-4-handoff.md"), "handoff\n", "utf8");
  git(h.repo, "add", "--", `runs/${OSA_RUN}/step14`);
  git(h.repo, "commit", "-q", "-m", "chore: step 14 handoff for phase 4 of OSA run 11111111-2222-4333-8444-555555555555");
  const otherRun = git(h.repo, "rev-parse", "HEAD");
  assert.equal(await skipHandoffCommits(h.repo, OSA_RUN, otherRun), otherRun, "another run's step 14 message is not skipped");

  git(h.repo, "checkout", "-q", "-b", "side", h.base);
  git(h.repo, "commit", "-q", "--allow-empty", "-m", "side work");
  git(h.repo, "checkout", "-q", "main");
  git(h.repo, "merge", "--no-ff", "-q", "-m", `chore: step 14 handoff for phase 5 of OSA run ${OSA_RUN}`, "side");
  const merged = git(h.repo, "rev-parse", "HEAD");
  assert.equal(await skipHandoffCommits(h.repo, OSA_RUN, merged), merged, "a merge is never skipped, whatever its message");
});

test("a base that only step 14's commit sits on top of is refused before any merge, with what is true", async (t) => {
  const h = await harness(t);
  const top = await step14Commit(h);
  await pinPartIds(h);
  const f = fakes();
  const { input: phaseInput, deps } = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const refused = await runParallelPhase(phaseInput, deps);
  assert.equal(refused.ok, false);
  assert.match(refused.stopReason ?? "", /only step 14's handoff commit\(s\) sit on top of the base/);
  assert.equal(git(h.repo, "rev-parse", "HEAD"), top, "nothing was merged");
  assert.equal(existsSync(join(h.repo, ".git", "MERGE_HEAD")), false);
  assert.equal(f.reviewCalls.length, 0);
});

test("an unfinished part with no turn plan, or other planned providers, refuses the phase before any part starts, and nothing is changed", async (t) => {
  for (const turn_plan of [undefined, { second_pass: "when-blocked" as const, providers: ["codex-cli" as const, "claude-code" as const] }]) {
    const h = await harness(t);
    const f = fakes();
    // Only part B is recorded (part A never started). Its recorded providers are part A's, not B's.
    await upsertPart(h.repo, OSA_RUN, { phase: 1, part: "B", name: partName(1, "B"), phase_run_id: "8b8b8b8b-8b8b-4b8b-8b8b-8b8b8b8b8b8b", state: "pending", updated_at: "2026-12-01T10:00:00.000Z", ...(turn_plan !== undefined ? { turn_plan } : {}) });
    const indexPath = partsIndexPath(h.repo, OSA_RUN);
    const before = await readFile(indexPath, "utf8");
    const run = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
    const result = await runParallelPhase(run.input, run.deps);
    assert.equal(result.ok, false);
    assert.match(result.stopReason ?? "", turn_plan === undefined ? /Part p1-b .*no turn plan.*Nothing was changed/ : /Part p1-b .*would now run on.*Nothing was changed/);
    assert.equal(f.partsCalls.length, 0, "no part was started");
    assert.equal(await readFile(indexPath, "utf8"), before);
    assert.equal(git(h.repo, "rev-parse", "HEAD"), h.base);
  }
});

test("a refused resume names every affected part, each with its own cause, and says once that nothing was changed", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const entry = (part: "A" | "B", phaseRunId: string) => ({ phase: 1, part, name: partName(1, part), phase_run_id: phaseRunId, state: "pending" as const, updated_at: "2026-12-01T10:00:00.000Z" });
  await upsertPart(h.repo, OSA_RUN, entry("A", "8a8a8a8a-8a8a-4a8a-8a8a-8a8a8a8a8a8a"));
  // Part B's recorded providers are part A's order, not its own.
  await upsertPart(h.repo, OSA_RUN, { ...entry("B", "8b8b8b8b-8b8b-4b8b-8b8b-8b8b8b8b8b8b"), turn_plan: { second_pass: "when-blocked", providers: ["codex-cli", "claude-code"] } });
  const run = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  const result = await runParallelPhase(run.input, run.deps);
  const reason = result.stopReason ?? "";
  assert.equal(result.ok, false);
  assert.match(reason, /Part p1-a .*no turn plan.*Part p1-b was planned on codex-cli, claude-code but would now run on /);
  assert.equal(reason.match(/Nothing was changed./g)?.length, 1);
  assert.match(reason, /Nothing was changed.$/);
  assert.equal(f.partsCalls.length, 0, "no part was started");
});

test("a part's record that is unreadable at combine time gets one second ask naming the field, then the phase combines", async (t) => {
  const h = await harness(t);
  const sink = new MemoryEventSink(OSA_RUN);
  const f = fakes();
  const { input: phaseInput, deps } = input(h, sink, { breakRecordB: true, secondAsk: "fixes" }, f, new Map());
  const result = await runParallelPhase(phaseInput, deps);
  assert.equal(result.ok, true, result.problems.join("; "));
  assert.equal(f.asked.length, 1, "asked once");
  assert.equal(f.asked[0]?.letter, "B");
  assert.equal(f.asked[0]?.name, "000-executor-codex-cli.json");
  assert.match(f.asked[0]?.problem ?? "", /at halt/);
  assert.deepEqual(sink.names(), ["parts_started", "parts_finished", "parts_balance", "part_record_repaired", "combine_done", "parallel_tail", "combined_review_done"]);
  assert.deepEqual(sink.events[3]?.data, { phase: 1, part: "B", file: "000-executor-codex-cli.json", field: "halt" });
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), true);
  const copied = JSON.parse(await readFile(join(h.repo, ".osa", "runs", OSA_RUN, "parts", partName(1, "B"), "handoff", "1", "000-executor-codex-cli.json"), "utf8")) as { halt: unknown };
  assert.equal(copied.halt, null, "the kept copy of the part's record is the repaired one");
});

test("a part's record that stays invalid after the second ask ends the phase with both reasons, and keeps the merge", async (t) => {
  const h = await harness(t);
  const sink = new MemoryEventSink(OSA_RUN);
  const f = fakes();
  const { input: phaseInput, deps } = input(h, sink, { breakRecordB: true, secondAsk: "leaves" }, f, new Map());
  const result = await runParallelPhase(phaseInput, deps);
  assert.equal(result.ok, false);
  const problem = result.problems.join("\n");
  assert.match(problem, /The combine record could not be written: Part B's record 000-executor-codex-cli\.json could not be read: .*expected object, received undefined/);
  assert.match(problem, /A second ask for it failed: the second ask of the codex-cli executor for the record failed: it wrote no halt/);
  assert.match(problem, /The merge [0-9a-f]{40} is kept\./);
  assert.equal(f.asked.length, 1, "asked once, never twice");
  assert.equal(f.reviewCalls.length, 0);
  assert.equal(sink.names().includes("part_record_repaired"), false);
  assert.equal(existsSync(combinePath(h.repo, OSA_RUN, 1)), false);
});

test("after a second ask that failed, going on takes up the kept merge and asks again, so the chat does not say that `continue` cannot help", async (t) => {
  const h = await harness(t);
  await pinPartIds(h);
  const first = input(h, new MemoryEventSink(OSA_RUN), { breakRecordB: true, secondAsk: "leaves" }, fakes(), new Map());
  const stopped = await runParallelPhase(first.input, first.deps);
  assert.equal(stopped.ok, false);
  assert.equal(await pastMending(h.repo, OSA_RUN, stopped.problems.join("\n"), stopped.exitCode), null);
  const merge = git(h.repo, "rev-parse", "HEAD");
  const again = input(h, new MemoryEventSink(OSA_RUN), { alreadyBuilt: true, breakRecordB: true, secondAsk: "fixes" }, fakes(), new Map());
  const resumed = await runParallelPhase(again.input, again.deps);
  assert.equal(resumed.ok, true, resumed.problems.join("; "));
  assert.equal((JSON.parse(await readFile(combinePath(h.repo, OSA_RUN, 1), "utf8")) as HandoffRecord).repo.head_after, merge);
});

test("a record that is valid is never asked for again", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const { input: phaseInput, deps } = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  assert.equal((await runParallelPhase(phaseInput, deps)).ok, true);
  assert.equal(f.asked.length, 0);
});

const doneReview = (letter: PartLetter, over: Partial<Extract<PartReviewOutcome, { kind: "done" }>> = {}): PartReviewOutcome => ({
  kind: "done",
  letter,
  part: partName(1, letter),
  complete: true,
  reason: null,
  reviewer: "claude-code",
  runId: "r",
  findings: [],
  fixed: [],
  startedAt: 0,
  endedAt: 1,
  ...over,
});

test("partReviewers, every part's reviewer completed: the review after the combine is the short seam check, and says what the part reviewers fixed and left open", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const sink = new MemoryEventSink(OSA_RUN);
  const { input: phaseInput, deps } = input(h, sink, { partReviews: [doneReview("A", { fixed: ["src/a.ts"] }), doneReview("B", { findings: ["src/b.ts: the flag name differs from the contract"] })] }, f, new Map());
  const result = await runParallelPhase(phaseInput, deps);
  assert.equal(result.ok, true, result.problems.join("; "));
  assert.equal(f.reviewPrompts.length, 1);
  assert.equal(f.reviewPrompts[0]?.seam, true);
  assert.match(f.reviewPrompts[0]?.note ?? "", /Part A: reviewed by claude-code\. It fixed and committed: src\/a\.ts\./);
  assert.match(f.reviewPrompts[0]?.note ?? "", /the flag name differs from the contract/);
  assert.ok(sink.names().includes("seam_check_started"));
});

test("partReviewers, a part's reviewer was skipped: the full combined review runs, told to review that part in full", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const sink = new MemoryEventSink(OSA_RUN);
  const skipped: PartReviewOutcome = { kind: "skipped", letter: "B", part: partName(1, "B"), reason: "codex-cli is running another turn now and allows only 1 turn at a time" };
  const { input: phaseInput, deps } = input(h, sink, { partReviews: [doneReview("A"), skipped] }, f, new Map());
  const result = await runParallelPhase(phaseInput, deps);
  assert.equal(result.ok, true, result.problems.join("; "));
  assert.equal(f.reviewPrompts[0]?.seam, false, "not a seam check");
  assert.match(f.reviewPrompts[0]?.note ?? "", /Part B: NOT reviewed on its own \(codex-cli is running another turn now[^)]*\)\. Review this part in full\./);
  assert.match(f.reviewPrompts[0]?.note ?? "", /full combined review/);
  assert.ok(!sink.names().includes("seam_check_started"));
});

test("partReviewers, a part's reviewer did not complete: that part is reviewed in full, with what its reviewer had reported", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const { input: phaseInput, deps } = input(h, new MemoryEventSink(OSA_RUN), { partReviews: [doneReview("A"), doneReview("B", { complete: false, reason: "the reviewer changed other.txt, which is outside the part's declared files; the change was undone", findings: ["x is wrong"] })] }, f, new Map());
  await runParallelPhase(phaseInput, deps);
  assert.equal(f.reviewPrompts[0]?.seam, false);
  assert.match(f.reviewPrompts[0]?.note ?? "", /Part B: its reviewer did NOT complete[\s\S]*x is wrong[\s\S]*Review this part in full/);
});

test("partReviewers off: the combined review gets no note and is not a seam check", async (t) => {
  const h = await harness(t);
  const f = fakes();
  const { input: phaseInput, deps } = input(h, new MemoryEventSink(OSA_RUN), {}, f, new Map());
  await runParallelPhase(phaseInput, deps);
  assert.deepEqual(f.reviewPrompts, [{ note: undefined, seam: false }]);
});
