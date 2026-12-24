// Edge cases of the build-turn activity watchdog: slow, throwing and failing probes, a stall window above the ceiling, a process that
// exits while a round is in flight, the cancel scope, and probes that never overlap. Windows are stretched by `loadScale()` (1 when idle).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runCancelScope, runProcess } from "./exec.ts";
import { isPidAlive } from "./process-tree.ts";
import type { ActivityProbe } from "./exec.ts";
import { processTreeProbe, sessionLogProbe, sessionLogTargets } from "../dispatch/activity.ts";
import { describeStop } from "../dispatch/failure-kind.ts";
import type { ProcessStop } from "../domain/run.ts";
import { resolveTurnLimits } from "../domain/turn-limits.ts";
import { fakeEnv, grandchildForever, loadScale, silentAfterHello, STRETCHED_TEST_MS, writeScript } from "../dispatch/fake-provider-kit.test.ts";

const POLL_MS = 50;

/**
 * Whether `pid` is a process that can still run. `kill(pid, 0)` also succeeds for a zombie (killed, but not yet collected by its parent), and
 * a killed process whose parent is gone is collected only by init: in a container whose PID 1 does not reap orphans (the cloud sandbox) it stays
 * a zombie for ever, so S4 would report a provider that was killed as alive. A zombie cannot run, so on Linux its state `Z` counts as dead.
 */
function isRunning(pid: number): boolean {
  if (!isPidAlive(pid)) return false;
  if (process.platform !== "linux") return true;
  try {
    const stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return false;
  }
}

async function withTmp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "osa-activity-edge-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function monitored(script: string, cwd: string, probes: readonly ActivityProbe[], stallMs: number, ceilingMs: number) {
  return runProcess({ command: process.execPath, args: [script], cwd, env: fakeEnv(), timeoutMs: ceilingMs, activity: { stallMs, pollMs: POLL_MS, probes } });
}

test("a probe slower than three stall windows that reports busy does not cause a stall", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "s.mjs", silentAfterHello(1800 * k));
    const slow: ActivityProbe = {
      kind: "child_process",
      async sample() {
        await new Promise((r) => setTimeout(r, 1000 * k));
        return { busy: true, detail: "slow but alive" };
      },
    };
    const raw = await monitored(script, dir, [slow], 300 * k, 15_000);
    assert.equal(raw.exitCode, 0);
    assert.equal(raw.stop, undefined);
  });
});

test("throwing and failing probes do not crash the run; a silent fake still stalls and at most 3 errors are listed", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "s.mjs", silentAfterHello(60_000));
    const throwing: ActivityProbe = { kind: "file_change", sample: () => Promise.reject(new Error("boom")) };
    const errors = ["e1", "e2", "e3", "e4"].map((e): ActivityProbe => ({ kind: "session_log", sample: () => Promise.resolve({ error: `probe ${e} failed` }) }));
    const raw = await monitored(script, dir, [throwing, ...errors], 400 * k, 15_000);
    assert.equal(raw.stop?.reason, "stall");
    assert.equal(raw.stop?.probeErrors.length, 3);
    const text = describeStop(raw.stop as NonNullable<typeof raw.stop>);
    assert.match(text, /Some activity checks could not run:/);
    assert.match(text, /boom|probe e1 failed/);
    assert.doesNotMatch(text, /probe e4 failed/);
  });
});

test("a stall window above the ceiling: the ceiling decides, through clamping and directly", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "s.mjs", silentAfterHello(60_000));
    const limits = resolveTurnLimits({ timeoutMs: 800 * k, stallMs: 5000 * k });
    assert.equal(limits.stallMs, 800 * k);
    const [clamped, direct] = await Promise.all([
      monitored(script, dir, [], limits.stallMs, limits.ceilingMs),
      monitored(script, dir, [], 5000 * k, 800 * k),
    ]);
    assert.equal(clamped.stop?.reason, "ceiling");
    assert.equal(direct.stop?.reason, "ceiling");
  });
});

test("a process that exits while a probe round is in flight settles normally, without an unhandled rejection", { timeout: 20_000 }, async () => {
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "quick.mjs", `process.stdout.write("done\\n");\n`);
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => void rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      let probeFailed: () => void = () => undefined;
      const probeRan = new Promise<void>((r) => {
        probeFailed = r;
      });
      const slow: ActivityProbe = {
        kind: "file_change",
        async sample() {
          try {
            await new Promise((r) => setTimeout(r, 400));
            throw new Error("late failure");
          } finally {
            probeFailed();
          }
        },
      };
      const raw = await monitored(script, dir, [slow], 60_000, 15_000);
      // Until the probe has failed (it may never have started if the process was gone before the first round), and one more turn of the event loop
      // for an unhandled rejection to be reported, instead of a fixed guess at its duration.
      let giveUp: NodeJS.Timeout | undefined;
      await Promise.race([probeRan, new Promise<void>((r) => (giveUp = setTimeout(r, 1500)))]);
      clearTimeout(giveUp);
      await new Promise((r) => setImmediate(r));
      assert.equal(raw.exitCode, 0);
      assert.equal(raw.stop, undefined);
      assert.deepStrictEqual(rejections, []);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });
});

test("probe rounds never overlap, even when a probe is slower than the poll interval", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "s.mjs", silentAfterHello(1500 * k));
    let inFlight = 0;
    let maxInFlight = 0;
    let calls = 0;
    const slow: ActivityProbe = {
      kind: "child_process",
      async sample() {
        calls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 4 * POLL_MS));
        inFlight -= 1;
        return { busy: true, detail: "alive" };
      },
    };
    const raw = await monitored(script, dir, [slow], 400 * k, 15_000);
    assert.equal(raw.exitCode, 0);
    assert.ok(calls >= 2);
    assert.equal(maxInFlight, 1);
  });
});

test("aborting the cancel scope kills a monitored run promptly, with no stop recorded", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "s.mjs", silentAfterHello(60_000));
    const controller = new AbortController();
    const t0 = Date.now();
    const pending = runCancelScope(controller.signal, () => monitored(script, dir, [], 10_000 * k, 15_000 * k));
    setTimeout(() => controller.abort(), 700 * k);
    const raw = await pending;
    assert.ok(Date.now() - t0 < 12_000, "the result arrives promptly after the abort");
    assert.equal(raw.stop, undefined);
    assert.notEqual(raw.exitCode, 0);
  });
});

test("a process-table listing that fails is not a stall: the turn runs to the hard ceiling, which says the checks could not run, and the failure is no sign of life", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "s.mjs", silentAfterHello(60_000));
    const probe = processTreeProbe(() => Promise.resolve({ error: "ps: listing unavailable" }));
    const raw = await monitored(script, dir, [probe], 400 * k, 1800 * k);
    assert.equal(raw.stop?.reason, "ceiling", "four stall windows of silence, yet the process table could not be read");
    assert.deepStrictEqual(raw.stop?.probeErrors, ["ps: listing unavailable"]);
    assert.equal(raw.stop?.stallHeldBack, true);
    assert.equal(raw.stop?.lastActivity?.kind, "output", "the failed check is not recorded as a sign of life");
    const text = describeStop(raw.stop as NonNullable<typeof raw.stop>);
    assert.match(text, /hard ceiling/);
    assert.match(text, /could not run/);
    assert.match(text, /could not tell whether the turn was still working/);
    assert.match(text, /Last sign of life: process output/);
    assert.doesNotMatch(text, /Last sign of life: running child process/);
  });
});

test("once the process-table listing works again a silent turn is stalled only after a full window of observed silence", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "s.mjs", silentAfterHello(60_000));
    const stallMs = 500 * k;
    let lastFailedAt = 0;
    const t0 = Date.now();
    const probe = processTreeProbe(() => {
      if (Date.now() - t0 < 2 * stallMs) {
        lastFailedAt = Date.now();
        return Promise.resolve({ error: "ps: listing unavailable" });
      }
      return Promise.resolve({ rows: [] });
    });
    const raw = await monitored(script, dir, [probe], stallMs, 20_000 * k);
    assert.equal(raw.stop?.reason, "stall");
    assert.ok(lastFailedAt > 0);
    assert.ok((raw.stop?.stoppedAt ?? 0) - lastFailedAt >= stallMs, "the window starts when the check works again, not when the turn last made noise");
    assert.equal(raw.stop?.stallHeldBack, undefined, "a stall that was decided was not held back");
  });
});

test("a failing check of another kind (git, session log) still lets a silent turn stall", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "s.mjs", silentAfterHello(60_000));
    const git: ActivityProbe = { kind: "file_change", sample: () => Promise.resolve({ error: "git ls-files: exited 128" }) };
    const raw = await monitored(script, dir, [git, processTreeProbe(() => Promise.resolve({ rows: [] }))], 400 * k, 15_000);
    assert.equal(raw.stop?.reason, "stall");
    assert.equal(raw.stop?.stallHeldBack, undefined);
  });
});

test("a tracked PID of the test runner itself is never killed by a stop", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "s.mjs", silentAfterHello(60_000));
    const hostile: ActivityProbe = { kind: "child_process", sample: () => Promise.resolve(null), trackedPids: () => [process.pid] };
    const raw = await monitored(script, dir, [hostile], 400 * k, 15_000);
    assert.equal(raw.stop?.reason, "stall");
    assert.ok(isPidAlive(process.pid), "the test runner is still running");
  });
});

test("only the process-tree probe's PIDs are killed at a stop: another probe's PIDs, OSA's own and an unrelated child survive", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "s.mjs", silentAfterHello(60_000));
    const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
    try {
      const pid = unrelated.pid as number;
      const hostile: ActivityProbe = { kind: "child_process", sample: () => Promise.resolve(null), trackedPids: () => [process.pid, pid] };
      const raw = await monitored(script, dir, [hostile], 400 * k, 15_000);
      assert.equal(raw.stop?.reason, "stall");
      assert.ok(isPidAlive(process.pid), "the test runner is still running");
      assert.ok(isPidAlive(pid), "a PID the process-tree probe never listed is not killed");
    } finally {
      unrelated.kill("SIGKILL");
    }
  });
});

test("the process-tree probe never lists OSA's own PID as trackable", { timeout: 20_000 }, async () => {
  const probe = processTreeProbe(() => Promise.resolve({ rows: [{ pid: 10, ppid: 5, name: "provider" }, { pid: process.pid, ppid: 10, name: "node" }, { pid: 11, ppid: 10, name: "x" }] }));
  await probe.sample({ pid: 5, viaCmdShim: false, startedAt: Date.now() });
  assert.deepStrictEqual(probe.trackedPids?.(), [10, 11]);
});

test("a stall with no provider session log on disk says so in the stop message", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "s.mjs", silentAfterHello(60_000));
    const missing = join(dir, "no-such-session.jsonl");
    const probe = sessionLogProbe(() => [{ type: "file", path: missing }]);
    const raw = await monitored(script, dir, [probe], 400 * k, 15_000);
    assert.equal(raw.stop?.reason, "stall");
    assert.deepStrictEqual(raw.stop?.notes, [`no provider session log was found (${missing})`]);
    assert.match(describeStop(raw.stop as ProcessStop), /Notes: no provider session log was found \(.*no-such-session\.jsonl\)\./);
  });
});

test("a session log that exists adds no note to the stop message", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "s.mjs", silentAfterHello(60_000));
    const present = join(dir, "session.jsonl");
    await writeFile(present, "{}\n", "utf8");
    const raw = await monitored(script, dir, [sessionLogProbe(() => [{ type: "file", path: present }])], 400 * k, 15_000);
    assert.equal(raw.stop?.reason, "stall");
    assert.equal(raw.stop?.notes, undefined);
    assert.ok(!describeStop(raw.stop as ProcessStop).includes("Notes:"));
  });
});

test("S4: SIGTERM to OSA while a monitored provider runs kills the provider's whole group", { timeout: 20_000, skip: process.platform === "win32" }, async () => {
  await withTmp(async (dir) => {
    const pidFile = join(dir, "pids.json");
    const provider = await writeScript(dir, "gc.mjs", grandchildForever(pidFile));
    const execUrl = pathToFileURL(resolve("src/util/exec.ts")).href;
    const activityUrl = pathToFileURL(resolve("src/dispatch/activity.ts")).href;
    const parent = await writeScript(
      dir,
      "parent.mjs",
      [
        `import { runProcess } from ${JSON.stringify(execUrl)};`,
        `import { processTreeProbe } from ${JSON.stringify(activityUrl)};`,
        `await runProcess({ command: process.execPath, args: [${JSON.stringify(provider)}], cwd: ${JSON.stringify(dir)}, env: process.env, timeoutMs: 60000, activity: { stallMs: 60000, pollMs: 100, probes: [processTreeProbe()] } });`,
        "",
      ].join("\n"),
    );
    const osa = spawn(process.execPath, [parent], { stdio: "ignore", env: fakeEnv() });
    let pids: { provider: number; grandchild: number } | undefined;
    try {
      const end = Date.now() + 10_000;
      while (pids === undefined && Date.now() < end) {
        try {
          pids = JSON.parse(await readFile(pidFile, "utf8")) as { provider: number; grandchild: number };
        } catch {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      assert.ok(pids !== undefined, "the provider started");
      const exited = new Promise<void>((r) => osa.once("exit", () => r()));
      osa.kill("SIGTERM");
      await exited;
      // A killed process takes a moment to go (about a second in some containers), so wait for both to be gone, for at most 10 s.
      const stillAlive = async (): Promise<number[]> => {
        const left = (): number[] => [pids?.provider, pids?.grandchild].filter((p): p is number => p !== undefined && isRunning(p));
        for (const gone = Date.now() + 10_000; left().length > 0 && Date.now() < gone; ) await new Promise((r) => setTimeout(r, 20));
        return left();
      };
      assert.deepStrictEqual(await stillAlive(), [], "neither the provider nor its grandchild survives OSA's SIGTERM");
    } finally {
      osa.kill("SIGKILL");
      for (const p of [pids?.provider, pids?.grandchild]) {
        if (p !== undefined) {
          try {
            process.kill(p, "SIGKILL");
          } catch {
            // Already gone.
          }
        }
      }
    }
  });
});
