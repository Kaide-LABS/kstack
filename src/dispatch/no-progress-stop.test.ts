// The no-progress windows of the build-turn watchdog (providers.turnBusyChildMs, providers.turnChildChurnMs). A turn whose only sign of life is its child
// processes (using CPU, or starting and ending commands) is stopped after the window, with the process group and the descendants killed; real progress
// (a file change, a commit, output) keeps it alive; a window of 0 is off and restores the earlier behaviour. The process table is scripted (fake children
// with scripted CPU time) except in the last tests, which run a real busy process under a real `ps`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProcessStop } from "../domain/run.ts";
import { resolveNoProgressWindows } from "../domain/turn-limits.ts";
import { runCancelScope, runProcess } from "../util/exec.ts";
import type { ActivityProbe } from "../util/exec.ts";
import type { ProcessRow } from "../util/process-tree.ts";
import { fileChangeProbe, processTreeProbe } from "./activity.ts";
import { describeStop } from "./failure-kind.ts";
import { fakeEnv, grandchildForever, initRepo, loadScale, printEvery, silentAfterHello, STRETCHED_TEST_MS, writeFilesEvery, writeScript } from "./fake-provider-kit.test.ts";

const POLL_MS = 50;
const ROOT = 100;

async function withTmp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "osa-no-progress-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

type Child = { pid: number; cpuMs?: number };

/** The process-tree probe over a scripted table: the children of the real provider pid are `children(ms since the start)`. */
function fakeTreeProbe(children: (elapsedMs: number) => readonly Child[]): ActivityProbe {
  const startedAt = Date.now();
  let provider = 0;
  const inner = processTreeProbe(() =>
    Promise.resolve({ rows: [{ pid: provider, ppid: 1 } as ProcessRow, ...children(Date.now() - startedAt).map((c) => ({ pid: c.pid, ppid: provider, ...(c.cpuMs !== undefined ? { cpuMs: c.cpuMs } : {}) }))] }),
  );
  return {
    kind: "child_process",
    sample(c) {
      provider = c.pid ?? 0;
      return inner.sample(c);
    },
    summary: () => inner.summary?.() ?? null,
  };
}

function run(o: { script: string; cwd: string; stallMs: number; ceilingMs: number; busyChildMs?: number; churnChildMs?: number; probes: readonly ActivityProbe[] }) {
  return runProcess({
    command: process.execPath,
    args: [o.script],
    cwd: o.cwd,
    env: fakeEnv(),
    timeoutMs: o.ceilingMs,
    activity: {
      stallMs: o.stallMs,
      pollMs: POLL_MS,
      probes: o.probes,
      ...(o.busyChildMs !== undefined ? { busyChildMs: o.busyChildMs } : {}),
      ...(o.churnChildMs !== undefined ? { churnChildMs: o.churnChildMs } : {}),
    },
  });
}

/** One command that burns 5 cores' worth of CPU for as long as the provider lives: the busy loop of the benchmark hang. */
const BUSY_CHILD = (elapsed: number): readonly Child[] => [{ pid: 9001, cpuMs: Math.floor(elapsed * 5) }];

test("windows: absent is the default, 0 is off (left out), and a window is never shorter than the stall window", () => {
  assert.deepEqual(resolveNoProgressWindows({ stallMs: 600_000 }), { busyChildMs: 2_400_000, churnChildMs: 3_600_000 });
  assert.deepEqual(resolveNoProgressWindows({ stallMs: 600_000, busyChildMs: 0, churnChildMs: 0 }), {});
  assert.deepEqual(resolveNoProgressWindows({ stallMs: 600_000, busyChildMs: 0 }), { churnChildMs: 3_600_000 });
  assert.deepEqual(resolveNoProgressWindows({ stallMs: 600_000, busyChildMs: 1000, churnChildMs: 5000 }), { busyChildMs: 600_000, churnChildMs: 600_000 });
  assert.deepEqual(resolveNoProgressWindows({ stallMs: 1000, busyChildMs: 1_200_000, churnChildMs: 1_500_000 }), { busyChildMs: 1_200_000, churnChildMs: 1_500_000 });
});

test("a CPU-busy child with no file change, commit or output is stopped after the window, long before the ceiling, and the message says why", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale({ git: true });
  await withTmp(async (dir) => {
    const repo = join(dir, "repo");
    await mkdir(repo);
    await initRepo(repo);
    const script = await writeScript(dir, "silent.mjs", silentAfterHello(120_000));
    const stallMs = 300 * k;
    const busyChildMs = 1200 * k;
    const ceilingMs = 60_000 * k;
    const raw = await run({ script, cwd: repo, stallMs, ceilingMs, busyChildMs, probes: [fileChangeProbe(repo), fakeTreeProbe(BUSY_CHILD)] });
    const stop = raw.stop as ProcessStop;
    assert.equal(stop.reason, "stall", JSON.stringify(stop));
    assert.equal(raw.timedOut, true);
    assert.equal(stop.noProgress?.cause, "cpu");
    assert.equal(stop.noProgress?.setting, "providers.turnBusyChildMs");
    assert.equal(stop.noProgress?.windowMs, busyChildMs);
    assert.ok((stop.noProgress?.sinceMs ?? 0) >= busyChildMs, `silent for ${String(stop.noProgress?.sinceMs)} ms`);
    assert.equal(stop.noProgress?.lastProgress?.kind, "output", "the greeting was the last real progress");
    assert.ok(stop.stoppedAt - stop.startedAt < ceilingMs / 4, "stopped long before the ceiling");
    assert.equal(stop.idleChildMs, undefined, "this is not the idle-child rule");
    const text = describeStop(stop);
    assert.match(text, /made no real progress/);
    assert.match(text, /kept using CPU/);
    assert.match(text, /providers\.turnBusyChildMs/);
    assert.match(text, /Last real progress: process output/);
  });
});

test("a busy child with steady file changes is not stopped, however long it runs past the window", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale({ git: true });
  await withTmp(async (dir) => {
    const repo = join(dir, "repo");
    await mkdir(repo);
    await initRepo(repo);
    const stallMs = 400 * k;
    const busyChildMs = 700 * k;
    const total = busyChildMs * 4;
    const script = await writeScript(dir, "writer.mjs", writeFilesEvery(repo, 100 * k, total));
    const raw = await run({ script, cwd: dir, stallMs, ceilingMs: 60_000 * k, busyChildMs, probes: [fileChangeProbe(repo), fakeTreeProbe(BUSY_CHILD)] });
    assert.equal(raw.stop, undefined, JSON.stringify(raw.stop));
    assert.equal(raw.exitCode, 0);
    assert.ok(raw.durationMs > busyChildMs * 3, `it ran ${String(raw.durationMs)} ms, well past the window`);
  });
});

test("a busy child while the turn keeps printing is not stopped either: output is progress", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "print.mjs", `${printEvery(100 * k)}setTimeout(() => process.exit(0), ${String(2800 * k)});\n`);
    const busyChildMs = 600 * k;
    const raw = await run({ script, cwd: dir, stallMs: 400 * k, ceilingMs: 60_000 * k, busyChildMs, probes: [fakeTreeProbe(BUSY_CHILD)] });
    assert.equal(raw.stop, undefined, JSON.stringify(raw.stop));
    assert.ok(raw.durationMs > busyChildMs * 3);
  });
});

test("a command that starts or ends restarts the CPU window, but the churn window still stops a loop that only launches commands", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "silent.mjs", silentAfterHello(120_000));
    const stallMs = 300 * k;
    // A new short command about every 400 ms, none of them using CPU: it looks like `until curl ...; do sleep 1; done`.
    const launching = (elapsed: number): readonly Child[] => [{ pid: 9000 + Math.floor(elapsed / (400 * k)), cpuMs: 0 }];
    const busyOnly = await run({ script, cwd: dir, stallMs, ceilingMs: 5000 * k, busyChildMs: 1000 * k, probes: [fakeTreeProbe(launching)] });
    assert.equal(busyOnly.stop?.reason, "ceiling", "the CPU window alone is restarted by each new command");
    const both = await run({ script, cwd: dir, stallMs, ceilingMs: 60_000 * k, busyChildMs: 1000 * k, churnChildMs: 2000 * k, probes: [fakeTreeProbe(launching)] });
    assert.equal(both.stop?.reason, "stall", JSON.stringify(both.stop));
    assert.equal(both.stop?.noProgress?.cause, "child_activity");
    assert.equal(both.stop?.noProgress?.setting, "providers.turnChildChurnMs");
    assert.match(describeStop(both.stop as ProcessStop), /kept starting and ending commands/);
  });
});

test("both windows off (0 or absent): the busy child holds the turn to the hard ceiling, exactly as before", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "silent.mjs", silentAfterHello(120_000));
    const ceilingMs = 2500 * k;
    for (const windows of [{}, { busyChildMs: 0, churnChildMs: 0 }]) {
      const raw = await run({ script, cwd: dir, stallMs: 300 * k, ceilingMs, ...windows, probes: [fakeTreeProbe(BUSY_CHILD)] });
      assert.equal(raw.stop?.reason, "ceiling", JSON.stringify(raw.stop));
      assert.equal(raw.stop?.noProgress, undefined);
      assert.equal(raw.stop?.idleChildMs, undefined);
    }
  });
});

test("the CPU window off (0) with the churn window on: a child that only uses CPU and starts and ends nothing is kept to the hard ceiling, as before; a launching loop is still stopped", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "silent.mjs", silentAfterHello(120_000));
    const stallMs = 300 * k;
    const cpuOnly = await run({ script, cwd: dir, stallMs, ceilingMs: 3000 * k, busyChildMs: 0, churnChildMs: 1000 * k, probes: [fakeTreeProbe(BUSY_CHILD)] });
    assert.equal(cpuOnly.stop?.reason, "ceiling", JSON.stringify(cpuOnly.stop));
    assert.equal(cpuOnly.stop?.noProgress, undefined);
    const launching = (elapsed: number): readonly Child[] => [{ pid: 9000 + Math.floor(elapsed / (400 * k)), cpuMs: 0 }];
    const loop = await run({ script, cwd: dir, stallMs, ceilingMs: 60_000 * k, busyChildMs: 0, churnChildMs: 1500 * k, probes: [fakeTreeProbe(launching)] });
    assert.equal(loop.stop?.noProgress?.cause, "child_activity", JSON.stringify(loop.stop));
  });
});

test("a probe that is not the process-tree probe and says busy is real progress, whatever the windows", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "silent.mjs", silentAfterHello(2500 * k));
    const other: ActivityProbe = { kind: "session_log", sample: () => Promise.resolve({ busy: true, detail: "log grew" }) };
    const raw = await run({ script, cwd: dir, stallMs: 300 * k, ceilingMs: 60_000 * k, busyChildMs: 500 * k, churnChildMs: 500 * k, probes: [other, fakeTreeProbe(BUSY_CHILD)] });
    assert.equal(raw.stop, undefined, JSON.stringify(raw.stop));
  });
});

test("cancel: aborting the run while a busy child holds the turn stops it at once, with no stop recorded and no retry made by the watchdog", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "silent.mjs", silentAfterHello(120_000));
    const controller = new AbortController();
    const busyChildMs = 20_000 * k;
    const started = Date.now();
    const pending = runCancelScope(controller.signal, () => run({ script, cwd: dir, stallMs: 300 * k, ceilingMs: 60_000 * k, busyChildMs, probes: [fakeTreeProbe(BUSY_CHILD)] }));
    await new Promise((r) => setTimeout(r, 600 * k));
    controller.abort();
    const raw = await pending;
    assert.equal(raw.stop, undefined, "a cancel is not a stall");
    assert.ok(Date.now() - started < busyChildMs / 2, "it did not wait for the window");
  });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Waits for a killed process to stop running. A kill is not instant, and on Linux a dead process whose parent died with it stays listed (state Z)
 * until the machine's first process collects it, which takes about a second in some containers. Returns false if it is still running after 10 s.
 */
async function stopsRunning(pid: number): Promise<boolean> {
  const running = (): boolean => {
    if (!alive(pid)) return false;
    if (process.platform !== "linux") return true;
    try {
      const stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
      return stat[stat.lastIndexOf(")") + 2] !== "Z";
    } catch {
      return false;
    }
  };
  for (const end = Date.now() + 10_000; running(); await new Promise((r) => setTimeout(r, 20))) {
    if (Date.now() >= end) return false;
  }
  return true;
}

/** A provider that starts a real process burning a whole core (a spin loop) and then says nothing: the hang of the benchmark run. */
function spinningGrandchild(pidFile: string): string {
  return [
    `import { spawn } from "node:child_process";`,
    `import { writeFileSync } from "node:fs";`,
    `const c = spawn(process.execPath, ["-e", "for (;;) {}"], { stdio: "ignore", windowsHide: true });`,
    `writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ provider: process.pid, grandchild: c.pid }));`,
    `setInterval(() => {}, 1000);`,
    "",
  ].join("\n");
}

test("real processes: a spinning grandchild is killed with the turn's process group, and an unrelated process is left alone", { timeout: 90_000, skip: process.platform === "win32" }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const pidFile = join(dir, "pids.json");
    // A bystander: its own process, not a descendant of the provider and not in its group. It must outlive the stop.
    const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true });
    const script = await writeScript(dir, "spin.mjs", spinningGrandchild(pidFile));
    let pids: { provider: number; grandchild: number } | undefined;
    try {
      const raw = await runProcess({
        command: process.execPath,
        args: [script],
        cwd: dir,
        env: fakeEnv(),
        timeoutMs: 80_000,
        activity: { stallMs: 2000 * k, pollMs: 250, busyChildMs: 6000 * k, probes: [processTreeProbe()] },
      });
      pids = JSON.parse(await readFile(pidFile, "utf8")) as { provider: number; grandchild: number };
      assert.equal(raw.stop?.reason, "stall", JSON.stringify(raw.stop));
      assert.equal(raw.stop?.noProgress?.cause, "cpu", JSON.stringify(raw.stop));
      assert.ok(raw.stop?.noProgress?.pids.includes(pids.grandchild), "the spinning process is named in the stop");
      assert.equal(await stopsRunning(pids.grandchild), true, "the spinning process was killed");
      assert.equal(await stopsRunning(pids.provider), true, "the provider was killed");
      assert.equal(alive(bystander.pid as number), true, "a process outside the turn's group was not touched");
    } finally {
      if (pids !== undefined && alive(pids.grandchild)) process.kill(pids.grandchild, "SIGKILL");
      bystander.kill("SIGKILL");
    }
  });
});

test("real processes: a long-lived but idle grandchild is not a no-progress stop (the idle-child rule still applies, unchanged)", { timeout: 90_000, skip: process.platform === "win32" }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const pidFile = join(dir, "pids.json");
    const script = await writeScript(dir, "idle.mjs", grandchildForever(pidFile));
    let grandchild = 0;
    try {
      const raw = await runProcess({
        command: process.execPath,
        args: [script],
        cwd: dir,
        env: fakeEnv(),
        timeoutMs: 80_000,
        activity: { stallMs: 1000 * k, pollMs: 250, busyChildMs: 1500 * k, churnChildMs: 60_000, probes: [processTreeProbe()] },
      });
      grandchild = (JSON.parse(await readFile(pidFile, "utf8")) as { grandchild: number }).grandchild;
      assert.equal(raw.stop?.reason, "stall");
      assert.equal(raw.stop?.noProgress, undefined, "an idle child is the idle-child rule's, not a no-progress stop");
      assert.ok((raw.stop?.idleChildMs ?? 0) > 0);
    } finally {
      if (grandchild > 0 && alive(grandchild)) process.kill(grandchild, "SIGKILL");
    }
  });
});
