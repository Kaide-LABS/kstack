// Runs one arm's command with a time limit, and makes sure nothing it started lives on.
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";

/** Processes whose environment holds CLW_RUN=<token>, that is everything one run started, however deep and whatever group it moved to. Linux only. */
export async function processesOf(token: string): Promise<number[]> {
  const out: number[] = [];
  for (const name of await readdir("/proc").catch(() => [] as string[])) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    const env = await readFile(`/proc/${name}/environ`, "utf8").catch(() => "");
    if (env.split("\0").includes(`CLW_RUN=${token}`)) out.push(Number(name));
  }
  return out;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
function signal(pids: readonly number[], sig: NodeJS.Signals): void {
  for (const pid of pids) {
    try {
      process.kill(pid, sig);
    } catch {
      /* already gone */
    }
  }
}

/** Stops everything the run started: asks first, then insists. */
export async function stopAll(token: string, graceMs = 8000): Promise<void> {
  signal(await processesOf(token), "SIGTERM");
  for (const end = Date.now() + graceMs; Date.now() < end; await sleep(100)) if ((await processesOf(token)).length === 0) return;
  for (let i = 0; i < 20; i++) {
    const left = await processesOf(token);
    if (left.length === 0) return;
    signal(left, "SIGKILL");
    await sleep(100);
  }
}

export interface Ran {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
}

export async function runLimited(o: { readonly command: string; readonly args: readonly string[]; readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly input: string; readonly stdout: string; readonly stderr: string; readonly limitMs: number; readonly token: string }): Promise<Ran> {
  if (o.limitMs <= 0) return { exitCode: null, timedOut: true };
  const out = openSync(o.stdout, "a");
  const err = openSync(o.stderr, "a");
  try {
    const child = spawn(o.command, [...o.args], { cwd: o.cwd, env: { ...o.env, CLW_RUN: o.token }, stdio: ["pipe", out, err], detached: true });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(o.input);
    let timedOut = false;
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        timedOut = true;
        void stopAll(o.token);
      }, o.limitMs);
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    return { exitCode, timedOut };
  } finally {
    closeSync(out);
    closeSync(err);
    await stopAll(o.token);
  }
}
