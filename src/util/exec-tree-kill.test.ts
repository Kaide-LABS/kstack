// A monitored stop kills the whole provider process tree: no provider or grandchild PID may survive. Cross-platform with a direct spawn, and
// on Windows also behind an npm-shaped `.cmd` shim, which makes runProcess relaunch through cmd.exe.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { runCancelScope, runProcess, stopsInDoubt } from "./exec.ts";
import { isPidAlive } from "./process-tree.ts";
import { processTreeProbe } from "../dispatch/activity.ts";
import { fakeEnv, grandchildForever, writeScript } from "../dispatch/fake-provider-kit.test.ts";

interface Pids {
  readonly provider: number;
  readonly grandchild: number;
}

async function readPids(pidFile: string): Promise<Pids> {
  return JSON.parse(await readFile(pidFile, "utf8")) as Pids;
}

function killQuietly(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

async function waitDead(pids: readonly number[], ms: number): Promise<number[]> {
  const end = Date.now() + ms;
  let alive = pids.filter(isPidAlive);
  while (alive.length > 0 && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 100));
    alive = pids.filter(isPidAlive);
  }
  return alive;
}

async function withTmp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "osa-treekill-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

test("AC21: a stop kills the provider and its grandchild", { timeout: 20_000 }, async () => {
  await withTmp(async (dir) => {
    const pidFile = join(dir, "pids.json");
    const script = await writeScript(dir, "gc.mjs", grandchildForever(pidFile));
    let pids: Pids | undefined;
    try {
      const raw = await runProcess({
        command: process.execPath,
        args: [script],
        cwd: dir,
        env: fakeEnv(),
        timeoutMs: 5000,
        activity: { stallMs: 5000, pollMs: 50, probes: [processTreeProbe()] },
      });
      assert.equal(raw.stop?.reason, "ceiling", "the ceiling decides (the stall window is not shorter)");
      pids = await readPids(pidFile);
      const alive = await waitDead([pids.provider, pids.grandchild], 5000);
      assert.deepStrictEqual(alive, [], "no provider or grandchild process remains");
    } finally {
      if (pids !== undefined) {
        killQuietly(pids.provider);
        killQuietly(pids.grandchild);
      }
    }
  });
});

test("AC21 (Windows): a stop kills the tree behind a cmd.exe .cmd shim", { timeout: 20_000, skip: process.platform !== "win32" }, async () => {
  await withTmp(async (dir) => {
    const pidFile = join(dir, "pids.json");
    const script = await writeScript(dir, "gc.mjs", grandchildForever(pidFile));
    await writeFile(join(dir, "fakeprov.cmd"), `@ECHO off\r\n"${process.execPath}" "${script}" %*\r\n`, "utf8");
    const env = fakeEnv();
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
    env[pathKey] = `${dir}${delimiter}${env[pathKey] ?? ""}`;
    let pids: Pids | undefined;
    try {
      const raw = await runProcess({
        command: "fakeprov",
        args: [],
        cwd: dir,
        env,
        timeoutMs: 5000,
        activity: { stallMs: 5000, pollMs: 50, probes: [processTreeProbe()] },
      });
      assert.equal(raw.stop?.reason, "ceiling", "the ceiling decides (the stall window is not shorter)");
      pids = await readPids(pidFile);
      const alive = await waitDead([pids.provider, pids.grandchild], 5000);
      assert.deepStrictEqual(alive, [], "no provider or grandchild process remains");
    } finally {
      if (pids !== undefined) {
        killQuietly(pids.provider);
        killQuietly(pids.grandchild);
      }
    }
  });
});

// Phase 2 review carry-over: `killTree` is off unless a caller asks for it, and then the spawn options are the ones every earlier caller had. On POSIX the
// option shows as process-group leadership (`detached`); Windows has no group to lead, so the test is skipped there.
test("killTree is off by default: the child stays in the caller's process group, and only killTree: true makes it lead its own", { timeout: 30_000, skip: process.platform === "win32" }, async () => {
  await withTmp(async (dir) => {
    const pgidOf = async (pid: number): Promise<string> => (await runProcess({ command: "ps", args: ["-o", "pgid=", "-p", String(pid)], cwd: dir, env: fakeEnv(), timeoutMs: 10_000 })).stdout.trim();
    const own = await pgidOf(process.pid);
    const script = await writeScript(
      dir,
      "pgid.mjs",
      [`import { execFileSync } from "node:child_process";`, `process.stdout.write(execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }).trim());`, ""].join("\n"),
    );
    const base = { command: process.execPath, args: [script], cwd: dir, env: fakeEnv(), timeoutMs: 10_000 };
    const byDefault = await runProcess(base);
    const off = await runProcess({ ...base, killTree: false });
    const on = await runProcess({ ...base, killTree: true });
    assert.equal(byDefault.stdout, own, "the default spawn does not start a new process group");
    assert.equal(off.stdout, own, "killTree: false is the default");
    assert.notEqual(on.stdout, own, "killTree: true makes the child lead its own group");
  });
});

test("a stop does not wait for a process list that hangs", { timeout: 60_000, skip: process.platform === "win32" ? "Windows does not read the list for a stop" : false }, async () => {
  await withTmp(async (dir) => {
    const ps = await writeScript(dir, "ps", "#!/bin/sh\nexec sleep 30\n");
    await chmod(ps, 0o755);
    const path = process.env["PATH"];
    process.env["PATH"] = `${dir}:${path ?? ""}`;
    try {
      const abort = new AbortController();
      const run = runCancelScope(abort.signal, () => runProcess({ command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], cwd: dir, timeoutMs: 50_000 }));
      await new Promise((r) => setTimeout(r, 300));
      const from = Date.now();
      abort.abort();
      assert.notEqual((await run).exitCode, 0);
      assert.ok(Date.now() - from < 10_000, `stopped after ${String(Date.now() - from)} ms; the list itself is given 15 s`);
    } finally {
      process.env["PATH"] = path;
    }
  });
});

// ---- a stop of an AI call that is not a build turn (`ownGroup`), on Mac and Linux ----

const POSIX_ONLY = process.platform === "win32" ? "Windows stops a tree with taskkill" : false;

/** Puts a `ps` of its own before the system's while `body` runs. */
async function withPs(dir: string, source: string, body: () => Promise<void>): Promise<void> {
  const ps = await writeScript(dir, "ps", `#!/bin/sh\n${source}\n`);
  await chmod(ps, 0o755);
  const path = process.env["PATH"];
  process.env["PATH"] = `${dir}:${path ?? ""}`;
  try {
    await body();
  } finally {
    process.env["PATH"] = path;
  }
}

/** A launcher, as npm's `codex` is, and the real program it starts. `leaves`: that one leads a group of its own. */
async function launcher(dir: string, leaves = false): Promise<{ script: string; started: () => Promise<Pids> }> {
  const file = join(dir, "pids.json");
  const script = await writeScript(dir, "launcher.mjs", [
    'import { spawn } from "node:child_process";', 'import { renameSync, writeFileSync } from "node:fs";',
    `const c = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore", detached: ${String(leaves)} });`,
    `writeFileSync(${JSON.stringify(`${file}.new`)}, JSON.stringify({ provider: process.pid, grandchild: c.pid }));`, `renameSync(${JSON.stringify(`${file}.new`)}, ${JSON.stringify(file)});`,
    "setInterval(() => {}, 1000);",
  ].join("\n"));
  return { script, started: async () => {
    while (!existsSync(file)) await new Promise((r) => setTimeout(r, 20));
    // Time for the real program to be there as itself.
    await new Promise((r) => setTimeout(r, 300));
    return readPids(file);
  } };
}

/** Starts the launcher, stops it, and says what was left and whether the stop was in doubt. */
async function stopIt(dir: string, o: { readonly group: boolean; readonly leaves?: boolean; readonly onStart?: (p: Pids) => Promise<void>; readonly monitored?: boolean }): Promise<{ left: number[]; doubt: number; ms: number }> {
  const l = await launcher(dir, o.leaves);
  const abort = new AbortController();
  const before = stopsInDoubt();
  const run = runCancelScope(abort.signal, () => runProcess({ command: process.execPath, args: [l.script], cwd: dir, timeoutMs: 50_000, ownGroup: o.group, ...(o.monitored === true ? { activity: { stallMs: 40_000, pollMs: 30_000, probes: [] } } : {}) }));
  const pids = await l.started();
  try {
    await o.onStart?.(pids);
    const from = Date.now();
    abort.abort();
    assert.equal(stopsInDoubt(), before + 1, "until it has ended nobody may say that it was stopped");
    await run;
    const ms = Date.now() - from;
    return { left: await waitDead([pids.provider, pids.grandchild], 3_000), doubt: stopsInDoubt() - before, ms };
  } finally {
    killQuietly(pids.provider);
    killQuietly(pids.grandchild);
  }
}

test("a stop reaches the program behind a launcher without any process list, and says when it could not look for more", { timeout: 60_000, skip: POSIX_ONLY }, async () => {
  for (const ps of ["exec sleep 30", "exit 1"]) await withTmp((dir) => withPs(dir, ps, async () => {
    const r = await stopIt(dir, { group: true });
    assert.deepEqual([r.left, r.doubt], [[], 1], ps);
    assert.ok(r.ms < 10_000, `${String(r.ms)} ms`);
  }));
});

test("a stop waits for a list that takes a moment, and so finds what no group holds", { timeout: 60_000, skip: POSIX_ONLY }, async () => {
  for (const how of [{ group: false }, { group: true, leaves: true }]) await withTmp((dir) => withPs(dir, `sleep 0.5; cat ${join(dir, "rows")}`, async () => {
    const r = await stopIt(dir, { ...how, onStart: (p) => writeFile(join(dir, "rows"), `${String(p.provider)} ${String(process.pid)} 00:00:01\n${String(p.grandchild)} ${String(p.provider)} 00:00:01\n`) });
    assert.deepEqual([r.left, r.doubt], [[], 0], JSON.stringify(how));
  }));
});

test("a stopped builder leaves nothing in its group, also what ignores the first signal", { timeout: 60_000, skip: POSIX_ONLY }, async () => {
  await withTmp(async (dir) => {
    const r = await stopIt(dir, { group: false, monitored: true });
    assert.deepEqual([r.left, r.doubt], [[], 0]);
  });
});

test("an AI call ends with KStack: at Ctrl+C, a closed terminal, a polite kill and a kill by force; and a call nobody else can stop stays in the terminal's group", { timeout: 60_000, skip: POSIX_ONLY }, async () => {
  const code = (script: string, scope: boolean): string => `import { runCancelScope, runProcess } from ${JSON.stringify(new URL("./exec.ts", import.meta.url).href)};
    const call = () => runProcess({ command: process.execPath, args: [${JSON.stringify(script)}], cwd: "/", timeoutMs: 50_000, ownGroup: true });
    await (${String(scope)} ? runCancelScope(new AbortController().signal, call) : call());`;
  const group = async (pid: number): Promise<string> => (await runProcess({ command: "ps", args: ["-o", "pgid=", "-p", String(pid)], cwd: "/", timeoutMs: 10_000 })).stdout.trim();
  for (const [signal, scope] of [["SIGINT", true], ["SIGHUP", true], ["SIGTERM", true], ["SIGKILL", true], ["SIGINT", false]] as const) await withTmp(async (dir) => {
    const l = await launcher(dir);
    // `detached`: the shell of a terminal gives each command a group of its own, and Ctrl+C goes to that group.
    const kstack = spawn(process.execPath, ["--input-type=module", "-e", code(l.script, scope)], { detached: true, stdio: "ignore" });
    const pids = await l.started();
    try {
      assert.equal(await group(pids.grandchild), String(scope ? pids.provider : kstack.pid));
      const ended = once(kstack, "exit");
      process.kill(-(kstack.pid as number), signal);
      assert.deepEqual(await ended, [null, signal], "KStack itself ends as it always did");
      assert.deepEqual(await waitDead([pids.provider, pids.grandchild], 3_000), [], signal);
    } finally {
      killQuietly(pids.provider);
      killQuietly(pids.grandchild);
    }
  });
});
