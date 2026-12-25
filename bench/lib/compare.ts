// The owner's three objectives, applied to a set of run rows: swarm wall time at most 75% of sequential, swarm tokens at most 115% of sequential,
// zero extra defects (acceptance checks failing in the swarm run that pass in the paired sequential run).

import { extraDefects, hasPartData } from "./table.ts";
import type { RunRow } from "./types.ts";

export const THRESHOLDS = { wallRatioMax: 0.75, tokenRatioMax: 1.15, extraDefectsMax: 0 } as const;

export type Verdict = "PASS" | "FAIL" | "NO DATA";

export interface ThresholdResult {
  readonly name: string;
  readonly limit: string;
  readonly measured: string;
  readonly verdict: Verdict;
}

export interface TaskComparison {
  readonly task: string;
  readonly runs: number;
  readonly seqWallMs: number | null;
  readonly swarmWallMs: number | null;
  readonly wallRatio: number | null;
  readonly seqTokens: number | null;
  readonly swarmTokens: number | null;
  readonly tokenRatio: number | null;
  readonly extraDefects: number;
  /** How many swarm runs had two parts overlap in time. */
  readonly engagedRuns: number;
  /** Swarm runs that do not say whether two parts ran at once. */
  readonly engagedUnknown: number;
  /** Runs of each variant that ended in an error. Their numbers are still in the medians above; this only says how many there were. */
  readonly erroredSequential: number;
  readonly erroredSwarm: number;
  /** Runs of each variant that died before building (see {@link isDeadRun}); a subset of the errored runs, and left out of every number in this row. */
  readonly deadSequential: number;
  readonly deadSwarm: number;
  /** Finished (not dead) runs of each variant; fewer than {@link MIN_FINISHED_RUNS} in either makes the task INCONCLUSIVE. */
  readonly finishedSequential: number;
  readonly finishedSwarm: number;
  readonly tooFewFinished: boolean;
  /** Fewest and most parts the planner made over this task's swarm runs; null when no run recorded it (no --max-parts). */
  readonly partsMin: number | null;
  readonly partsMax: number | null;
}

/**
 * The part-count check of a task that states `expect.maxParts`: every finished swarm run must have made at most that many parts. A run that did not split
 * (parts_made 0) is one part. `NO DATA` when no run recorded its parts (no --max-parts), or the part limit was not above the expectation, so the planner could
 * not have over-split and a PASS would prove nothing.
 */
export interface PartsCheck {
  readonly task: string;
  readonly max: number;
  /** One entry per finished swarm run, in repeat order: the parts the plan had (1 when it was not split). */
  readonly runs: readonly { readonly run: number; readonly parts: number }[];
  readonly verdict: Verdict;
  /** Why the verdict is NO DATA; empty otherwise. */
  readonly reason: string;
}

/** How far a benchmark got: runs recorded out of runs planned. A report with done < planned is partial and has no final verdict. */
export interface Progress {
  readonly done: number;
  readonly planned: number;
}

export interface Comparison {
  readonly tasks: readonly TaskComparison[];
  readonly wallRatio: number | null;
  readonly tokenRatio: number | null;
  readonly extraDefects: number;
  readonly thresholds: readonly ThresholdResult[];
  /** Tasks whose swarm never ran two parts at once: a result that includes them does not measure the swarm. */
  readonly notEngaged: readonly string[];
  /** "PASS" only when every threshold passes and the swarm engaged on every task. */
  readonly overall: "PASS" | "FAIL" | "INCONCLUSIVE";
  /** Tasks with fewer than {@link MIN_FINISHED_RUNS} finished runs of either variant: INCONCLUSIVE on their own, reported separately even when the overall is FAIL. */
  readonly inconclusiveTasks: readonly string[];
  /** Runs that ended in an error, per variant, over all tasks. Added next to the counts above; nothing above excludes them. */
  readonly erroredSequential: number;
  readonly erroredSwarm: number;
  /** Runs that died before building, per variant, over all tasks: ERRORED, kept out of the medians and the parts range. */
  readonly deadSequential: number;
  readonly deadSwarm: number;
  /** Swarm runs that finished (not dead), over all tasks; a task with fewer than {@link MIN_FINISHED_RUNS} finished runs of either variant makes the verdict INCONCLUSIVE. */
  readonly finishedSwarm: number;
  /** True when the runs say how many parts the planner made (a benchmark started with --max-parts); the parts column and the flag below exist only then. */
  readonly hasParts: boolean;
  /** One check per task that states `expect.maxParts` (task.json); empty for every other benchmark. A FAIL makes the overall FAIL, a NO DATA makes it INCONCLUSIVE. */
  readonly partsChecks: readonly PartsCheck[];
  /** Swarm runs where the planner made fewer than 3 parts although 3 or more were allowed ("did not split"). Empty without --max-parts. */
  readonly didNotSplit: readonly { readonly task: string; readonly run: number; readonly parts: number }[];
}

/** A swarm run "did not split" when the planner made fewer than this many parts. */
export const SPLIT_MIN_PARTS = 3;

/**
 * A run that died before it built anything: it has an error and no measured build wall time (the build stage never started). It is reported as ERRORED,
 * never as a planner decision ("did not split"), and its time, tokens and checks are kept out of every median and defect count, because they measure the
 * failure, not the build. A run that STARTED its build (the record has a build stage, closed or not: `build_started`) and then failed, crashed or was killed by the bench
 * timeout is NOT dead, even though its build stage is open and has no wall time: its tokens and failed checks stay in the numbers. Old result files have no
 * `build_started`; for them the old rule applies (a build wall time means it built). `parts_made` is deliberately not used: 0 also means "built in sequence".
 */
export const isDeadRun = (r: RunRow): boolean => r.error !== null && !(r.build_started ?? r.build_wall_ms !== null);

/** Per task and per variant, fewer finished (not dead) runs than this makes the task, and so the benchmark, INCONCLUSIVE. */
export const MIN_FINISHED_SWARM_RUNS = 2;
export const MIN_FINISHED_RUNS = MIN_FINISHED_SWARM_RUNS;

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

const nums = (xs: readonly (number | null)[]): number[] => xs.filter((x): x is number => x !== null);
const ratio = (a: number | null, b: number | null): number | null => (a === null || b === null || b <= 0 ? null : a / b);
const pct = (r: number | null): string => (r === null ? "n/a" : `${(r * 100).toFixed(1)}%`);

const partCounts = (rows: readonly RunRow[]): number[] => rows.flatMap((r) => (r.parts_made === undefined ? [] : [r.parts_made]));

function partsCheckOf(task: string, rows: readonly RunRow[]): PartsCheck | null {
  const swarm = rows.filter((r) => r.task === task && r.variant === "swarm" && !isDeadRun(r));
  const max = rows.find((r) => r.task === task && r.expect_max_parts !== undefined)?.expect_max_parts;
  if (max === undefined) return null;
  const runs = swarm.flatMap((r) => (r.parts_made === undefined ? [] : [{ run: r.repeat + 1, parts: Math.max(1, r.parts_made) }])).sort((a, b) => a.run - b.run);
  const noData = (reason: string): PartsCheck => ({ task, max, runs, verdict: "NO DATA", reason });
  if (swarm.length > 0 && runs.length === 0) return noData("the runs did not record their parts: start the benchmark with --max-parts");
  if (runs.length === 0) return noData("no swarm run finished");
  // A plan above the expectation is a FAIL however the limit was set; a PASS is only meaningful when the planner was allowed to over-split.
  if (runs.some((r) => r.parts > max)) return { task, max, runs, verdict: "FAIL", reason: "" };
  const limit = Math.min(...swarm.map((r) => r.max_parts ?? 0));
  if (limit <= max) return noData(`the part limit (--max-parts ${String(limit)}) was not above ${String(max)}, so the planner could not have over-split: use --max-parts ${String(max + 2 > 5 ? 5 : max + 2)}`);
  return { task, max, runs, verdict: "PASS", reason: "" };
}

export function compareRuns(rows: readonly RunRow[]): Comparison {
  const ids = [...new Set(rows.map((r) => r.task))];
  const tasks: TaskComparison[] = ids.map((task) => {
    const seqAll = rows.filter((r) => r.task === task && r.variant === "sequential");
    const swarmAll = rows.filter((r) => r.task === task && r.variant === "swarm");
    const seq = seqAll.filter((r) => !isDeadRun(r));
    const swarm = swarmAll.filter((r) => !isDeadRun(r));
    const seqWall = median(nums(seq.map((r) => r.build_wall_ms)));
    const swarmWall = median(nums(swarm.map((r) => r.build_wall_ms)));
    const parts = partCounts(swarm);
    const seqTok = median(nums(seq.map((r) => r.tokens)));
    const swarmTok = median(nums(swarm.map((r) => r.tokens)));
    let defects = 0;
    for (const s of swarm) {
      const pair = seq.find((q) => q.repeat === s.repeat);
      // A swarm run that started building, then died before any check ran (killed by the timeout) has no checks to compare: every check of its pair counts as failed.
      if (pair !== undefined) defects += s.error !== null && s.checks.length === 0 ? pair.checks.filter((c) => c.pass).length : extraDefects(pair, s);
      else if (s.error !== null && s.checks.length === 0) defects += 1;
    }
    return {
      task,
      runs: swarmAll.length,
      seqWallMs: seqWall,
      swarmWallMs: swarmWall,
      wallRatio: ratio(swarmWall, seqWall),
      seqTokens: seqTok,
      swarmTokens: swarmTok,
      tokenRatio: ratio(swarmTok, seqTok),
      extraDefects: defects,
      engagedRuns: swarm.filter((r) => r.parallel_engaged === true).length,
      engagedUnknown: swarm.filter((r) => r.parallel_engaged === null).length,
      erroredSequential: seqAll.filter((r) => r.error !== null).length,
      erroredSwarm: swarmAll.filter((r) => r.error !== null).length,
      deadSequential: seqAll.length - seq.length,
      deadSwarm: swarmAll.length - swarm.length,
      finishedSequential: seq.length,
      finishedSwarm: swarm.length,
      tooFewFinished: seq.length < MIN_FINISHED_RUNS || swarm.length < MIN_FINISHED_RUNS,
      partsMin: parts.length === 0 ? null : Math.min(...parts),
      partsMax: parts.length === 0 ? null : Math.max(...parts),
    };
  });
  // Overall ratios use the sum of the per-task medians, so a long task weighs more than a short one.
  const all = (pick: (t: TaskComparison) => number | null): number | null => {
    const v = tasks.map(pick);
    return v.length > 0 && v.every((x) => x !== null) ? (v as number[]).reduce((a, b) => a + b, 0) : null;
  };
  // A task that states `expect.maxParts` is judged by how it was split, not by speed: a right plan for it (one or two parts) is no faster, so it stays out of the wall time and token ratios.
  const expecting = new Set(rows.filter((r) => r.expect_max_parts !== undefined).map((r) => r.task));
  const speedTasks = tasks.filter((t) => !expecting.has(t.task));
  const speedNA = tasks.length > 0 && speedTasks.length === 0;
  const allSpeed = (pick: (t: TaskComparison) => number | null): number | null => {
    const v = speedTasks.map(pick);
    return v.length > 0 && v.every((x) => x !== null) ? (v as number[]).reduce((a, b) => a + b, 0) : null;
  };
  const wallRatio = ratio(allSpeed((t) => t.swarmWallMs), allSpeed((t) => t.seqWallMs));
  const tokenRatio = ratio(allSpeed((t) => t.swarmTokens), allSpeed((t) => t.seqTokens));
  const extra = tasks.reduce((n, t) => n + t.extraDefects, 0);
  const finishedSwarm = tasks.reduce((n, t) => n + (t.runs - t.deadSwarm), 0);
  // A threshold is measured only when every task has at least one finished run in each arm.
  const noPairs = tasks.length === 0 || tasks.some((t) => t.finishedSwarm === 0 || t.finishedSequential === 0);
  const speedNoPairs = speedTasks.length === 0 || speedTasks.some((t) => t.finishedSwarm === 0 || t.finishedSequential === 0);
  // Extra defects are measured as soon as one task has a finished pair: a measured defect is a FAIL even when another task has no data. Wall time and tokens need every task.
  const anyPair = tasks.some((t) => t.finishedSwarm > 0 && t.finishedSequential > 0);
  const verdictOf = (r: number | null, max: number): Verdict => (speedNoPairs || r === null ? "NO DATA" : r <= max ? "PASS" : "FAIL");
  const speedMeasured = (r: number | null): string => (speedNA ? "n/a (every task is judged by its part count, not by speed)" : pct(r));
  const thresholds: ThresholdResult[] = [
    { name: "wall time", limit: `swarm <= ${pct(THRESHOLDS.wallRatioMax)} of sequential`, measured: speedMeasured(wallRatio), verdict: verdictOf(wallRatio, THRESHOLDS.wallRatioMax) },
    { name: "tokens", limit: `swarm <= ${pct(THRESHOLDS.tokenRatioMax)} of sequential`, measured: speedMeasured(tokenRatio), verdict: verdictOf(tokenRatio, THRESHOLDS.tokenRatioMax) },
    { name: "extra defects", limit: `<= ${String(THRESHOLDS.extraDefectsMax)}`, measured: String(extra), verdict: !anyPair ? "NO DATA" : extra > THRESHOLDS.extraDefectsMax ? "FAIL" : noPairs ? "NO DATA" : "PASS" },
  ];
  const partsChecks = ids.flatMap((task) => partsCheckOf(task, rows) ?? []);
  // A task with a part-count expectation is about how the work was split, not whether it overlapped: a correct one-part plan never overlaps.
  const notEngaged = tasks.filter((t) => t.engagedRuns === 0 && !expecting.has(t.task)).map((t) => t.task);
  const anyFail = thresholds.some((t) => t.verdict === "FAIL");
  const anyNoData = thresholds.some((t) => t.verdict === "NO DATA" && !(speedNA && t.name !== "extra defects"));
  const tooFewFinished = tasks.length === 0 || tasks.some((t) => t.tooFewFinished);
  // A measured FAIL is never hidden: FAIL over INCONCLUSIVE over PASS. Fewer than 2 finished runs per arm still can never give PASS.
  const partsFail = partsChecks.some((p) => p.verdict === "FAIL");
  const partsNoData = partsChecks.some((p) => p.verdict === "NO DATA");
  const overall = anyFail || partsFail ? "FAIL" : tooFewFinished || anyNoData || partsNoData || notEngaged.length > 0 ? "INCONCLUSIVE" : "PASS";
  const inconclusiveTasks = tasks.filter((t) => t.tooFewFinished).map((t) => t.task);
  const erroredSequential = tasks.reduce((n, t) => n + t.erroredSequential, 0);
  const erroredSwarm = tasks.reduce((n, t) => n + t.erroredSwarm, 0);
  // Flagged only when 3 or more parts were allowed: with a limit of 2 (or 1) a run of 2 parts did what it was asked to.
  const didNotSplit = rows.flatMap((r) => (r.variant === "swarm" && !isDeadRun(r) && r.parts_made !== undefined && !expecting.has(r.task) && r.parts_made < SPLIT_MIN_PARTS && (r.max_parts === undefined || r.max_parts >= SPLIT_MIN_PARTS) ? [{ task: r.task, run: r.repeat + 1, parts: r.parts_made }] : []));
  return { tasks, wallRatio, tokenRatio, extraDefects: extra, thresholds, notEngaged, overall, inconclusiveTasks, erroredSequential, erroredSwarm, deadSequential: tasks.reduce((n, t) => n + t.deadSequential, 0), deadSwarm: tasks.reduce((n, t) => n + t.deadSwarm, 0), finishedSwarm, hasParts: hasPartData(rows), partsChecks, didNotSplit };
}

const s1 = (ms: number | null): string => (ms === null ? "n/a" : (ms / 1000).toFixed(1));
const n0 = (n: number | null): string => (n === null ? "n/a" : String(Math.round(n)));

/** True when this comparison has fewer runs than planned. */
export const isPartial = (p: Progress | undefined): p is Progress => p !== undefined && p.done < p.planned;

/**
 * The comparison as text. With `progress` showing fewer runs done than planned, the report is partial: threshold verdicts are labelled
 * provisional and the last line says the result is not final instead of giving an overall verdict.
 */
export function renderComparison(c: Comparison, progress?: Progress): string {
  const partial = isPartial(progress);
  const out: string[] = [];
  if (partial) out.push(`PARTIAL: ${String(progress.done)} of ${String(progress.planned)} runs done. Nothing below is a final verdict.`, "");
  const head = ["task", "runs", "seq build s", "swarm build s", "wall ratio", "seq tokens", "swarm tokens", "token ratio", "extra defects", "swarm engaged", ...(c.hasParts ? ["parts made"] : []), "errored runs seq/swarm"];
  out.push(`| ${head.join(" | ")} |`);
  out.push(`| ${head.map(() => "---").join(" | ")} |`);
  for (const t of c.tasks) {
    const parts = t.deadSwarm > 0 && t.partsMin === null ? "ERRORED" : t.partsMin === null || t.partsMax === null ? "n/a" : t.partsMin === t.partsMax ? String(t.partsMin) : `${String(t.partsMin)}-${String(t.partsMax)}`;
    out.push(`| ${[t.task, String(t.runs), s1(t.seqWallMs), s1(t.swarmWallMs), pct(t.wallRatio), n0(t.seqTokens), n0(t.swarmTokens), pct(t.tokenRatio), String(t.extraDefects), `${String(t.engagedRuns)}/${String(t.runs)}`, ...(c.hasParts ? [parts] : []), `${String(t.erroredSequential)}/${String(t.erroredSwarm)}`].join(" | ")} |`);
  }
  out.push("");
  for (const t of c.thresholds) out.push(`${(partial ? `so far ${t.verdict}` : t.verdict).padEnd(7)} ${t.name}: ${t.measured} (limit: ${t.limit})`);
  for (const p of c.partsChecks) {
    const each = p.runs.length === 0 ? "no run recorded its parts" : p.runs.map((r) => `run ${String(r.run)} made ${String(r.parts)}`).join(", ");
    out.push(`${(partial && p.verdict !== "FAIL" ? `so far ${p.verdict}` : p.verdict).padEnd(7)} parts (${p.task}): at most ${String(p.max)} parts: ${each}${p.reason === "" ? "" : ` (${p.reason})`}`);
  }
  if (c.notEngaged.length > 0) out.push(`NOTE    the swarm never ran two parts at once on: ${c.notEngaged.join(", ")}; those numbers do not measure the swarm.`);
  for (const task of [...new Set(c.didNotSplit.map((d) => d.task))]) {
    const runs = c.didNotSplit.filter((d) => d.task === task).map((d) => `run ${String(d.run)} made ${String(d.parts)}`);
    out.push(`NOTE    did not split: ${task}, the planner made fewer than ${String(SPLIT_MIN_PARTS)} parts (${runs.join(", ")}); a many-part swarm was not measured on it.`);
  }
  const dead = c.deadSequential + c.deadSwarm;
  if (dead > 0) out.push(`ERRORED ${String(dead)} run(s) died before building (sequential ${String(c.deadSequential)}, swarm ${String(c.deadSwarm)}): no parts, an error. They are not a planner decision, and their time, tokens and checks are left out of every number above.`);
  for (const t of c.tasks) if (t.tooFewFinished) out.push(`NOTE    ${t.task}: ${String(t.finishedSwarm)} swarm and ${String(t.finishedSequential)} sequential run(s) finished; fewer than ${String(MIN_FINISHED_RUNS)} of either cannot give a verdict.`);
  for (const t of c.tasks) if (t.engagedRuns === 0 && t.engagedUnknown > 0) out.push(`NOTE    ${t.task}: whether two parts ran at once is not known for ${String(t.engagedUnknown)} swarm run(s), which hold no harness times for every builder; they are counted as not shown, not as "never".`);
  if (c.overall === "FAIL" && c.inconclusiveTasks.length > 0) out.push(`NOTE    INCONCLUSIVE tasks (too few finished runs, not part of any PASS): ${c.inconclusiveTasks.join(", ")}. The FAIL above is measured and stands.`);
  const errored = c.erroredSequential + c.erroredSwarm;
  if (errored > 0) {
    out.push(`WARNING ${String(errored)} run(s) ended in an error (sequential ${String(c.erroredSequential)}, swarm ${String(c.erroredSwarm)}). Runs that died before building are left out of the numbers above (ERRORED); a run that errored after building is counted as recorded and may not be a real timing. Read the error column of the runs table.`);
  }
  const errNote = errored > 0 ? ` (WITH ERRORED RUNS: sequential ${String(c.erroredSequential)}, swarm ${String(c.erroredSwarm)})` : "";
  out.push(partial ? `OVERALL NOT FINAL: ${String(progress.done)} of ${String(progress.planned)} runs done${errNote}` : `OVERALL ${c.overall}${errNote}`);
  return out.join("\n");
}
