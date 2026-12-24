// Runs the cells of a stage one after the other and keeps everything on disk, so that a stop at any moment loses at most the run in progress.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../../lib/results.ts";
import { redactText } from "../../../src/util/redact.ts";
import type { JudgedDocument } from "./blind.ts";
import { callsUsd, readCalls } from "./calls.ts";
import { makePlan, OutsideTrouble, runCell } from "./cell.ts";
import type { Engine } from "./cell.ts";
import { checklistOf, UNSTATED_DIR } from "./data.ts";
import type { TestData } from "./data.ts";
import type { PlannedCell } from "./estimate.ts";
import { shuffled } from "./grade.ts";
import { judge } from "./judge.ts";
import { cellsOf } from "./plan.ts";
import type { Stage } from "./plan.ts";
import { checkProof, loadProof } from "./proof.ts";
import type { ProofResult } from "./proof.ts";
import { buildReport } from "./report.ts";
import type { CellKey, CellRow, Grade, RequestDef } from "./types.ts";
import { blockId, cellId } from "./types.ts";
import { pinnedFiles } from "./workspace.ts";

/** Everything that must be the same for two starts to belong to one test. */
export interface Settings {
  readonly mode: "fake" | "real";
  readonly model: string;
  readonly seed: string;
  readonly fakeProfile: string | null;
  /** Hash of the requests, the checklists, the proof specs, the prompts and the product code. A change to any of them starts a new test. */
  readonly contentHash: string;
}

/** Files of this folder that only present results; changing them does not change what was measured. */
const PRESENTATION = new Set(["report.ts", "estimate.ts", "human.ts", "simulate.ts", "score.ts", "plan.ts", "runner.ts"]);

export function contentHash(repoRoot: string = join(UNSTATED_DIR, "..", "..")): string {
  const files: string[] = [];
  const walk = (dir: string, keep: (name: string) => boolean): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name), keep);
      else if (keep(e.name)) files.push(join(dir, e.name));
    }
  };
  walk(join(repoRoot, "src"), (n) => n.endsWith(".ts") && !n.endsWith(".test.ts"));
  walk(join(UNSTATED_DIR, "lib"), (n) => n.endsWith(".ts") && !n.endsWith(".test.ts") && !PRESENTATION.has(n));
  walk(join(UNSTATED_DIR, "checklists"), () => true);
  walk(join(UNSTATED_DIR, "proof"), () => true);
  files.push(join(UNSTATED_DIR, "requests.json"));
  const h = createHash("sha256");
  for (const f of files.sort()) h.update(f.slice(repoRoot.length)).update("\0").update(readFileSync(f)).update("\0");
  return h.digest("hex");
}

/** A stop that is not a fault: the runner can be started again with --resume and goes on where it was. */
export class Paused extends Error {}
export class UsageError extends Error {}

export interface RunOptions {
  readonly stage: Stage;
  readonly engine: Engine;
  readonly data: TestData;
  readonly out: string;
  readonly seed: string;
  readonly resume: boolean;
  /** Where to clone a pinned repository from, when not from its public address. */
  readonly repoFrom?: Readonly<Record<string, string>>;
  readonly stopAfterUsd?: number;
  /** How long to wait for a usage limit to clear, in hours, before stopping. */
  readonly limitWaitHours: number;
  readonly log: (line: string) => void;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Tests only: a part of the stage. */
  readonly only?: (c: PlannedCell) => boolean;
}

const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T;

/** What is on disk: finished runs, grades and judged documents. */
export function loadResults(out: string): { rows: CellRow[]; grades: Grade[]; docs: Map<string, JudgedDocument>; proof: ProofResult | null; settings: Settings | null } {
  const rows: CellRow[] = [];
  const docs = new Map<string, JudgedDocument>();
  const cells = join(out, "cells");
  for (const name of existsSync(cells) ? readdirSync(cells).sort() : []) {
    if (!existsSync(join(cells, name, "row.json"))) continue;
    const row = readJson<CellRow>(join(cells, name, "row.json"));
    rows.push(row);
    if (existsSync(join(cells, name, "judged.json"))) docs.set(cellId(row), readJson<JudgedDocument>(join(cells, name, "judged.json")));
  }
  const gradeDir = join(out, "grades");
  const grades = (existsSync(gradeDir) ? readdirSync(gradeDir) : []).filter((n) => n.endsWith(".json")).sort().map((n) => readJson<Grade>(join(gradeDir, n)));
  return {
    rows,
    docs,
    grades: grades.filter((g) => !g.key.startsWith("proof-")),
    proof: existsSync(join(out, "proof.json")) ? readJson<ProofResult>(join(out, "proof.json")) : null,
    settings: existsSync(join(out, "settings.json")) ? readJson<Settings>(join(out, "settings.json")) : null,
  };
}

/** Writes report.json and report.md from what is on disk. */
export async function writeReport(out: string, data: TestData, planned: readonly CellKey[]): Promise<string> {
  const { rows, grades, proof, settings } = loadResults(out);
  const human = existsSync(join(out, "human.json")) ? readJson<{ answered: number; share: number | null; judgeTooStrict: number; judgeTooKind: number }>(join(out, "human.json")) : null;
  const wastedUsd = existsSync(join(out, "discarded")) ? readdirSync(join(out, "discarded")).reduce((n, d) => n + callsUsd(readCalls(join(out, "discarded", d, "calls"))), 0) : 0;
  const planDir = join(out, "plans");
  const planUsd = existsSync(planDir) ? readdirSync(planDir).reduce((n, d) => n + (existsSync(join(planDir, d, "plan.json")) ? readJson<{ usd: number }>(join(planDir, d, "plan.json")).usd : 0), 0) : 0;
  const { json, markdown } = buildReport({ rows, grades, data, planned, proof, human, mode: settings?.mode ?? "fake", fakeProfile: settings?.fakeProfile ?? null, model: settings?.model ?? "", wastedUsd, planUsd });
  await writeAtomic(join(out, "report.json"), `${JSON.stringify(json, null, 2)}\n`);
  await writeAtomic(join(out, "report.md"), redactText(markdown));
  return markdown;
}

function lock(out: string): () => void {
  const file = join(out, "runner.pid");
  try {
    writeFileSync(file, String(process.pid), { flag: "wx" });
  } catch {
    const pid = Number(readFileSync(file, "utf8"));
    let alive = pid !== process.pid;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    if (alive) throw new UsageError(`another runner (process ${String(pid)}) is already working in ${out}`);
    writeFileSync(file, String(process.pid));
  }
  return () => rmSync(file, { force: true });
}

/** The runs in order, cut where the block changes. The third debater's runs come back to earlier blocks, as groups of their own. Pure. */
export function blocksOf(cells: readonly PlannedCell[]): PlannedCell[][] {
  const out: PlannedCell[][] = [];
  for (const c of cells) {
    const last = out[out.length - 1];
    if (last !== undefined && blockId(last[0] as PlannedCell) === blockId(c)) last.push(c);
    else out.push([c]);
  }
  return out;
}

export async function runStage(o: RunOptions): Promise<{ readonly planned: PlannedCell[]; readonly markdown: string }> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  mkdirSync(o.out, { recursive: true });
  const settings: Settings = { mode: o.engine.mode, model: o.engine.model, seed: o.seed, fakeProfile: o.engine.mode === "fake" ? o.engine.fake.profile : null, contentHash: contentHash() };
  const before = loadResults(o.out);
  if (before.settings !== null) {
    if (!o.resume) throw new UsageError(`${o.out} already holds a test. Add --resume to go on with it, or name another --out.`);
    const differ = (Object.keys(settings) as (keyof Settings)[]).filter((k) => settings[k] !== before.settings?.[k]);
    if (differ.length > 0) throw new UsageError(`${o.out} was started with something else (${differ.map((k) => (k === "contentHash" ? "the requests, checklists, prompts or product code" : k)).join(", ")}); results from the two must not be mixed. Go back to the commit it was started from, or name another --out.`);
  }
  const unlock = lock(o.out);
  try {
    writeFileSync(join(o.out, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
    const planned = cellsOf(o.stage, o.data, o.seed).filter(o.only ?? (() => true));
    const request = (id: string): RequestDef => o.data.requests.find((r) => r.id === id) as RequestDef;
    const checklist = (id: string) => checklistOf(o.data, id);

    /** Stops between two pieces of work when asked to; nothing is lost. */
    const checkStop = (): void => {
      if (existsSync(join(o.out, "STOP"))) {
        rmSync(join(o.out, "STOP"), { force: true });
        throw new Paused("a file named STOP was found.");
      }
      if (o.stopAfterUsd !== undefined) {
        const now = loadResults(o.out);
        const spent = now.rows.reduce((n, r) => n + r.usd, 0) + now.grades.reduce((n, g) => n + g.usd, 0);
        if (spent >= o.stopAfterUsd) throw new Paused(`$${spent.toFixed(2)} at list price is spent, and --stop-after-usd is ${String(o.stopAfterUsd)}.`);
      }
    };

    /** Does one piece of work; waits and repeats it when something outside the test got in the way. The spoilt attempt is kept under discarded/, never counted. */
    const withPatience = async <T>(what: string, folder: string, work: (attempt: number) => Promise<T>): Promise<T> => {
      let waitedMs = 0;
      let drops = 0;
      let leaks = 0;
      for (let attempt = 1; ; attempt++) {
        checkStop();
        try {
          return await work(attempt);
        } catch (err) {
          if (!(err instanceof OutsideTrouble)) throw err;
          if (existsSync(folder)) {
            mkdirSync(join(o.out, "discarded"), { recursive: true });
            renameSync(folder, join(o.out, "discarded", `${what}-${String(Date.now())}`));
          }
          o.log(`${what}: thrown away, ${err.message}`);
          if (err.kind === "leak" && ++leaks < 2) continue;
          if (err.kind === "network" && ++drops <= 10) {
            await sleep(120_000);
            continue;
          }
          if (err.kind === "limit" && waitedMs < o.limitWaitHours * 3_600_000) {
            waitedMs += 1_800_000;
            o.log("waiting 30 minutes for the usage limit to clear");
            await sleep(1_800_000);
            continue;
          }
          throw new Paused(err.message);
        }
      }
    };

    // ---- first: can this judge be trusted? ----
    if (before.proof?.ok !== true) {
      const specs = loadProof();
      const grades: Grade[] = [];
      for (const s of specs) {
        for (const pass of [1, 2] as const) {
          const key = `proof-${s.name}`;
          const calls = join(o.out, "judge-calls", `${key}-p${String(pass)}`, "calls");
          o.log(`checking the judge: ${s.name}, pass ${String(pass)}`);
          grades.push(await withPatience(`${key}-p${String(pass)}`, join(calls, ".."), () => judge({ engine: o.engine, request: request(s.request), checklist: checklist(s.request), doc: s.doc, key, pass, seed: o.seed, callsDir: calls })));
        }
      }
      const result = checkProof(specs, grades, checklist);
      writeFileSync(join(o.out, "proof.json"), `${JSON.stringify(result, null, 2)}\n`);
      for (const l of result.lines) o.log(l);
      if (!result.ok) throw new Error("the judge failed its proof on the hand-written specs, so nothing else was started. See proof.json and judge-calls/.");
    }

    const trees = new Map<string, string>();
    const treeOf = async (r: RequestDef): Promise<string | null> => {
      if (r.start === "empty") return null;
      const repo = o.data.repos[r.start];
      if (repo === undefined) throw new Error(`unknown repository ${r.start}`);
      if (!trees.has(r.start)) trees.set(r.start, await pinnedFiles(r.start, repo, join(o.out, "repos"), o.repoFrom?.[r.start]));
      return trees.get(r.start) as string;
    };
    const forbidden = [UNSTATED_DIR, "bench/unstated", o.out, ".claude/projects"];
    /** What selfcheck may spend on its draft: what the two debaters spent on the same plan, else their average so far, else three times one writer. */
    const targetFor = (c: PlannedCell): number => {
      const rows = loadResults(o.out).rows.filter((r) => r.status === "ok");
      const talks = rows.filter((r) => r.arm === "talk2" && !r.fellBack);
      const own = talks.find((r) => r.request === c.request && r.repeat === c.repeat);
      if (own !== undefined) return own.draftUsd;
      if (talks.length > 0) return talks.reduce((n, r) => n + r.draftUsd, 0) / talks.length;
      return 3 * (rows.find((r) => r.arm === "one" && r.request === c.request && r.repeat === c.repeat)?.draftUsd ?? 0.25);
    };

    for (const cells of blocksOf(planned)) {
      const b = blockId(cells[0] as PlannedCell);
      const r = request((cells[0] as PlannedCell).request);
      const tree = await treeOf(r);
      const planDir = join(o.out, "plans", b);
      if (!existsSync(join(planDir, "plan.json"))) {
        o.log(`${b}: making the shared plan`);
        await withPatience(`${b}-plan`, planDir, () => makePlan({ engine: o.engine, request: r, repeat: (cells[0] as PlannedCell).repeat, tree, runId: randomUUID(), outDir: planDir }));
      }
      for (const c of cells) {
        const id = cellId(c);
        const outDir = join(o.out, "cells", id);
        if (existsSync(join(outDir, "row.json"))) continue;
        o.log(`${id}: writing the spec (${String(loadResults(o.out).rows.length + 1)} of ${String(planned.length)})`);
        const row = await withPatience(id, outDir, (attempts) => runCell({ engine: o.engine, request: r, key: { request: c.request, repeat: c.repeat, arm: c.arm }, tree, planDir, outDir, targetUsd: targetFor(c), attempts, forbidden }));
        o.log(`${id}: ${row.status}${row.fellBack ? " (fell back to one writer)" : ""}, ${(row.wallMs / 60_000).toFixed(1)} min, $${row.usd.toFixed(2)}${row.error === null ? "" : `, ${row.error}`}`);
        await writeReport(o.out, o.data, planned);
      }
      // The specs of a block are judged together, in an order that says nothing, once all of them exist.
      const { rows, docs } = loadResults(o.out);
      const jobs = rows.filter((x) => blockId(x) === b && x.status === "ok").flatMap((x) => ([1, 2] as const).map((pass) => ({ key: cellId(x), pass })));
      for (const { key, pass } of shuffled(jobs, `${o.seed}|judge|${b}`)) {
        const file = join(o.out, "grades", `${key}-p${String(pass)}.json`);
        if (existsSync(file)) continue;
        const doc = docs.get(key);
        if (doc === undefined) throw new Error(`no judged document for ${key}`);
        const calls = join(o.out, "judge-calls", `${key}-p${String(pass)}`, "calls");
        const g = await withPatience(`${key}-p${String(pass)}`, join(calls, ".."), () => judge({ engine: o.engine, request: r, checklist: checklist(r.id), doc, key, pass, seed: o.seed, callsDir: calls }));
        mkdirSync(join(o.out, "grades"), { recursive: true });
        await writeAtomic(file, `${JSON.stringify(g, null, 1)}\n`);
      }
      o.log(`${b}: judged`);
      await writeReport(o.out, o.data, planned);
    }
    return { planned, markdown: await writeReport(o.out, o.data, planned) };
  } finally {
    unlock();
  }
}
