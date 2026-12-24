// Saving and resuming a benchmark's results. results.json and results.md are rewritten after every run, each through a temporary file and a
// rename, so a kill or a power cut leaves either the previous complete file or the new complete file, never half of one. results.json also
// records the settings of the run and how far it got, which is what --resume reads.

import { mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { BenchReport } from "./runner.ts";
import type { Progress } from "./compare.ts";
import { renameWithRetry } from "../../src/code-index/store.ts";
import { redactText } from "../../src/util/redact.ts";
import type { RunRow, Variant } from "./types.ts";

/** Everything that changes what a run measures. Two result files may be combined only when these are equal. */
export interface BenchSettings {
  readonly mode: "fake" | "real";
  /** Provider ids, in seat order; null when none were given. */
  readonly providers: readonly string[] | null;
  readonly seats: number;
  readonly model: string | null;
  /** Task ids in the order they run. */
  readonly tasks: readonly string[];
  readonly repeats: number;
  readonly timeout_min: number;
  readonly research: boolean;
  readonly premortem: boolean;
  readonly overlap_review: boolean;
  readonly part_reviewers: boolean;
  readonly fake_profile: string;
  readonly seed: string;
  /** build.parallel.maxParts, recorded only when --max-parts was given, so settings of a benchmark that did not use it are written as before. */
  readonly max_parts?: number;
  /** --fake-parts (fake mode only): how many parts the fake planner makes; recorded only when given. */
  readonly fake_parts?: number;
}

export interface ResultsFile {
  readonly schema_version: 1;
  readonly settings: BenchSettings;
  /** `complete` is true only when every planned run is recorded. */
  readonly status: { readonly complete: boolean; readonly runs_done: number; readonly runs_planned: number };
  readonly rows: readonly RunRow[];
}

export class ResumeError extends Error {}

export const runKey = (task: string, variant: Variant, repeat: number): string => `${task}|${variant}|${String(repeat)}`;

/** Every run of the plan, in the order it is done: repeats, then tasks, then sequential before swarm. */
export function planKeys(tasks: readonly string[], repeats: number): { task: string; variant: Variant; repeat: number; key: string }[] {
  const plan: { task: string; variant: Variant; repeat: number; key: string }[] = [];
  for (let repeat = 0; repeat < repeats; repeat++) {
    for (const task of tasks) {
      for (const variant of ["sequential", "swarm"] as const) plan.push({ task, variant, repeat, key: runKey(task, variant, repeat) });
    }
  }
  return plan;
}

/** Writes `text` to a temporary file next to `path`, flushes it to disk, and renames it over `path`. `deps` replaces the rename and the sleep between tries (tests only). */
export async function writeAtomic(path: string, text: string, deps?: Parameters<typeof renameWithRetry>[2]): Promise<void> {
  const tmp = join(dirname(path), `.${basename(path)}.${String(process.pid)}.tmp`);
  try {
    const fh = await open(tmp, "w");
    try {
      await fh.writeFile(text);
      await fh.sync();
    } finally {
      await fh.close();
    }
    // Windows refuses a rename onto a file that another process (a reader, an antivirus scan, an indexer) has open at that moment; that is a wait,
    // not a failure. Without the retry a save that met a reader stopped the whole benchmark, with the partial report one run short.
    await renameWithRetry(tmp, path, deps);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/** Removes temporary files that a killed run left behind. Safe: they are never read. */
async function removeStaleTemporaries(outDir: string): Promise<void> {
  for (const name of await readdir(outDir).catch(() => [] as string[])) {
    if (/^\.results\.(json|md)\.\d+\.tmp$/.test(name)) await rm(join(outDir, name), { force: true });
  }
}

/** Writes results.json, then results.md. results.json is the record that --resume reads; results.md is for people. */
export async function writeResults(outDir: string, rows: readonly RunRow[], report: BenchReport, settings: BenchSettings, progress: Progress): Promise<void> {
  await mkdir(outDir, { recursive: true });
  // A run's error text can be the last line of a provider's stderr, so it goes through the same redactor as the product's logs. Nothing else in a row is text.
  const safeRows = rows.map((row) => (row.error === null ? row : { ...row, error: redactText(row.error) }));
  const file: ResultsFile = { schema_version: 1, settings, status: { complete: progress.done >= progress.planned, runs_done: progress.done, runs_planned: progress.planned }, rows: safeRows };
  await writeAtomic(join(outDir, "results.json"), JSON.stringify(file, null, 2));
  await writeAtomic(join(outDir, "results.md"), redactText(report.markdown));
}

/** Names of the settings that differ between `recorded` and `now`, with both values. Empty when they are the same. */
export function settingsDifferences(recorded: BenchSettings, now: BenchSettings): string[] {
  const out: string[] = [];
  // Keys of both sides: a setting only the recorded file has (--max-parts then, none now) is a difference too.
  for (const k of new Set([...Object.keys(now), ...Object.keys(recorded)]) as Set<keyof BenchSettings>) {
    const a = JSON.stringify(recorded[k] ?? null);
    const b = JSON.stringify(now[k] ?? null);
    if (a !== b) out.push(`${k}: recorded ${a}, now ${b}`);
  }
  return out;
}

export interface Resumed {
  /** Finished runs found in `outDir`, in plan order. Failed runs are among them and stay as they are. */
  readonly rows: RunRow[];
  readonly failed: number;
}

/**
 * Reads the finished runs recorded in `outDir` for --resume. Returns no rows when there is no results.json. Throws ResumeError, touching nothing,
 * when the file cannot be read, was written with other settings, or holds runs this plan does not have.
 */
export async function loadResumable(outDir: string, now: BenchSettings): Promise<Resumed> {
  const file = join(outDir, "results.json");
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return { rows: [], failed: 0 };
    throw new ResumeError(`cannot read ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  let parsed: Partial<ResultsFile>;
  try {
    parsed = JSON.parse(text) as Partial<ResultsFile>;
  } catch {
    throw new ResumeError(`${file} is not valid JSON; it was not touched. Move it away or use another --out.`);
  }
  if (parsed.settings === undefined || !Array.isArray(parsed.rows)) {
    throw new ResumeError(`${file} has no recorded settings (written by an older bench/run.ts), so it cannot be resumed. Use another --out.`);
  }
  const diff = settingsDifferences(parsed.settings, now);
  if (diff.length > 0) throw new ResumeError(`${file} was recorded with different settings; refusing to mix runs.\n  ${diff.join("\n  ")}\nUse the same options, or another --out.`);
  const byKey = new Map<string, RunRow>();
  const plan = planKeys(now.tasks, now.repeats);
  const known = new Set(plan.map((p) => p.key));
  for (const r of parsed.rows) {
    const key = runKey(r.task, r.variant, r.repeat);
    if (!known.has(key)) throw new ResumeError(`${file} holds a run that is not in this plan (${key}); refusing to mix runs.`);
    if (byKey.has(key)) throw new ResumeError(`${file} holds the run ${key} twice; refusing to guess which one counts.`);
    byKey.set(key, r);
  }
  const rows = plan.flatMap((p) => byKey.get(p.key) ?? []);
  await removeStaleTemporaries(outDir);
  return { rows, failed: rows.filter((r) => r.error !== null).length };
}

/** For a fresh start: an out folder that already holds a partial report is refused, so a start without --resume cannot bury unfinished work. */
export async function assertNoPartialResults(outDir: string): Promise<void> {
  try {
    const parsed = JSON.parse(await readFile(join(outDir, "results.json"), "utf8")) as Partial<ResultsFile>;
    if (parsed.status?.complete === false && Array.isArray(parsed.rows) && parsed.rows.length > 0) {
      throw new ResumeError(`${join(outDir, "results.json")} is a partial report (${String(parsed.status.runs_done)} of ${String(parsed.status.runs_planned)} runs done). Add --resume to continue it, or use another --out. Nothing was started.`);
    }
  } catch (err) {
    if (err instanceof ResumeError) throw err;
  }
}
