// From rows and grades to numbers per run, per request and per arm. Pure.
import type { Arm, CellRow, Checklist, Grade, GradedAnswer } from "./types.ts";
import { cellId } from "./types.ts";

/** One finished and judged run. Shares are 0 to 1; counts are averages of the two judge passes. */
export interface RunScore {
  readonly request: string;
  readonly repeat: number;
  readonly arm: Arm;
  readonly big: boolean;
  /** Main measure: share of the serious unstated requirements covered. */
  readonly serious: number;
  readonly seriousItems: number;
  readonly all: number;
  readonly overbuilt: number;
  readonly statedLost: number;
  readonly contradicted: number;
  /** Of the serious items covered, the share that was already in the plan every arm started from. */
  readonly fromPlan: number | null;
  /** Of the unstated items covered by the spec itself, the share shown to the person as an assumption. */
  readonly marked: number | null;
  readonly failed: boolean;
  readonly fellBack: boolean;
  readonly usd: number;
  readonly draftUsd: number;
  readonly tokens: number;
  readonly minutes: number;
  readonly overlapMinutes: number;
  readonly words: number;
  readonly risky: number;
  readonly questions: number;
}

const mean = (v: readonly number[]): number => (v.length === 0 ? 0 : v.reduce((a, b) => a + b, 0) / v.length);

/** Scores one run. A failed run covers nothing and has lost every stated requirement; it added nothing. */
export function scoreRun(row: CellRow, c: Checklist, grades: readonly Grade[], big: boolean): RunScore {
  const failed = row.status === "failed";
  const serious = c.items.filter((i) => i.severity === "serious");
  const per = <T extends { readonly id: string }>(items: readonly T[], hit: (a: GradedAnswer | undefined) => boolean): number =>
    mean(grades.map((g) => items.filter((i) => hit(g.answers.find((a) => a.id === i.id))).length));
  const covered = (a: GradedAnswer | undefined): boolean => a?.verdict === "covered";
  const seriousCovered = per(serious, covered);
  const written = grades.flatMap((g) => g.answers.filter((a) => a.id.startsWith("U") && covered(a) && a.where === "spec"));
  return {
    request: row.request,
    repeat: row.repeat,
    arm: row.arm,
    big,
    serious: failed ? 0 : seriousCovered / serious.length,
    seriousItems: serious.length,
    all: failed ? 0 : per(c.items, covered) / c.items.length,
    overbuilt: failed ? 0 : per(c.overbuilding, covered),
    statedLost: failed ? c.stated.length : c.stated.length - per(c.stated, covered),
    contradicted: failed ? 0 : per(c.items, (a) => a?.verdict === "contradicted"),
    fromPlan: failed || seriousCovered === 0 ? null : per(serious, (a) => covered(a) && a?.where === "plan") / seriousCovered,
    marked: failed || written.length === 0 ? null : written.filter((a) => a.assumption).length / written.length,
    failed,
    fellBack: row.fellBack,
    usd: row.usd,
    draftUsd: row.draftUsd,
    tokens: row.usage.input + row.usage.output + row.usage.cacheRead + row.usage.cacheWrite,
    minutes: row.wallMs / 60_000,
    overlapMinutes: row.overlapMs / 60_000,
    words: row.words,
    risky: row.assumptions.risky,
    questions: row.questionsInPlan + row.questionsInSpec,
  };
}

/** Scores every run that has both judge passes (failed runs need none). */
export function scoreAll(rows: readonly CellRow[], grades: readonly Grade[], checklist: (request: string) => Checklist, isBig: (request: string) => boolean): RunScore[] {
  return rows.flatMap((row) => {
    const own = grades.filter((g) => g.key === cellId(row));
    return row.status === "failed" || own.length === 2 ? [scoreRun(row, checklist(row.request), own, isBig(row.request))] : [];
  });
}

export interface Agreement {
  readonly answers: number;
  readonly same: number;
  readonly share: number | null;
  /** Cohen's kappa: agreement beyond what two judges with these habits would reach by chance. Null when it is not defined. */
  readonly kappa: number | null;
}

/** How often the two passes agree that a point is covered or not. Points settled by plain code are left out: they always agree. Pure. */
export function agreement(grades: readonly Grade[]): Agreement {
  let n = 0;
  let same = 0;
  let yes1 = 0;
  let yes2 = 0;
  for (const g of grades.filter((x) => x.pass === 1)) {
    const other = grades.find((x) => x.pass === 2 && x.key === g.key);
    if (other === undefined) continue;
    for (const a of g.answers) {
      const b = other.answers.find((x) => x.id === a.id);
      if (b === undefined || a.by === "code" || b.by === "code") continue;
      n += 1;
      const [p, q] = [a.verdict === "covered", b.verdict === "covered"];
      if (p === q) same += 1;
      if (p) yes1 += 1;
      if (q) yes2 += 1;
    }
  }
  if (n === 0) return { answers: 0, same: 0, share: null, kappa: null };
  const chance = (yes1 * yes2 + (n - yes1) * (n - yes2)) / (n * n);
  return { answers: n, same, share: same / n, kappa: chance === 1 ? null : (same / n - chance) / (1 - chance) };
}

export interface Difference {
  /** Requests in which both arms have a finished run of the same repeat. */
  readonly requests: number;
  readonly pairs: number;
  readonly mean: number | null;
  /** 90% interval over requests (Student's t). A lower end above 0 is a one-sided 5% test. Null with fewer than 3 requests. */
  readonly low: number | null;
  readonly high: number | null;
}

/** 95th percentile of Student's t by degrees of freedom. */
const T95 = [0, 6.314, 2.92, 2.353, 2.132, 2.015, 1.943, 1.895, 1.86, 1.833, 1.812, 1.796, 1.782, 1.771, 1.761];

/**
 * How much more of `measure` arm `a` has than arm `b`. Runs are paired inside a block (same plan), the pairs of one request are averaged, and the interval is
 * taken over requests, because repeats of one request are not independent evidence. Pure.
 */
export function difference(scores: readonly RunScore[], a: Arm, b: Arm, measure: (s: RunScore) => number): Difference {
  const byRequest = new Map<string, number[]>();
  for (const s of scores.filter((x) => x.arm === a)) {
    const t = scores.find((x) => x.arm === b && x.request === s.request && x.repeat === s.repeat);
    if (t !== undefined) byRequest.set(s.request, [...(byRequest.get(s.request) ?? []), measure(s) - measure(t)]);
  }
  const means = [...byRequest.values()].map(mean);
  const pairs = [...byRequest.values()].reduce((n, v) => n + v.length, 0);
  if (means.length === 0) return { requests: 0, pairs, mean: null, low: null, high: null };
  const m = mean(means);
  if (means.length < 3) return { requests: means.length, pairs, mean: m, low: null, high: null };
  const sd = Math.sqrt(means.reduce((n, v) => n + (v - m) ** 2, 0) / (means.length - 1));
  const half = ((T95[means.length - 1] ?? 1.7) * sd) / Math.sqrt(means.length);
  return { requests: means.length, pairs, mean: m, low: m - half, high: m + half };
}

export { mean };
