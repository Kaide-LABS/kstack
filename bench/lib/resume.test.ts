// Tests of saving results after every run, --resume, and the marking of runs that ended in an error. Fake mode only: no model is called.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareRuns, renderComparison } from "./compare.ts";
import { assertNoPartialResults, loadResumable, ResumeError, settingsDifferences, writeAtomic, writeResults } from "./results.ts";
import type { BenchSettings, ResultsFile } from "./results.ts";
import { buildReport, runBench } from "./runner.ts";
import type { BenchOptions } from "./runner.ts";
import { renderTable } from "./table.ts";
import { BENCH_DIR, loadAllTasks } from "./tasks.ts";
import type { RunRow, TaskDef, Variant } from "./types.ts";

const SETTINGS: BenchSettings = {
  mode: "fake",
  providers: null,
  seats: 1,
  model: null,
  tasks: ["slug", "wordcount"],
  repeats: 1,
  timeout_min: 60,
  research: false,
  premortem: false,
  overlap_review: false,
  part_reviewers: false,
  fake_profile: "typical",
  seed: "bench-1",
};

function row(task: string, variant: Variant, o: Partial<RunRow> = {}): RunRow {
  return {
    task,
    variant,
    repeat: 0,
    source: "fake",
    build_wall_ms: 100_000,
    total_wall_ms: 130_000,
    tokens: 100_000,
    token_source: "reported",
    turns: 3,
    parallel_engaged: variant === "swarm",
    tests_pass: 6,
    tests_fail: 0,
    checks: [{ name: "c1", pass: true }],
    osa_run_id: null,
    error: null,
    ...o,
  };
}

async function inTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "osa-bench-resume-")));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const readJson = async (dir: string): Promise<ResultsFile> => JSON.parse(await readFile(join(dir, "results.json"), "utf8")) as ResultsFile;

function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "NODE_TEST_CONTEXT") env[k] = v;
  return env;
}

function runCli(args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [join(BENCH_DIR, "run.ts"), ...args], { env: cleanEnv(), timeout: 120_000, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ code: err === null ? 0 : typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1, stdout, stderr });
    });
  });
}

/** Starts the CLI and kills it with SIGKILL as soon as `results.json` holds at least `rows` runs. */
async function runAndKill(args: readonly string[], dir: string, rows: number): Promise<void> {
  const child = spawn(process.execPath, [join(BENCH_DIR, "run.ts"), ...args], { env: cleanEnv(), stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  let stderr = "";
  child.stderr?.on("data", (c: Buffer) => {
    stderr += c.toString();
  });
  let ended = false;
  const exited = new Promise<void>((resolve) =>
    child.once("exit", () => {
      ended = true;
      resolve();
    }),
  );
  const deadline = Date.now() + 60_000;
  for (;;) {
    // Whether the benchmark had ended is read BEFORE results.json: once it has ended the file cannot change, so the count read after it is final
    // and the message cannot name a stale number.
    const gone = ended;
    let saved = 0;
    try {
      saved = (JSON.parse(await readFile(join(dir, "results.json"), "utf8")) as ResultsFile).rows.length;
    } catch {
      // not there yet
    }
    if (saved >= rows) break;
    // A benchmark that ended before it saved enough runs will never save more: say why now, instead of after a minute of waiting.
    if (gone || Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error(`the benchmark ${gone ? "ended" : "never saved"} ${String(rows)} runs to results.json (${String(saved)} saved); its stderr: ${stderr.slice(-2000)}`);
    }
    // Not a tight loop: every read opens results.json, and on Windows a reader can hold the benchmark's rename of a new copy off.
    await new Promise((r) => setTimeout(r, 50));
  }
  child.kill("SIGKILL");
  await exited;
}

const baseOptions = (tasks: TaskDef[], more: Partial<BenchOptions> = {}): BenchOptions => ({ mode: "fake", tasks, repeats: 1, seed: "t", fakeProfile: "typical", providers: null, timeoutMs: 60_000, ...more });

/** Saves after every run, the way bench/run.ts does. */
const saver = (dir: string, planned: number) => async (rows: readonly RunRow[], progress: { done: number; planned: number }): Promise<void> => {
  assert.equal(progress.planned, planned);
  await writeResults(dir, rows, buildReport(rows, "t", ["n"], progress), SETTINGS, progress);
};

// ---- saving after every run

test("writeAtomic leaves the old file whole when it fails, and no temporary file behind", async () => {
  await inTempDir(async (dir) => {
    const file = join(dir, "x.json");
    await writeAtomic(file, "one");
    assert.equal(await readFile(file, "utf8"), "one");
    await writeAtomic(file, "two");
    assert.equal(await readFile(file, "utf8"), "two");
    const blocked = join(dir, "blocked");
    await mkdir(blocked);
    await assert.rejects(writeAtomic(blocked, "x"), "renaming a file over a folder fails");
    assert.deepEqual((await readdir(dir)).sort(), ["blocked", "x.json"], "the failed write removed its temporary file");
  });
});

test("writeResults redacts a secret in a run's error text, keeps the file valid and the run readable by --resume, and changes nothing else in the row", async () => {
  await inTempDir(async (dir) => {
    const key = "sk-ant-api03-" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v2W3x4Y5z6";
    const rows = [row("slug", "sequential"), row("slug", "swarm", { error: `osa exited 1: request failed for token=${key}`, osa_run_id: "3fa85f64-5717-4562-b3fc-2c963f66afa6" })];
    const progress = { done: 2, planned: 2 };
    await writeResults(dir, rows, buildReport(rows, "t", [], progress), { ...SETTINGS, tasks: ["slug"] }, progress);
    const text = await readFile(join(dir, "results.json"), "utf8");
    assert.ok(!text.includes(key), "the key is not on disk");
    assert.ok(!(await readFile(join(dir, "results.md"), "utf8")).includes(key));
    const parsed = JSON.parse(text) as { rows: RunRow[] };
    assert.match(parsed.rows[1]?.error ?? "", /^osa exited 1: request failed for /);
    assert.match(parsed.rows[1]?.error ?? "", /\[redacted:/);
    assert.deepEqual({ ...parsed.rows[1], error: null }, { ...rows[1], error: null }, "the run id and the numbers are as they were");
    const resumed = await loadResumable(dir, { ...SETTINGS, tasks: ["slug"] });
    assert.equal(resumed.failed, 1, "a redacted error still counts as an error");
  });
});

test("an injected failure of the runner part-way leaves a readable partial report that says it is partial", async () => {
  const tasks = (await loadAllTasks()).filter((t) => ["slug", "wordcount"].includes(t.id));
  await inTempDir(async (dir) => {
    let calls = 0;
    const failing = async (o: BenchOptions, t: TaskDef, v: Variant, r: number): Promise<RunRow> => {
      calls++;
      if (calls === 3) throw new Error("injected runner failure");
      return row(t.id, v, { repeat: r });
    };
    await assert.rejects(runBench(baseOptions(tasks, { runOne: failing, onRun: saver(dir, 4) })), /injected runner failure/);
    const saved = await readJson(dir);
    assert.deepEqual(saved.status, { complete: false, runs_done: 2, runs_planned: 4 });
    assert.deepEqual(saved.rows.map((r) => `${r.task}/${r.variant}`), ["slug/sequential", "slug/swarm"]);
    assert.deepEqual(saved.settings, SETTINGS);
    const md = await readFile(join(dir, "results.md"), "utf8");
    assert.match(md, /PARTIAL REPORT: 2 of 4 runs done/);
    assert.match(md, /OVERALL NOT FINAL: 2 of 4 runs done/);
    assert.doesNotMatch(md, /^OVERALL (PASS|FAIL|INCONCLUSIVE)/m, "no final verdict");
    assert.doesNotMatch(md, /^(PASS|FAIL) /m, "no threshold verdict without the 'so far' label");
    assert.match(md, /so far PASS/);
    assert.deepEqual((await readdir(dir)).sort(), ["results.json", "results.md"], "no temporary files");
  });
});

test("every run, successful or failed, is saved as soon as it ends", async () => {
  const tasks = (await loadAllTasks()).filter((t) => t.id === "wordcount");
  await inTempDir(async (dir) => {
    const seen: number[] = [];
    const save = saver(dir, 4);
    const rows = await runBench(
      baseOptions(tasks, {
        repeats: 2,
        runOne: async (_o, t, v, r) => row(t.id, v, { repeat: r, ...(r === 0 && v === "swarm" ? { error: "boom", build_wall_ms: null } : {}) }),
        onRun: async (r, p) => {
          await save(r, p);
          const onDisk = await readJson(dir);
          seen.push(onDisk.rows.length);
          assert.equal(onDisk.status.complete, p.done === p.planned);
        },
      }),
    );
    assert.deepEqual(seen, [1, 2, 3, 4]);
    assert.equal(rows.length, 4);
    const last = await readJson(dir);
    assert.equal(last.status.complete, true);
    assert.equal(last.rows.find((r) => r.error === "boom")?.variant, "swarm", "the failed run is in the file");
  });
});

test("a complete report has its verdict and no partial banner", () => {
  const rows = [0, 1].flatMap((repeat) => [row("a", "sequential", { repeat }), row("a", "swarm", { repeat, build_wall_ms: 60_000 })]);
  const final = buildReport(rows, "t", [], { done: 4, planned: 4 });
  assert.match(final.markdown, /OVERALL PASS/);
  assert.doesNotMatch(final.markdown, /PARTIAL/);
  assert.match(buildReport(rows, "t", [], { done: 4, planned: 8 }).markdown, /PARTIAL REPORT: 4 of 8/);
});

// ---- runs that ended in an error

test("errored runs are counted per variant and flagged, without changing any number", () => {
  const clean = [row("a", "sequential"), row("a", "swarm", { build_wall_ms: 60_000 })];
  const withError = [row("a", "sequential", { error: "osa exited 1: x" }), row("a", "swarm", { build_wall_ms: 60_000, error: "osa exited 1: y" }), row("b", "sequential"), row("b", "swarm")];
  const base = compareRuns(clean);
  const c = compareRuns(withError);
  assert.equal(c.tasks[0]?.seqWallMs, base.tasks[0]?.seqWallMs, "the median still includes the errored run");
  assert.equal(c.tasks[0]?.swarmWallMs, 60_000);
  assert.equal(c.tasks[0]?.runs, 1);
  assert.deepEqual([c.erroredSequential, c.erroredSwarm], [1, 1]);
  assert.deepEqual([c.tasks[0]?.erroredSequential, c.tasks[0]?.erroredSwarm, c.tasks[1]?.erroredSequential, c.tasks[1]?.erroredSwarm], [1, 1, 0, 0]);
  assert.equal(base.erroredSequential + base.erroredSwarm, 0);
  const text = renderComparison(c);
  assert.match(text, /errored runs seq\/swarm/);
  assert.match(text, /\| a \| 1 \|.* \| 1\/1 \|$/m);
  assert.match(text, /WARNING 2 run\(s\) ended in an error \(sequential 1, swarm 1\)/);
  assert.match(text, /OVERALL \w+ \(WITH ERRORED RUNS: sequential 1, swarm 1\)/);
  assert.doesNotMatch(renderComparison(base), /ERRORED|WARNING/);
});

test("an errored run's numbers carry an (error) mark in the runs table; numbers that are missing stay n/a", () => {
  const lines = renderTable([row("a", "sequential", { error: "boom" }), row("a", "swarm", { error: "boom", build_wall_ms: null, tokens: null, token_source: "none" }), row("b", "sequential")]).split("\n");
  assert.match(lines[2] as string, /\| 100\.0 \(error\) \| 130\.0 \(error\) \| 100000 \(error\) \|.*\| boom \|$/);
  assert.match(lines[3] as string, /\| n\/a \| 130\.0 \(error\) \| n\/a \|/);
  assert.doesNotMatch(lines[4] as string, /error/);
});

test("a pass that includes an errored run is marked, in the partial and the final text", () => {
  const rows = [row("a", "sequential"), row("a", "swarm", { build_wall_ms: 60_000, error: "x" }), row("a", "sequential", { repeat: 1 }), row("a", "swarm", { repeat: 1, build_wall_ms: 60_000 })];
  const c = compareRuns(rows);
  assert.equal(c.overall, "PASS", "the verdict itself is unchanged");
  assert.match(renderComparison(c, { done: 4, planned: 4 }), /OVERALL PASS \(WITH ERRORED RUNS/);
  assert.match(renderComparison(c, { done: 4, planned: 6 }), /OVERALL NOT FINAL: 4 of 6 runs done \(WITH ERRORED RUNS/);
});

// ---- resume

test("settings that change what is measured are compared; a difference is named", () => {
  assert.deepEqual(settingsDifferences(SETTINGS, { ...SETTINGS }), []);
  const changes: Partial<BenchSettings>[] = [
    { mode: "real" },
    { providers: ["codex-cli", "claude-code"] },
    { seats: 2 },
    { model: "m" },
    { tasks: ["slug"] },
    { repeats: 3 },
    { timeout_min: 90 },
    { research: true },
    { premortem: true },
    { overlap_review: true },
    { part_reviewers: true },
    { fake_profile: "defect" },
    { seed: "other" },
  ];
  for (const change of changes) {
    const key = Object.keys(change)[0] as string;
    const diff = settingsDifferences(SETTINGS, { ...SETTINGS, ...change });
    assert.equal(diff.length, 1, key);
    assert.match(diff[0] as string, new RegExp(`^${key}: recorded`));
  }
});

test("resume reads finished runs, keeps a failed run as failed, and runs only the missing ones", async () => {
  const tasks = (await loadAllTasks()).filter((t) => ["slug", "wordcount"].includes(t.id));
  await inTempDir(async (dir) => {
    let calls = 0;
    await assert.rejects(
      runBench(
        baseOptions(tasks, {
          onRun: saver(dir, 4),
          runOne: async (_o, t, v, r) => {
            if (++calls === 3) throw new Error("stopped");
            return row(t.id, v, { repeat: r, osa_run_id: `first-${String(calls)}`, ...(calls === 2 ? { error: "boom", build_wall_ms: null } : {}) });
          },
        }),
      ),
      /stopped/,
    );
    const resumed = await loadResumable(dir, SETTINGS);
    assert.equal(resumed.rows.length, 2);
    assert.equal(resumed.failed, 1);
    const ran: string[] = [];
    const rows = await runBench(
      baseOptions(tasks, {
        doneRows: resumed.rows,
        onRun: saver(dir, 4),
        runOne: async (_o, t, v, r) => {
          ran.push(`${t.id}/${v}`);
          return row(t.id, v, { repeat: r, osa_run_id: "second" });
        },
      }),
    );
    assert.deepEqual(ran, ["wordcount/sequential", "wordcount/swarm"], "the two recorded runs, the failed one included, were not run again");
    assert.deepEqual(rows.map((r) => r.osa_run_id), ["first-1", "first-2", "second", "second"]);
    assert.equal(rows[1]?.error, "boom");
    const saved = await readJson(dir);
    assert.deepEqual(saved.status, { complete: true, runs_done: 4, runs_planned: 4 });
  });
});

test("resume with nothing recorded starts from the beginning; with everything recorded runs nothing", async () => {
  await inTempDir(async (dir) => {
    assert.deepEqual((await loadResumable(dir, SETTINGS)).rows, []);
    const tasks = (await loadAllTasks()).filter((t) => t.id === "slug");
    const settings = { ...SETTINGS, tasks: ["slug"] };
    const rows = [row("slug", "sequential"), row("slug", "swarm")];
    await writeResults(dir, rows, buildReport(rows, "t", [], { done: 2, planned: 2 }), settings, { done: 2, planned: 2 });
    const again = await loadResumable(dir, settings);
    let calls = 0;
    const out = await runBench(baseOptions(tasks, { doneRows: again.rows, runOne: async () => (calls++, row("slug", "sequential")) }));
    assert.equal(calls, 0);
    assert.equal(out.length, 2);
  });
});

test("resume refuses changed settings, unreadable files, files without settings, and runs outside the plan, and touches nothing", async () => {
  await inTempDir(async (dir) => {
    const rows = [row("slug", "sequential"), row("slug", "swarm")];
    await writeResults(dir, rows, buildReport(rows, "t", [], { done: 2, planned: 4 }), SETTINGS, { done: 2, planned: 4 });
    const before = await readFile(join(dir, "results.json"), "utf8");
    await assert.rejects(loadResumable(dir, { ...SETTINGS, repeats: 2 }), (e: unknown) => e instanceof ResumeError && /different settings[\s\S]*repeats: recorded 1, now 2/.test(e.message));
    await assert.rejects(loadResumable(dir, { ...SETTINGS, mode: "real", providers: ["codex-cli", "claude-code"] }), /mode: recorded "fake", now "real"[\s\S]*providers/);
    await writeFile(join(dir, "results.json"), JSON.stringify({ schema_version: 1, rows }), "utf8");
    await assert.rejects(loadResumable(dir, SETTINGS), /no recorded settings/);
    await writeFile(join(dir, "results.json"), "{ half a fi", "utf8");
    await assert.rejects(loadResumable(dir, SETTINGS), /not valid JSON/);
    assert.equal(await readFile(join(dir, "results.json"), "utf8"), "{ half a fi", "an unreadable file is left as it is");
    await writeFile(join(dir, "results.json"), JSON.stringify({ schema_version: 1, settings: SETTINGS, status: { complete: false, runs_done: 1, runs_planned: 4 }, rows: [row("other", "swarm")] }), "utf8");
    await assert.rejects(loadResumable(dir, SETTINGS), /not in this plan/);
    await writeFile(join(dir, "results.json"), before, "utf8");
    assert.equal((await loadResumable(dir, SETTINGS)).rows.length, 2);
  });
});

test("a start without --resume refuses an out folder that holds a partial report", async () => {
  await inTempDir(async (dir) => {
    await assertNoPartialResults(dir);
    const rows = [row("slug", "sequential")];
    await writeResults(dir, rows, buildReport(rows, "t", [], { done: 1, planned: 4 }), SETTINGS, { done: 1, planned: 4 });
    await assert.rejects(assertNoPartialResults(dir), /partial report \(1 of 4 runs done\)[\s\S]*--resume/);
    await writeResults(dir, rows, buildReport(rows, "t", [], { done: 4, planned: 4 }), SETTINGS, { done: 4, planned: 4 });
    await assertNoPartialResults(dir);
  });
});

// ---- the command line, with a real kill

test("kill the benchmark part-way: the partial report is readable, --resume finishes only the missing runs and keeps a failed run as failed", async () => {
  await inTempDir(async (dir) => {
    const args = ["--tasks", "slug,wordcount", "--repeats", "4", "--out", dir];
    await runAndKill(args, dir, 2);
    const partial = await readJson(dir);
    assert.equal(partial.status.complete, false);
    assert.ok(partial.rows.length >= 2 && partial.rows.length < 16, `killed part-way, with ${String(partial.rows.length)} of 16 runs saved`);
    assert.equal(partial.status.runs_planned, 16);
    assert.equal(partial.status.runs_done, partial.rows.length);
    const md = await readFile(join(dir, "results.md"), "utf8");
    assert.match(md, new RegExp(`PARTIAL REPORT: \\d+ of 16 runs done`));
    assert.doesNotMatch(md, /^OVERALL (PASS|FAIL|INCONCLUSIVE)/m);
    // The report tool reads a partial file too, and does not call it a pass.
    const rep = await new Promise<{ code: number; stdout: string }>((resolve) => {
      execFile(process.execPath, [join(BENCH_DIR, "report.ts"), join(dir, "results.json")], { env: cleanEnv() }, (err, stdout) => resolve({ code: err === null ? 0 : 1, stdout }));
    });
    assert.equal(rep.code, 1);
    assert.match(rep.stdout, /OVERALL NOT FINAL/);

    // A start without --resume must not bury the unfinished work; a start with other settings must not mix runs.
    const plain = await runCli(args);
    assert.equal(plain.code, 2);
    assert.match(plain.stderr, /partial report[\s\S]*--resume/);
    const other = await runCli([...args, "--seed", "other", "--resume"]);
    assert.equal(other.code, 2);
    assert.match(other.stderr, /different settings[\s\S]*seed/);
    assert.deepEqual((await readJson(dir)).rows, partial.rows, "refusals changed nothing");

    // Mark the first saved run as failed, as a real failed run would be, and leave a stale temporary file from the kill.
    const edited = { ...partial, rows: partial.rows.map((r, i) => (i === 0 ? { ...r, error: "osa exited 1: boom" } : r)) };
    await writeFile(join(dir, "results.json"), JSON.stringify(edited, null, 2), "utf8");
    await writeFile(join(dir, ".results.json.99999.tmp"), "{ half", "utf8");

    const resumed = await runCli([...args, "--resume"]);
    assert.equal(resumed.code, 1, "a run ended in an error, so this is not a clean pass");
    assert.match(resumed.stderr, new RegExp(`--resume: keeping ${String(partial.rows.length)} finished run\\(s\\).*1 of them failed and stay as failed`));
    const ran = resumed.stderr.split("\n").filter((l) => l.startsWith("running ")).length;
    assert.equal(ran, 16 - partial.rows.length, "only the missing runs ran");
    const final = await readJson(dir);
    assert.deepEqual(final.status, { complete: true, runs_done: 16, runs_planned: 16 });
    assert.equal(final.rows.length, 16);
    assert.deepEqual(final.rows.slice(0, partial.rows.length).map((r) => r.osa_run_id), partial.rows.map((r) => r.osa_run_id), "finished runs were kept, not redone");
    assert.equal(final.rows[0]?.error, "osa exited 1: boom", "the failed run stayed failed");
    assert.equal(new Set(final.rows.map((r) => `${r.task}|${r.variant}|${String(r.repeat)}`)).size, 16, "no run twice");
    const finalMd = await readFile(join(dir, "results.md"), "utf8");
    assert.doesNotMatch(finalMd, /PARTIAL/);
    assert.match(finalMd, /OVERALL \w+ \(WITH ERRORED RUNS: sequential 1, swarm 0\)/);
    assert.deepEqual((await readdir(dir)).sort(), ["results.json", "results.md"], "the stale temporary file was removed");
  });
});

test("--resume on a folder with no results starts normally; a clean run exits 0 and a finished folder resumes to the same result", async () => {
  await inTempDir(async (dir) => {
    const args = ["--tasks", "wordcount", "--repeats", "2", "--out", dir, "--resume"];
    const first = await runCli(args);
    assert.equal(first.code, 0, first.stderr);
    assert.match(first.stderr, /no recorded runs/);
    const saved = await readJson(dir);
    const second = await runCli(args);
    assert.equal(second.code, 0, second.stderr);
    assert.doesNotMatch(second.stderr, /^running /m, "nothing was left to run");
    assert.deepEqual((await readJson(dir)).rows, saved.rows);
    assert.match(await readFile(join(dir, "results.md"), "utf8"), /OVERALL PASS/);
  });
});
