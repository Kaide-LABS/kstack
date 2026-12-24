// THE DECISION RULE. Fixed on 2026-12-24, before any real run. The numbers below may be changed only before the first real run; afterwards a change
// makes the result worthless. README.md says the same in words. Scores are shares of hidden checks passed (0 to 1); a "point" is 0.01.
import { ARMS, ARM_LETTER } from "./types.ts";
import type { Arm, Row } from "./types.ts";

export const RULE = {
  /** KStack must be at least this much better than plain Claude Code, and the 90% interval must lie above 0. */
  gain: 0.1,
  /** ... and at least this much better than plain plus a review, also with the interval above 0, or the review may be what helped. */
  gainOverReview: 0.05,
  /** "As good" means: worse by this much is ruled out. */
  margin: 0.05,
  /** The most KStack may cost, as a multiple of plain Claude Code. */
  costCap: 3,
  /** The cap for a very large gain ... */
  costCapLarge: 5,
  /** ... of at least this much. */
  largeGain: 0.2,
  /** "Clearly less time": at most this share of plain Claude Code's wall time. */
  fasterWall: 0.75,
  /** A final verdict needs all six tasks, each done this often by every arm. */
  minTasks: 6,
  minRepeats: 3,
  /** Runs are never assumed to vary by less than this, however alike the few we have look. */
  sdFloor: 0.05,
} as const;

export interface Difference {
  readonly mean: number;
  readonly low: number;
  readonly high: number;
}
export interface ArmAgainst {
  readonly arm: Arm;
  readonly overPlain: Difference;
  readonly overReview: Difference;
  readonly costRatio: number;
  readonly costRatioReview: number;
  readonly wallRatio: number;
  readonly call: "worth it" | "not worth it" | "unclear";
  readonly why: string;
}
export type Verdict = "WORTH IT" | "NOT WORTH IT" | "UNCLEAR";
export interface Decision {
  /** null: not enough runs for a final word. `leaning` then says what the rule would give so far. */
  readonly verdict: Verdict | null;
  readonly leaning: Verdict | null;
  readonly arms: readonly ArmAgainst[];
  readonly blocks: number;
  readonly tasks: number;
  readonly fewestRepeats: number;
  readonly spread: number;
  readonly stopEarly: string | null;
  readonly remarks: readonly string[];
}

/** 95% one-sided points of Student's t (so low and high enclose 90%). */
const T95 = [6.314, 2.92, 2.353, 2.132, 2.015, 1.943, 1.895, 1.86, 1.833, 1.812, 1.796, 1.782, 1.771, 1.761, 1.753, 1.746, 1.74, 1.734, 1.729, 1.725];
export const t95 = (df: number): number => (df < 1 ? Number.POSITIVE_INFINITY : (T95[df - 1] ?? 1.645 + 1.6 / df));

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const points = (d: number): string => `${d >= 0 ? "+" : ""}${(d * 100).toFixed(1)}`;

type Measure = Pick<Row, "task" | "arm" | "repeat" | "score" | "cost_usd" | "wall_ms">;

/** Rows of complete blocks only: a task and repeat that all four arms have done. */
export function completeBlocks<T extends Pick<Row, "task" | "arm" | "repeat">>(rows: readonly T[]): T[] {
  const arms = new Map<string, Set<Arm>>();
  for (const r of rows) arms.set(`${r.task}|${String(r.repeat)}`, (arms.get(`${r.task}|${String(r.repeat)}`) ?? new Set<Arm>()).add(r.arm));
  return rows.filter((r) => arms.get(`${r.task}|${String(r.repeat)}`)?.size === ARMS.length);
}

/**
 * Every task counts the same. The interval says how far the result could move if the same six tasks were run again; it says nothing about other tasks.
 * Its width comes from how much runs of the same arm on the same task differ, pooled over all arms and tasks.
 */
export function decide(allRows: readonly Measure[]): Decision {
  const rows = completeBlocks(allRows);
  const tasks = [...new Set(rows.map((r) => r.task))];
  const cell = (task: string, arm: Arm): Measure[] => rows.filter((r) => r.task === task && r.arm === arm);
  const cells = tasks.flatMap((t) => ARMS.map((a) => cell(t, a).map((r) => r.score)));
  const df = cells.reduce((n, c) => n + c.length - 1, 0);
  const squares = cells.reduce((s, c) => s + c.reduce((q, x) => q + (x - mean(c)) ** 2, 0), 0);
  const sd = Math.max(RULE.sdFloor, df > 0 ? Math.sqrt(squares / df) : 0);
  const repeats = tasks.map((t) => cell(t, "plain").length);
  const fewestRepeats = repeats.length === 0 ? 0 : Math.min(...repeats);
  const base = { blocks: rows.length / ARMS.length, tasks: tasks.length, fewestRepeats, spread: sd };
  if (tasks.length === 0) return { ...base, verdict: null, leaning: null, arms: [], stopEarly: null, remarks: [] };

  const half = t95(df) * sd * Math.sqrt(repeats.reduce((s, n) => s + 2 / n, 0)) / tasks.length;
  const difference = (a: Arm, b: Arm): Difference => {
    const d = mean(tasks.map((t) => mean(cell(t, a).map((r) => r.score)) - mean(cell(t, b).map((r) => r.score))));
    return { mean: d, low: d - half, high: d + half };
  };
  // Totals of the per-task means, so a task that was repeated more often does not weigh more.
  const total = (arm: Arm, of: (r: Measure) => number): number => tasks.reduce((s, t) => s + mean(cell(t, arm).map(of)), 0);
  const ratio = (a: Arm, b: Arm, of: (r: Measure) => number): number => total(a, of) / Math.max(total(b, of), 1e-9);

  const arms = (["kstack", "kstack-swarm"] as const).map((arm) =>
    judge({ arm, overPlain: difference(arm, "plain"), overReview: difference(arm, "plain-review"), costRatio: ratio(arm, "plain", (r) => r.cost_usd), costRatioReview: ratio(arm, "plain-review", (r) => r.cost_usd), wallRatio: ratio(arm, "plain", (r) => r.wall_ms) }),
  );
  const leaning: Verdict = arms.some((a) => a.call === "worth it") ? "WORTH IT" : arms.every((a) => a.call === "not worth it") ? "NOT WORTH IT" : "UNCLEAR";
  const enough = tasks.length >= RULE.minTasks && fewestRepeats >= RULE.minRepeats;

  const plainMean = mean(tasks.map((t) => mean(cell(t, "plain").map((r) => r.score))));
  const remarks: string[] = [];
  if (plainMean > 1 - RULE.gain) remarks.push(`Plain Claude Code already passes ${(plainMean * 100).toFixed(1)}% of the checks, so a gain of ${String(RULE.gain * 100)} points is not possible here. KStack could then only win on time. That is an answer about tasks of this difficulty, not about harder ones.`);
  const dearEverywhere = tasks.length >= 2 && (["kstack", "kstack-swarm"] as const).every((k) => tasks.every((t) => mean(cell(t, k).map((r) => r.cost_usd)) > RULE.costCapLarge * mean(cell(t, "plain").map((r) => r.cost_usd))));
  return {
    ...base, arms, verdict: enough ? leaning : null, leaning: df > 0 ? leaning : null, remarks,
    stopEarly: dearEverywhere && !enough ? `Both KStack arms cost more than ${String(RULE.costCapLarge)} times plain Claude Code on every task so far. No quality gain can make that "worth it" under the rule, so more runs can only confirm "not worth it".` : null,
  };
}

function judge(m: Omit<ArmAgainst, "call" | "why">): ArmAgainst {
  const { overPlain: p, overReview: r, costRatio: cost, wallRatio: wall } = m;
  const cap = p.mean >= RULE.largeGain ? RULE.costCapLarge : RULE.costCap;
  const call = (c: ArmAgainst["call"], why: string): ArmAgainst => ({ ...m, call: c, why });
  if (p.mean >= RULE.gain && p.low > 0 && r.mean >= RULE.gainOverReview && r.low > 0 && cost <= cap) {
    return call("worth it", `${points(p.mean)} points over plain and ${points(r.mean)} over plain plus review, at ${cost.toFixed(1)} times the cost`);
  }
  const fast = wall <= RULE.fasterWall && cost <= RULE.costCap;
  if (fast && p.low > -RULE.margin && r.low > -RULE.margin) return call("worth it", `as good as plain and as plain plus review, in ${(wall * 100).toFixed(0)}% of plain's time, at ${cost.toFixed(1)} times the cost`);
  const mayBeFast = fast && p.high > -RULE.margin && r.high > -RULE.margin;
  if (!mayBeFast) {
    if (cost > RULE.costCapLarge) return call("not worth it", `it costs ${cost.toFixed(1)} times plain, more than the rule allows for any gain`);
    if (cost > RULE.costCap && p.high < RULE.largeGain) return call("not worth it", `it costs ${cost.toFixed(1)} times plain, and the gain that would justify it (${String(RULE.largeGain * 100)} points) is ruled out`);
    if (p.high < RULE.gain) return call("not worth it", `a gain of ${String(RULE.gain * 100)} points over plain is ruled out (at most ${points(p.high)})`);
    if (r.high < RULE.gainOverReview) return call("not worth it", `a second plain session does as well: KStack is at most ${points(r.high)} points better than plain plus review`);
  }
  const missing = [
    p.mean < RULE.gain || p.low <= 0 ? `the gain over plain is not settled (${points(p.mean)}, between ${points(p.low)} and ${points(p.high)})` : "",
    r.mean < RULE.gainOverReview || r.low <= 0 ? `the gain over plain plus review is not settled (${points(r.mean)}, between ${points(r.low)} and ${points(r.high)})` : "",
    cost > cap ? `it costs ${cost.toFixed(1)} times plain, above the limit of ${String(cap)} for this gain` : "",
  ].filter((s) => s !== "");
  return call("unclear", missing.join("; "));
}

/** How the numbers of one arm read in a sentence. */
export const describe = (a: ArmAgainst): string => `${ARM_LETTER[a.arm]}: ${a.call}. ${a.why.charAt(0).toUpperCase()}${a.why.slice(1)}.`;
