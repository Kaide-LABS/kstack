// results.json and report.md, rewritten after every run so that a stop loses at most the run in progress.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { writeAtomic } from "../../lib/results.ts";
import { redactText } from "../../../src/util/redact.ts";
import { keyOf } from "./plan.ts";
import { RULE } from "./rule.ts";
import type { Row } from "./types.ts";

/** Everything that decides what a run measures. Runs may be put together only when all of it is the same. Tasks and repeats are not here: they may grow. */
export interface Settings {
  readonly mode: string;
  readonly model: string;
  readonly seed: string;
  readonly limits_min: Readonly<Record<string, number>>;
  readonly tasks_fingerprint: string;
  readonly kstack_build: string;
  readonly claude_version: string;
  readonly rule: typeof RULE;
}
export interface Plan {
  readonly tasks: readonly string[];
  readonly repeats: number;
}
export interface ResultsFile {
  readonly schema_version: 1;
  readonly settings: Settings;
  readonly plan: Plan;
  readonly status: { readonly complete: boolean; readonly runs_done: number; readonly runs_planned: number };
  readonly rows: readonly Row[];
}
export class RefusedError extends Error {}

const FILE = "results.json";

export async function loadResults(out: string): Promise<ResultsFile | null> {
  let text: string;
  try {
    text = await readFile(join(out, FILE), "utf8");
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return null;
    throw err;
  }
  try {
    const f = JSON.parse(text) as ResultsFile;
    if (f.schema_version === 1 && Array.isArray(f.rows) && typeof f.settings === "object") return f;
  } catch {
    /* said below */
  }
  throw new RefusedError(`${join(out, FILE)} is not a results file of this test; move it away or use another --out`);
}

/** The runs already done, if they were made under the same conditions; otherwise a refusal that names what differs. */
export function resumable(found: ResultsFile | null, now: Settings): Row[] {
  if (found === null) return [];
  const differs = (Object.keys(now) as (keyof Settings)[]).filter((k) => JSON.stringify(found.settings[k]) !== JSON.stringify(now[k]));
  if (differs.length > 0) {
    throw new RefusedError(`the results already there were made under other conditions, and mixing them would make the comparison worthless:\n${differs.map((k) => `  ${k}: then ${JSON.stringify(found.settings[k])}, now ${JSON.stringify(now[k])}`).join("\n")}\nGo back to the same conditions, or start again with another --out.`);
  }
  const keys = found.rows.map(keyOf);
  if (new Set(keys).size !== keys.length) throw new RefusedError("the results file holds a run twice");
  return [...found.rows];
}

export async function saveResults(out: string, file: ResultsFile, report: string): Promise<void> {
  await mkdir(out, { recursive: true });
  const rows = file.rows.map((r) => (r.note === null ? r : { ...r, note: redactText(r.note) }));
  await writeAtomic(join(out, FILE), `${JSON.stringify({ ...file, rows }, null, 1)}\n`);
  await writeAtomic(join(out, "report.md"), redactText(report));
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: unknown }).code === "EPERM";
  }
};
export interface Running {
  readonly pid: number;
  /** The run in progress, so that what it started can be stopped after this program was killed. */
  readonly token: string | null;
  readonly root: string;
}
/** Marks `out` as in use. Refuses when another run of the test is using it; returns the mark a killed one left behind. */
export async function claim(out: string, root: string): Promise<Running | null> {
  await mkdir(out, { recursive: true });
  const path = join(out, "running.json");
  const old = await readFile(path, "utf8").then((t) => JSON.parse(t) as Running, () => null);
  if (old !== null && old.pid !== process.pid && alive(old.pid)) throw new RefusedError(`another run of the test (process ${String(old.pid)}) is using ${out}`);
  await mark(out, { pid: process.pid, token: null, root });
  return old;
}
export const mark = (out: string, r: Running): Promise<void> => writeFile(join(out, "running.json"), JSON.stringify(r));
export const release = (out: string): Promise<void> => rm(join(out, "running.json"), { force: true });
