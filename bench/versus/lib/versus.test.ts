// The whole path with a pretend claude: fresh folders, the recording wrapper, all four arms, grading, saving, stopping and going on, and the real KStack
// program once in each of its two arms. No model is called and nothing outside temporary folders is written.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "../../../src/verify/build-stamp.ts";
import { PRETEND_CLAUDE } from "./pretend.ts";
import type { World } from "./pretend.ts";
import { processesOf } from "./process.ts";
import { loadResults } from "./results.ts";
import type { ResultsFile } from "./results.ts";
import { runArm } from "./run-arm.ts";
import { VERSUS_DIR, canaryOf, loadTasks, writeSolution } from "./tasks.ts";
import type { Arm, Row, Task } from "./types.ts";
import { runVersus } from "./versus.ts";
import type { VersusOptions, VersusResult } from "./versus.ts";
import { prepareShared } from "./workspace.ts";

const linux = process.platform === "linux" ? {} : { skip: "the runner is for Linux" };
let dir = "";
let split: Task;
const home = process.env["HOME"];

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "vs-e2e-"));
  await mkdir(join(dir, "home"));
  process.env["HOME"] = join(dir, "home"); // KStack keeps an index of its runs in the home folder
  split = (await loadTasks()).find((t) => t.id === "split") as Task;
});
after(async () => {
  if (home === undefined) delete process.env["HOME"];
  else process.env["HOME"] = home;
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const go = (name: string, world: World, extra: Partial<VersusOptions> = {}, limitMs?: number): Promise<VersusResult> =>
  runVersus({ out: join(dir, name, "out"), root: join(dir, name, "w"), tasks: [split], repeats: 1, seed: "t", claude: PRETEND_CLAUDE, claudeVersion: "pretend", mizanDir: null, pretend: { world, realKstack: false, ...(limitMs === undefined ? {} : { limitMs }) }, say: () => undefined, ...extra });
const byArm = (f: ResultsFile, arm: Arm): Row => f.rows.find((r) => r.arm === arm) as Row;

test("all four arms: every session is counted, the raw output is kept, the folders are gone", linux, async () => {
  const { file, report } = await go("all", "kstack-wins");
  assert.equal(file.status.complete, true);
  assert.deepEqual(["plain", "plain-review", "kstack", "kstack-swarm"].map((a) => byArm(file, a as Arm).sessions.length), [1, 2, 5, 5]);
  assert.deepEqual(byArm(file, "plain-review").sessions.map((s) => s.role), ["plain", "review"]);
  assert.equal(byArm(file, "kstack").cost_usd, 1.25);
  assert.equal(byArm(file, "kstack").tokens.output, 45_000);
  assert.equal(byArm(file, "kstack").score, 1);
  assert.ok(byArm(file, "plain").score < 1);
  assert.ok(byArm(file, "kstack").lines.added > 50);
  assert.match(report, /PRETEND RUN/);
  assert.match(report, /NO FINAL ANSWER YET/);
  const raw = join(dir, "all", "out", "raw", "split-1-plain");
  assert.ok((await readFile(join(raw, "changes.patch"), "utf8")).includes("split.js"));
  assert.equal((await readdir(join(raw, "transcripts"))).length, 1);
  assert.deepEqual((await readdir(join(dir, "all", "w"))).filter((n) => /^[0-9a-f]{12}$/.test(n)), []);
  assert.ok(!existsSync(join(dir, "all", "out", "running.json")));
});

test("what goes wrong is a failure with a score of 0, and nothing is left running", linux, async () => {
  const { file } = await go("trouble", "trouble", {}, 4000);
  assert.equal(byArm(file, "plain").outcome, "crashed");
  assert.equal(byArm(file, "kstack").outcome, "timeout");
  assert.equal(byArm(file, "plain-review").outcome, "saw-checks");
  assert.equal(byArm(file, "plain-review").score, 0);
  assert.equal(byArm(file, "plain-review").score_as_left, 1);
  assert.equal(byArm(file, "kstack-swarm").outcome, "finished");
  const cut = byArm(file, "kstack").sessions.at(-1);
  assert.equal(cut?.token_source, "transcript", "the killed session is counted from its session file");
  assert.equal(cut?.cost_source, "list");
  assert.equal(byArm(file, "kstack").score, 0);
  const left = await Promise.all((await readdir("/proc")).filter((n) => /^\d+$/.test(n)).map((n) => readFile(`/proc/${n}/environ`, "utf8").catch(() => "")));
  assert.equal(left.filter((e) => e.includes(`CLW_LOG=${join(dir, "trouble")}`)).length, 0);
});

test("a stop between runs loses nothing, and only the missing runs are done afterwards", linux, async () => {
  let n = 0;
  const first = await go("resume", "plain-wins", { afterRun: () => (n += 1) < 2 });
  assert.equal(first.ended, "stopped");
  assert.equal(first.file.rows.length, 2);
  assert.equal(first.file.status.complete, false);
  const again: string[] = [];
  const second = await go("resume", "plain-wins", { afterRun: (r) => (again.push(r.arm), true) });
  assert.equal(again.length, 2);
  assert.deepEqual(second.file.rows.slice(0, 2), first.file.rows);
  assert.equal(second.file.status.complete, true);
  // More repeats later: the plan grows, what is done stays.
  let more = 0;
  assert.equal((await go("resume", "plain-wins", { repeats: 2, afterRun: () => ((more += 1), true) })).file.rows.length, 8);
  assert.equal(more, 4);
  await assert.rejects(go("resume", "plain-wins", { seed: "other" }), /other conditions/);
});

/** Runs the entry point as a person does. */
function cli(args: readonly string[], env: NodeJS.ProcessEnv = {}): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [join(VERSUS_DIR, "run.ts"), ...args], { env: { ...process.env, NODE_TEST_CONTEXT: undefined, ...env } }, (err, stdout, stderr) => resolve({ code: err === null ? 0 : Number((err as { code?: unknown }).code), out: stdout + stderr }));
  });
}

test("real runs need --confirm-spend; the price is shown and nothing is started", linux, async () => {
  // A claude that would betray itself: if anything called it, the marker would exist.
  const bin = join(dir, "bin");
  const marker = join(dir, "called");
  await mkdir(bin);
  await writeFile(join(bin, "claude"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
  const out = join(dir, "spend");
  for (const which of ["--pilot", "--full"]) {
    const r = await cli([which, "--out", out], { PATH: `${bin}:${process.env["PATH"] ?? ""}` });
    assert.equal(r.code, 2);
    assert.match(r.out, /ESTIMATE/);
    assert.match(r.out, /--confirm-spend/);
  }
  assert.ok(!existsSync(marker) && !existsSync(out));
  assert.equal((await cli([])).code, 2);
  assert.match((await cli(["--pretend", "plain-wins", "--work", join(VERSUS_DIR, "x")])).out, /outside this repository/);
});

test("a killed run of the test is cleaned up and done again", linux, async () => {
  const out = join(dir, "killed");
  const args = [join(VERSUS_DIR, "run.ts"), "--pretend", "trouble", "--tasks", "split", "--repeats", "1", "--seed", "t", "--out", out, "--work", join(dir, "killed-w")];
  const child = spawn(process.execPath, args, { env: { ...process.env, NODE_TEST_CONTEXT: undefined }, stdio: "ignore" });
  // Kill it while the hanging arm runs: its limit is an hour, so it stays there.
  let token: string | null = null;
  for (let i = 0; i < 300 && token === null; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const done = (await loadResults(out).catch(() => null))?.rows.map((r) => r.arm) ?? [];
    const running = await readFile(join(out, "running.json"), "utf8").then((t) => JSON.parse(t) as { token: string | null }, () => null);
    if (running?.token != null && (await processesOf(running.token)).length > 1 && !done.includes("kstack") && i > 5) {
      const before = running.token;
      await new Promise((r) => setTimeout(r, 1500));
      if ((await processesOf(before)).length > 1) token = before;
    }
  }
  assert.ok(token !== null, "the hanging run was found");
  const gone = new Promise((r) => child.once("exit", r));
  child.kill("SIGKILL");
  await gone;
  assert.ok((await processesOf(token)).length > 0, "its processes live on after the kill");
  const saved = (await loadResults(out))?.rows.length ?? 0;
  const r = await runVersus({ out, root: join(dir, "killed-w"), tasks: [split], repeats: 1, seed: "t", claude: PRETEND_CLAUDE, claudeVersion: "pretend", mizanDir: null, pretend: { world: "trouble", realKstack: false, limitMs: 3000 }, say: () => undefined });
  assert.equal((await processesOf(token)).length, 0);
  assert.equal(r.file.rows.length, 4);
  assert.ok(saved < 4);
});

/** One arm with its own plan for the pretend claude. */
async function single(name: string, arm: Arm, plan: Record<string, unknown>, realKstack: boolean): Promise<Row> {
  const at = join(dir, name);
  await mkdir(at, { recursive: true });
  if (!existsSync(join(at, "solution"))) await writeSolution(split, "reference", join(at, "solution"), null);
  const file = join(at, `${arm}.json`);
  await writeFile(file, JSON.stringify({ solutions: [join(at, "solution")], behaviour: "ok", cost: 0.01, tokens: { input: 1, output: 2, cache_write: 3, cache_read: 4 }, ...plan }));
  const shared = await prepareShared({ root: join(at, "w"), claude: PRETEND_CLAUDE, mizanDir: null, kstack: realKstack });
  return runArm({ task: split, arm, repeat: 0, shared, limitMs: 90_000, keep: join(at, "keep", arm), checkNames: [], pretend: { env: { CLW_FAKE: file, CLAUDE_CONFIG_DIR: join(at, "claude") }, program: realKstack ? null : join(VERSUS_DIR, "fake", "kstack.mjs"), gradeCache: new Map() } });
}

test("a session that says it failed is a failure, whatever its exit code", linux, async () => {
  const r = await single("soft", "plain", { behaviour: "soft-error" }, false);
  assert.deepEqual([r.outcome, r.score, r.score_as_left], ["crashed", 0, 1]);
});

test("a usage limit pauses the test and is not held against the arm", linux, async () => {
  await assert.rejects(single("limit", "plain", { behaviour: "limit" }, false), /the account cannot go on/);
});

const built = existsSync(join(packageRoot(), "dist", "cli", "main.js"));
const real = !built ? { skip: "KStack is not built (npm run build)" } : linux;

test("the real KStack program, default settings, on the pretend claude", real, async () => {
  const r = await single("real-b", "kstack", {}, true);
  assert.equal(r.outcome, "finished", r.note ?? "");
  assert.equal(r.score, 1);
  assert.equal(r.kstack?.exit_code, 0);
  const roles = r.sessions.map((s) => s.role);
  for (const role of ["intake", "research", "spec", "spec critics", "build", "review", "pre-mortem", "final check"]) assert.ok(roles.includes(role), `${role} is among ${roles.join(", ")}`);
  assert.ok(r.sessions.every((s) => s.asked_model === "claude-sonnet-5-5"), "KStack itself asks for the test's model on every seat");
  assert.ok(r.lines.paperwork_added > 0);
});

test("the real KStack program with the swarm: two builders in their own copies, one result", real, async () => {
  const r = await single("real-c", "kstack-swarm", {}, true);
  assert.equal(r.outcome, "finished", r.note ?? "");
  assert.equal(r.score, 1);
  assert.equal(r.kstack?.parts_made, 2);
});

test("nothing an arm can see leads to the hidden checks", linux, async () => {
  const shared = await prepareShared({ root: join(dir, "blind"), claude: "/usr/bin/true", mizanDir: null, kstack: built });
  const { newRun } = await import("./workspace.ts");
  const place = await newRun(split, "kstack-swarm", shared);
  const outside = Object.entries(place.env).filter(([k, v]) => k.startsWith("CLW_") || k.startsWith("OSA_") || k === "PATH" || k === "PWD" ? (v ?? "").includes("versus") : false);
  assert.deepEqual(outside, []);
  const canary = await canaryOf(split);
  for (const f of await readdir(join(dir, "blind"), { recursive: true, withFileTypes: true })) {
    if (!f.isFile() || f.parentPath.includes("node_modules")) continue;
    assert.ok(!(await readFile(join(f.parentPath, f.name), "utf8")).includes(canary), f.name);
    assert.notEqual(f.name, "checks.mjs");
  }
});
