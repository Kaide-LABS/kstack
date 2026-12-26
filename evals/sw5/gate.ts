// SW5 step 11: the parallel-parts gate (plan, section 4).
//
//   node evals/sw5/gate.ts --dry-run                       the plan, the provider turns and the estimate; starts nothing
//   node evals/sw5/gate.ts --fake                          fake providers (default): plumbing check, no provider process
//   node evals/sw5/gate.ts --real --yes-spend              real providers (default: every seat claude-code on claude-haiku-5-5)
//
// The fixture (evals/sw5/fixtures/gate) is built N times (default 3) with parallel parts ON. Each run must have: both parts built, combined
// without conflict, the suite green, the review passed, every continuity check CONTINUED, and nobody stepping in. Then one more run kills
// part A during its one builder turn (turn 0) and carries the build on: part A must resume at exactly that turn, with no finished turn run again.
// Before that, the meeting run (evals/sw5/fixtures/meeting): one test needs both parts, its plan line says `After joining:`, and the package's entry that it
// imports from is in no part's files, so the first test run after joining MUST be red. One repair turn has to make it green, with that test kept.
// Pass = every run passed (at least 3), the meeting run passed and the kill/resume run passed. Only then is the gate record written, in the format
// src/osa/parallel-gate.ts reads, to --gate-out (default evals/sw5/out/parallel-gate.json, git-ignored). It goes to the real
// ~/.osa/parallel-gate.json (or OSA_PARALLEL_GATE) only with --install-gate, which needs --real.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parallelGatePath, writeParallelGate, type ParallelGate } from "../../src/osa/parallel-gate.ts";
import { gateTurns, renderEstimate, runTurns } from "./estimate.ts";
import {
  BuildSession,
  FAKE_BUILD_HASH,
  OUT_DIR,
  loadGateTask,
  loadMeetingTask,
  parseCommon,
  printer,
  realBuildHash,
  runBuild,
  UsageError,
  writeOut,
  type BuildChecks,
  type BuildOutcome,
  type FakeOptions,
  type Mode,
  type RunMode,
  type RunnerDeps,
  type Seats,
  type TaskDef,
} from "./lib.ts";

export const DEFAULT_GATE_OUT = join(OUT_DIR, "parallel-gate.json");
export const DEFAULT_RUNS = 3;
const MIN_RUNS = 3;

export interface GateArgs {
  readonly mode: RunMode;
  readonly runs: number;
  readonly gateOut: string;
  readonly installGate: boolean;
  readonly yesSpend: boolean;
  readonly seats: Seats;
  /** `--keep`: the temporary repository and part worktrees of every build stay in place for inspection. */
  readonly keep?: boolean;
}

export function parseGateArgs(argv: readonly string[]): GateArgs {
  const common = parseCommon(argv);
  let runs = DEFAULT_RUNS;
  let gateOut = DEFAULT_GATE_OUT;
  let installGate = false;
  const rest = common.rest;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    const value = (): string => {
      const v = rest[i + 1];
      if (v === undefined || v.startsWith("--")) throw new UsageError(`${a} needs a value`);
      i += 1;
      return v;
    };
    if (a === "--runs") {
      runs = Number(value());
      if (!Number.isInteger(runs) || runs < 1 || runs > 20) throw new UsageError("--runs must be a whole number from 1 to 20");
    } else if (a === "--gate-out") gateOut = resolve(value());
    else if (a === "--install-gate") installGate = true;
    else throw new UsageError(`unknown argument ${a}`);
  }
  if (installGate && common.mode !== "real") throw new UsageError("--install-gate needs --real: a fake or dry run never writes the real gate record");
  return { mode: common.mode, runs, gateOut, installGate, yesSpend: common.yesSpend, seats: common.seats, ...(common.keep === true ? { keep: true } : {}) };
}

export interface GateDeps extends RunnerDeps {
  /** Fake-mode faults for tests: the reviewer of run N (1-based) fails. */
  readonly fake?: { readonly failReviewerOnRun?: number };
  readonly now?: () => Date;
}

export interface GateRunRecord {
  readonly index: number;
  readonly kind: "main" | "meeting" | "kill-resume";
  readonly checks: BuildChecks;
  readonly passed: boolean;
  readonly wallMs: number;
  readonly tokens: number | null;
  readonly continuity: readonly string[];
  /** Why the run failed: at least one line for every check that is false; [] on a pass. */
  readonly problems: readonly string[];
  /** What the pipeline decided about building in parts, with its reason when it did not. */
  readonly partsDecision?: BuildOutcome["partsDecision"];
  /** What the reviewer's hand-over records say. */
  readonly reviewSaid?: readonly string[];
  /** When each builder really ran, by KStack's own clock. */
  readonly builderTimes?: BuildOutcome["builderTimes"];
  readonly suiteResults?: readonly string[];
  readonly repairedTests?: BuildOutcome["repairedTests"];
  readonly resume?: { readonly killedTurn: number; readonly killedSlot: number | null; readonly resumedSlot: number | null; readonly resumedAtTurn: number | null; readonly rerunCompletedTurns: readonly string[] };
}

export interface GateResult {
  readonly passed: boolean;
  readonly runsPassed: number;
  readonly runsTotal: number;
  readonly resumeChecked: boolean;
  readonly runs: readonly GateRunRecord[];
  readonly gateWritten: readonly string[];
  readonly refused: string | null;
}

function allPass(c: BuildChecks): boolean {
  return Object.values(c).every((v) => v === true);
}

/** The reasons a build gave, as fields of a run record (absent when the build gave none, as a stand-in build in a test may not). */
function reasonsOf(o: BuildOutcome): Pick<GateRunRecord, "partsDecision" | "reviewSaid" | "builderTimes" | "suiteResults" | "repairedTests"> {
  return { ...(o.builderTimes !== undefined ? { builderTimes: o.builderTimes } : {}), ...(o.suiteResults !== undefined ? { suiteResults: o.suiteResults } : {}), ...(o.repairedTests !== undefined && o.repairedTests.length > 0 ? { repairedTests: o.repairedTests } : {}), ...(o.partsDecision !== undefined ? { partsDecision: o.partsDecision } : {}), ...(o.reviewSaid !== undefined ? { reviewSaid: o.reviewSaid } : {}) };
}

const WAITING_TEST = "src/round-trip.test.ts";

/** What is wrong in the finished repository of the meeting run: the waiting test must still be there and test both functions, and both must work through the entry. */
export function inspectMeeting(repo: string): Promise<string[]> {
  const out: string[] = [];
  const path = join(repo, WAITING_TEST);
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  if (!/\btoLine\b/.test(text) || !/\bfromLine\b/.test(text) || !/assert/.test(text)) out.push(`meeting: ${WAITING_TEST} is gone or no longer tests toLine and fromLine together`);
  const code = `import { toLine, fromLine } from ${JSON.stringify(pathToFileURL(join(repo, "src", "index.ts")).href)};
const back = fromLine(toLine("green tea", 12));
let threw = false;
try { fromLine("tea"); } catch (e) { threw = e instanceof RangeError; }
process.exit(toLine("tea", 3) === "tea;3" && back.name === "green tea" && back.amount === 12 && threw ? 0 : 3);`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: repo, encoding: "utf8", timeout: 30_000 });
  if (run.status !== 0) out.push(`meeting: the finished code does not do what the plan says (${run.status === 3 ? "wrong answer" : run.stderr.trim().split("\n").at(-1) ?? "it did not run"})`);
  return Promise.resolve(out);
}

/** Why the meeting run failed, for what the build's own checks do not cover. Pure. */
export function meetingProblems(o: Pick<BuildOutcome, "suiteResults" | "repairTurns" | "repairedTests" | "found">): string[] {
  const out: string[] = [...(o.found ?? [])];
  const runs = o.suiteResults ?? [];
  if (runs[0] !== "failed") out.push(`meeting: the first test run after joining had to be red, and it ended as: ${runs[0] ?? "it never ran"}`);
  if (o.repairTurns !== 1) out.push(`meeting: exactly one repair turn was expected; ${String(o.repairTurns ?? 0)} ran`);
  for (const t of o.repairedTests ?? []) if (t.change === "deleted" || t.skip_marks > 0) out.push(`meeting: the repair ${t.change === "deleted" ? "deleted" : "switched off"} ${t.path}`);
  return out;
}

/** Why a kill/resume run failed, for what the build's own checks do not cover. Pure. */
export function resumeProblems(k: Pick<KillResumeResult, "passed" | "firstStopped" | "resumedAtExactTurn" | "killedSlot" | "resumedSlot" | "rerunCompletedTurns" | "killedAfterCommit" | "cutOffRecorded">): string[] {
  if (k.passed) return [];
  const out: string[] = [];
  if (!k.firstStopped) out.push("kill: the first attempt finished although part A was to be killed");
  if (!k.resumedAtExactTurn) out.push(`resume: part A did not carry on at the turn that was cut off (cut-off slot ${String(k.killedSlot)}, carried on at slot ${String(k.resumedSlot)}, finished slots run again: ${k.rerunCompletedTurns.length === 0 ? "none" : k.rerunCompletedTurns.join(", ")})`);
  if (k.killedAfterCommit && !k.cutOffRecorded) out.push("resume: the ledger entry of the cut-off turn has no head_after or no commits");
  return out;
}

function printProblems(out: (line: string) => void, problems: readonly string[]): void {
  for (const p of problems) out(`  why: ${p}`);
}

function seatModels(seats: Seats, mode: RunMode): { builder: string; reviewer: string } {
  return mode === "fake" ? { builder: "fake", reviewer: "fake" } : { builder: seats.model, reviewer: seats.reviewerModel };
}

export function planLines(args: GateArgs): string[] {
  const t = runTurns(true, 2);
  const lines = [`Gate plan (${args.mode === "dry-run" ? "dry run" : args.mode}): fixture evals/sw5/fixtures/gate, 2 parts (Part A src/slug.ts, Part B src/clamp.ts), parallel parts ON`];
  lines.push(`  seats: every seat ${args.seats.provider}, builders on ${args.seats.model}, reviewer on ${args.seats.reviewerModel}`);
  for (let i = 1; i <= args.runs; i++) lines.push(`  run ${String(i)}/${String(args.runs)}: build in parts: ${String(t.builder)} builder turns (1 per part) + ${String(t.review)} combined review = ${String(t.builder + t.review)} provider turns`);
  lines.push(`  meeting run (fixtures/meeting): ${String(t.builder)} builder turns, a first test run that must be red, 1 repair turn + ${String(t.review)} review = ${String(t.builder + t.review + 1)} provider turns`);
  lines.push(`  kill/resume run: part A killed during its turn 0, carried on: ${String(t.builder)} + 1 rerun of the killed turn + ${String(t.review)} review = ${String(t.builder + t.review + 1)} provider turns`);
  lines.push("  (it runs only if every run above passed; the gate stops at the first failed run)");
  lines.push(`  on pass: gate record -> ${args.gateOut}${args.installGate ? " and the real gate path (--install-gate)" : ""}`);
  return lines;
}

export interface KillResumeResult {
  readonly killedTurn: number;
  /** The ledger slot of the killed turn (null when the ledger does not show it cut off). */
  readonly killedSlot: number | null;
  /** The ledger slot of part A's first turn after the carry-on. */
  readonly resumedSlot: number | null;
  readonly firstStopped: boolean;
  readonly resumedAtTurn: number | null;
  readonly rerunCompletedTurns: readonly string[];
  readonly resumedAtExactTurn: boolean;
  /** The kill cut off a turn that had already committed (a real run that reached its ceiling with no commit, or a fake kill before the commit, is false). */
  readonly killedAfterCommit: boolean;
  /** Part A's cut-off ledger entry carries `head_after` and a non-empty `commits`, so the resume can prove the turn's commit. */
  readonly cutOffRecorded: boolean;
  readonly outcome: BuildOutcome;
  readonly passed: boolean;
}

const KILL = { letter: "A", turnIndex: 0 } as const;

/**
 * Builds the fixture in parts, kills part A during its turn 0 (the run's cancel signal is aborted while that turn runs, which kills the provider
 * process the way a stall does), then carries the build on as `osa_build` would after a restart. Fake mode kills inside the fake provider, after the
 * turn committed part of its work (`killAfterCommit: false` kills it before); real mode aborts as soon as part A's turn 0 has committed, or
 * `realKillAfterMs` (default 30 s) after OSA asks the real adapter for that turn if it has not. Which turns ran is read from the fake world or from
 * the observed adapter requests. When the kill did land on a committed turn, the cut-off ledger entry must carry `head_after` and its commits (a
 * cancelled run that closes the entry without them leaves the resume unable to prove the commit, and it refuses the part).
 */
export async function runKillResumeScenario(input: { readonly task: TaskDef; readonly mode: Mode; readonly seats: Seats; readonly fake?: FakeOptions; readonly realKillAfterMs?: number; readonly killAfterCommit?: boolean; readonly keep?: boolean }): Promise<KillResumeResult> {
  const session = new BuildSession({ task: input.task, parts: 2, parallel: true, mode: input.mode, seats: input.seats, fake: { ...(input.fake ?? {}), kill: { ...KILL, afterCommit: input.killAfterCommit !== false } } });
  await session.prepare();
  try {
    const controller = new AbortController();
    if (session.world !== null) session.world.onKill = () => controller.abort();
    else session.realKill = { ...KILL, afterMs: input.realKillAfterMs ?? 30_000, abort: () => controller.abort() };
    const first = await session.invoke(controller.signal);
    const firstStopped = first.report?.ok !== true;
    await session.invoke();
    const outcome = await session.outcome();
    // Judged from each part's own turn ledger (in its worktree). OSA resumes by SLOT: the cut-off slot reopens under a new turn index (the
    // ledger keys entries by turn index), and the slots that completed are reused. So "resumed at its exact turn" = part A's first turn after the
    // carry-on is on the slot the kill cut off, and no slot of any part that had completed before the carry-on ran again.
    const carryOnAt = session.invocationStarts[1] ?? "";
    const rerun: string[] = [];
    let killedSlot: number | null = null;
    let resumedSlot: number | null = null;
    let resumedAtTurn: number | null = null;
    let cutOffRecorded = false;
    for (const letter of ["a", "b"]) {
      const entries = await session.partLedger(letter);
      const before = entries.filter((e) => e.started_at < carryOnAt);
      const after = entries.filter((e) => e.started_at >= carryOnAt);
      const completedSlots = new Set(before.filter((e) => e.state === "completed").map((e) => e.slot_index));
      for (const e of after) if (completedSlots.has(e.slot_index)) rerun.push(`${letter}: slot ${String(e.slot_index)} (turn ${String(e.turn_index)})`);
      if (letter === KILL.letter.toLowerCase()) {
        const killed = before.find((e) => e.turn_index === KILL.turnIndex);
        killedSlot = killed !== undefined && killed.state !== "completed" ? killed.slot_index : null;
        resumedSlot = after[0]?.slot_index ?? null;
        resumedAtTurn = after[0]?.turn_index ?? null;
        cutOffRecorded = killed !== undefined && killed.head_after !== undefined && killed.commits.length > 0;
      }
    }
    const resumedAtExactTurn = killedSlot !== null && resumedSlot === killedSlot && rerun.length === 0;
    const killedAfterCommit = session.killedAfterCommit();
    const passed = firstStopped && resumedAtExactTurn && (!killedAfterCommit || cutOffRecorded) && allPass({ ...outcome.checks, noHumanStepIn: outcome.stepIns === 0 && outcome.ok });
    return { killedTurn: KILL.turnIndex, killedSlot, resumedSlot, firstStopped, resumedAtTurn, rerunCompletedTurns: rerun, resumedAtExactTurn, killedAfterCommit, cutOffRecorded, outcome, passed };
  } finally {
    if (input.keep !== true) await session.cleanup();
  }
}

export async function runGate(args: GateArgs, deps: GateDeps = {}): Promise<GateResult> {
  const out = printer(deps);
  const empty = (refused: string | null): GateResult => ({ passed: false, runsPassed: 0, runsTotal: 0, resumeChecked: false, runs: [], gateWritten: [], refused });
  const estimate = renderEstimate(`gate: ${String(args.runs)} runs + 1 meeting + 1 kill/resume`, gateTurns(args.runs), seatModels(args.seats, args.mode));
  if (args.mode === "dry-run") {
    out("DRY RUN: nothing is started.");
    for (const l of planLines(args)) out(l);
    for (const l of estimate) out(l);
    return empty(null);
  }
  let hash = FAKE_BUILD_HASH;
  if (args.mode === "real") {
    for (const l of planLines(args)) out(l);
    for (const l of estimate) out(l);
    if (!args.yesSpend) {
      const why = "Refusing to start real providers without --yes-spend. Re-run with --real --yes-spend to spend the turns estimated above.";
      out(why);
      return empty(why);
    }
    const real = realBuildHash();
    if ("refused" in real) {
      out(`Refusing: ${real.refused}`);
      return empty(real.refused);
    }
    hash = real.hash;
  }
  const build = deps.runBuildFn ?? runBuild;
  const task = await loadGateTask();
  const runs: GateRunRecord[] = [];
  for (let i = 1; i <= args.runs; i++) {
    const fake: FakeOptions = deps.fake?.failReviewerOnRun === i ? { failReviewer: true } : {};
    const o = await build({ task, parts: 2, parallel: true, mode: args.mode, seats: args.seats, fake }, { keep: args.keep === true });
    if (args.keep === true) out(keptLine(`run ${String(i)}`, o));
    const passed = allPass(o.checks);
    runs.push({ index: i, kind: "main", checks: o.checks, passed, wallMs: o.wallMs, tokens: o.tokens, continuity: o.continuity, problems: o.problems, ...reasonsOf(o) });
    out(`run ${String(i)}/${String(args.runs)}: ${passed ? "PASS" : "FAIL"} in ${(o.wallMs / 1000).toFixed(1)} s, ${String(o.tokens ?? "?")} tokens${passed ? "" : ` -- ${failedChecks(o.checks).join(", ")}`}`);
    if (!passed) printProblems(out, o.problems);
    if (!passed) break;
  }
  const runsPassed = runs.filter((r) => r.kind === "main" && r.passed).length;
  let meetingPassed = false;
  if (runsPassed === args.runs) {
    const o = await build({ task: await loadMeetingTask(), parts: 2, parallel: true, mode: args.mode, seats: args.seats, oneProvider: true }, { keep: args.keep === true, inspect: inspectMeeting });
    if (args.keep === true) out(keptLine("meeting", o));
    const more = meetingProblems(o);
    meetingPassed = allPass(o.checks) && more.length === 0;
    const problems = [...more, ...o.problems];
    runs.push({ index: args.runs + 1, kind: "meeting", checks: o.checks, passed: meetingPassed, wallMs: o.wallMs, tokens: o.tokens, continuity: o.continuity, problems, ...reasonsOf(o) });
    out(`meeting: ${meetingPassed ? "PASS" : "FAIL"} in ${(o.wallMs / 1000).toFixed(1)} s, ${String(o.tokens ?? "?")} tokens: test runs after joining: ${(o.suiteResults ?? []).join(", then ") || "none"}; repair turns: ${String(o.repairTurns ?? 0)}; test files the repair changed: ${(o.repairedTests ?? []).map((r) => r.path).join(", ") || "none"}`);
    if (!meetingPassed) printProblems(out, problems);
  } else out("meeting: not run, because a run above failed.");
  let resumeChecked = false;
  if (meetingPassed) {
    const k = await runKillResumeScenario({ task, mode: args.mode, seats: args.seats, keep: args.keep === true });
    if (args.keep === true) out(keptLine("kill/resume", k.outcome));
    resumeChecked = k.passed;
    const problems = [...resumeProblems(k), ...k.outcome.problems];
    runs.push({
      index: args.runs + 2,
      kind: "kill-resume",
      checks: k.outcome.checks,
      passed: k.passed,
      wallMs: k.outcome.wallMs,
      tokens: k.outcome.tokens,
      continuity: k.outcome.continuity,
      problems,
      ...reasonsOf(k.outcome),
      resume: { killedTurn: k.killedTurn, killedSlot: k.killedSlot, resumedSlot: k.resumedSlot, resumedAtTurn: k.resumedAtTurn, rerunCompletedTurns: k.rerunCompletedTurns },
    });
    out(`kill/resume: ${k.passed ? "PASS" : "FAIL"}: part A killed at turn ${String(k.killedTurn)} (slot ${String(k.killedSlot)}), resumed on slot ${String(k.resumedSlot)} as turn ${String(k.resumedAtTurn)}, finished slots run again: ${k.rerunCompletedTurns.length === 0 ? "none" : k.rerunCompletedTurns.join(", ")}; killed ${k.killedAfterCommit ? "after a commit, cut-off entry has head_after and commits: " + (k.cutOffRecorded ? "yes" : "NO") : "before any commit"}`);
    if (!k.passed) printProblems(out, problems);
  } else {
    out("kill/resume: not run, because a run above failed.");
  }
  const passed = runsPassed === args.runs && args.runs >= MIN_RUNS && resumeChecked;
  const gateWritten: string[] = [];
  if (passed) {
    const record: ParallelGate = { schema_version: 1, passed_at: (deps.now?.() ?? new Date()).toISOString(), osa_build_hash: hash, runs_passed: runsPassed, runs_total: args.runs, resume_checked: true };
    await writeParallelGate(args.gateOut, record);
    gateWritten.push(args.gateOut);
    if (args.installGate && args.mode === "real") {
      const real = parallelGatePath();
      await writeParallelGate(real, record);
      gateWritten.push(real);
    }
  }
  const result: GateResult = { passed, runsPassed, runsTotal: args.runs, resumeChecked, runs, gateWritten, refused: null };
  await writeOut(join(dirname(args.gateOut), `gate-report-${args.mode}.json`), `${JSON.stringify(result, null, 2)}\n`);
  if (!passed && args.runs < MIN_RUNS && runsPassed === args.runs) out(`Not a gate: ${String(args.runs)} run(s) passed, and a gate record needs at least ${String(MIN_RUNS)}.`);
  out(`GATE ${passed ? "PASS" : "FAIL"}: ${String(runsPassed)}/${String(args.runs)} runs passed, meeting ${meetingPassed ? "passed" : "NOT passed"}, resume ${resumeChecked ? "checked" : "not checked"}.${gateWritten.length > 0 ? ` Gate record written to ${gateWritten.join(" and ")}.` : " No gate record written."}`);
  if (passed && args.mode === "fake") out(`(fake mode: the record carries the fake build hash ${FAKE_BUILD_HASH.slice(0, 8)}..., which matches no real OSA build)`);
  return result;
}

/** With --keep: where a build's repository and part worktrees were left. */
function keptLine(label: string, o: BuildOutcome): string {
  return `${label}: kept for inspection: repository ${o.repo}, part worktrees under ${o.worktreeRoot ?? "(unknown)"}`;
}

function failedChecks(c: BuildChecks): string[] {
  return Object.entries(c)
    .filter(([, v]) => v !== true)
    .map(([k]) => k);
}

export async function main(argv: readonly string[], deps: GateDeps = {}): Promise<number> {
  const out = printer(deps);
  let args: GateArgs;
  try {
    args = parseGateArgs(argv);
  } catch (err) {
    if (err instanceof UsageError) {
      out(`usage error: ${err.message}`);
      return 2;
    }
    throw err;
  }
  const result = await runGate(args, deps);
  if (result.refused !== null) return 2;
  if (args.mode === "dry-run") return 0;
  return result.passed ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
