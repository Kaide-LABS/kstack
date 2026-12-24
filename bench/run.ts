// The benchmark entry point.
//   node bench/run.ts                       fake mode: no model, synthetic numbers, checks the harness (default)
//   node bench/run.ts --mode real --providers codex-cli,claude-code [--confirm-spend]
//                                           real mode: prints an estimate, then refuses to start unless --confirm-spend is given
// Options: --tasks a,b  --repeats N  --out DIR  --seed TEXT  --fake-profile typical|token-heavy|defect|no-engage
//          --usd-per-mtok N  --timeout-min N (per OSA build, default 60; raise it for the larger tasks)  --proof (only the smallest task, once)
//          --fake-parts N (fake mode: how many parts the fake planner makes, 1 to the part limit)
//          --max-parts N (1 to 5: build.parallel.maxParts of the swarm; the part limit is only a limit, the planner may make fewer. Adds the parts columns to the report)
//          --resume (continue the results already in --out: only the missing runs are done, and the settings must match)
// results.json and results.md in --out are rewritten after every run, so a stopped benchmark leaves a readable partial report.
// Larger tasks live in bench/tasks-large and run only when named, e.g. --tasks exprlang.
import { parseArgs } from "node:util";
import { redactText } from "../src/util/redact.ts";
import { join } from "node:path";
import { BENCH_DIR, LARGE_TASKS_DIR, loadAllTasks, smallestTask } from "./lib/tasks.ts";
import { FAKE_PROFILES } from "./lib/fake.ts";
import type { FakeProfile } from "./lib/fake.ts";
import { DEFAULT_USD_PER_MTOK, estimateSpend, parseProviders, renderEstimate } from "./lib/real.ts";
import { MAX_PARTS } from "../src/domain/part-limits.ts";
import { buildReport, runBench } from "./lib/runner.ts";
import { ResumeError, assertNoPartialResults, loadResumable, writeResults } from "./lib/results.ts";
import type { BenchSettings } from "./lib/results.ts";
import type { RunRow } from "./lib/types.ts";

const { values: v } = parseArgs({
  options: {
    mode: { type: "string", default: "fake" },
    tasks: { type: "string" },
    repeats: { type: "string", default: "1" },
    out: { type: "string" },
    seed: { type: "string", default: "bench-1" },
    "fake-profile": { type: "string", default: "typical" },
    providers: { type: "string" },
    "confirm-spend": { type: "boolean", default: false },
    "usd-per-mtok": { type: "string", default: String(DEFAULT_USD_PER_MTOK) },
    "timeout-min": { type: "string", default: "60" },
    proof: { type: "boolean", default: false },
    research: { type: "boolean", default: false },
    premortem: { type: "boolean", default: false },
    "overlap-review": { type: "boolean", default: false },
    "part-reviewers": { type: "boolean", default: false },
    seats: { type: "string", default: "1" },
    "max-parts": { type: "string" },
    "fake-parts": { type: "string" },
    model: { type: "string" },
    resume: { type: "boolean", default: false },
  },
});

function fail(message: string, code = 2): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

const mode = v.mode;
if (mode !== "fake" && mode !== "real") fail("--mode must be fake or real");
const repeats = Number(v.repeats);
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) fail("--repeats must be an integer from 1 to 20");
const profile = v["fake-profile"] as FakeProfile;
if (!FAKE_PROFILES.includes(profile)) fail(`--fake-profile must be one of: ${FAKE_PROFILES.join(", ")}`);

const maxParts = v["max-parts"] === undefined ? undefined : Number(v["max-parts"]);
if (maxParts !== undefined && (!Number.isInteger(maxParts) || maxParts < 1 || maxParts > MAX_PARTS)) fail(`--max-parts must be an integer from 1 to ${String(MAX_PARTS)}`);

const fakeParts = v["fake-parts"] === undefined ? undefined : Number(v["fake-parts"]);
if (fakeParts !== undefined) {
  if (mode !== "fake") fail("--fake-parts only exists in fake mode");
  if (!Number.isInteger(fakeParts) || fakeParts < 1 || fakeParts > (maxParts ?? 2)) fail("--fake-parts must be an integer from 1 to the part limit (--max-parts, default 2)");
}

let tasks = await loadAllTasks();
if (v.tasks !== undefined) {
  const want = v.tasks.split(",").map((s) => s.trim());
  // Ids not among the default tasks may name a task in bench/tasks-large (never run unless asked for by id).
  const large = want.some((id) => !tasks.some((t) => t.id === id)) ? await loadAllTasks(LARGE_TASKS_DIR).catch(() => []) : [];
  const known = [...tasks, ...large];
  const missing = want.filter((id) => !known.some((t) => t.id === id));
  if (missing.length > 0) fail(`unknown task(s): ${missing.join(", ")}; known: ${known.map((t) => t.id).join(", ")}`);
  tasks = known.filter((t) => want.includes(t.id));
}
if (v.proof) tasks = [smallestTask(tasks)];
const runs = v.proof ? 1 : repeats;

let providers: ReturnType<typeof parseProviders> | null = null;
if (mode === "real") {
  const usd = Number(v["usd-per-mtok"]);
  if (!Number.isFinite(usd) || usd <= 0) fail("--usd-per-mtok must be a positive number");
  process.stdout.write(`${renderEstimate(estimateSpend(tasks, runs, usd))}\n`);
  if (!v["confirm-spend"]) fail("Real mode calls paid model providers. Nothing was started. Re-run with --confirm-spend to accept this spend.");
  if (v.providers === undefined) fail("real mode needs --providers <a>,<b> (two providers) or <a> (one provider on both seats: use --seats 2 and --model <name>)");
  try {
    providers = parseProviders(v.providers);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
} else if (v["confirm-spend"] || v.providers !== undefined) {
  process.stderr.write("note: --providers and --confirm-spend are ignored in fake mode\n");
}

const timeoutMin = Number(v["timeout-min"]);
const layers = { research: v.research, premortem: v.premortem, overlapReview: v["overlap-review"], partReviewers: v["part-reviewers"], seats: Number(v.seats), ...(v.model !== undefined ? { providerModel: v.model } : {}), ...(maxParts !== undefined ? { maxParts } : {}) };
const settings: BenchSettings = {
  mode,
  providers,
  seats: layers.seats,
  model: v.model ?? null,
  tasks: tasks.map((t) => t.id),
  repeats: runs,
  timeout_min: timeoutMin,
  research: v.research,
  premortem: v.premortem,
  overlap_review: v["overlap-review"],
  part_reviewers: v["part-reviewers"],
  fake_profile: profile,
  seed: v.seed,
  ...(maxParts !== undefined ? { max_parts: maxParts } : {}),
  ...(fakeParts !== undefined ? { fake_parts: fakeParts } : {}),
};
const out = v.out ?? join(BENCH_DIR, "results", mode);
const planned = tasks.length * runs * 2;

let doneRows: RunRow[] = [];
try {
  if (v.resume) {
    const resumed = await loadResumable(out, settings);
    doneRows = resumed.rows;
    if (doneRows.length === 0) process.stderr.write(`--resume: no recorded runs in ${out}; starting from the beginning\n`);
    else {
      process.stderr.write(`--resume: keeping ${String(doneRows.length)} finished run(s) from ${out}${resumed.failed > 0 ? `, ${String(resumed.failed)} of them failed and stay as failed (they are not redone)` : ""}; ${String(planned - doneRows.length)} of ${String(planned)} left to do\n`);
    }
  } else {
    await assertNoPartialResults(out);
  }
} catch (err) {
  fail(err instanceof ResumeError ? err.message : `cannot read ${out}: ${err instanceof Error ? err.message : String(err)}`);
}

const slotsNote =
  maxParts === undefined
    ? []
    : [
        `Part limit: build.parallel.maxParts is ${String(maxParts)} in both variants (a ceiling: the planner decides how many parts it makes; "parts made" and "builders at once" in the runs table are what happened).` +
          (mode === "real" ? ` providers.pool maxConcurrent is ${String(layers.seats)} per provider.` : ""),
        ...(mode === "real" && maxParts > layers.seats ? [`WARNING: ${String(maxParts)} parts are allowed but each provider runs ${String(layers.seats)} turn(s) at once (--seats), so parts beyond that wait for a free slot and do not overlap. Add --seats ${String(Math.min(maxParts, 4))} (the pool allows at most 4 per provider).`] : []),
      ];
if (mode === "real" && maxParts !== undefined && maxParts > layers.seats) process.stderr.write(`${slotsNote[1] ?? ""}\n`);
const notes0 =
  mode === "fake"
    ? ["FAKE MODE: no model was called. Wall times and tokens are synthetic and say nothing about the swarm; this output only shows the harness works."]
    : [
        `Real providers: ${providers?.join(" + ") ?? ""}. The swarm ran with a benchmark-only gate record written to a temporary file (OSA_PARALLEL_GATE); the real gate (three real runs) was not earned for this build.`,
        `Stages around the build: research ${v.research ? "ON" : "OFF"}, pre-mortem ${v.premortem ? "ON" : "OFF"} (default off: the swarm is a build-layer feature, and the pre-mortem's fix phases run one after another).`,
        `${String(runs)} run(s) per variant per task. Fewer than 3 repeats is not enough for a claim (docs/osa/MEASURING.md).`,
      ];
const notes = [...notes0, ...slotsNote];
const title = mode === "fake" ? "Swarm benchmark (fake mode)" : "Swarm benchmark (real providers)";
const save = async (rows: readonly RunRow[], progress: { done: number; planned: number }): Promise<ReturnType<typeof buildReport>> => {
  const report = buildReport(rows, title, notes, progress);
  await writeResults(out, rows, report, settings, progress);
  return report;
};

let rows: RunRow[];
try {
  rows = await runBench({
    mode,
    tasks,
    repeats: runs,
    seed: v.seed,
    fakeProfile: profile,
    providers,
    timeoutMs: timeoutMin * 60_000,
    layers,
    ...(fakeParts !== undefined ? { fakeParts } : {}),
    doneRows,
    onProgress: (l) => process.stderr.write(`running ${l}\n`),
    onRun: async (r, p) => {
      await save(r, p);
    },
  });
} catch (err) {
  process.stderr.write(`the benchmark stopped: ${redactText(err instanceof Error ? err.message : String(err))}\nRuns finished before this are saved in ${out}; continue with the same options plus --resume.\n`);
  process.exit(1);
}
const report = await save(rows, { done: rows.length, planned });
const errored = report.comparison.erroredSequential + report.comparison.erroredSwarm;
process.stdout.write(`${report.markdown}\nWrote ${join(out, "results.md")} and results.json\n`);
// An overall PASS that includes runs which ended in an error is not a clean pass: exit 1 for it too.
process.exitCode = report.comparison.overall === "PASS" && errored === 0 && rows.length === planned ? 0 : 1;
