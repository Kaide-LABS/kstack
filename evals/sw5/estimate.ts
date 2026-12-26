// SW5 step 11: what a real gate and a real comparison would spend, in provider turns and tokens, from recorded OSA runs.
//
// Method (COST_ESTIMATE.md has the numbers and the reasoning):
//   1. Tokens per build turn come from the recorded runs: OSA's own `token_breakdown` estimate (characters / 4 of what the turn's provider
//      transcript holds) for a phase or a build session, divided by the build turns that phase or session ran. `node evals/sw5/estimate.ts --scan`
//      recomputes the data points from the run folders (read only).
//   2. The harness scripts every text stage, so a real run spends only build turns: per run, 1 builder turn per part (2 for a sequential
//      build) and 1 review turn. The high case adds one fix turn per run (a failed suite gets one fix turn).
//   3. The recorded turns were all on the OSA repository itself (hundreds of files, specs of several hundred lines); the fixture tasks have
//      about five files and a 30-line spec. The per-turn token figures for the fixture are therefore SCALED, and the scale is an assumption:
//      low = 10% of the smallest recorded turn, expected = 25% of the median, high = the largest recorded turn unscaled.
//
// Everything here is pure except `scanRecordedRuns`, which only reads files.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** One recorded data point: OSA-estimated tokens over a number of build turns. */
export interface TurnDataPoint {
  readonly source: string;
  readonly providers: string;
  readonly tokens: number;
  readonly turns: number;
}

/**
 * The data points found by `--scan` on 2026-12-02 in C:\Users\hp\OSA-sw5\runs, C:\Users\hp\osa-0.5\runs, C:\Users\hp\OSA-cli\runs and
 * C:\Users\hp\OSA-cli\.osa\runs. They are the only build sessions in those folders with a token figure.
 */
export const RECORDED: readonly TurnDataPoint[] = [
  { source: "run 1d2e8c4f summary.md: build session carried on from phase 1, phases 1-3 (3 x 3 turns)", providers: "opencode-cli + claude-code builders, opencode-cli reviewer", tokens: 1_539_016, turns: 9 },
  { source: "run f920b7d5 summary.md: build session carried on from phase 7 (3 turns)", providers: "claude-code builders, opencode-cli reviewer", tokens: 310_981, turns: 3 },
  { source: "run e310d865 events.jsonl token_breakdown phase-1 + measurements.json (4 turns)", providers: "kiro-cli (claude-opus-5.5 / claude-sonnet-5.5)", tokens: 583_458, turns: 4 },
  { source: "run e310d865 events.jsonl token_breakdown phase-2 + measurements.json (3 turns)", providers: "kiro-cli (claude-opus-5.5 / claude-sonnet-5.5)", tokens: 359_720, turns: 3 },
];

/** The fixture is far smaller than the repository the recorded turns worked on. ASSUMPTIONS, not measurements. */
export const SCALE = { low: 0.1, expected: 0.25, high: 1 } as const;

function medianOf(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

export const RECORDED_PER_TURN: readonly number[] = RECORDED.map((d) => Math.round(d.tokens / d.turns));

/** Tokens per build turn on a fixture task: low, expected, high. */
export const PER_TURN_TOKENS = {
  low: Math.round(Math.min(...RECORDED_PER_TURN) * SCALE.low),
  expected: Math.round(medianOf(RECORDED_PER_TURN) * SCALE.expected),
  high: Math.round(Math.max(...RECORDED_PER_TURN) * SCALE.high),
} as const;

export interface TurnCount {
  readonly builder: number;
  readonly review: number;
}

export interface TurnEstimate {
  readonly runs: number;
  readonly low: TurnCount;
  readonly expected: TurnCount;
  readonly high: TurnCount;
}

/** Build turns of one run: 1 builder turn per part in parallel, 2 in all for a sequential build; 1 review. */
export function runTurns(parallel: boolean, parts: number): TurnCount {
  return { builder: parallel ? parts : 2, review: 1 };
}

function plus(a: TurnCount, b: TurnCount): TurnCount {
  return { builder: a.builder + b.builder, review: a.review + b.review };
}

function times(a: TurnCount, k: number): TurnCount {
  return { builder: a.builder * k, review: a.review * k };
}

/** low = expected = the planned turns; high adds one fix turn per run. */
function withFix(planned: TurnCount, runs: number): TurnEstimate {
  return { runs, low: planned, expected: planned, high: plus(planned, { builder: runs, review: 0 }) };
}

/**
 * The gate: `runs` parallel runs of the 2-part fixture, then the meeting run, whose repair turn is one more builder turn, then one kill/resume run, which runs
 * the killed turn again (one more builder turn).
 */
export function gateTurns(runs = 3): TurnEstimate {
  const main = times(runTurns(true, 2), runs);
  const kill = plus(runTurns(true, 2), { builder: 1, review: 0 });
  const meeting = plus(runTurns(true, 2), { builder: 1, review: 0 });
  return withFix(plus(plus(main, meeting), kill), runs + 2);
}

/** The comparison: every task `reps` times sequential and `reps` times parallel, at `parts` parts. */
export function compareTurns(parts: number, reps = 3, tasks = 5): TurnEstimate {
  const perTask = plus(times(runTurns(false, parts), reps), times(runTurns(true, parts), reps));
  return withFix(times(perTask, tasks), tasks * reps * 2);
}

export interface TokenEstimate {
  readonly low: number;
  readonly expected: number;
  readonly high: number;
}

export function estimateTokens(t: TurnEstimate): TokenEstimate {
  const total = (c: TurnCount): number => c.builder + c.review;
  return { low: total(t.low) * PER_TURN_TOKENS.low, expected: total(t.expected) * PER_TURN_TOKENS.expected, high: total(t.high) * PER_TURN_TOKENS.high };
}

const fmt = (n: number): string => Math.round(n).toLocaleString("en-US");

/** The lines a runner prints before any real spend (and in a dry run). */
export function renderEstimate(label: string, t: TurnEstimate, models: { readonly builder: string; readonly reviewer: string }): string[] {
  const tok = estimateTokens(t);
  const share = (c: TurnCount, per: number) => ({ builder: c.builder * per, review: c.review * per });
  const lo = share(t.low, PER_TURN_TOKENS.low);
  const ex = share(t.expected, PER_TURN_TOKENS.expected);
  const hi = share(t.high, PER_TURN_TOKENS.high);
  const same = models.builder === models.reviewer;
  return [
    `ESTIMATE (${label}): ${String(t.runs)} runs`,
    `  provider turns: low ${String(t.low.builder + t.low.review)} (${String(t.low.builder)} builder + ${String(t.low.review)} review), expected ${String(t.expected.builder + t.expected.review)}, high ${String(t.high.builder + t.high.review)} (one fix turn per run)`,
    `  tokens (OSA's estimate, chars/4): low ${fmt(tok.low)}, expected ${fmt(tok.expected)}, high ${fmt(tok.high)}`,
    same
      ? `  by model: all on ${models.builder}`
      : `  by model: ${models.builder} (builders) low ${fmt(lo.builder)} / expected ${fmt(ex.builder)} / high ${fmt(hi.builder)}; ${models.reviewer} (review) low ${fmt(lo.review)} / expected ${fmt(ex.review)} / high ${fmt(hi.review)}`,
    `  per turn: low ${fmt(PER_TURN_TOKENS.low)}, expected ${fmt(PER_TURN_TOKENS.expected)}, high ${fmt(PER_TURN_TOKENS.high)} (from ${String(RECORDED.length)} recorded sessions, scaled ${String(SCALE.low)} / ${String(SCALE.expected)} / ${String(SCALE.high)}: an assumption, see evals/sw5/COST_ESTIMATE.md)`,
    "  No price is given: these are tokens and turns. Text stages (intake, research, spec) are scripted by the harness and spend nothing.",
  ];
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// --scan: recompute the data points from run folders (read only)

export interface ScannedRun {
  readonly runId: string;
  readonly where: string;
  readonly points: readonly TurnDataPoint[];
}

function turnsInHandoff(text: string): number {
  const start = text.indexOf("## Turns");
  if (start < 0) return 0;
  const section = text.slice(start + "## Turns".length).split(/\n## /)[0] ?? "";
  return [...section.matchAll(/^- turn \d+ /gm)].length;
}

/** Reads `<root>/runs/<id>/` (summary.md, step14) and `<root>/.osa/runs/<id>/` (events.jsonl, measurements.json). One entry per run id. */
export function scanRecordedRuns(roots: readonly string[]): ScannedRun[] {
  const found = new Map<string, ScannedRun>();
  for (const root of roots) {
    const osaRuns = join(root, ".osa", "runs");
    if (existsSync(osaRuns)) {
      for (const id of readdirSync(osaRuns)) {
        const events = join(osaRuns, id, "events.jsonl");
        const measurements = join(osaRuns, id, "measurements.json");
        if (!existsSync(events) || !existsSync(measurements)) continue;
        const turns = (JSON.parse(readFileSync(measurements, "utf8")) as { turns?: { phase: number }[] }).turns ?? [];
        const points: TurnDataPoint[] = [];
        for (const line of readFileSync(events, "utf8").split("\n")) {
          if (!line.includes('"token_breakdown"')) continue;
          const e = JSON.parse(line) as { data: { scope: string; total: number } };
          const m = /^phase-(\d+)$/.exec(e.data.scope);
          if (m === null) continue;
          const n = turns.filter((t) => t.phase === Number(m[1])).length;
          if (n > 0) points.push({ source: `run ${id.slice(0, 8)} events.jsonl ${e.data.scope}`, providers: "see seats in measurements.json", tokens: e.data.total, turns: n });
        }
        if (points.length > 0) found.set(id, { runId: id, where: osaRuns, points });
      }
    }
    const runs = join(root, "runs");
    if (!existsSync(runs)) continue;
    for (const id of readdirSync(runs)) {
      if (found.has(id)) continue;
      const summary = join(runs, id, "summary.md");
      if (!existsSync(summary)) continue;
      const text = readFileSync(summary, "utf8");
      const tok = /tokens \(estimated\): (\d+) total/.exec(text);
      if (tok === null) continue;
      const from = Number(/carried on from phase (\d+)/.exec(text)?.[1] ?? "1");
      const step14 = join(runs, id, "step14");
      let turns = 0;
      if (existsSync(step14)) {
        for (const f of readdirSync(step14)) {
          const m = /^phase-(\d+)-handoff\.md$/.exec(f);
          if (m !== null && Number(m[1]) >= from) turns += turnsInHandoff(readFileSync(join(step14, f), "utf8"));
        }
      }
      if (turns > 0) found.set(id, { runId: id, where: runs, points: [{ source: `run ${id.slice(0, 8)} summary.md (session from phase ${String(from)})`, providers: "see summary.md", tokens: Number(tok[1]), turns }] });
    }
  }
  return [...found.values()];
}

export const SCAN_ROOTS = ["C:\\Users\\hp\\OSA-sw5", "C:\\Users\\hp\\OSA-cli", "C:\\Users\\hp\\osa-0.5"];

async function cli(argv: readonly string[]): Promise<number> {
  const out = (l: string): void => void process.stdout.write(`${l}\n`);
  if (argv.includes("--scan")) {
    for (const r of scanRecordedRuns(SCAN_ROOTS)) for (const p of r.points) out(`${p.source}: ${String(p.tokens)} tokens / ${String(p.turns)} turns = ${String(Math.round(p.tokens / p.turns))} per turn`);
    out("");
  }
  const models = { builder: "claude-haiku-5-5", reviewer: "claude-haiku-5-5" };
  for (const line of renderEstimate("gate: 3 runs + 1 kill/resume", gateTurns(3), models)) out(line);
  for (const parts of [2, 3, 4]) for (const line of renderEstimate(`comparison at ${String(parts)} parts: 5 tasks x (3 sequential + 3 parallel)`, compareTurns(parts), models)) out(line);
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await cli(process.argv.slice(2));
