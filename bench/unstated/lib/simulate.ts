// How large a difference this many runs can show. Made-up runs with a KNOWN true gain go through the real decision rule, many times. Pure (seeded).
import type { Outcome } from "./decide.ts";
import { decide } from "./decide.ts";
import type { RunScore } from "./score.ts";
import type { Arm } from "./types.ts";

export interface SimSettings {
  readonly requests: number;
  readonly repeats: number;
  /** True share of serious items one writer covers. An assumption: nothing has measured it. */
  readonly base: number;
  /** True gain of the discussion, and of the self-checking writer, over one writer (share). */
  readonly gainTalk: number;
  readonly gainSelf: number;
  readonly runs: number;
  readonly seed: number;
}

/** Assumed spread, on the log-odds scale: items differ a lot, requests react differently to a method, and two runs of the same thing differ. */
export const SPREAD = { item: 1.5, requestGain: 0.4, run: 0.4, judgeError: 0.05, seriousItems: 7 } as const;

/** Small, fast, seeded generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x));

/** Average share covered when item difficulty has the spread above and is centred on `mu`. */
function shareAt(mu: number, sd: number): number {
  let sum = 0;
  let weight = 0;
  for (let z = -4; z <= 4; z += 0.1) {
    const w = Math.exp((-z * z) / 2);
    sum += w * sigmoid(mu + sd * z);
    weight += w;
  }
  return sum / weight;
}

/** The centre that gives this share. */
function centreFor(share: number, sd: number): number {
  let lo = -12;
  let hi = 12;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (shareAt(mid, sd) < share) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function simulate(s: SimSettings): Record<Outcome, number> {
  const next = rng(s.seed);
  const normal = (): number => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  const sd = Math.hypot(SPREAD.item, SPREAD.requestGain, SPREAD.run);
  const cap = (v: number): number => Math.min(0.98, Math.max(0.02, v));
  const mu = centreFor(cap(s.base), sd);
  const shift: Partial<Record<Arm, number>> = { one: 0, talk2: centreFor(cap(s.base + s.gainTalk), sd) - mu, selfcheck: centreFor(cap(s.base + s.gainSelf), sd) - mu };
  const counts: Record<Outcome, number> = { "on-by-default": 0, "only-big-requests": 0, remove: 0, "keep-off-undecided": 0, "not-tested": 0, "too-early": 0 };
  for (let run = 0; run < s.runs; run++) {
    const scores: RunScore[] = [];
    for (let r = 0; r < s.requests; r++) {
      const items = Array.from({ length: SPREAD.seriousItems }, () => mu + SPREAD.item * normal());
      for (const arm of ["one", "talk2", "selfcheck"] as const) {
        const requestShift = (shift[arm] ?? 0) + SPREAD.requestGain * normal();
        for (let repeat = 0; repeat < s.repeats; repeat++) {
          const runShift = requestShift + SPREAD.run * normal();
          let covered = 0;
          for (const item of items) {
            const truth = next() < sigmoid(item + runShift);
            // Two judge passes, each wrong now and then; the score is their average.
            for (let pass = 0; pass < 2; pass++) if ((next() < SPREAD.judgeError ? !truth : truth) === true) covered += 0.5;
          }
          // Costs are set so that they never decide: this is about the gain alone.
          scores.push({ request: `r${String(r)}`, repeat, arm, big: r % 2 === 0, serious: covered / items.length, seriousItems: items.length, all: 0, overbuilt: 0, statedLost: 0, contradicted: 0, fromPlan: null, marked: null, failed: false, fellBack: false, usd: 0, draftUsd: 0, tokens: 0, minutes: 0, overlapMinutes: 0, words: 0, risky: 0, questions: 0 });
        }
      }
    }
    counts[decide({ scores, judgeAgreement: null, humanAgreement: null }).outcome] += 1;
  }
  for (const k of Object.keys(counts) as Outcome[]) counts[k] /= s.runs;
  return counts;
}

/** The table in the README: what the rule decides for a true gain, with the self-checking writer gaining nothing, half, or as much. */
export function powerTable(runs = 2000): string {
  const pct = (v: number): string => `${(v * 100).toFixed(0)}%`;
  const lines = ["| True gain of the discussion | Gain of the self-checking writer | Repeats | ON by default | Only big | Undecided | Remove |", "|---|---|---|---|---|---|---|"];
  for (const [talk, self] of [[0, 0], [0.05, 0], [0.1, 0], [0.15, 0], [0.2, 0], [0.25, 0], [0.3, 0], [0.2, 0.1], [0.3, 0.15], [0.15, 0.15], [0.2, 0.2]] as const) {
    for (const repeats of [2, 3]) {
      const o = simulate({ requests: 10, repeats, base: 0.5, gainTalk: talk, gainSelf: self, runs, seed: 7 });
      lines.push(`| +${String(Math.round(talk * 100))} points | +${String(Math.round(self * 100))} points | ${String(repeats)} | ${pct(o["on-by-default"])} | ${pct(o["only-big-requests"])} | ${pct(o["keep-off-undecided"])} | ${pct(o.remove)} |`);
    }
  }
  return lines.join("\n");
}
