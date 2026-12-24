// What a stage costs. Before any real run these are ESTIMATES from the sizes below; after the pilot the measured averages replace them.
import { PRICE } from "./calls.ts";
import type { CellRow, Grade } from "./types.ts";
import type { Arm } from "./types.ts";

/** Tokens of one call: prompt, reply with its thinking, and what is re-read from the cache. All are estimates; nothing here was measured. */
interface CallSize {
  readonly input: number;
  readonly output: number;
}
/**
 * Prompt sizes come from the design's paper figures (spec-discussion-v2.md, section 10: prefix 6k, boards 6k, writer +8k board, spec 6k) without a research
 * report, plus 8k for Claude Code's own instructions; replies are its paper figures times 2.5 for thinking, which is a guess.
 */
const SIZE: Readonly<Record<string, CallSize>> = {
  plan: { input: 10_000, output: 7_000 },
  brainstorm: { input: 15_500, output: 7_500 },
  attack: { input: 21_500, output: 5_000 },
  defend: { input: 19_500, output: 7_500 },
  spec: { input: 14_000, output: 15_000 },
  writer: { input: 24_000, output: 15_000 },
  selfStep: { input: 21_000, output: 10_000 },
  alternatives: { input: 13_000, output: 6_000 },
  decision: { input: 20_000, output: 6_000 },
  implications: { input: 20_000, output: 5_000 },
  judge: { input: 22_000, output: 8_000 },
};
/** An existing codebase is read with tools; the extra is a guess. */
const CODEBASE_FACTOR = 1.8;
const RETRY_FACTOR = 1.2;
/** Seconds of one call, low and high: 70 to 170 s is the range the docs measured for one model turn (spec-discussion-v2.md 4.3); a writer is taken as 105 to 255 s, as there. */
const SECONDS = { call: [70, 170], writer: [105, 255] } as const;

type Step = readonly [kind: string, count: number];
const REVIEW: readonly Step[] = [["alternatives", 1], ["decision", 1], ["implications", 1]];
const STEPS: Readonly<Record<Arm, readonly Step[]>> = {
  one: [["spec", 1], ...REVIEW],
  talk2: [["brainstorm", 2], ["attack", 2], ["defend", 2], ["writer", 1], ...REVIEW],
  talk3: [["brainstorm", 3], ["attack", 3], ["defend", 3], ["writer", 1], ...REVIEW],
  selfcheck: [["selfStep", 6], ...REVIEW],
};

export interface Estimate {
  readonly runs: number;
  readonly calls: number;
  readonly tokens: number;
  readonly usd: number;
  readonly hoursLow: number;
  readonly hoursHigh: number;
  readonly basis: string;
}

export interface PlannedCell {
  readonly request: string;
  readonly repeat: number;
  readonly arm: Arm;
  readonly codebase: boolean;
}

function costOf(steps: readonly Step[], codebase: boolean): { tokens: number; usd: number; calls: number; low: number; high: number } {
  let tokens = 0, usd = 0, calls = 0, low = 0, high = 0;
  const f = RETRY_FACTOR * (codebase ? CODEBASE_FACTOR : 1);
  for (const [kind, n] of steps) {
    const s = SIZE[kind] as CallSize;
    tokens += n * (s.input + s.output) * f;
    // New text is written to the cache at the dearer rate: the high side.
    usd += (n * f * (s.input * PRICE.cacheWrite + s.output * PRICE.output)) / 1_000_000;
    calls += n;
    const sec = kind === "spec" || kind === "writer" ? SECONDS.writer : SECONDS.call;
    low += n * sec[0];
    high += n * sec[1];
  }
  return { tokens, usd, calls, low, high };
}

/** The estimate for a list of runs, judging and the shared plans included. */
export function estimateCells(cells: readonly PlannedCell[], withProof: boolean): Estimate {
  const parts = cells.flatMap((c) => [costOf(STEPS[c.arm], c.codebase), costOf([["judge", 2]], false)]);
  const blocks = new Map(cells.map((c) => [`${c.request}|${String(c.repeat)}`, c.codebase]));
  for (const codebase of blocks.values()) parts.push(costOf([["plan", 1]], codebase));
  if (withProof) parts.push(costOf([["judge", 6]], false));
  const sum = (f: (p: (typeof parts)[number]) => number): number => parts.reduce((n, p) => n + f(p), 0);
  return { runs: cells.length, calls: sum((p) => p.calls), tokens: sum((p) => p.tokens), usd: sum((p) => p.usd), hoursLow: sum((p) => p.low) / 3600, hoursHigh: sum((p) => p.high) / 3600, basis: "ESTIMATE from paper sizes; nothing measured" };
}

/** The same from finished real runs: the average of each arm so far, for the cells still to do. Null when an arm has no finished run yet. */
export function estimateFromRows(cells: readonly PlannedCell[], rows: readonly CellRow[], grades: readonly Grade[]): Estimate | null {
  let usd = 0, tokens = 0, ms = 0, calls = 0;
  const real = rows.filter((r) => r.source === "real" && r.status === "ok");
  const avg = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0) / v.length;
  if (grades.length === 0) return null;
  for (const c of cells) {
    const own = real.filter((r) => r.arm === c.arm);
    if (own.length === 0) return null;
    usd += avg(own.map((r) => r.usd)) + 2 * avg(grades.map((g) => g.usd));
    tokens += avg(own.map((r) => r.usage.input + r.usage.output + r.usage.cacheRead + r.usage.cacheWrite));
    ms += avg(own.map((r) => r.wallMs)) + 2 * avg(grades.map((g) => g.wallMs));
    calls += avg(own.map((r) => r.calls)) + 2;
  }
  return { runs: cells.length, calls: Math.round(calls), tokens, usd, hoursLow: (ms / 3_600_000) * 0.8, hoursHigh: (ms / 3_600_000) * 1.3, basis: `from ${String(real.length)} measured run(s) (tokens without the judge's; requests differ, so treat it as rough)` };
}

export function renderEstimate(e: Estimate): string {
  return `${String(e.runs)} runs, about ${String(Math.round(e.calls))} model calls, ${(e.tokens / 1_000_000).toFixed(1)} million tokens, $${e.usd.toFixed(0)} at list price, ${e.hoursLow.toFixed(1)} to ${e.hoursHigh.toFixed(1)} hours one after the other (${e.basis}).`;
}
