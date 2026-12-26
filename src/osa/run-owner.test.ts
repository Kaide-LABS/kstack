import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { forgetOwnedRuns, lookAtRun, OWNER_BEAT_MS, takeRun } from "./run-owner.ts";

const MODULE = new URL("./run-owner.ts", import.meta.url).href;

async function runFolder(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "osa-run-owner-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A process that runs `body` with the module's functions and `folder` in scope, once it has said "ready". */
async function other(t: TestContext, folder: string, body: string): Promise<{ readonly child: ChildProcess; readonly said: () => string }> {
  const code = `const { lookAtRun, takeRun } = await import(${JSON.stringify(MODULE)}); const folder = ${JSON.stringify(folder)}; ${body}`;
  // In a group of its own: a stopped process is ended by the system when the group it shares with the tests has lost its terminal.
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["pipe", "pipe", "inherit"], detached: process.platform !== "win32" });
  t.after(() => child.kill("SIGKILL"));
  let text = "";
  child.stdout?.on("data", (d: Buffer) => (text += d.toString()));
  while (!text.includes("ready")) await Promise.race([once(child.stdout as NodeJS.ReadableStream, "data"), once(child, "exit").then(() => assert.fail(`ended early: ${text}`))]);
  return { child, said: () => text };
}
const HOLD = "await takeRun(folder, await lookAtRun(folder)); console.log('ready'); setInterval(() => {}, 1000);";

/** An owner file as a process of another machine, or an earlier start of this one, leaves it. */
const leftBehind = (folder: string, owner: { pid: number; host: string }): Promise<void> => writeFile(join(folder, "owner.1.json"), JSON.stringify({ ...owner, process: "another", since: "2026-01-01T00:00:00.000Z" }), "utf8");

test("a run is free, then owned, then free again; the number it was looked at with can be used once", async (t) => {
  const folder = await runFolder(t);
  const look = await lookAtRun(folder);
  assert.deepEqual(look, { number: 0, heldBy: null });
  const owner = await takeRun(folder, look);
  assert.ok(owner !== null);
  assert.ok(owner.stillOwns());
  assert.equal((await lookAtRun(folder)).heldBy, "this process");
  await owner.release();
  assert.equal(await takeRun(folder, look), null, "a look from before the first owner is too old, although the run is free");
  assert.deepEqual(await lookAtRun(folder), { number: 1, heldBy: null });
});

test("of many that saw the run free, exactly one gets it", async (t) => {
  const folder = await runFolder(t);
  const look = await lookAtRun(folder);
  const got = (await Promise.all(Array.from({ length: 20 }, () => takeRun(folder, look)))).filter((o) => o !== null);
  assert.equal(got.length, 1);
  await got[0]?.release();
});

test("a living process keeps its run, and a killed one gives it free at once", { timeout: 60_000 }, async (t) => {
  const folder = await runFolder(t);
  const { child } = await other(t, folder, HOLD);
  const seen = await lookAtRun(folder);
  assert.match(seen.heldBy ?? "", new RegExp(`^process ${String(child.pid)} on `));
  child.kill("SIGKILL");
  await once(child, "exit");
  const started = Date.now();
  const free = await lookAtRun(folder);
  assert.equal(free.heldBy, null);
  assert.ok(Date.now() - started < 5_000, "no waiting for a silence");
  const owner = await takeRun(folder, free);
  assert.ok(owner !== null);
  await owner.release();
});

test("an owner whose run folder is removed goes on: its sign of life finds nothing and ends nothing", { timeout: 60_000 }, async (t) => {
  const folder = await runFolder(t);
  // Longer than two beats without the folder, then it gives the run free as usual. An error that nobody catches would end the process before "done".
  const { child, said } = await other(t, folder, "const o = await takeRun(folder, await lookAtRun(folder)); console.log('ready'); setTimeout(async () => { await o.release(); console.log('done', o.stillOwns()); }, 5000); setTimeout(() => {}, 5500);");
  await rm(folder, { recursive: true, force: true });
  assert.deepEqual(await once(child, "close"), [0, null], said());
  assert.match(said(), /done true/);
});

test("a process number that another program uses now does not lock the run", async (t) => {
  const folder = await runFolder(t);
  await leftBehind(folder, { pid: process.ppid, host: hostname() });
  assert.deepEqual(await lookAtRun(folder, 4), { number: 1, heldBy: null });
  let waited = false;
  await lookAtRun(folder, 14, () => (waited = true));
  assert.ok(waited, "a short look does not count as the whole wait");
  await leftBehind(folder, { pid: process.pid, host: hostname() });
  assert.deepEqual(await lookAtRun(folder, 4), { number: 1, heldBy: null }, "nor when it is this process's own number");
});

test("an owner on another machine: gone when it is silent, working when it gives a sign of life", async (t) => {
  const folder = await runFolder(t);
  await leftBehind(folder, { pid: 1, host: "a-machine-that-was-stopped" });
  assert.equal((await lookAtRun(folder, 4)).heldBy, null);
  const looking = lookAtRun(folder);
  setTimeout(() => void utimes(join(folder, "owner.1.json"), new Date(0), new Date(0)).catch(() => undefined), 600);
  assert.match((await looking).heldBy ?? "", /a-machine-that-was-stopped/, "any touch counts, whatever the clock of that machine says");
});

test("a process number of another machine says nothing here: its run is not free because no such process is on this one", async (t) => {
  const folder = await runFolder(t);
  await leftBehind(folder, { pid: 2_147_483_647, host: "another-machine" });
  const touches = setInterval(() => void utimes(join(folder, "owner.1.json"), new Date(), new Date()).catch(() => undefined), 300);
  t.after(() => clearInterval(touches));
  assert.match((await lookAtRun(folder)).heldBy ?? "", /another-machine/);
});

test("a silent owner counts as gone after half a minute, not sooner and not much later; the person is told once that it takes time; a second look does not wait", { timeout: 120_000 }, async (t) => {
  const folder = await runFolder(t);
  await leftBehind(folder, { pid: process.ppid, host: hostname() });
  const started = Date.now();
  const told: number[] = [];
  assert.equal((await lookAtRun(folder, undefined, () => told.push(Date.now() - started))).heldBy, null);
  const took = Date.now() - started;
  assert.ok(took >= 28_000 && took < 90_000, String(took));
  assert.equal(told.length, 1);
  assert.ok((told[0] as number) >= 2_500 && (told[0] as number) < 15_000, String(told[0]));
  const again = Date.now();
  assert.equal((await lookAtRun(folder)).heldBy, null);
  assert.ok(Date.now() - again < 5_000, "the same silence is not waited for twice");
  await utimes(join(folder, "owner.1.json"), new Date(0), new Date(0));
  let waited = false;
  await lookAtRun(folder, 14, () => (waited = true));
  assert.ok(waited, "one that was touched since is waited for anew");
  const touches = setInterval(() => void utimes(join(folder, "owner.1.json"), new Date(), new Date()).catch(() => undefined), 300);
  t.after(() => clearInterval(touches));
  assert.notEqual((await lookAtRun(folder)).heldBy, null, "a sign of life counts again");
});

test("planted owner files with huge or odd numbers lock nothing, however often the run is used", async (t) => {
  for (const planted of [["owner.999999999.json"], ["owner.999999999999999.json"], ["owner.99999999999999999999.json"], ["owner.1000.json"], ["owner.0.json", "owner.0000003.json", "owner.-1.json", "owner.1e9.json"], ["owner.2.json", "owner.1001.json"]]) {
    const folder = await runFolder(t);
    for (const name of planted) await writeFile(join(folder, name), JSON.stringify({ pid: process.ppid, host: hostname(), process: "another", since: "x" }), "utf8");
    let refused = 0;
    for (let use = 0; use < 6; use++) {
      const look = await lookAtRun(folder, 2);
      assert.equal(look.heldBy, null, planted.join());
      const owner = await takeRun(folder, look);
      if (owner === null) refused++;
      else {
        assert.equal((await lookAtRun(folder, 2)).heldBy, "this process", planted.join());
        assert.ok(owner.stillOwns());
      }
      await owner?.release();
    }
    assert.ok(refused <= 1, `${planted.join()}: ${String(refused)} refusals`);
  }
});

test("a file that its killed writer left empty does not lock the run", async (t) => {
  const folder = await runFolder(t);
  await writeFile(join(folder, "owner.1.json"), "", "utf8");
  const look = await lookAtRun(folder, 4);
  assert.deepEqual(look, { number: 1, heldBy: null });
  const owner = await takeRun(folder, look);
  assert.ok(owner !== null);
  await owner.release();
});

test("an owner that was taken for gone finds out, and stops touching the run", { timeout: 60_000 }, async (t) => {
  const folder = await runFolder(t);
  const paused = await takeRun(folder, await lookAtRun(folder));
  assert.ok(paused !== null);
  const next = await takeRun(folder, { number: 1, heldBy: null });
  assert.ok(next !== null);
  for (let i = 0; i < 400 && !paused.lost.aborted; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(paused.lost.aborted, "told at its next beat, without asking");
  assert.equal(paused.stillOwns(), false);
  await paused.release();
  assert.ok(next.stillOwns());
  assert.equal((await lookAtRun(folder)).heldBy, "this process", "its late release does not give the new owner's run free");
  await next.release();
});

test("after a restart the run is free, and nothing but the owner files is written", async (t) => {
  const folder = await runFolder(t);
  await takeRun(folder, await lookAtRun(folder));
  forgetOwnedRuns();
  assert.deepEqual(await lookAtRun(folder), { number: 1, heldBy: null });
  assert.deepEqual(await readdir(folder), ["owner.1.json"]);
  assert.ok(existsSync(join(folder, "owner.1.json")) && OWNER_BEAT_MS < 10_000);
});

/** A process that has the run and says at every moment whether it still does. */
const TELL = "const o = await takeRun(folder, await lookAtRun(folder)); console.log('ready'); setInterval(() => console.log(o.stillOwns() ? 'mine' : 'lost'), 50);";
const NO_PAUSE = { timeout: 90_000, skip: process.platform === "win32" ? "no SIGSTOP on Windows" : false };

test("a paused process keeps its run, is called silent, and goes on when it wakes up", NO_PAUSE, async (t) => {
  const folder = await runFolder(t);
  const { child, said } = await other(t, folder, TELL);
  while (!said().includes("mine")) await once(child.stdout as NodeJS.ReadableStream, "data");
  child.kill("SIGSTOP");
  await new Promise((r) => setTimeout(r, 300));
  const look = await lookAtRun(folder, 4);
  assert.match(look.heldBy ?? "", new RegExp(`^process ${String(child.pid)} on `));
  assert.deepEqual(look.silent, { pid: child.pid });
  const before = said().length;
  child.kill("SIGCONT");
  while (!said().slice(before).includes("mine")) await once(child.stdout as NodeJS.ReadableStream, "data");
  assert.doesNotMatch(said().slice(before), /lost/);
  const awake = await lookAtRun(folder);
  assert.ok(awake.heldBy !== null && awake.silent === undefined);
  child.kill("SIGSTOP");
  await new Promise((r) => setTimeout(r, 300));
  assert.ok((await lookAtRun(folder, 4)).silent !== undefined);
  child.kill("SIGKILL");
  await once(child, "exit");
  assert.equal((await lookAtRun(folder, 4)).heldBy, null, "ended while it was paused: free");
});

/**
 * A look at a silent owner in which the system told when its process began. On a slow Windows machine asking can take longer than it is given; the look then
 * says so (it names the owner file, for the person to decide) and is taken again. Every other answer is returned as it is, to be checked.
 */
async function lookTold(folder: string): Promise<Awaited<ReturnType<typeof lookAtRun>>> {
  let look = await lookAtRun(folder, 2);
  for (let again = 0; again < 4 && look.silent?.file !== undefined; again++) look = await lookAtRun(folder, 2);
  return look;
}

test("a silent process that only has the number of the owner does not hold the run", { timeout: 180_000 }, async (t) => {
  const folder = await runFolder(t);
  const owner = await takeRun(folder, await lookAtRun(folder));
  const mine = JSON.parse(await readFile(join(folder, "owner.1.json"), "utf8")) as { born: string };
  await owner?.release();
  // The parent of this process is alive, and began at another moment.
  await writeFile(join(folder, "owner.1.json"), JSON.stringify({ ...mine, pid: process.ppid, process: "another", born: "1" }), "utf8");
  assert.deepEqual(await lookTold(folder), { number: 1, heldBy: null });
  // This process under the name of another: the same number and the same beginning.
  await writeFile(join(folder, "owner.1.json"), JSON.stringify({ ...mine, process: "another" }), "utf8");
  assert.deepEqual((await lookTold(folder)).silent, { pid: process.pid });
});

test("a paused process that wakes up after its run was taken over is told before it goes on, also when its owner file was deleted and its number used again", NO_PAUSE, async (t) => {
  for (const deleted of [false, true]) {
    const folder = await runFolder(t);
    const { child, said } = await other(t, folder, TELL);
    while (!said().includes("mine")) await once(child.stdout as NodeJS.ReadableStream, "data");
    child.kill("SIGSTOP");
    await new Promise((r) => setTimeout(r, 300));
    // As from another computer, which cannot ask this one whether the process is only paused; or as the person is told to do when nobody can tell.
    if (deleted) await rm(join(folder, "owner.1.json"));
    const owner = await takeRun(folder, { number: deleted ? 0 : 1, heldBy: null });
    assert.ok(owner !== null);
    const before = said().length;
    child.kill("SIGCONT");
    while (!said().slice(before).includes("lost")) await once(child.stdout as NodeJS.ReadableStream, "data");
    assert.doesNotMatch(said().slice(before), /mine/);
    assert.ok(owner.stillOwns());
    await owner.release();
  }
});

test("who takes a number just below a planted one does not have the run", async (t) => {
  const folder = await runFolder(t);
  const planted = JSON.stringify({ pid: 1, host: "elsewhere", process: "another", since: "x" });
  await writeFile(join(folder, "owner.1500.json"), planted, "utf8");
  assert.equal((await lookAtRun(folder, 2)).number, 0, "a number far above the last one is not counted");
  await writeFile(join(folder, "owner.2.json"), planted, "utf8");
  assert.equal(await takeRun(folder, { number: 0, heldBy: null }), null);
});
