// `build.parallel.tailOverlap` in a phase built in parts (src/osa/parallel-phase.ts): when it applies, what the events say, and a resume after the run is killed
// in the middle of the concurrent tail (the suite and the narrowed turn both running). Real git worktrees and a real combine, as in
// seam-check-deterministic.test.ts. Part 1 uses a fake combined review to read what the phase hands it; part 2 uses the real combined review and run loop
// with fake provider adapters and a fake suite gate, so the kill and the resume go through the code that does them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode, InternalError, TurnTimeoutError } from "../domain/errors.ts";
import { readHandoffRecord, writeHandoffRecord, type HandoffRecord } from "../domain/relay.ts";
import { RunConfig, type ProviderId, type RawInvocationResult, type TurnOutcome, type TurnRequest } from "../domain/run.ts";
import { partName, type PartLetter } from "../dispatch/parts-index.ts";
import type { PartOutcome, PartsRunInput, PartsRunResult } from "../dispatch/parts-swarm.ts";
import type { PartReviewOutcome } from "../dispatch/part-reviewer.ts";
import type { TurnAttemptSummary } from "../dispatch/run-loop.ts";
import type { AdapterRegistry, Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import type { PhaseSuiteGate, SuiteVerdict } from "../dispatch/suite-gate-types.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import { createPartWorktree } from "../verify/worktree.ts";
import { currentRunSignal, runProcess } from "../util/exec.ts";
import { sha256String, sha256File } from "../util/hash.ts";
import { combinePath, combineReviewPath, handoffPath } from "../util/paths.ts";
import { MemoryEventSink } from "./events.ts";
import { runParallelPhase, type ParallelPhaseDeps, type ParallelPhaseInput } from "./parallel-phase.ts";

const OSA_RUN = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";
const REVIEW_RUN = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
const SPEC = "runs/6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e/spec/PHASE_1_SPEC.md";
const NEXT_SPEC = "runs/6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e/spec/PHASE_2_SPEC.md";
const PRD = "runs/x/baby-prd.md";
const CONTEXT = "runs/x/spec/context.md";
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
  baby_prd_path: PRD,
  context_path: CONTEXT,
});

interface Harness {
  readonly repo: string;
  readonly root: string;
  readonly base: string;
  readonly worktrees: Record<PartLetter, { readonly path: string; readonly branch: string }>;
}

async function harness(t: { after: (fn: () => Promise<void>) => void }): Promise<Harness> {
  const repo = await mkdtemp(join(tmpdir(), "osa-to-repo-"));
  const root = await mkdtemp(join(tmpdir(), "osa-to-root-"));
  t.after(async () => {
    await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  git(repo, "init", "-q", "-b", "main");
  await mkdir(join(repo, "runs", "x", "spec"), { recursive: true });
  await mkdir(join(repo, "runs", OSA_RUN, "spec"), { recursive: true });
  await writeFile(join(repo, "README.md"), "# fixture\n", "utf8");
  await writeFile(join(repo, PRD), "baby prd\n", "utf8");
  await writeFile(join(repo, CONTEXT), "context\n", "utf8");
  await writeFile(join(repo, SPEC), "# Phase 1\n\n## Part A\nFiles: src/a.ts\n\n## Part B\nFiles: src/b.ts\n", "utf8");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  const base = git(repo, "rev-parse", "HEAD");
  const worktrees = {} as Record<PartLetter, { path: string; branch: string }>;
  for (const letter of ["A", "B"] as const) {
    const created = await createPartWorktree({ repoDir: repo, root: join(root, "wt"), runId: OSA_RUN, part: partName(1, letter).toLowerCase(), baseSha: base });
    if (!created.created) throw new Error(`the test worktree was not created: ${created.reason}`);
    worktrees[letter] = { path: created.path, branch: created.branch };
  }
  return { repo, root, base, worktrees };
}

async function buildPart(h: Harness, letter: PartLetter, phaseRunId: string): Promise<void> {
  const wt = h.worktrees[letter].path;
  const file = letter === "A" ? "src/a.ts" : "src/b.ts";
  await mkdir(join(wt, "src"), { recursive: true });
  await writeFile(join(wt, file), `export const ${file.replace(/[^a-z]/g, "")} = 1;\n`, "utf8");
  git(wt, "add", "--", file);
  git(wt, "commit", "-q", "-m", `part ${letter}`);
  const tip = git(wt, "rev-parse", "HEAD");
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
    spec_ref: { path: SPEC, sha256: await sha256File(join(wt, SPEC)) },
    artifacts_read: [],
    artifacts_written: [{ path: file, sha256: sha256String(await readFile(join(wt, file), "utf8")) }],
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

function fakeParts(h: Harness, reviews: readonly PartReviewOutcome[]): NonNullable<ParallelPhaseDeps["runPartsFn"]> {
  return async (partsInput: PartsRunInput): Promise<PartsRunResult> => {
    const outcomes: PartOutcome[] = [];
    for (const part of partsInput.parts) {
      const dir = h.worktrees[part.letter];
      await buildPart(h, part.letter, part.phaseRunId);
      outcomes.push({
        letter: part.letter,
        name: partName(1, part.letter),
        state: "built",
        worktreePath: dir.path,
        branch: dir.branch,
        runResult: { ok: true, exitCode: ExitCode.OK, turns: [turn("executor", "codex-cli")], halt: null, problems: [], warnings: [] },
        reason: null,
      });
    }
    return { parts: outcomes, halted: false, resumable: false, reason: null, partReviews: reviews };
  };
}

const PASSED: SuiteVerdict = { kind: "passed", testedCommit: "c".repeat(40), reused: false, entryId: "e", durationMs: 5 };

interface GateInfo {
  readonly gate: PhaseSuiteGate;
  /** How many times the gate was asked to run the suite. */
  readonly calls: () => number;
}

function simpleGate(opts: { readonly willRun?: boolean | "absent"; readonly verdict?: SuiteVerdict } = {}): GateInfo {
  let calls = 0;
  const gate: PhaseSuiteGate = {
    verify: async () => {
      calls += 1;
      return opts.verdict ?? PASSED;
    },
    ...(opts.willRun === "absent" ? {} : { willRun: () => opts.willRun !== false }),
  };
  return { gate, calls: () => calls };
}

interface Seen {
  seam: Record<string, unknown> | undefined;
  tailOverlap: boolean | undefined;
}

function phaseInput(h: Harness, sink: MemoryEventSink, gate: PhaseSuiteGate, extra: Partial<ParallelPhaseInput> = {}): ParallelPhaseInput {
  return {
    repoDir: h.repo,
    osaRunId: OSA_RUN,
    runConfig: RunConfig.parse({ ...TEMPLATE, repo_dir: h.repo }),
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
    ...extra,
  };
}

function fakeReview(seen: Seen[]): NonNullable<ParallelPhaseDeps["runCombinedReviewFn"]> {
  return async (_review, reviewDeps) => {
    seen.push({ seam: reviewDeps?.dispatchDeps?.seamCheck as unknown as Record<string, unknown> | undefined, tailOverlap: reviewDeps?.dispatchDeps?.tailOverlap });
    return { ok: true, suite: null, fixTurnUsed: false, review: { ok: true, exitCode: ExitCode.OK, turns: [turn("reviewer", "claude-code")], halt: null, problems: [], warnings: [] }, reason: null };
  };
}

function eventOf(sink: MemoryEventSink, name: string): Record<string, unknown> {
  const e = sink.events.find((x) => x.event === name);
  assert.ok(e !== undefined, `the ${name} event was emitted`);
  return e.data as Record<string, unknown>;
}

async function run(h: Harness, opts: { gate?: GateInfo; input?: Partial<ParallelPhaseInput>; reviews?: readonly PartReviewOutcome[] } = {}) {
  const sink = new MemoryEventSink(OSA_RUN);
  const gate = opts.gate ?? simpleGate();
  const seen: Seen[] = [];
  const result = await runParallelPhase(phaseInput(h, sink, gate.gate, opts.input), { runPartsFn: fakeParts(h, opts.reviews ?? [done("A"), done("B")]), runCombinedReviewFn: fakeReview(seen) });
  return { sink, gate, seen, result };
}

test("applies: the cheap checks pass, so the suite is NOT asked for by the seam check, and the turn gets the flag and a seam note that does not say the suite passed", async (t) => {
  const h = await harness(t);
  const { sink, gate, seen, result } = await run(h);
  assert.equal(result.ok, true, result.problems.join("; "));
  assert.equal(gate.calls(), 0, "the suite starts beside the turn, not here");
  const e = eventOf(sink, "seam_check_deterministic");
  assert.equal(e["ok"], true);
  assert.equal(e["model_turn"], "narrow");
  assert.equal(e["suite_deferred"], true);
  const checks = e["checks"] as { name: string; result: string; detail: string }[];
  assert.deepEqual(checks.map((c) => `${c.name}:${c.result}`), ["part_reviews:passed", "part_files:passed", "contract:not_checked", "suite:skipped"]);
  assert.match(checks[3]?.detail ?? "", /beside the next turn/);
  assert.equal(seen[0]?.tailOverlap, true);
  assert.equal(seen[0]?.seam?.["suiteDeferred"], true);
  const verified = seen[0]?.seam?.["verified"] as string[];
  assert.ok(verified.every((line) => !line.startsWith("suite:")), "the suite is not listed as a check that passed");
  const tail = eventOf(sink, "parallel_tail");
  assert.equal(tail["overlap"], true);
  assert.equal(typeof tail["review_ms"], "number");
  assert.equal(typeof tail["parts_end_to_review_end_ms"], "number");
  assert.equal(typeof tail["seam_cheap_ms"], "number");
  assert.equal(typeof tail["combine_ms"], "number");
});

test("does not apply, and the phase runs as before: no approved test command (willRun false or not offered), tailOverlap false, seamCheck model", async (t) => {
  const cases: { readonly name: string; readonly gate: GateInfo; readonly input?: Partial<ParallelPhaseInput> }[] = [
    { name: "willRun false", gate: simpleGate({ willRun: false }) },
    { name: "willRun not offered", gate: simpleGate({ willRun: "absent" }) },
    { name: "tailOverlap false", gate: simpleGate(), input: { tailOverlap: false } },
  ];
  for (const c of cases) {
    const h = await harness(t);
    const { sink, gate, seen, result } = await run(h, { gate: c.gate, ...(c.input !== undefined ? { input: c.input } : {}) });
    assert.equal(result.ok, true, `${c.name}: ${result.problems.join("; ")}`);
    assert.equal(gate.calls(), 1, `${c.name}: the seam check asks for the suite, last, as before`);
    const e = eventOf(sink, "seam_check_deterministic");
    assert.equal(e["suite_deferred"], undefined, `${c.name}: the event keeps its old shape`);
    assert.deepEqual((e["checks"] as { name: string; result: string }[]).map((x) => `${x.name}:${x.result}`), ["part_reviews:passed", "part_files:passed", "contract:not_checked", "suite:passed"]);
    assert.equal(seen[0]?.tailOverlap, undefined, c.name);
    assert.equal(seen[0]?.seam?.["suiteDeferred"], undefined, c.name);
    assert.equal(eventOf(sink, "parallel_tail")["overlap"], false, c.name);
  }
  const h = await harness(t);
  const model = await run(h, { input: { seamCheck: "model" } });
  assert.equal(model.gate.calls(), 0);
  assert.equal(model.seen[0]?.tailOverlap, undefined);
  assert.ok(!model.sink.names().includes("seam_check_deterministic"));
});

test("does not apply when a cheap check fails: the model seam check runs and the suite is asked for as before (no deferral)", async (t) => {
  const h = await harness(t);
  const { sink, gate, seen } = await run(h, { reviews: [done("A"), done("B", { findings: ["src/b.ts: the flag name differs"] })] });
  const e = eventOf(sink, "seam_check_deterministic");
  assert.equal(e["ok"], false);
  assert.equal(e["failed"], "part_reviews");
  assert.equal(e["suite_deferred"], false, "the suite was left for later, but nothing is narrowed, so nothing overlaps");
  assert.equal(seen[0]?.tailOverlap, undefined);
  assert.equal(seen[0]?.seam?.["verified"], undefined);
  assert.equal(gate.calls(), 0);
  assert.ok(sink.names().includes("seam_check_started"));
  assert.equal(eventOf(sink, "parallel_tail")["overlap"], false);
});

// ---- the real combined review and run loop, with fake provider adapters ----

class SharedAdapter implements ProviderAdapter {
  readonly id: ProviderId;
  readonly log: TurnRequest[];
  constructor(id: ProviderId, log: TurnRequest[]) {
    this.id = id;
    this.log = log;
  }
  preflight(): Promise<PreflightReport> {
    return Promise.resolve({ provider: this.id, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] });
  }
  resolveEffort(): string {
    return "low";
  }
  buildInvocation(req: TurnRequest): Invocation {
    this.log.push(req);
    return { command: "fake-cli", args: [], env: {}, cwd: req.repoDir, stdin: req.prompt };
  }
  interpretResult(raw: RawInvocationResult): TurnOutcome {
    if (raw.timedOut) return { ok: false, record: null, failure: new TurnTimeoutError("fake-cli timed out") };
    if (raw.exitCode !== 0) return { ok: false, record: null, failure: new InternalError(raw.stderr || "fake-cli failed") };
    return { ok: true, record: null, failure: null };
  }
}

function healthy(): Promise<PreflightSummary> {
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

interface Tail {
  /** Every provider request, in order. */
  readonly requests: TurnRequest[];
  /** The commits the suite ran on. */
  readonly suiteRuns: string[];
  readonly gate: PhaseSuiteGate;
  /** Resolves once the suite has started. */
  readonly suiteStarted: Promise<void>;
  readonly suiteStopped: () => boolean;
  readonly runner: typeof runProcess;
  readonly adapters: Partial<AdapterRegistry>;
}

type Behaviour = "kill-before-commit" | "kill-after-commit" | "pass";

/**
 * A gate and a provider for one run of the tail. The suite waits for the turn to have started and, when the run is killed, for the run's cancel (it is told
 * to stop, as the real runner is). The turn waits for the suite to have started, which a sequential order would never allow, then does what `behaviour` says.
 */
function tail(h: Harness, behaviour: Behaviour): Tail {
  const requests: TurnRequest[] = [];
  const suiteRuns: string[] = [];
  let startedResolve!: () => void;
  const suiteStarted = new Promise<void>((r) => {
    startedResolve = r;
  });
  let stopped = false;
  const gate: PhaseSuiteGate = {
    willRun: () => true,
    sameCodeState: async (a, b) => a === b || git(h.repo, "diff", "--name-only", `${a}..${b}`) === NEXT_SPEC,
    verify: async () => {
      const head = git(h.repo, "rev-parse", "HEAD");
      startedResolve();
      if (behaviour !== "pass") {
        const signal = currentRunSignal();
        await new Promise<void>((resolve) => {
          if (signal?.aborted === true) resolve();
          signal?.addEventListener("abort", () => resolve(), { once: true });
          // A killed provider call makes the run loop stop the suite (runDispatch's finally); the gate sees that as an abort of its own scope.
        });
        stopped = true;
        return { kind: "not_passed", testedCommit: head, result: "cancelled", entryId: "cancelled", logPath: null, baseline: "new" };
      }
      suiteRuns.push(head);
      return { kind: "passed", testedCommit: head, reused: false, entryId: "pass", durationMs: 1 };
    },
  };
  const runner: typeof runProcess = async () => {
    const req = requests.at(-1) as TurnRequest;
    await Promise.race([suiteStarted, new Promise<void>((_, reject) => setTimeout(() => reject(new Error("the suite never started beside the turn")), 30_000))]);
    if (behaviour === "kill-before-commit") throw new Error("the process was killed during the tail");
    git(h.repo, "checkout", "-q", "--", ".");
    await writeFile(join(h.repo, NEXT_SPEC), `phase 2 spec for turn ${String(req.turnIndex)}\n`, "utf8");
    git(h.repo, "add", NEXT_SPEC);
    git(h.repo, "commit", "-q", "-m", "next spec");
    if (behaviour === "kill-after-commit") throw new Error("the process was killed after the narrowed turn committed");
    const combine = await readHandoffRecord(combinePath(h.repo, OSA_RUN, 1));
    const reads = [PRD, CONTEXT, SPEC].map(async (path) => ({ path, sha256: await sha256File(join(h.repo, path)) }));
    const record: HandoffRecord = {
      schema_version: 1,
      run_id: req.runId,
      phase: 1,
      turn_index: req.turnIndex,
      role: "reviewer",
      provider: req.provider,
      model_tier: "high-volume-low-effort",
      started_at: "2026-12-01T10:00:00Z",
      completed_at: "2026-12-01T10:05:00Z",
      repo: { branch: "placeholder", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: ["1".repeat(40)] },
      spec_ref: combine.spec_ref,
      artifacts_read: [...(await Promise.all(reads)), ...combine.artifacts_written],
      artifacts_written: [{ path: NEXT_SPEC, sha256: await sha256File(join(h.repo, NEXT_SPEC)) }],
      status: "completed",
      work_done: "wrote the next spec",
      next_steps: [],
      open_questions: [],
      halt: null,
    };
    await writeHandoffRecord(handoffPath(h.repo, req.runId, 1, req.turnIndex, "reviewer", req.provider), record);
    return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
  };
  return {
    requests,
    suiteRuns,
    gate,
    suiteStarted,
    suiteStopped: () => stopped,
    runner,
    adapters: { "claude-code": new SharedAdapter("claude-code", requests), "codex-cli": new SharedAdapter("codex-cli", requests) },
  };
}

/** One run of the whole phase from the combine on (the parts are already built), with the real combined review. */
async function runRealTail(h: Harness, sink: MemoryEventSink, tl: Tail, parts: NonNullable<ParallelPhaseDeps["runPartsFn"]>) {
  const events: [string, Readonly<Record<string, unknown>>][] = [];
  const input = phaseInput(h, sink, tl.gate, {
    review: {
      suiteGate: tl.gate,
      dispatchDeps: {
        adapters: tl.adapters,
        runProcessFn: tl.runner,
        preflightFn: healthy,
        onReviewDuringSuite: (event, data) => {
          events.push([event, data]);
          return Promise.resolve();
        },
      },
    },
  });
  const result = await runParallelPhase(input, { runPartsFn: parts });
  return { result, events };
}

/** The parts runner of a resume: both parts are recorded built, so nothing is built again (the fake only reports them). */
function alreadyBuilt(h: Harness): NonNullable<ParallelPhaseDeps["runPartsFn"]> {
  return async (partsInput) => {
    const outcomes: PartOutcome[] = partsInput.parts.map((p) => ({
      letter: p.letter,
      name: partName(1, p.letter),
      state: "built",
      worktreePath: h.worktrees[p.letter].path,
      branch: h.worktrees[p.letter].branch,
      runResult: { ok: true, exitCode: ExitCode.OK, turns: [turn("executor", "codex-cli")], halt: null, problems: [], warnings: [] },
      reason: null,
    }));
    return { parts: outcomes, halted: false, resumable: false, reason: null, partReviews: [done("A"), done("B")] };
  };
}

async function attemptStates(h: Harness): Promise<string[]> {
  const file = JSON.parse(await readFile(combineReviewPath(h.repo, OSA_RUN, 1), "utf8")) as { attempts: { state: string }[] };
  return file.attempts.map((a) => a.state);
}

test("a pass through the whole phase: the real combined review runs the suite beside the narrowed turn, once, and the phase passes with its overlap recorded", async (t) => {
  const h = await harness(t);
  const tl = tail(h, "pass");
  const sink = new MemoryEventSink(OSA_RUN);
  const { result, events } = await runRealTail(h, sink, tl, fakeParts(h, [done("A"), done("B")]));
  assert.equal(result.ok, true, result.problems.join("; "));
  assert.equal(tl.suiteRuns.length, 1, "the suite ran once, on the merge");
  assert.deepEqual(events.map(([name]) => name), ["tail_overlap_started", "tail_overlap_done"]);
  assert.equal(events[1]?.[1]["rerun"], false);
  assert.deepEqual(await attemptStates(h), ["passed"]);
  const prompt = tl.requests[0]?.prompt ?? "";
  assert.match(prompt, /running on (this exact commit|the merge commit) beside this turn/);
});

test("a kill in the middle of the concurrent tail, before the turn committed: nothing is committed and the suite is stopped, and the resume runs the tail again as a fresh attempt and passes", async (t) => {
  const h = await harness(t);
  const merge = { head: "" };
  const killed = tail(h, "kill-before-commit");
  const sink = new MemoryEventSink(OSA_RUN);
  const first = await runRealTail(h, sink, killed, fakeParts(h, [done("A"), done("B")]));
  assert.equal(first.result.ok, false);
  assert.match(String(first.result.stopReason), /killed/);
  assert.equal(killed.suiteStopped(), true, "the suite that ran beside the killed turn was stopped, not left running");
  merge.head = git(h.repo, "rev-parse", "HEAD");
  assert.equal(git(h.repo, "diff", "--name-only", h.base, "HEAD"), "src/a.ts\nsrc/b.ts", "HEAD is still the merge of the two parts: no spec was committed");
  assert.deepEqual(await attemptStates(h), ["failed"]);

  const again = tail(h, "pass");
  const sink2 = new MemoryEventSink(OSA_RUN);
  const resumed = await runRealTail(h, sink2, again, alreadyBuilt(h));
  assert.equal(resumed.result.ok, true, resumed.result.problems.join("; "));
  assert.deepEqual(again.suiteRuns, [merge.head], "the suite ran again, on the merge, and its pass is for the code that was reviewed");
  assert.deepEqual(resumed.events.map(([name]) => name), ["tail_overlap_started", "tail_overlap_done"], "the resumed tail overlaps again");
  assert.deepEqual(await attemptStates(h), ["failed", "passed"]);
  const reviewRunIds = again.requests.map((r) => r.runId);
  assert.ok(reviewRunIds.every((id) => id !== REVIEW_RUN), "the fresh attempt has its own run id");
  assert.equal(again.requests.length, 1, "one narrowed turn after the resume");
});

test("a kill after the narrowed turn committed: the resume is refused with what happened, no suite and no turn run again", async (t) => {
  const h = await harness(t);
  const killed = tail(h, "kill-after-commit");
  const sink = new MemoryEventSink(OSA_RUN);
  const first = await runRealTail(h, sink, killed, fakeParts(h, [done("A"), done("B")]));
  assert.equal(first.result.ok, false);
  assert.match(String(first.result.stopReason), /killed/);
  assert.equal(killed.suiteStopped(), true);

  const again = tail(h, "pass");
  const sink2 = new MemoryEventSink(OSA_RUN);
  const refused = await runRealTail(h, sink2, again, alreadyBuilt(h));
  assert.equal(refused.result.ok, false);
  assert.match(refused.result.stopReason ?? "", /committed/);
  assert.match(refused.result.stopReason ?? "", /decide/);
  assert.equal(again.requests.length, 0, "no turn ran");
  assert.deepEqual(again.suiteRuns, [], "no suite ran: the phase is not passed on code nobody tested");
});
