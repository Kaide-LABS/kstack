// Tokens, list-price cost and hours before anything is spent. Every number here is an ESTIMATE; `basis` says what it rests on.
import { listCost } from "./sessions.ts";
import { ARMS, ARM_NAME, SIZES } from "./types.ts";
import type { Arm, Size, Task, Tokens } from "./types.ts";

export interface Guess {
  readonly tokens: Tokens;
  readonly minutes: number;
}
const M = 1e6;
const guess = (cache_write: number, output: number, cache_read: number, minutes: number): Guess => ({ tokens: { input: 0, cache_write: cache_write * M, output: output * M, cache_read: cache_read * M }, minutes });
const times = (g: Guess, tokens: number, minutes: number): Guess => ({ minutes: g.minutes * minutes, tokens: { input: 0, cache_write: g.tokens.cache_write * tokens, output: g.tokens.output * tokens, cache_read: g.tokens.cache_read * tokens } });

/**
 * KStack, small task: the seven full runs of a small command line tool in docs/osa/archive/TEST_REPORT.md, Suite 9 (runs 1, 1b, 1c, 1e, 1g finished):
 * 0.87 to 1.82 million input, 0.19 to 0.21 million output and 4.1 to 5.7 million cache-read tokens as the providers reported them, 21 to 25 minutes.
 * They used two providers and an older version, so for one provider and today's version the numbers are only a guide.
 */
const KSTACK_SMALL = guess(1.2, 0.2, 4.8, 23);
/** Plain Claude Code: nothing is measured in this repository. These are guesses at what one session needs; the pilot replaces them. */
const PLAIN: Readonly<Record<Size, Guess>> = { small: guess(0.06, 0.015, 0.8, 5), medium: guess(0.15, 0.045, 3, 12), large: guess(0.3, 0.1, 9, 28) };
/** How much more KStack needs for a larger task: a guess. */
const GROWTH: Readonly<Record<Size, number>> = { small: 1, medium: 1.5, large: 2.5 };
/** The swarm against the sequential build on `fourindep` with claude-sonnet-5-5: 749,000 against 806,000 tokens and 632 against 846 seconds (measured, one task). */
const SWARM = { tokens: 749 / 806, minutes: 632 / 846 };
/** The reviewing session of A2 against the first one: a guess. */
const REVIEW_SHARE = 0.6;

export function guessFor(arm: Arm, size: Size): Guess {
  if (arm === "plain") return PLAIN[size];
  if (arm === "plain-review") return times(PLAIN[size], 1 + REVIEW_SHARE, 1 + REVIEW_SHARE);
  const sequential = times(KSTACK_SMALL, GROWTH[size], GROWTH[size]);
  // A small task is not split, so the swarm saves nothing there.
  return arm === "kstack" || size === "small" ? sequential : times(sequential, SWARM.tokens, SWARM.minutes);
}

export const BASIS = [
  "KStack: measured on a small tool with an older version and two providers (docs/osa/archive/TEST_REPORT.md, Suite 9); larger tasks are scaled by a guess (1.5 and 2.5 times).",
  "Swarm: the measured ratio on `fourindep` (749k against 806k tokens, 632 against 846 s), applied to medium and large tasks.",
  "Plain Claude Code: not measured here at all, a guess. The pilot replaces it.",
  "Expect the truth to be anywhere from half to twice these numbers.",
] as const;

export interface Estimate {
  readonly byArm: Readonly<Record<Arm, { readonly runs: number; readonly tokens: number; readonly usd: number; readonly hours: number }>>;
  readonly runs: number;
  readonly tokens: number;
  readonly usd: number;
  readonly hours: number;
}
export function estimate(tasks: readonly Pick<Task, "size">[], repeats: number): Estimate {
  const byArm = Object.fromEntries(
    ARMS.map((arm) => {
      const all = tasks.map((t) => guessFor(arm, t.size));
      const sum = (f: (g: Guess) => number): number => all.reduce((n, g) => n + f(g), 0) * repeats;
      return [arm, { runs: tasks.length * repeats, tokens: sum((g) => g.tokens.cache_write + g.tokens.output + g.tokens.cache_read), usd: sum((g) => listCost(g.tokens)), hours: sum((g) => g.minutes) / 60 }];
    }),
  ) as Estimate["byArm"];
  const total = (k: "runs" | "tokens" | "usd" | "hours"): number => ARMS.reduce((n, a) => n + byArm[a][k], 0);
  return { byArm, runs: total("runs"), tokens: total("tokens"), usd: total("usd"), hours: total("hours") };
}

export function renderEstimate(e: Estimate, tasks: readonly Pick<Task, "size">[]): string {
  const row = (name: string, x: { runs: number; tokens: number; usd: number; hours: number }): string => `| ${name} | ${String(x.runs)} | ${(x.tokens / M).toFixed(1)} M | $${x.usd.toFixed(0)} | ${x.hours.toFixed(1)} |`;
  const sizes = SIZES.map((s) => `${String(tasks.filter((t) => t.size === s).length)} ${s}`).join(", ");
  return [`ESTIMATE (not a measurement) for ${String(tasks.length)} tasks (${sizes}):`, "", "| arm | runs | tokens, cache reads included | list price | hours |", "|---|---|---|---|---|", ...ARMS.map((a) => row(ARM_NAME[a], e.byArm[a])), row("**all**", e), "", ...BASIS.map((b) => `- ${b}`)].join("\n");
}
