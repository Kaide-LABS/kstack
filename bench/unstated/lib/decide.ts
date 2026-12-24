// THE DECISION RULE, fixed before any result (README, "How we decide"). Changing a number here after a real run has been seen voids the test.
import type { Difference, RunScore } from "./score.ts";
import { difference, mean } from "./score.ts";
import type { Arm } from "./types.ts";

export const RULE = {
  /** The discussion must cover at least this much more of the serious unstated requirements than one writer (share, 0.10 = 10 points). */
  gainOverOne: 0.1,
  /** ... and at least this much more than one writer with the same budget, or it is thinking that helps and not arguing. */
  gainOverSelfcheck: 0.05,
  /** Extra list price per additional serious requirement covered, at most (USD). */
  usdPerExtraSerious: 1.0,
  /** Extra minutes per spec, at most, counted as if the debaters ran side by side (the design's own limit, spec-discussion-v2.md P4). */
  extraMinutes: 15,
  /** Extra tempting-but-unneeded additions per spec, at most (of 4 on the list). */
  extraOverbuilt: 0.5,
  /** Extra stated requirements lost per spec, at most. */
  extraStatedLost: 0.1,
  /** Extra share of failed runs, at most. */
  extraFailed: 0.05,
  /** With more fallbacks to the one-writer spec than this, the discussion has not been tested and nothing is decided about it. */
  maxFallback: 0.25,
  /** A third debater must add at least this much over two. */
  gainOfThird: 0.05,
  /** The two judge passes must agree at least this often, and the owner's own check with the judge too, or no decision stands. */
  minAgreement: 0.8,
  /** Fewest requests and repeats for a decision. */
  minRequests: 10,
  minRepeats: 2,
} as const;

export type Outcome = "on-by-default" | "only-big-requests" | "remove" | "keep-off-undecided" | "not-tested" | "too-early";

export const OUTCOME_TEXT: Readonly<Record<Outcome, string>> = {
  "on-by-default": "Turn the discussion ON by default.",
  "only-big-requests": "Use the discussion ONLY for big requests; leave it off otherwise.",
  remove: "REMOVE the discussion.",
  "keep-off-undecided": "Leave the discussion OFF, as it is now.",
  "not-tested": "NO DECISION: the discussion or the judge did not work well enough for the numbers to mean anything.",
  "too-early": "NO DECISION YET: not all planned runs are done. The numbers below are provisional.",
};

export interface Condition {
  readonly name: string;
  readonly value: string;
  readonly limit: string;
  readonly result: "PASS" | "FAIL" | "NO DATA";
}

export interface Decision {
  readonly outcome: Outcome;
  readonly reason: string;
  readonly conditions: readonly Condition[];
  /** The same conditions on the big requests alone. */
  readonly bigConditions: readonly Condition[];
  /** What to do about the self-checking writer, which the product does not have. */
  readonly selfcheckAdvice: string;
  /** Whether a third debater is worth it, when that arm was run. */
  readonly thirdAdvice: string;
}

const points = (v: number | null): string => (v === null ? "no data" : `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)} points`);
const range = (d: Difference): string => `${points(d.mean)}${d.low === null || d.high === null ? "" : ` (likely between ${(d.low * 100).toFixed(1)} and ${(d.high * 100).toFixed(1)})`}`;

/** Every condition `arm` must meet against one writer and against the self-checking writer. Pure. */
export function conditionsFor(scores: readonly RunScore[], arm: Arm): Condition[] {
  const vsOne = difference(scores, arm, "one", (s) => s.serious);
  const vsSelf = difference(scores, arm, "selfcheck", (s) => s.serious);
  const extra = (m: (s: RunScore) => number): number | null => difference(scores, arm, "one", m).mean;
  const gain = (name: string, d: Difference, min: number): Condition => ({
    name, value: range(d), limit: `at least ${points(min)}, and the low end above 0`,
    result: d.mean === null || d.low === null ? "NO DATA" : d.mean >= min - 1e-9 && d.low > 0 ? "PASS" : "FAIL",
  });
  const most = (name: string, v: number | null, max: number, show: (n: number) => string): Condition => ({ name, value: v === null ? "no data" : show(v), limit: `at most ${show(max)}`, result: v === null ? "NO DATA" : v <= max + 1e-9 ? "PASS" : "FAIL" });
  const two = (n: number): string => n.toFixed(2);
  const usd = extra((s) => s.usd);
  const items = extra((s) => s.serious * s.seriousItems);
  // No additional requirement covered: whatever was paid bought nothing.
  const price = usd === null || items === null ? null : usd <= 0 ? 0 : items <= 0 ? Number.POSITIVE_INFINITY : usd / items;
  return [
    gain("serious unstated requirements covered, against one writer", vsOne, RULE.gainOverOne),
    gain("the same, against one writer with the same budget", vsSelf, RULE.gainOverSelfcheck),
    most("extra list price per additional serious requirement", price, RULE.usdPerExtraSerious, (n) => (Number.isFinite(n) ? `$${n.toFixed(2)}` : "money spent, nothing gained")),
    most("extra minutes per spec (debaters side by side)", extra((s) => s.overlapMinutes), RULE.extraMinutes, (n) => n.toFixed(1)),
    most("extra over-building per spec", extra((s) => s.overbuilt), RULE.extraOverbuilt, two),
    most("extra stated requirements lost per spec", extra((s) => s.statedLost), RULE.extraStatedLost, two),
    most("extra failed runs", extra((s) => (s.failed ? 1 : 0)), RULE.extraFailed, (n) => `${(n * 100).toFixed(0)}%`),
  ];
}

const allPass = (c: readonly Condition[]): boolean => c.every((x) => x.result === "PASS");

export interface DecideInput {
  readonly scores: readonly RunScore[];
  /** Share of answers on which the two judge passes agree; null when unknown. */
  readonly judgeAgreement: number | null;
  /** Share of the owner's answers that agree with the judge; null when the form was not filled in. */
  readonly humanAgreement: number | null;
}

/** The rule. `talk2` is the arm it is about; the third debater is looked at only as an addition to it. Pure. */
export function decide(i: DecideInput): Decision {
  const { scores } = i;
  const conditions = conditionsFor(scores, "talk2");
  const big = scores.filter((s) => s.big);
  const bigConditions = conditionsFor(big, "talk2");
  const vsOne = difference(scores, "talk2", "one", (s) => s.serious);
  const vsSelf = difference(scores, "talk2", "selfcheck", (s) => s.serious);
  const self = difference(scores, "selfcheck", "one", (s) => s.serious);
  const talk = scores.filter((s) => s.arm === "talk2");
  const fallback = talk.length === 0 ? 0 : mean(talk.map((s) => (s.fellBack ? 1 : 0)));

  const selfItems = difference(scores, "selfcheck", "one", (s) => s.serious * s.seriousItems).mean;
  const selfUsd = difference(scores, "selfcheck", "one", (s) => s.usd).mean;
  const selfGood = self.mean !== null && self.low !== null && self.mean >= RULE.gainOverOne && self.low > 0 && selfItems !== null && selfUsd !== null && selfUsd / selfItems <= RULE.usdPerExtraSerious;
  const selfcheckAdvice = self.mean === null ? "No data on the self-checking writer." : selfGood
    ? `The self-checking writer beats today's writer (${range(self)}) at an acceptable price. It is worth building into the product.`
    : `The self-checking writer does not clearly beat today's writer at an acceptable price (${range(self)}).`;

  const third = difference(scores, "talk3", "talk2", (s) => s.serious);
  const thirdAdvice = third.mean === null ? "The arm with 3 debaters was not run." : third.requests < RULE.minRequests || third.low === null
    ? `3 debaters against 2: ${range(third)}, on ${String(third.requests)} request(s) only. Too few to say anything.`
    : third.mean >= RULE.gainOfThird && third.low > 0 ? `A third debater helps (${range(third)}). Check its extra cost in the table before choosing 3.` : `A third debater does not clearly help (${range(third)}). Use 2.`;

  const done = (outcome: Outcome, reason: string): Decision => ({ outcome, reason, conditions, bigConditions, selfcheckAdvice, thirdAdvice });
  const repeats = (arm: Arm): number => Math.min(...[...new Set(scores.map((s) => s.request))].map((r) => scores.filter((s) => s.arm === arm && s.request === r).length));
  if (vsOne.requests < RULE.minRequests || vsSelf.requests < RULE.minRequests || Math.min(repeats("one"), repeats("talk2"), repeats("selfcheck")) < RULE.minRepeats) {
    return done("too-early", `A decision needs ${String(RULE.minRequests)} requests with ${String(RULE.minRepeats)} repeats of the three main arms.`);
  }
  if (fallback > RULE.maxFallback) return done("not-tested", `${(fallback * 100).toFixed(0)}% of the discussions gave up and used the one-writer spec (limit ${String(RULE.maxFallback * 100)}%).`);
  for (const [who, share] of [["The two judge passes agree", i.judgeAgreement], ["You and the judge agree", i.humanAgreement]] as const) {
    if (share !== null && share < RULE.minAgreement) return done("not-tested", `${who} on only ${(share * 100).toFixed(0)}% of the points (needed: ${String(RULE.minAgreement * 100)}%).`);
  }
  if (allPass(conditions)) return done("on-by-default", "Every condition holds over all requests.");
  if (allPass(bigConditions)) return done("only-big-requests", "Every condition holds for the big requests, but not over all requests.");
  if (vsOne.high !== null && vsOne.high < RULE.gainOverOne) return done("remove", `A useful gain over one writer (${points(RULE.gainOverOne)}) is ruled out: ${range(vsOne)}.`);
  if (vsSelf.mean !== null && vsSelf.mean <= 0) return done("remove", `One writer with the same budget does as well or better: ${range(vsSelf)}. What helps is the extra thinking, not the arguing.`);
  if (vsSelf.high !== null && vsSelf.high < RULE.gainOverSelfcheck) return done("remove", `A useful gain over one writer with the same budget (${points(RULE.gainOverSelfcheck)}) is ruled out: ${range(vsSelf)}.`);
const unmet = conditions.filter((c) => c.result !== "PASS");
  // More runs only make the gain (and the price per requirement, which hangs on it) clearer. Time, over-building, losses and failures over their limit are findings.
  const luck = unmet.every((c) => c.name.includes("against one writer") || c.name.startsWith("extra list price"));
  const next = !luck ? "" : Math.min(repeats("one"), repeats("talk2"), repeats("selfcheck")) > RULE.minRepeats ? " Three repeats could not tell, so stop spending on it." : " Run the third repeat once.";
  return done("keep-off-undecided", `A useful gain is not ruled out (${range(vsOne)} against one writer, ${range(vsSelf)} against the same budget), but not every condition holds. Not met: ${unmet.map((c) => `${c.name} (${c.value}, ${c.limit})`).join("; ")}.${next}`);
}
