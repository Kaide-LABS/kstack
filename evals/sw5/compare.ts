// SW5 step 11: the side-by-side comparison of sequential and parallel building (plan, section 4).
//
//   node evals/sw5/compare.ts --dry-run [--parts 2|3|4]       the plan, the provider turns and the estimate; starts nothing
//   node evals/sw5/compare.ts --fake                          fake providers (default): plumbing check, no provider process
//   node evals/sw5/compare.ts --real --yes-spend              real providers (default: every seat claude-code on claude-haiku-5-5)
//
// Every task in evals/sw5/tasks is built --reps times (default 3) sequentially and --reps times in parts (--parts builders, default 2), turn
// about. Measured per run: wall time (around the whole OSA run), tokens (OSA's token_breakdown for the run) and, for the two tasks with a
// PLANTED defect, whether the defect was caught: the task's hidden checker (outside the build's repository) looks at the tree the build ended
// with; a defect still there in a run whose review passed is a MISSED defect.
//
// Ratios: for each task, median(parallel) / median(sequential); the reported ratio is the median of the per-task ratios, so one task's size or one
// slow repetition does not decide it. Pass bar (plan, section 4): wall time <= 75%, tokens <= 115%, and parallel misses no more planted-defect
// runs than sequential. The report is written as JSON and markdown under --out (default evals/sw5/out/).

import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compareTurns, renderEstimate, runTurns } from "./estimate.ts";
import { defectIn, loadTasks, maxPartsAllowed, OUT_DIR, parseCommon, printer, realBuildHash, runBuild, UsageError, writeOut, type RunMode, type RunnerDeps, type Seats } from "./lib.ts";

export const WALL_BAR = 0.75;
export const TOKEN_BAR = 1.15;

export interface CompareArgs {
  readonly mode: RunMode;
  readonly parts: number;
  readonly reps: number;
  /** Task ids to run (default: all). */
  readonly tasks: readonly string[] | null;
  readonly yesSpend: boolean;
  readonly seats: Seats;
  readonly out: string;
  /** Fake mode: simulated time per turn. */
  readonly fakeLatencyMs: number;
  /** `--keep`: the temporary repository and part worktrees of every build stay in place for inspection. */
  readonly keep?: boolean;
}

export function parseCompareArgs(argv: readonly string[]): CompareArgs {
  const common = parseCommon(argv);
  let parts = 2;
  let reps = 3;
  let tasks: string[] | null = null;
  let out = OUT_DIR;
  let fakeLatencyMs = 0;
  const rest = common.rest;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    const value = (): string => {
      const v = rest[i + 1];
      if (v === undefined || v.startsWith("--")) throw new UsageError(`${a} needs a value`);
      i += 1;
      return v;
    };
    if (a === "--parts" || a === "--builders") {
      parts = Number(value());
      if (![2, 3, 4].includes(parts)) throw new UsageError("--parts must be 2, 3 or 4");
    } else if (a === "--reps") {
      reps = Number(value());
      if (!Number.isInteger(reps) || reps < 1 || reps > 10) throw new UsageError("--reps must be a whole number from 1 to 10");
    } else if (a === "--tasks") tasks = value().split(",").map((t) => t.trim()).filter((t) => t !== "");
    else if (a === "--out") out = resolve(value());
    else if (a === "--fake-latency-ms") fakeLatencyMs = Math.max(0, Number(value()));
    else throw new UsageError(`unknown argument ${a}`);
  }
  return { mode: common.mode, parts, reps, tasks, yesSpend: common.yesSpend, seats: common.seats, out, fakeLatencyMs, ...(common.keep === true ? { keep: true } : {}) };
}

export interface RunMeasure {
  readonly task: string;
  readonly mode: "sequential" | "parallel";
  readonly rep: number;
  readonly wallMs: number;
  readonly tokens: number | null;
  readonly defectTask: boolean;
  /** null for a task without a planted defect. */
  readonly defectCaught: boolean | null;
  readonly ok: boolean;
  readonly problems: readonly string[];
}

export interface Criterion {
  readonly value: number;
  readonly bar: number;
  readonly pass: boolean;
}

export interface TaskSummary {
  readonly task: string;
  readonly wall: { readonly sequential: number; readonly parallel: number; readonly ratio: number };
  readonly tokens: { readonly sequential: number; readonly parallel: number; readonly ratio: number };
  readonly missed: { readonly sequential: number; readonly parallel: number };
}

export interface CompareReport {
  readonly parts: number;
  readonly runsPerMode: { readonly sequential: number; readonly parallel: number };
  readonly perTask: readonly TaskSummary[];
  readonly wallRatio: number;
  readonly tokenRatio: number;
  readonly missed: { readonly sequential: number; readonly parallel: number };
  readonly extraMissed: number;
  readonly criteria: { readonly wall: Criterion; readonly tokens: Criterion; readonly defects: Criterion };
  readonly pass: boolean;
  readonly runs: readonly RunMeasure[];
}

/** The median; NaN for no values. Pure. */
export function median(xs: readonly number[]): number {
  if (xs.length === 0) return Number.NaN;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

const missedRun = (r: RunMeasure): boolean => r.defectTask && r.defectCaught === false;

/** Medians, ratios and the pass bar from the runs. Pure. */
export function summarise(runs: readonly RunMeasure[], parts: number): CompareReport {
  const tasks = [...new Set(runs.map((r) => r.task))];
  const perTask: TaskSummary[] = tasks.map((task) => {
    const of = (mode: RunMeasure["mode"]) => runs.filter((r) => r.task === task && r.mode === mode);
    const seq = of("sequential");
    const par = of("parallel");
    const w = { sequential: median(seq.map((r) => r.wallMs)), parallel: median(par.map((r) => r.wallMs)) };
    const t = {
      sequential: median(seq.flatMap((r) => (r.tokens === null ? [] : [r.tokens]))),
      parallel: median(par.flatMap((r) => (r.tokens === null ? [] : [r.tokens]))),
    };
    return {
      task,
      wall: { ...w, ratio: w.parallel / w.sequential },
      tokens: { ...t, ratio: t.parallel / t.sequential },
      missed: { sequential: seq.filter(missedRun).length, parallel: par.filter(missedRun).length },
    };
  });
  const wallRatio = median(perTask.map((t) => t.wall.ratio).filter((x) => Number.isFinite(x)));
  const tokenRatio = median(perTask.map((t) => t.tokens.ratio).filter((x) => Number.isFinite(x)));
  const missed = { sequential: runs.filter((r) => r.mode === "sequential" && missedRun(r)).length, parallel: runs.filter((r) => r.mode === "parallel" && missedRun(r)).length };
  const extraMissed = Math.max(0, missed.parallel - missed.sequential);
  // A tiny tolerance so that exactly 75% / 115% computed in floating point still counts as "at most".
  const EPS = 1e-9;
  const criteria = {
    wall: { value: wallRatio, bar: WALL_BAR, pass: Number.isFinite(wallRatio) && wallRatio <= WALL_BAR + EPS },
    tokens: { value: tokenRatio, bar: TOKEN_BAR, pass: Number.isFinite(tokenRatio) && tokenRatio <= TOKEN_BAR + EPS },
    defects: { value: extraMissed, bar: 0, pass: extraMissed === 0 },
  };
  return {
    parts,
    runsPerMode: { sequential: runs.filter((r) => r.mode === "sequential").length, parallel: runs.filter((r) => r.mode === "parallel").length },
    perTask,
    wallRatio,
    tokenRatio,
    missed,
    extraMissed,
    criteria,
    pass: criteria.wall.pass && criteria.tokens.pass && criteria.defects.pass,
    runs: [...runs],
  };
}

const pct = (x: number): string => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : "n/a");
const verdict = (p: boolean): string => (p ? "PASS" : "FAIL");
const secs = (ms: number): string => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)} s` : "n/a");
const num = (n: number): string => (Number.isFinite(n) ? Math.round(n).toLocaleString("en-US") : "n/a");

/** The short markdown report. Pure. */
export function renderMarkdown(r: CompareReport): string {
  const c = r.criteria;
  const lines = [
    `## SW5 comparison: ${String(r.parts)} parts, ${String(r.runsPerMode.sequential)} sequential and ${String(r.runsPerMode.parallel)} parallel runs`,
    "",
    "| Criterion | Value | Bar | Result |",
    "|---|---|---|---|",
    `| Wall time (median, parallel / sequential) | ${pct(c.wall.value)} | <= ${String(Math.round(WALL_BAR * 100))}% | ${verdict(c.wall.pass)} |`,
    `| Tokens (median, parallel / sequential) | ${pct(c.tokens.value)} | <= ${String(Math.round(TOKEN_BAR * 100))}% | ${verdict(c.tokens.pass)} |`,
    `| Extra missed defects | ${String(r.extraMissed)} | 0 | ${verdict(c.defects.pass)} |`,
    "",
    `Overall: ${verdict(r.pass)} (missed planted-defect runs: sequential ${String(r.missed.sequential)}, parallel ${String(r.missed.parallel)})`,
    "",
    "| Task | Wall seq | Wall par | Ratio | Tokens seq | Tokens par | Ratio | Missed seq | Missed par |",
    "|---|---|---|---|---|---|---|---|---|",
    ...r.perTask.map((t) => `| ${t.task} | ${secs(t.wall.sequential)} | ${secs(t.wall.parallel)} | ${pct(t.wall.ratio)} | ${num(t.tokens.sequential)} | ${num(t.tokens.parallel)} | ${pct(t.tokens.ratio)} | ${String(t.missed.sequential)} | ${String(t.missed.parallel)} |`),
  ];
  return `${lines.join("\n")}\n`;
}

export interface CompareDeps extends RunnerDeps {
  readonly now?: () => Date;
}

function planLines(args: CompareArgs, taskIds: readonly string[], defects: readonly string[]): string[] {
  const seq = runTurns(false, args.parts);
  const par = runTurns(true, args.parts);
  const lines = [
    `Comparison plan (${args.mode === "dry-run" ? "dry run" : args.mode}): ${String(taskIds.length)} tasks x (${String(args.reps)} sequential + ${String(args.reps)} parallel) at ${String(args.parts)} parts = ${String(taskIds.length * args.reps * 2)} runs`,
    `  seats: every seat ${args.seats.provider}, builders on ${args.seats.model}, reviewer on ${args.seats.reviewerModel}`,
    `  sequential run: ${String(seq.builder)} builder turns + ${String(seq.review)} review = ${String(seq.builder + seq.review)} provider turns`,
    `  parallel run: ${String(par.builder)} builder turns (1 per part, ${String(args.parts)} parts at once) + ${String(par.review)} combined review = ${String(par.builder + par.review)} provider turns`,
    ...taskIds.map((id) => `  task ${id}${defects.includes(id) ? " (PLANTED defect, hidden checker)" : ""}: ${String(args.reps)} x sequential, ${String(args.reps)} x parallel`),
  ];
  if (!maxPartsAllowed(args.parts)) lines.push(`  NOTE: this OSA build's build.parallel.maxParts does not allow ${String(args.parts)} parts, so this comparison cannot start.`);
  return lines;
}

export async function runComparison(args: CompareArgs, deps: CompareDeps = {}): Promise<{ readonly report: CompareReport | null; readonly refused: string | null }> {
  const out = printer(deps);
  let tasks = await loadTasks();
  if (args.tasks !== null) {
    const unknown = args.tasks.filter((t) => !tasks.some((x) => x.id === t));
    if (unknown.length > 0) throw new UsageError(`unknown task(s): ${unknown.join(", ")}`);
    tasks = tasks.filter((t) => args.tasks?.includes(t.id));
  }
  const defects = tasks.filter((t) => defectIn(t, args.parts) !== null).map((t) => t.id);
  const models = args.mode === "fake" ? { builder: "fake", reviewer: "fake" } : { builder: args.seats.model, reviewer: args.seats.reviewerModel };
  const estimate = renderEstimate(`comparison at ${String(args.parts)} parts: ${String(tasks.length)} tasks x (${String(args.reps)} sequential + ${String(args.reps)} parallel)`, compareTurns(args.parts, args.reps, tasks.length), models);
  if (args.mode === "dry-run") {
    out("DRY RUN: nothing is started.");
    for (const l of planLines(args, tasks.map((t) => t.id), defects)) out(l);
    for (const l of estimate) out(l);
    return { report: null, refused: null };
  }
  if (args.mode === "real") {
    for (const l of planLines(args, tasks.map((t) => t.id), defects)) out(l);
    for (const l of estimate) out(l);
    if (!args.yesSpend) {
      const why = "Refusing to start real providers without --yes-spend. Re-run with --real --yes-spend to spend the turns estimated above.";
      out(why);
      return { report: null, refused: why };
    }
    const real = realBuildHash();
    if ("refused" in real) {
      out(`Refusing: ${real.refused}`);
      return { report: null, refused: real.refused };
    }
  }
  if (!maxPartsAllowed(args.parts)) {
    const why = `Refusing: this OSA build's build.parallel.maxParts does not allow ${String(args.parts)} parts, so ${String(args.parts)}-part runs cannot start.`;
    out(why);
    return { report: null, refused: why };
  }
  const build = deps.runBuildFn ?? runBuild;
  const runs: RunMeasure[] = [];
  for (const task of tasks) {
    for (let rep = 1; rep <= args.reps; rep++) {
      for (const parallel of [false, true]) {
        const o = await build({ task, parts: args.parts, parallel, mode: args.mode, seats: args.seats, fake: { turnLatencyMs: args.fakeLatencyMs } }, { keep: args.keep === true });
        if (args.keep === true) out(`${task.id} ${parallel ? "parallel" : "sequential"} rep ${String(rep)}: kept for inspection: repository ${o.repo}, part worktrees under ${o.worktreeRoot ?? "(unknown)"}`);
        const m: RunMeasure = {
          task: task.id,
          mode: parallel ? "parallel" : "sequential",
          rep,
          wallMs: o.wallMs,
          tokens: o.tokens,
          defectTask: o.defect !== null,
          defectCaught: o.defect?.caught ?? null,
          ok: o.ok,
          problems: o.problems,
        };
        runs.push(m);
        out(`${task.id} ${m.mode} #${String(rep)}: ${secs(m.wallMs)}, ${String(m.tokens ?? "?")} tokens${m.defectTask ? `, planted defect ${m.defectCaught === true ? "caught" : "MISSED"}` : ""}${parallel && !o.checks.parallelUsed ? ` (WARNING: OSA did not build this run in parts: ${o.partsDecision?.reason ?? "no reason recorded"})` : ""}`);
      }
    }
  }
  const report = summarise(runs, args.parts);
  const md = renderMarkdown(report);
  const stamp = (deps.now?.() ?? new Date()).toISOString().replace(/[:.]/g, "-");
  const base = join(args.out, `compare-${String(args.parts)}p-${args.mode}-${stamp}`);
  await writeOut(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
  await writeOut(`${base}.md`, md);
  out(md);
  out(`Report: ${base}.json and ${base}.md`);
  return { report, refused: null };
}

export async function main(argv: readonly string[], deps: CompareDeps = {}): Promise<number> {
  const out = printer(deps);
  let args: CompareArgs;
  try {
    args = parseCompareArgs(argv);
  } catch (err) {
    if (err instanceof UsageError) {
      out(`usage error: ${err.message}`);
      return 2;
    }
    throw err;
  }
  let r: Awaited<ReturnType<typeof runComparison>>;
  try {
    r = await runComparison(args, deps);
  } catch (err) {
    if (err instanceof UsageError) {
      out(`usage error: ${err.message}`);
      return 2;
    }
    throw err;
  }
  if (r.refused !== null) return 2;
  if (r.report === null) return 0;
  return r.report.pass ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
