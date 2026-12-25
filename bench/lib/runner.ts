// Runs the benchmark: for each task and repeat, the sequential build and then the swarm build (interleaved so machine load spreads over both),
// reads each run's record, evaluates the result, and returns the rows.

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderId } from "../../src/domain/run.ts";
import { compareRuns, renderComparison } from "./compare.ts";
import type { Comparison, Progress } from "./compare.ts";
import { isPartial } from "./compare.ts";
import { planKeys, runKey } from "./results.ts";
import { runAcceptance, runRepoTests } from "./evaluate.ts";
import { fakeBuild } from "./fake.ts";
import type { FakeProfile } from "./fake.ts";
import { collectRun } from "./measure.ts";
import { realBuild } from "./real.ts";
import type { BenchLayers } from "./real.ts";
import { failedByModule, hasPartData, renderTable } from "./table.ts";
import type { RunRow, TaskDef, Variant } from "./types.ts";

export interface BenchOptions {
  readonly mode: "fake" | "real";
  readonly tasks: readonly TaskDef[];
  readonly repeats: number;
  readonly seed: string;
  readonly fakeProfile: FakeProfile;
  readonly providers: readonly [ProviderId, ProviderId] | null;
  readonly timeoutMs: number;
  /** Real mode only: stages around the build that stay on. Default: none (build layer only). */
  readonly layers?: BenchLayers;
  /** Fake mode only: how many parts the fake planner makes in a swarm run (at most the part limit). Lets a test show how the report reads a 1, 2 or 4 part plan. */
  readonly fakeParts?: number;
  readonly onProgress?: (line: string) => void;
  /** Runs finished in an earlier start of the same benchmark (--resume). They are kept as they are and not run again, failed ones included. */
  readonly doneRows?: readonly RunRow[];
  /** Called after every run, with every run finished so far in plan order. results.json and results.md are written from here. */
  readonly onRun?: (rows: readonly RunRow[], progress: Progress) => Promise<void>;
  /** Replaces the executor of one run. For tests that need the runner itself to fail; real use leaves it out. */
  readonly runOne?: (o: BenchOptions, task: TaskDef, variant: Variant, repeat: number) => Promise<RunRow>;
}

/** The first line of the first non-empty string in `list`, cut to 300 characters, or null. */
function firstProblem(list: unknown): string | null {
  if (!Array.isArray(list)) return null;
  for (const item of list) {
    if (typeof item === "string" && item.trim() !== "") return item.trim().split("\n")[0]?.slice(0, 300) ?? null;
  }
  return null;
}

/**
 * The real cause of a failed real-mode run, from the run folder's cli-result.json, or null when there is none to read. The first line of the report's
 * `problems` (or of the build report's) comes first, because that is why the run stopped; the top-level `error` and stderr often hold only a provider
 * warning (a Kiro pricing note, for one) that says nothing about the failure.
 */
export async function cliResultError(repoDir: string): Promise<string | null> {
  try {
    const runsDir = join(repoDir, ".osa", "runs");
    for (const id of (await readdir(runsDir)).sort().reverse()) {
      try {
        const rec = JSON.parse(await readFile(join(runsDir, id, "cli-result.json"), "utf8")) as { error?: unknown; report?: { problems?: unknown; build?: { problems?: unknown } | null } | null };
        const problem = firstProblem(rec.report?.problems) ?? firstProblem(rec.report?.build?.problems);
        if (problem !== null) return problem;
        if (typeof rec.error === "string" && rec.error.trim() !== "") return rec.error.trim().split("\n")[0]?.slice(0, 300) ?? null;
      } catch {
        continue;
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function oneRun(o: BenchOptions, task: TaskDef, variant: Variant, repeat: number): Promise<RunRow> {
  let repoDir = "";
  let error: string | null = null;
  try {
    if (o.mode === "fake") {
      repoDir = await mkdtemp(join(tmpdir(), `osa-bench-${task.id}-${variant}-`));
      await fakeBuild({ task, variant, repeat, profile: o.fakeProfile, seed: o.seed, repoDir, ...(o.layers?.maxParts !== undefined ? { maxParts: o.layers.maxParts } : {}), ...(o.fakeParts !== undefined ? { fakeParts: o.fakeParts } : {}) });
    } else {
      if (o.providers === null) throw new Error("real mode needs two providers");
      const r = await realBuild(task, variant, o.providers, o.timeoutMs, o.layers);
      repoDir = r.repoDir;
      if (r.exitCode !== 0) {
        const cause = (await cliResultError(r.repoDir)) ?? (r.stderr.trim() === "" ? null : (r.stderr.trim().split("\n").pop() ?? null));
        error = `osa exited ${String(r.exitCode)}${cause === null ? "" : `: ${cause}`}`;
      }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  const collected = repoDir === "" ? null : await collectRun(repoDir);
  if (collected === null && error === null) error = "no measurement record found";
  const checks = repoDir === "" ? [] : ((await runAcceptance(task, repoDir)) ?? []);
  const tests = repoDir === "" ? { pass: 0, fail: 0 } : await runRepoTests(repoDir);
  const row: RunRow = {
    task: task.id,
    variant,
    repeat,
    source: o.mode,
    build_wall_ms: collected?.measured.build_wall_ms ?? null,
    build_started: collected?.measured.build_started ?? false,
    total_wall_ms: collected?.measured.total_wall_ms ?? null,
    tokens: collected?.tokens.tokens ?? null,
    token_source: collected?.tokens.source ?? "none",
    turns: collected?.measured.turns ?? 0,
    parallel_engaged: collected === null ? false : collected.measured.parallel_engaged,
    tests_pass: tests.pass,
    tests_fail: tests.fail,
    checks,
    osa_run_id: collected?.measured.osa_run_id ?? null,
    error,
    ...(task.expectMaxParts !== undefined ? { expect_max_parts: task.expectMaxParts } : {}),
    // Only a benchmark started with --max-parts records how the build was split; without it a row is exactly what it was before.
    // A run that left no measurement record died before it built anything: it records no parts at all (never "made 0"), so it cannot read as a planner decision.
    ...(o.layers?.maxParts !== undefined ? (collected === null ? { max_parts: o.layers.maxParts } : { parts_made: collected.partInfo.parts_made, builders_overlapped: collected.partInfo.builders_overlapped, builders_clock: "harness" as const, max_parts: o.layers.maxParts }) : {}),
  };
  // Fake folders are scratch; real ones are kept, so a person can look at what the agents built.
  if (o.mode === "fake" && repoDir !== "") await rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return row;
}

export async function runBench(o: BenchOptions): Promise<RunRow[]> {
  const plan = planKeys(o.tasks.map((t) => t.id), o.repeats);
  const done = new Map<string, RunRow>((o.doneRows ?? []).map((r) => [runKey(r.task, r.variant, r.repeat), r]));
  const inPlanOrder = (): RunRow[] => plan.flatMap((p) => done.get(p.key) ?? []);
  const execute = o.runOne ?? oneRun;
  for (const p of plan) {
    if (done.has(p.key)) continue;
    const task = o.tasks.find((t) => t.id === p.task);
    if (task === undefined) throw new Error(`task ${p.task} is not loaded`);
    o.onProgress?.(`${p.task} ${p.variant} run ${String(p.repeat + 1)}/${String(o.repeats)} (${String(done.size + 1)} of ${String(plan.length)})`);
    done.set(p.key, await execute(o, task, p.variant, p.repeat));
    await o.onRun?.(inPlanOrder(), { done: done.size, planned: plan.length });
  }
  return inPlanOrder();
}

export interface BenchReport {
  readonly comparison: Comparison;
  readonly markdown: string;
}

export function buildReport(rows: readonly RunRow[], title: string, notes: readonly string[], progress?: Progress): BenchReport {
  const comparison = compareRuns(rows);
  const partial = isPartial(progress) ? progress : null;
  const banner = partial === null ? [] : [`**PARTIAL REPORT: ${String(partial.done)} of ${String(partial.planned)} runs done.** The benchmark has not finished (or was stopped). Nothing here is a final PASS or FAIL. Continue it with the same options plus --resume.`, ""];
  // Failed checks by module appear only in a benchmark started with --max-parts, and only when something failed; other reports are unchanged.
  const byModule = hasPartData(rows) ? failedByModule(rows) : [];
  const moduleSection = byModule.length === 0 ? [] : ["## Failed checks by module", "", ...byModule, ""];
  const markdown = [`# ${title}`, "", ...banner, ...notes.map((n) => `- ${n}`), "", "## Runs", "", renderTable(rows), "", "## Comparison against the objectives", "", "```", renderComparison(comparison, progress), "```", "", ...moduleSection].join("\n");
  return { comparison, markdown };
}
