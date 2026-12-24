// The deterministic seam check (build.parallel.seamCheck): when every part had a completed reviewer, the seams are checked in code (no model). A pass narrows
// the review turn that follows to the next phase's artifact and the hand-over record; any failed check runs the model seam check, and the event names it.
// Real git worktrees and a real combine, as in parallel-phase.test.ts; the parts run, the suite gate and the review turn are fakes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode } from "../domain/errors.ts";
import { writeHandoffRecord, type HandoffRecord } from "../domain/relay.ts";
import { RunConfig } from "../domain/run.ts";
import { partName, type PartLetter } from "../dispatch/parts-index.ts";
import type { PartOutcome, PartsRunInput, PartsRunResult } from "../dispatch/parts-swarm.ts";
import type { PartReviewOutcome } from "../dispatch/part-reviewer.ts";
import type { TurnAttemptSummary } from "../dispatch/run-loop.ts";
import type { SeamCheck } from "../dispatch/prompt.ts";
import { buildReviewerPrompt } from "../dispatch/prompt.ts";
import { contractNamesOf } from "../dispatch/seam-check.ts";
import { createPartWorktree } from "../verify/worktree.ts";
import { sha256String } from "../util/hash.ts";
import { handoffPath } from "../util/paths.ts";
import type { PhaseSuiteGate, SuiteVerdict } from "../dispatch/suite-gate-types.ts";
import { MemoryEventSink } from "./events.ts";
import { partReviewersPoolWarning } from "./pipeline.ts";
import { runParallelPhase, type ParallelPhaseDeps, type ParallelPhaseInput } from "./parallel-phase.ts";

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
async function buildPart(h: Harness, letter: PartLetter, phaseRunId: string, opts: { readonly undeclaredInB?: boolean } = {}): Promise<void> {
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


interface Seen {
  seam: SeamCheck | undefined;
  note: string | undefined;
}

interface Setup {
  readonly sink: MemoryEventSink;
  readonly seen: Seen[];
  readonly gateCalls: number[];
  readonly input: ParallelPhaseInput;
  readonly deps: ParallelPhaseDeps;
}

const PASSED: SuiteVerdict = { kind: "passed", testedCommit: "c".repeat(40), reused: false, entryId: "e", durationMs: 5 };

const done = (letter: PartLetter, over: Partial<Extract<PartReviewOutcome, { kind: "done" }>> = {}): PartReviewOutcome => ({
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

/** `afterSeal` runs once the merge is committed and sealed, before the checks: a test changes the world there (the main folder is clean until the combine is made). */
function setup(h: Harness, opts: { verdict?: SuiteVerdict; reviews?: readonly PartReviewOutcome[]; seamCheck?: "deterministic" | "model"; afterSeal?: () => Promise<void> } = {}): Setup {
  const sink = new MemoryEventSink(OSA_RUN);
  const seen: Seen[] = [];
  const gateCalls: number[] = [];
  const gate: PhaseSuiteGate = {
    verify: async () => {
      gateCalls.push(1);
      return opts.verdict ?? PASSED;
    },
  };
  const runConfig = RunConfig.parse({ ...TEMPLATE, repo_dir: h.repo });
  const input: ParallelPhaseInput = {
    repoDir: h.repo,
    osaRunId: OSA_RUN,
    runConfig,
    parts: [
      { letter: "A", files: ["src/a.ts"] },
      { letter: "B", files: ["src/b.ts"] },
    ],
    worktreeRoot: join(h.root, "wt"),
    limits: { "codex-cli": 2, "claude-code": 2 },
    partDeps: {},
    review: { suiteGate: gate, dispatchDeps: {} },
    events: sink,
    partReviewers: true,
    ...(opts.seamCheck !== undefined ? { seamCheck: opts.seamCheck } : {}),
  };
  const deps: ParallelPhaseDeps = {
    ...(opts.afterSeal !== undefined ? { afterSeal: opts.afterSeal } : {}),
    runPartsFn: async (partsInput: PartsRunInput) => {
      const outcomes: PartOutcome[] = [];
      for (const part of partsInput.parts) {
        const dir = h.worktrees[part.letter];
        await buildPart(h, part.letter, part.phaseRunId);
        outcomes.push(builtResult(part.letter, partName(1, part.letter), dir.path, dir.branch));
      }
      return { ...partsRun(outcomes, null), partReviews: opts.reviews ?? [done("A"), done("B")] };
    },
    runCombinedReviewFn: async (_review, reviewDeps) => {
      seen.push({ seam: reviewDeps?.dispatchDeps?.seamCheck, note: reviewDeps?.dispatchDeps?.combinedReviewNote });
      return { ok: true, suite: null, fixTurnUsed: false, review: { ok: true, exitCode: ExitCode.OK, turns: [turn("reviewer", "claude-code")], halt: null, problems: [], warnings: [] }, reason: null };
    },
  };
  return { sink, seen, gateCalls, input, deps };
}

function seamEvent(s: Setup): { ok: boolean; failed: string | null; model_turn: string; checks: { name: string; result: string; ms: number; detail: string }[] } {
  const e = s.sink.events.find((x) => x.event === "seam_check_deterministic");
  assert.ok(e !== undefined, "the seam_check_deterministic event was emitted");
  return e.data as never;
}

test("every check passes: the model seam check is not run, the event lists each check with its time, and the suite ran once", async (t) => {
  const h = await harness(t);
  const s = setup(h);
  const result = await runParallelPhase(s.input, s.deps);
  assert.equal(result.ok, true, result.problems.join("; "));
  const e = seamEvent(s);
  assert.equal(e.ok, true);
  assert.equal(e.failed, null);
  assert.equal(e.model_turn, "narrow");
  assert.deepEqual(e.checks.map((c) => `${c.name}:${c.result}`), ["part_reviews:passed", "part_files:passed", "contract:not_checked", "suite:passed"]);
  assert.ok(e.checks.every((c) => typeof c.ms === "number" && c.ms >= 0));
  assert.equal(s.gateCalls.length, 1, "the suite result is asked for once here; the review turn reuses it");
  assert.equal(s.seen.length, 1);
  assert.ok(s.seen[0]?.seam?.verified !== undefined, "the turn after the checks is told they passed, so it is not a review");
  assert.ok(!s.sink.names().includes("seam_check_started"), "no model seam check was started");
  assert.ok(s.sink.names().includes("combined_review_done"));
});

test("a contract name that is declared in checkable form and exists in the merge passes; one that is missing fails and runs the model seam check", async (t) => {
  const h = await harness(t);
  const spec = (name: string) => `# Phase 1\n\n## Contract between parts\n\n- \`export const ${name}\` from src/a.ts\n- the flag is \`--fast\`\n\n## Part A\nFiles: src/a.ts\n`;
  const write = (name: string) => async () => {
    await mkdir(join(h.repo, "runs", OSA_RUN, "spec"), { recursive: true });
    await writeFile(join(h.repo, SPEC), spec(name), "utf8");
  };
  const ok = setup(h, { afterSeal: write("srcats") });
  await runParallelPhase(ok.input, ok.deps);
  const passed = seamEvent(ok);
  assert.equal(passed.ok, true);
  assert.match(passed.checks.find((c) => c.name === "contract")?.detail ?? "", /1 declared name\(s\) found in the merged tree; 1 other item\(s\) not checked/);

  const h2 = await harness(t);
  const missing = setup(h2, { afterSeal: async () => {
    await mkdir(join(h2.repo, "runs", OSA_RUN, "spec"), { recursive: true });
    await writeFile(join(h2.repo, SPEC), spec("neverWritten"), "utf8");
  } });
  await runParallelPhase(missing.input, missing.deps);
  const failed = seamEvent(missing);
  assert.equal(failed.ok, false);
  assert.equal(failed.failed, "contract");
  assert.equal(failed.model_turn, "seam_check");
  assert.match(failed.checks.at(-1)?.detail ?? "", /neverWritten/);
  assert.equal(missing.gateCalls.length, 0, "a cheaper failure stops before the suite is asked for");
  assert.equal(missing.seen[0]?.seam?.verified, undefined, "the model seam check runs");
  assert.ok(missing.sink.names().includes("seam_check_started"));
});

test("a part reviewer's open problem fails the check and falls back to the model seam check", async (t) => {
  const h = await harness(t);
  const s = setup(h, { reviews: [done("A"), done("B", { findings: ["src/b.ts: the flag name differs"] })] });
  await runParallelPhase(s.input, s.deps);
  const e = seamEvent(s);
  assert.equal(e.failed, "part_reviews");
  assert.equal(s.seen[0]?.seam?.verified, undefined);
  assert.match(s.seen[0]?.note ?? "", /the flag name differs/);
  assert.ok(s.sink.names().includes("seam_check_started"));
});

test("a part with work outside its declared files (left in its worktree) fails part_files and falls back to the model seam check", async (t) => {
  const h = await harness(t);
  const s = setup(h, { afterSeal: async () => { await writeFile(join(h.worktrees.B.path, "stray.txt"), "x", "utf8"); } });
  await runParallelPhase(s.input, s.deps);
  const e = seamEvent(s);
  assert.equal(e.failed, "part_files");
  assert.match(e.checks.find((c) => c.name === "part_files")?.detail ?? "", /untracked files \(stray\.txt\)/);
  assert.equal(s.seen[0]?.seam?.verified, undefined);
  assert.equal(s.gateCalls.length, 0);
});

test("a suite that did not pass fails the suite check and falls back to the model seam check, which sees the same recorded result", async (t) => {
  const h = await harness(t);
  const failing: SuiteVerdict = { kind: "not_passed", testedCommit: "c".repeat(40), result: "failed", entryId: "e", logPath: null, baseline: "new" };
  const s = setup(h, { verdict: failing });
  await runParallelPhase(s.input, s.deps);
  const e = seamEvent(s);
  assert.equal(e.failed, "suite");
  assert.deepEqual(e.checks.map((c) => c.name), ["part_reviews", "part_files", "contract", "suite"]);
  assert.equal(s.seen[0]?.seam?.verified, undefined);
  assert.ok(s.sink.names().includes("seam_check_started"));
});

test("a flaky or unverified suite is not a pass", async (t) => {
  for (const verdict of [{ kind: "flaky", testedCommit: "c".repeat(40), flakyTests: ["x"], entryId: "e", durationMs: 1 }, { kind: "unverified", reason: "no_command" }] as SuiteVerdict[]) {
    const h = await harness(t);
    const s = setup(h, { verdict });
    await runParallelPhase(s.input, s.deps);
    assert.equal(seamEvent(s).failed, "suite");
    assert.equal(s.seen[0]?.seam?.verified, undefined);
  }
});

test('seamCheck "model" keeps the model seam check, with no deterministic checks and no suite call from here', async (t) => {
  const h = await harness(t);
  const s = setup(h, { seamCheck: "model" });
  await runParallelPhase(s.input, s.deps);
  assert.ok(!s.sink.names().includes("seam_check_deterministic"));
  assert.ok(s.sink.names().includes("seam_check_started"));
  assert.equal(s.gateCalls.length, 0);
  assert.equal(s.seen[0]?.seam?.verified, undefined);
});

test("a part's reviewer that was skipped: no deterministic check, the full combined review runs as before", async (t) => {
  const h = await harness(t);
  const skipped: PartReviewOutcome = { kind: "skipped", letter: "B", part: partName(1, "B"), reason: "limit 1" };
  const s = setup(h, { reviews: [done("A"), skipped] });
  await runParallelPhase(s.input, s.deps);
  assert.ok(!s.sink.names().includes("seam_check_deterministic"));
  assert.equal(s.seen[0]?.seam, undefined);
});

// What the turn after a passed check still has to do (the model turn is narrowed, not removed, because only it can write the next phase's spec and the hand-over record).
const PRIOR = { run_id: REVIEW_RUN, phase: 1, spec_ref: { path: "PHASE_1_SPEC.md", sha256: "0".repeat(64) }, provider: "claude-code", role: "executor", work_done: "w", next_steps: [], open_questions: [], artifacts_read: [], artifacts_written: [], repo: { branch: "b", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: [] }, status: "completed", halt: null } as unknown as HandoffRecord;
const PROMPT_BASE = { specRepoRelPath: "PHASE_1_SPEC.md", handoffAbsPath: "/x/000-reviewer-claude-code.json", babyPrdRepoRelPath: "baby_prd.md", contextRepoRelPath: "context.md", priorRecord: PRIOR, diff: "+INTERNAL();", expectedArtifactPath: "PHASE_2_SPEC.md", retryNote: null, combinedWork: true } as const;
const VERIFIED: SeamCheck = { parts: [{ letter: "A", files: ["src/a.ts"] }, { letter: "B", files: ["src/b.ts"] }], verified: ["suite: passed - ok"] };

test("after a passed check the turn is told not to review, and still writes the next phase's spec and its hand-over record, with the acceptance mapping asked for", () => {
  const p = buildReviewerPrompt({ ...PROMPT_BASE, isFinalPhase: false, seamCheck: VERIFIED });
  assert.match(p, /SEAM CHECK ALREADY DONE/);
  assert.match(p, /suite: passed - ok/);
  assert.match(p, /This is NOT a review/);
  assert.ok(!/Check only these three things/.test(p), "the model seam check's instructions are not given");
  assert.ok(!p.includes("INTERNAL()"), "no diff");
  assert.ok(p.includes("PHASE_2_SPEC.md") && /Acceptance-criteria mapping/.test(p), "the next phase's spec and its AC mapping are still asked for");
  assert.ok(p.includes("/x/000-reviewer-claude-code.json"), "the hand-over record is still asked for");
  assert.match(p, /artifacts_written/);
});

test("after a passed check on the final phase the turn still writes BUILD_COMPLETE.md and its hand-over record", () => {
  const p = buildReviewerPrompt({ ...PROMPT_BASE, expectedArtifactPath: "BUILD_COMPLETE.md", isFinalPhase: true, seamCheck: VERIFIED });
  assert.ok(p.includes("BUILD_COMPLETE.md") && p.includes("/x/000-reviewer-claude-code.json"));
  assert.match(p, /completion record/);
});

test("the contract reader takes only declarations it can check and counts the rest as not checked", () => {
  const spec = [
    "## Contract between parts",
    "",
    "- `export function parseThing(x: string): Thing` in src/a.ts",
    "- `export const LIMIT = 3`, `export interface Thing`, `class Widget`",
    "- the `Thing` shape is `{ id: string }`, flag `--fast`, call `run(a)`",
    "",
    "## Part A",
    "- `export function notInContract`",
  ].join("\n");
  const got = contractNamesOf(spec);
  assert.deepEqual(got.names, ["parseThing", "LIMIT", "Thing", "Widget"]);
  assert.equal(got.unchecked, 4);
  assert.deepEqual(contractNamesOf("# no contract here\n`export const x`"), { names: [], unchecked: 0 });
});

test("a pool limit of 1 with partReviewers on warns that part reviews will be skipped and names providers.pool maxConcurrent 2; otherwise no warning", () => {
  const w = partReviewersPoolWarning(true, { "claude-code": 1, "codex-cli": 2 });
  assert.match(w ?? "", /claude-code allows only 1 turn at a time/);
  assert.match(w ?? "", /part's review will be skipped/);
  assert.match(w ?? "", /providers\.pool maxConcurrent to 2/);
  assert.doesNotMatch(w ?? "", /codex-cli/);
  assert.equal(partReviewersPoolWarning(true, { "claude-code": 2, "codex-cli": 2 }), null);
  assert.equal(partReviewersPoolWarning(false, { "claude-code": 1 }), null);
});

test("build.parallel.seamCheck is absent by default (a default config gains no key) and accepts deterministic or model only", async () => {
  const { OsaConfig, defaultOsaConfig } = await import("../domain/osa-config.ts");
  assert.equal(defaultOsaConfig().build.parallel.seamCheck, undefined);
  assert.equal(OsaConfig.parse({ build: { parallel: { seamCheck: "model" } } }).build.parallel.seamCheck, "model");
  assert.equal(OsaConfig.safeParse({ build: { parallel: { seamCheck: "fast" } } }).success, false);
});
