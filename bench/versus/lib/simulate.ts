// How much can this many runs show? Makes up results with a known truth, puts them through the real decision rule, and counts what it says.
import { RULE, decide } from "./rule.ts";
import type { Verdict } from "./rule.ts";
import { ARMS } from "./types.ts";
import type { Arm, Row } from "./types.ts";

/** A small repeatable random source (mulberry32). */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

export interface World {
  /** What plain Claude Code scores on average on each task. */
  readonly plain: readonly number[];
  /** True gain over plain, in shares, of A2 and of both KStack arms. */
  readonly reviewGain: number;
  readonly kstackGain: number;
  /** How much runs of one arm on one task differ (standard deviation). */
  readonly spread: number;
  /** Cost and time of KStack as multiples of plain. */
  readonly costRatio: number;
  readonly wallRatio: number;
}

export type Chances = Readonly<Record<Verdict, number>>;

/** The chance of each verdict in this world with `repeats` runs of every arm on every task. */
export function chances(world: World, repeats: number, trials = 1000, seed = 1): Chances {
  const next = random(seed);
  const normal = (): number => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  const gain: Record<Arm, number> = { plain: 0, "plain-review": world.reviewGain, kstack: world.kstackGain, "kstack-swarm": world.kstackGain };
  const count = { "WORTH IT": 0, "NOT WORTH IT": 0, UNCLEAR: 0 };
  for (let i = 0; i < trials; i++) {
    const rows: Pick<Row, "task" | "arm" | "repeat" | "score" | "cost_usd" | "wall_ms">[] = [];
    world.plain.forEach((base, t) => {
      for (let repeat = 0; repeat < repeats; repeat++) {
        for (const arm of ARMS) {
          const k = arm === "kstack" || arm === "kstack-swarm";
          // Cost and time of single runs are lopsided: a fifth of them up or down is common.
          const wobble = Math.exp(0.25 * normal());
          rows.push({ task: `t${String(t)}`, arm, repeat, score: Math.min(1, Math.max(0, base + gain[arm] + world.spread * normal())), cost_usd: (k ? world.costRatio : arm === "plain" ? 1 : 1.6) * wobble, wall_ms: (k ? world.wallRatio : arm === "plain" ? 1 : 1.6) * 1000 * wobble });
        }
      }
    });
    const d = decide(rows);
    count[d.verdict ?? d.leaning ?? "UNCLEAR"] += 1;
  }
  return { "WORTH IT": count["WORTH IT"] / trials, "NOT WORTH IT": count["NOT WORTH IT"] / trials, UNCLEAR: count.UNCLEAR / trials };
}

/** Six tasks on which plain Claude Code has room to be beaten: 60 points on average, so a gain of up to 30 is not cut off at 100. */
export const ROOM = [0.7, 0.7, 0.6, 0.6, 0.5, 0.5] as const;

/** The smallest true gain (in steps of 1 point) that is called "worth it" in at least 80% of tries, when cost is within the limit; null above 45 points. */
export function detectableGain(spread: number, repeats: number, trials = 400): number | null {
  for (let g = 0; g <= 0.45; g += 0.01) {
    if (chances({ plain: ROOM, reviewGain: g / 3, kstackGain: g, spread, costRatio: 2.5, wallRatio: 1.5 }, repeats, trials)["WORTH IT"] >= 0.8) return Math.round(g * 100) / 100;
  }
  return null;
}
export { RULE };
