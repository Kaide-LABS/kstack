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
  readonly parallel_engaged: boolean;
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

/** The most executor turns of one phase of the record that were in flight at the same moment. */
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

/**
 * The executor turns of each build part, from the part hand-over records under `parts/<part>/handoff/`. A part's turns are not in the
 * measurement record's turn list (that holds the combined review), so overlap has to be read from these. Unreadable files are skipped.
 */
export async function partSpans(runDir: string): Promise<{ readonly part: string; readonly from: number; readonly to: number }[]> {
  const out: { part: string; from: number; to: number }[] = [];
  let parts: string[];
  try {
    parts = await readdir(join(runDir, "parts"));
  } catch {
    return out;
  }
  for (const part of parts) {
    let files: string[];
    try {
      files = (await readdir(join(runDir, "parts", part, "handoff"), { recursive: true })).map(String).filter((f) => f.endsWith(".json"));
    } catch {
      continue;
    }
    for (const f of files) {
      try {
        const rec = JSON.parse(await readFile(join(runDir, "parts", part, "handoff", f), "utf8")) as { role?: unknown; started_at?: unknown; completed_at?: unknown };
        if (rec.role !== "executor" || typeof rec.started_at !== "string" || typeof rec.completed_at !== "string") continue;
        const from = Date.parse(rec.started_at);
        const to = Date.parse(rec.completed_at);
        if (Number.isFinite(from) && Number.isFinite(to)) out.push({ part, from, to });
      } catch {
        /* not a hand-over record */
      }
    }
  }
  return out;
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

/** Reads the newest run's record and token count from a repository folder; null when it has no parseable record. `partInfo` is what --max-parts reports. */
export async function collectRun(repoDir: string): Promise<{ measured: Measured; tokens: TokenCount; partInfo: { readonly parts_made: number; readonly builders_overlapped: number } } | null> {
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
  const spans = await partSpans(join(runsDir, best.id));
  const engaged = measured.parallel_engaged || spansOverlap(spans);
  const builders = Math.max(recordBuildersOverlapped(parsed.data), maxConcurrent(spans.map((x) => ({ key: x.part, from: x.from, to: x.to }))));
  return { measured: { ...measured, parallel_engaged: engaged }, tokens: tokensFromEvents(events), partInfo: { parts_made: await partsMade(join(runsDir, best.id)), builders_overlapped: builders } };
}
