// Turns what an OSA run leaves behind (`.osa/runs/<id>/measurements.json` and `events.jsonl`) into the numbers the benchmark compares.
// Wall time and turns come from the measurement record. The record has no token counts: tokens come from the run's `token_breakdown` event
// (scope "run"), which carries the providers' reported usage and OSA's own estimate (characters / 4).

import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { MeasurementRecord } from "../../src/osa/measurements.ts";

export interface Measured {
  readonly osa_run_id: string;
  readonly build_wall_ms: number | null;
  /** The record has a build stage (it started), whether or not it ended. */
  readonly build_started: boolean;
  readonly total_wall_ms: number | null;
  readonly turns: number;
  /** Null when it is not known (see `partClock`). */
  readonly parallel_engaged: boolean | null;
}

export interface TokenCount {
  readonly tokens: number | null;
  readonly source: "reported" | "estimated" | "none";
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** True when two executor turns of one phase were in flight at the same moment (a part pair that really ran at once). */
export function partsOverlapped(record: MeasurementRecord): boolean {
  const spans = record.turns
    .filter((t) => t.archetype === "executor" && t.ended_at !== null)
    .map((t) => ({ phase: t.phase_run_id, from: Date.parse(t.started_at), to: Date.parse(t.ended_at ?? "") }))
    .filter((s) => Number.isFinite(s.from) && Number.isFinite(s.to));
  for (let i = 0; i < spans.length; i++) {
    for (let j = i + 1; j < spans.length; j++) {
      const a = spans[i];
      const b = spans[j];
      if (a !== undefined && b !== undefined && a.phase === b.phase && a.from < b.to && b.from < a.to) return true;
    }
  }
  return false;
}

/** True when two time spans (ms) from different parts were in flight at the same moment. Pure. */
export function spansOverlap(spans: readonly { readonly part: string; readonly from: number; readonly to: number }[]): boolean {
  for (let i = 0; i < spans.length; i++) {
    for (let j = i + 1; j < spans.length; j++) {
      const a = spans[i];
      const b = spans[j];
      if (a !== undefined && b !== undefined && a.part !== b.part && a.from < b.to && b.from < a.to) return true;
    }
  }
  return false;
}

/**
 * The most distinct builders (spans with different `key`, or every span when none is given) in flight at the same moment. Times are ms and half
 * open: a span that ends when another starts does not overlap it. Two spans of one key never count twice. Pure.
 */
export function maxConcurrent(spans: readonly { readonly key?: string; readonly from: number; readonly to: number }[]): number {
  const edges = spans.flatMap((s, i) => [{ at: s.from, d: 1, key: s.key ?? `#${String(i)}` }, { at: s.to, d: -1, key: s.key ?? `#${String(i)}` }]).sort((a, b) => a.at - b.at || a.d - b.d);
  const active = new Map<string, number>();
  let best = 0;
  for (const e of edges) {
    const n = (active.get(e.key) ?? 0) + e.d;
    if (n === 0) active.delete(e.key);
    else active.set(e.key, n);
    best = Math.max(best, active.size);
  }
  return best;
}

/**
 * The most executor turns of one phase of the record that were in flight at the same moment. These are the main repository's turns, on the harness's clock;
 * the builders of parts are not among them (see `partClock`).
 */
export function recordBuildersOverlapped(record: MeasurementRecord): number {
  const byPhase = new Map<string, { from: number; to: number }[]>();
  for (const t of record.turns) {
    if (t.archetype !== "executor" || t.ended_at === null) continue;
    const from = Date.parse(t.started_at);
    const to = Date.parse(t.ended_at);
    if (Number.isFinite(from) && Number.isFinite(to)) byPhase.set(t.phase_run_id, [...(byPhase.get(t.phase_run_id) ?? []), { from, to }]);
  }
  return Math.max(0, ...[...byPhase.values()].map(maxConcurrent));
}

/**
 * How many parts the planner made: the most parts of any one phase in the run's `parts.json` (0 when there is no such file, as in a build that was
 * not split; a file that cannot be read counts as 0 too, because this only reports and must never stop a benchmark).
 */
export async function partsMade(runDir: string): Promise<number> {
  try {
    const parsed = JSON.parse(await readFile(join(runDir, "parts.json"), "utf8")) as { entries?: unknown };
    if (!Array.isArray(parsed.entries)) return 0;
    const perPhase = new Map<unknown, Set<unknown>>();
    for (const e of parsed.entries as { phase?: unknown; name?: unknown }[]) perPhase.set(e.phase, (perPhase.get(e.phase) ?? new Set()).add(e.name));
    return Math.max(0, ...[...perPhase.values()].map((names) => names.size));
  } catch {
    return 0;
  }
}

/** When the builders of a run's parts were at work, by the harness's own clock. */
export interface PartClock {
  /** One span per builder turn whose two times are known: from the provider slot to the end of the provider process. */
  readonly spans: readonly { readonly part: string; readonly from: number; readonly to: number }[];
  /** True when a time is known for every builder turn of every part. False (an older run, a run cut off while parts were built) means the spans are not all of them. */
  readonly complete: boolean;
}

const time = (v: unknown): number => (typeof v === "string" ? Date.parse(v) : Number.NaN);

/** The part names in the run's `parts.json`; none when there is no such file, null when there is one that cannot be read. */
async function partNames(runDir: string): Promise<string[] | null> {
  let text: string;
  try {
    text = await readFile(join(runDir, "parts.json"), "utf8");
  } catch (err) {
    return (err as { code?: unknown }).code === "ENOENT" ? [] : null;
  }
  try {
    const names = (JSON.parse(text) as { entries: { name?: unknown }[] }).entries.map((e) => e.name);
    return names.every((n) => typeof n === "string") ? names : null;
  } catch {
    return null;
  }
}

/**
 * The builder turns of each part, from the run's `parts_balance` events (the last one of each phase: a resumed phase writes a complete one again). The
 * part hand-over records are never read for this: their two times are typed by the model that built the part, and say nothing about the clock.
 */
export async function partClock(runDir: string, eventsJsonl: string): Promise<PartClock> {
  const byPhase = new Map<unknown, unknown[]>();
  for (const line of eventsJsonl.split("\n")) {
    if (!line.includes('"parts_balance"')) continue;
    try {
      const e = JSON.parse(line) as { event?: unknown; data?: { phase?: unknown; parts?: unknown } };
      if (e.event === "parts_balance" && Array.isArray(e.data?.parts)) byPhase.set(e.data.phase, e.data.parts);
    } catch {
      /* a line that was cut off */
    }
  }
  const names = await partNames(runDir);
  let complete = names !== null;
  const spans: { part: string; from: number; to: number }[] = [];
  const seen = new Set<unknown>();
  for (const row of [...byPhase.values()].flat() as { part?: unknown; builder_turns?: unknown }[]) {
    if (typeof row.part !== "string" || !Array.isArray(row.builder_turns)) {
      complete = false;
      continue;
    }
    seen.add(row.part);
    for (const t of row.builder_turns as { slot_granted_at?: unknown; process_ended_at?: unknown }[]) {
      const from = time(t.slot_granted_at);
      const to = time(t.process_ended_at);
      // A clock that went backwards says as little as no clock.
      if (Number.isFinite(from) && Number.isFinite(to) && from <= to) spans.push({ part: row.part, from, to });
      else complete = false;
    }
  }
  if (names?.some((n) => !seen.has(n)) === true) complete = false;
  return { spans, complete };
}

export function measureRecord(record: MeasurementRecord): Measured {
  const build = record.stages.find((s) => s.stage === "build");
  const starts = record.stages.map((s) => Date.parse(s.started_at)).filter(Number.isFinite);
  const ends = record.stages.map((s) => (s.ended_at === null ? Number.NaN : Date.parse(s.ended_at))).filter(Number.isFinite);
  return {
    osa_run_id: record.osa_run_id,
    build_wall_ms: build?.wall_ms ?? null,
    build_started: build !== undefined,
    total_wall_ms: starts.length > 0 && ends.length > 0 ? Math.max(...ends) - Math.min(...starts) : null,
    turns: record.turns.length,
    parallel_engaged: partsOverlapped(record),
  };
}

/**
 * Tokens of a run from its events text. The last `token_breakdown` of scope "run" wins. Reported usage (input + output + cache creation; cache
 * reads are cheap and counted by the provider on every turn, so they are left out) is preferred; the estimate is the fallback.
 */
export function tokensFromEvents(jsonl: string): TokenCount {
  let found: { reported: number; estimated: number } | null = null;
  for (const line of jsonl.split("\n")) {
    if (line.trim() === "") continue;
    let o: unknown;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof o !== "object" || o === null) continue;
    const e = o as { event?: unknown; data?: unknown };
    if (e.event !== "token_breakdown" || typeof e.data !== "object" || e.data === null) continue;
    const d = e.data as { scope?: unknown; total?: unknown; reported?: unknown };
    if (d.scope !== "run") continue;
    const r = (typeof d.reported === "object" && d.reported !== null ? d.reported : {}) as Record<string, unknown>;
    found = { reported: num(r["inputTokens"]) + num(r["outputTokens"]) + num(r["cacheCreationTokens"]), estimated: num(d.total) };
  }
  if (found === null) return { tokens: null, source: "none" };
  if (found.reported > 0) return { tokens: found.reported, source: "reported" };
  if (found.estimated > 0) return { tokens: found.estimated, source: "estimated" };
  return { tokens: null, source: "none" };
}

/**
 * Reads the newest run's record and token count from a repository folder; null when it has no parseable record. `partInfo` is what --max-parts reports;
 * `builders_overlapped` is null when it is not known (see {@link partClock}), and so is `parallel_engaged`.
 */
export async function collectRun(repoDir: string): Promise<{ measured: Measured; tokens: TokenCount; partInfo: { readonly parts_made: number; readonly builders_overlapped: number | null } } | null> {
  const runsDir = join(repoDir, ".osa", "runs");
  let ids: string[];
  try {
    ids = await readdir(runsDir);
  } catch {
    return null;
  }
  let best: { id: string; mtime: number } | null = null;
  for (const id of ids) {
    try {
      const s = await stat(join(runsDir, id, "measurements.json"));
      if (best === null || s.mtimeMs > best.mtime) best = { id, mtime: s.mtimeMs };
    } catch {
      /* not a run folder with a record */
    }
  }
  if (best === null) return null;
  const parsed = MeasurementRecord.safeParse(JSON.parse(await readFile(join(runsDir, best.id, "measurements.json"), "utf8")));
  if (!parsed.success) return null;
  let events = "";
  try {
    events = await readFile(join(runsDir, best.id, "events.jsonl"), "utf8");
  } catch {
    /* no events: tokens unknown */
  }
  const measured = measureRecord(parsed.data);
  const clock = await partClock(join(runsDir, best.id), events);
  // Two known builders that overlapped are enough for a yes; a no, and the number, need every builder's times.
  const engaged = measured.parallel_engaged === true || spansOverlap(clock.spans) ? true : clock.complete ? false : null;
  const builders = clock.complete ? Math.max(recordBuildersOverlapped(parsed.data), maxConcurrent(clock.spans.map((x) => ({ key: x.part, from: x.from, to: x.to })))) : null;
  return { measured: { ...measured, parallel_engaged: engaged }, tokens: tokensFromEvents(events), partInfo: { parts_made: await partsMade(join(runsDir, best.id)), builders_overlapped: builders } };
}
