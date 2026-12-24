import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultCancel, makeKillTree, watchForCancel } from "./control.ts";
import type { CancelDeps, ExecFileFn } from "./control.ts";
import { makeFakeRun } from "./fixtures.test-helper.ts";

const sink = (): { write(c: string): void; text(): string } => {
  let s = "";
  return { write: (c) => void (s += c), text: () => s };
};

function recordingExec(): { exec: ExecFileFn; calls: { file: string; args: readonly string[] }[] } {
  const calls: { file: string; args: readonly string[] }[] = [];
  return { calls, exec: (file, args) => (calls.push({ file, args }), Promise.resolve("")) };
}

test("Windows kill uses taskkill with /PID, the pid, /T and /F as separate arguments", async () => {
  const r = recordingExec();
  const kill = makeKillTree({ platform: "win32", exec: r.exec, kill: () => assert.fail("no signal on Windows"), isAlive: () => true, sleep: async () => undefined, posixGraceMs: 5000 });
  assert.equal(await kill(4242), true);
  assert.deepEqual(r.calls, [{ file: "taskkill", args: ["/PID", "4242", "/T", "/F"] }]);
});

test("POSIX kill sends SIGTERM, then SIGKILL after the grace when the pid is still alive", async () => {
  const signals: string[] = [];
  const sleeps: number[] = [];
  const kill = makeKillTree({
    platform: "linux",
    exec: () => assert.fail("no exec on POSIX"),
    kill: (pid, sig) => void signals.push(`${pid}:${sig}`),
    isAlive: () => true,
    sleep: async (ms) => void sleeps.push(ms),
    posixGraceMs: 5000,
  });
  assert.equal(await kill(7), true);
  assert.deepEqual(signals, ["7:SIGTERM", "7:SIGKILL"]);
  assert.deepEqual(sleeps, [5000]);
});

test("POSIX kill sends no SIGKILL when SIGTERM was enough; a failing kill returns false", async () => {
  const signals: string[] = [];
  const ok = makeKillTree({ platform: "darwin", exec: () => assert.fail(), kill: (_p, s) => void signals.push(s), isAlive: () => false, sleep: async () => undefined, posixGraceMs: 1 });
  assert.equal(await ok(7), true);
  assert.deepEqual(signals, ["SIGTERM"]);
  const bad = makeKillTree({ platform: "linux", exec: () => assert.fail(), kill: () => { throw new Error("EPERM"); }, isAlive: () => true, sleep: async () => undefined, posixGraceMs: 1 });
  assert.equal(await bad(7), false);
});

function cancelDeps(runsDir: string, over: Partial<CancelDeps> & { kills?: number[] }): CancelDeps {
  let t = 0;
  const kills = over.kills ?? [];
  return {
    runsDir,
    graceMs: 50,
    pollIntervalMs: 5,
    isAlive: () => true,
    processName: async () => "node.exe",
    killTree: async (pid) => (kills.push(pid), true),
    hostName: () => "test-host",
    now: () => (t += 10),
    ...over,
  };
}

test("a pid whose name lacks node is not killed; returns 1", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  const kills: number[] = [];
  const err = sink();
  assert.equal(await defaultCancel(run.runId, 99, cancelDeps(run.runsDir, { kills, processName: async () => "explorer.exe" }), err), 1);
  assert.deepEqual(kills, []);
  assert.match(err.text(), /not a node process/);
});

test("a node pid still alive after the grace is killed; returns 0", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  const kills: number[] = [];
  assert.equal(await defaultCancel(run.runId, 99, cancelDeps(run.runsDir, { kills }), sink()), 0);
  assert.deepEqual(kills, [99]);
});

test("a failed kill returns 1", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  assert.equal(await defaultCancel(run.runId, 99, cancelDeps(run.runsDir, { killTree: async () => false }), sink()), 1);
});

test("a dead pid returns 0 without a kill", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  const kills: number[] = [];
  const err = sink();
  assert.equal(await defaultCancel(run.runId, 99, cancelDeps(run.runsDir, { kills, isAlive: () => false }), err), 0);
  assert.deepEqual(kills, []);
  assert.match(err.text(), /already ended/);
});

test("a cancelled final state within the grace returns 0 without a kill; a completed one returns 1", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  const kills: number[] = [];
  await writeFile(join(run.folder, "cli-result.json"), JSON.stringify({ finished_at: "2026-01-01T00:00:00Z", report: null, error: null, cancelled: true }), "utf8");
  assert.equal(await defaultCancel(run.runId, 99, cancelDeps(run.runsDir, { kills }), sink()), 0);
  await writeFile(join(run.folder, "cli-result.json"), JSON.stringify({ finished_at: "2026-01-01T00:00:00Z", report: { ok: true }, error: null, cancelled: false }), "utf8");
  const err = sink();
  assert.equal(await defaultCancel(run.runId, 99, cancelDeps(run.runsDir, { kills }), err), 1);
  assert.match(err.text(), /finished before the cancel/);
  assert.deepEqual(kills, []);
});

test("watchForCancel aborts within two poll intervals after the request appears and ignores another id", async (t) => {
  const run = await makeFakeRun();
  const abort = new AbortController();
  const w = watchForCancel(run.runsDir, run.runId, abort, 40);
  t.after(async () => {
    w.stop();
    await run.cleanup();
  });
  await writeFile(join(run.folder, "cancel-request.json"), JSON.stringify({ runId: "someone-else", requestedAt: "x" }), "utf8");
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(abort.signal.aborted, false);
  await writeFile(join(run.folder, "cancel-request.json"), JSON.stringify({ runId: run.runId, requestedAt: "x" }), "utf8");
  const start = Date.now();
  while (!abort.signal.aborted && Date.now() - start < 1000) await new Promise((r) => setTimeout(r, 5));
  assert.equal(abort.signal.aborted, true);
  assert.ok(Date.now() - start <= 2 * 40 + 30, `aborted after ${Date.now() - start} ms`);
});
