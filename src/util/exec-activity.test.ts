// The build-turn activity watchdog in runProcess, exercised with fake provider CLIs and short injected windows (stall 400 ms, poll 50 ms):
// a silent process stalls, every kind of sign of life keeps a turn alive, and the hard ceiling stops a process that always looks busy.
// On a loaded machine (the full suite) the windows and the fakes' timings are stretched together by `loadScale()`, so a slow process start
// is not mistaken for a stall; on an idle machine the factor is 1. Only AC5 runs the real process-tree probe (a PowerShell/ps snapshot per
// round, so its windows also follow `measureLoad()`); the other tests give the probe a process table with no children, since they check
// the commit, file and output evidence, not the table.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess, trustTrackedPids } from "./exec.ts";
import type { ActivityProbe } from "./exec.ts";
import { commitProbe, fileChangeProbe, processTreeProbe, sessionLogProbe } from "../dispatch/activity.ts";
import { describeStop } from "../dispatch/failure-kind.ts";
import {
  appendEvery,
  commitEvery,
  commitScale,
  fakeEnv,
  initRepo,
  loadScale,
  longestSilenceMs,
  measureLoad,
  noChildProcesses,
  printEvery,
  silentAfterHello,
  silentChild,
  STRETCHED_TEST_MS,
  WindowTooShort,
  withStretchRetries,
  writeFilesEvery,
  writeScript,
} from "../dispatch/fake-provider-kit.test.ts";

const STALL_MS = 400;
const POLL_MS = 50;
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/;

async function withTmp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "osa-activity-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function newRepo(dir: string): Promise<string> {
  const repo = join(dir, "repo");
  await mkdir(repo);
  await initRepo(repo);
  return repo;
}

/**
 * A clock for the watchdog that the test moves, for a check that must not depend on how fast the machine starts or schedules processes: a real
 * clock turns any pause longer than the stall window into a stall. `step` is one piece of the fake's time passing; `start` lets real time run
 * from now on. Until one of them is called no time passes.
 */
function testClock() {
  const origin = Date.now();
  let stepped = 0;
  let since: number | null = null;
  return {
    now: (): number => origin + stepped + (since === null ? 0 : Date.now() - since),
    step: (ms: number): void => void (stepped += ms),
    start: (): void => void (since ??= Date.now()),
  };
}

function monitored(script: string, cwd: string, probes: readonly ActivityProbe[], ceilingMs: number, k: number, own: { readonly now?: () => number; readonly onStdout?: () => void } = {}) {
  return runProcess({
    ...(own.onStdout === undefined ? {} : { onStdout: own.onStdout }),
    command: process.execPath,
    args: [script],
    cwd,
    env: fakeEnv(),
    timeoutMs: ceilingMs,
    activity: { stallMs: STALL_MS * k, pollMs: POLL_MS, probes, ...(own.now === undefined ? {} : { now: own.now }) },
  });
}

test("AC1: a provider that goes silent is stopped as stalled, naming output as the last sign of life", { timeout: STRETCHED_TEST_MS }, async () => {
  const k = await loadScale({ git: true });
  await withTmp(async (dir) => {
    const repo = await newRepo(dir);
    const script = await writeScript(dir, "silent.mjs", silentAfterHello(60_000));
    // Time starts at the fake's first output: a process that takes longer to start than the stall window would be stopped before it said anything.
    const clock = testClock();
    const r = await monitored(script, repo, [commitProbe(repo), fileChangeProbe(repo), processTreeProbe(noChildProcesses)], Math.min(15_000, 10_000 * k), k, { now: clock.now, onStdout: clock.start });
    assert.ok(r.stop !== undefined, "expected a watchdog stop");
    assert.equal(r.stop.reason, "stall", JSON.stringify(r.stop));
    assert.equal(r.timedOut, true);
    assert.equal(r.stop.lastActivity?.kind, "output");
    assert.ok(r.stop.stoppedAt - r.stop.startedAt < 5000 * k, `stopped after ${String(r.stop.stoppedAt - r.stop.startedAt)} ms`);
    const msg = describeStop(r.stop);
    assert.match(msg, /stalled/);
    assert.match(msg, /process output/);
    assert.match(msg, ISO);
  });
});

test("after KStack itself stood still (Ctrl+Z, a computer asleep) the provider gets its whole stall window again", { timeout: STRETCHED_TEST_MS }, async () => {
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "silent.mjs", silentAfterHello(60_000));
    const k = await loadScale();
    // The clock as a paused process finds it when it wakes up: an hour later.
    let woke = 0;
    let slept = 0;
    const timer = setTimeout(() => {
      woke = performance.now();
      slept = 3_600_000;
    }, 200 * k);
    const r = await runProcess({ command: process.execPath, args: [script], cwd: dir, timeoutMs: 7_200_000, activity: { stallMs: 1_500 * k, pollMs: 50 * k, probes: [], now: () => performance.now() + slept } });
    clearTimeout(timer);
    assert.equal(r.stop?.reason, "stall");
    assert.ok(performance.now() - woke >= 1_400 * k, "not at the moment it wakes up");
  });
});

test("AC2: a provider that only keeps changing repo files is not stopped before the ceiling", { timeout: STRETCHED_TEST_MS }, async () => {
  await withTmp(async (dir) => {
    const repo = await newRepo(dir);
    const script = await writeScript(dir, "files.mjs", writeFilesEvery(repo, 100, 60_000));
    // Time passes only when the probe sees the files changed, 100 ms each time, so a slow start or a slow git is no silence. Were a change not
    // taken as a sign of life, the fourth would fill the stall window.
    const clock = testClock();
    const files = fileChangeProbe(repo);
    let seen: string | undefined;
    const probe: ActivityProbe = {
      kind: "file_change",
      async sample(ctx) {
        const r = await files.sample(ctx);
        if (r !== null && "fingerprint" in r) {
          if (seen !== undefined && seen !== r.fingerprint) clock.step(100);
          seen = r.fingerprint;
        }
        return r;
      },
    };
    const ceiling = 2500;
    const r = await monitored(script, repo, [probe, processTreeProbe(noChildProcesses)], ceiling, 1, { now: clock.now });
    assert.ok(r.stop !== undefined);
    assert.equal(r.stop.reason, "ceiling", JSON.stringify(r.stop));
    assert.ok(r.stop.stoppedAt - r.stop.startedAt >= ceiling, `stopped after ${String(r.stop.stoppedAt - r.stop.startedAt)} ms`);
    assert.equal(r.stop.lastActivity?.kind, "file_change", JSON.stringify(r.stop));
  });
});

// A probe reads its evidence at one moment and may answer long after (a git process on a loaded machine). The stall clock must not run on that
// answer time: silence is only proven up to the moment the round began. The probe here is scripted, so no machine speed is involved: round 3 reads
// the same evidence as round 2 at once and then takes longer than a whole stall window to answer, which used to stop the turn as stalled in round 3
// although the evidence it carried was a moment old. The real stall comes later, once the evidence stays the same through rounds that began a
// whole window after the last change.
test("a probe that answers slowly cannot cause a stall: silence counts up to the round's start, and a real stall is still found", { timeout: STRETCHED_TEST_MS }, async () => {
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "silent.mjs", silentAfterHello(60_000));
    const stallMs = 1500;
    let rounds = 0;
    const probe: ActivityProbe = {
      kind: "file_change",
      async sample() {
        rounds += 1;
        // Round 1 is the baseline, round 2 sees a change, round 3 sees none but answers late, round 4 sees a change, and nothing changes after that.
        const fingerprint = rounds === 1 ? "A" : rounds <= 3 ? "B" : "C";
        if (rounds === 3) await new Promise((r) => setTimeout(r, stallMs + 500));
        return { fingerprint, detail: `round ${String(rounds)}` };
      },
    };
    const r = await runProcess({ command: process.execPath, args: [script], cwd: dir, env: fakeEnv(), timeoutMs: 30_000, activity: { stallMs, pollMs: POLL_MS, probes: [probe] } });
    assert.ok(r.stop !== undefined);
    assert.equal(r.stop.reason, "stall", JSON.stringify(r.stop));
    assert.ok(rounds >= 5, `the slow round was not taken for a stall: the stop came in round ${String(rounds)}`);
  });
});

// The same rule for the two no-progress windows (busyChildMs, churnChildMs): the evidence a slow round carries is as old as the round's start, so
// the time its answer arrives must not count as silence. Round 3 here reads the same file evidence as round 2 and answers longer than a whole window
// late while a child probe reports busy; files change again from round 4 on, so only the ceiling may end the run.
for (const mode of ["cpu", "churn"] as const) {
  test(`a slow round cannot trip the ${mode} no-progress window: the silence is counted to the round's start`, { timeout: 60_000 }, async () => {
    await withTmp(async (dir) => {
      const script = await writeScript(dir, "silent.mjs", silentAfterHello(60_000));
      const windowMs = 1000;
      let rounds = 0;
      const file: ActivityProbe = {
        kind: "file_change",
        async sample() {
          rounds += 1;
          const fingerprint = rounds === 1 ? "A" : rounds <= 3 ? "B" : `C${String(rounds)}`;
          if (rounds === 3) await new Promise((r) => setTimeout(r, windowMs + 500));
          return { fingerprint, detail: `round ${String(rounds)}` };
        },
      };
      const kids: ActivityProbe = { kind: "child_process", async sample() { return { busy: true, detail: "kids", childOnly: mode }; } };
      const r = await runProcess({
        command: process.execPath,
        args: [script],
        cwd: dir,
        env: fakeEnv(),
        timeoutMs: 6000,
        activity: { stallMs: STALL_MS, pollMs: POLL_MS, probes: [file, kids], ...(mode === "cpu" ? { busyChildMs: windowMs } : { churnChildMs: windowMs }) },
      });
      assert.equal(r.stop?.reason, "ceiling", `round ${String(rounds)}: ${JSON.stringify(r.stop?.noProgress)}`);
    });
  });

  // The window still does its job: busy children and no other sign of life stop the run at the window, long before the ceiling.
  test(`a ${mode} child with no other sign of life is still stopped at its window`, { timeout: 60_000 }, async () => {
    await withTmp(async (dir) => {
      const script = await writeScript(dir, "silent.mjs", silentAfterHello(60_000));
      const windowMs = 1000;
      const file: ActivityProbe = { kind: "file_change", async sample() { return { fingerprint: "same", detail: "same" }; } };
      const kids: ActivityProbe = { kind: "child_process", async sample() { return { busy: true, detail: "kids", childOnly: mode }; } };
      const r = await runProcess({
        command: process.execPath,
        args: [script],
        cwd: dir,
        env: fakeEnv(),
        timeoutMs: 20_000,
        activity: { stallMs: STALL_MS, pollMs: POLL_MS, probes: [file, kids], ...(mode === "cpu" ? { busyChildMs: windowMs } : { churnChildMs: windowMs }) },
      });
      assert.equal(r.stop?.reason, "stall", JSON.stringify(r.stop));
      assert.equal(r.stop?.noProgress?.cause, mode === "cpu" ? "cpu" : "child_activity");
      const since = r.stop?.noProgress?.sinceMs ?? 0;
      assert.ok(since >= windowMs && since < 10_000, `stopped after ${String(since)} ms`);
    });
  });
}

test("AC3: a growing session log keeps a silent provider alive; without the probe it stalls", { timeout: STRETCHED_TEST_MS }, async () => {
  const k0 = await loadScale();
  await withTmp(async (dir) => {
    await withStretchRetries(k0, async (k) => {
      const file = join(dir, "logs", `session-${String(k)}.jsonl`);
      const ticks = join(dir, `ticks-${String(k)}`);
      const script = await writeScript(dir, `append-${String(k)}.mjs`, appendEvery(file, 100, 1500 * k, ticks));
      const t0 = Date.now();
      const r = await monitored(script, dir, [sessionLogProbe(() => [{ type: "file", path: file }])], 10_000 * k, k);
      // The window was chosen before the test; if the fake itself was silent for as long as the window, the machine was slower than measured.
      if (r.stop !== undefined && (await longestSilenceMs(ticks, t0)) >= STALL_MS * k) throw new WindowTooShort(`the fake was silent for as long as the stall window at k=${String(k)}`);
      assert.equal(r.exitCode, 0, `stderr: ${r.stderr}; stop: ${JSON.stringify(r.stop)}`);
      assert.equal(r.stop, undefined);
      const control = await monitored(script, dir, [], 10_000 * k, k);
      assert.equal(control.stop?.reason, "stall");
    });
  });
});

test("AC4: new commits keep a silent provider alive; without the probe it stalls", { timeout: STRETCHED_TEST_MS }, async () => {
  await withTmp(async (dir) => {
    const repo = await newRepo(dir);
    const k0 = await commitScale(repo);
    await withStretchRetries(k0, async (k) => {
      const ticks = join(dir, `ticks-${String(k)}`);
      const script = await writeScript(dir, `commits-${String(k)}.mjs`, commitEvery(repo, 200, 1500 * k, ticks));
      const t0 = Date.now();
      const r = await monitored(script, repo, [commitProbe(repo)], 10_000 * k, k);
      if (r.stop !== undefined && (await longestSilenceMs(ticks, t0)) >= STALL_MS * k) throw new WindowTooShort(`the fake's commits were as far apart as the stall window at k=${String(k)}`);
      assert.equal(r.exitCode, 0, `stderr: ${r.stderr}; stop: ${JSON.stringify(r.stop)}`);
      assert.equal(r.stop, undefined);
      const control = await monitored(script, repo, [], 10_000 * k, k);
      assert.equal(control.stop?.reason, "stall");
    });
  });
});

// The child here is idle (it only waits), so it earns the longer idle-child window of 3 stall windows, not an unlimited one (see
// `activity-idle-children.test.ts` for the stop at the end of it, and for children that use CPU).
test("AC5: a silent child process that outlives the stall window but not the idle-child window keeps the provider alive; without the probe it stalls", { timeout: STRETCHED_TEST_MS }, async () => {
  const { k } = await measureLoad();
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "child.mjs", silentChild(900 * k));
    // Time starts when the probe first sees the child, so that the time two processes take to start is no silence.
    const clock = testClock();
    const tree = processTreeProbe();
    const probe: ActivityProbe = {
      ...tree,
      async sample(ctx) {
        const r = await tree.sample(ctx);
        if (r !== null && !("error" in r)) clock.start();
        return r;
      },
    };
    const r = await monitored(script, dir, [trustTrackedPids(probe)], 10_000 * k, k, { now: clock.now });
    assert.equal(r.exitCode, 0, `stderr: ${r.stderr}; stop: ${JSON.stringify(r.stop)}`);
    assert.equal(r.stop, undefined);
    const control = await monitored(script, dir, [], 10_000 * k, k);
    assert.equal(control.stop?.reason, "stall");
  });
});

test("AC6: a provider that is always busy is stopped at the hard ceiling", { timeout: STRETCHED_TEST_MS }, async () => {
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "print.mjs", printEvery(100));
    // Time passes only when output arrives, 100 ms each time, so no pause of the machine is a silence of the fake. Were output not taken as a
    // sign of life, the fourth piece would fill the stall window.
    const clock = testClock();
    const ceiling = 1500;
    const r = await monitored(script, dir, [], ceiling, 1, { now: clock.now, onStdout: () => clock.step(100) });
    assert.ok(r.stop !== undefined);
    assert.equal(r.stop.reason, "ceiling", JSON.stringify(r.stop));
    assert.equal(r.timedOut, true);
    assert.ok(r.stop.stoppedAt - r.stop.startedAt >= ceiling, `stopped after ${String(r.stop.stoppedAt - r.stop.startedAt)} ms`);
    const msg = describeStop(r.stop);
    assert.match(msg, /hit the hard ceiling/);
    assert.match(msg, /process output/);
  });
});

test("a run without activity keeps the fixed-timeout path: timedOut and no stop", { timeout: 20_000 }, async () => {
  await withTmp(async (dir) => {
    const script = await writeScript(dir, "silent.mjs", silentAfterHello(60_000));
    const r = await runProcess({ command: process.execPath, args: [script], cwd: dir, env: fakeEnv(), timeoutMs: 500 });
    assert.equal(r.timedOut, true);
    assert.equal(r.stop, undefined);
  });
});
