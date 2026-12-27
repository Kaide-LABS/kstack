// Loaded before a stand-in build (`node --import`): kills the whole process at one write, the way a crash or a power cut does, so nothing gets to clean up.
// What counts as a write: a file that is put in place, made or extended under a run's `.osa` folder, and a git command that changes the repository.
// A write is named by what it is and which one of its kind it is, never by time, so the same name is the same moment on a fast and on a slow machine.
//
//   KSTACK_KILL_AT="before|half|after <name>#<nth>"   kill there (`half`: a file written in place holds only the first half of its text)
//   KSTACK_WRITE_LOG=<file>                      write down the name of every write as it happens (to find the names)

import { createRequire, syncBuiltinESMExports } from "node:module";
import { appendFileSync, writeFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const fsp = require("node:fs/promises") as Record<string, (...args: unknown[]) => Promise<unknown>>;
const child = require("node:child_process") as Record<string, (...args: unknown[]) => { once: (event: string, fn: () => void) => unknown }>;

const wanted = process.env["KSTACK_KILL_AT"] ?? "";
const log = process.env["KSTACK_WRITE_LOG"];
const seen = new Map<string, number>();

/** The same name in every build: ids and folders that differ from one build to the next are left out. */
function plain(text: string): string {
  return text
    .replaceAll("\\", "/")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "ID")
    .replace(/\b[0-9a-f]{40}\b/g, "SHA")
    .replace(/osa\/[0-9a-f]{8}\//g, "osa/RUN/")
    .replace(/\.\d+\.[0-9a-f]+\.tmp$/, ".tmp");
}

function where(path: string): string | null {
  const p = plain(path);
  const at = p.lastIndexOf("/.osa/");
  if (at === -1) return null;
  const part = /\/(p\d+-[a-e])\//.exec(p.slice(0, at + 1));
  return `${part !== null ? `${part[1] as string}:` : ""}${p.slice(at + 1)}`;
}

function writeHalf(fn: "writeFile" | "appendFile", path: string, text: string | Buffer): void {
  const whole = Buffer.from(text);
  (fn === "writeFile" ? writeFileSync : appendFileSync)(path, whole.subarray(0, Math.floor(whole.length / 2)));
}

/** The moment before a write, and what to call right after it. */
function moment(name: string, half?: () => void): () => void {
  const nth = (seen.get(name) ?? 0) + 1;
  seen.set(name, nth);
  const key = `${name}#${String(nth)}`;
  if (log !== undefined) appendFileSync(log, `${key}\n`);
  const die = (when: string): void => {
    if (wanted !== `${when} ${key}`) return;
    process.kill(process.pid, "SIGKILL");
    // The call can return before the process is gone: nothing more may happen here.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  };
  die("before");
  if (half !== undefined && wanted === `half ${key}`) {
    half();
    die("half");
  }
  return () => die("after");
}

for (const [fn, target] of [["rename", 1], ["writeFile", 0], ["appendFile", 0], ["copyFile", 1], ["rm", 0], ["unlink", 0]] as const) {
  const real = fsp[fn] as (...args: unknown[]) => Promise<unknown>;
  fsp[fn] = async (...args: unknown[]) => {
    const path = args[target];
    const name = typeof path === "string" ? where(path) : null;
    // live-turns.json is written on a timer, and a temporary file is only read once it is renamed.
    if (name === null || name.includes("live-turns") || name.endsWith(".tmp")) return real(...args);
    const done = moment(`${fn} ${name}`, (fn === "writeFile" || fn === "appendFile") && (typeof args[1] === "string" || Buffer.isBuffer(args[1])) ? () => writeHalf(fn, path as string, args[1] as string | Buffer) : undefined);
    const result = await real(...args);
    done();
    return result;
  };
}

const CHANGES = new Set(["add", "commit", "merge", "reset", "branch", "update-ref", "checkout", "switch", "mv", "rm", "tag", "worktree", "read-tree", "stash", "clean"]);
const realSpawn = child["spawn"] as (...args: unknown[]) => { once: (event: string, fn: () => void) => unknown };
child["spawn"] = (...args: unknown[]) => {
  const argv = Array.isArray(args[1]) ? (args[1] as string[]) : [];
  let i = 0;
  while (i < argv.length && (argv[i] as string).startsWith("-")) i += argv[i] === "-c" || argv[i] === "-C" ? 2 : 1;
  const verb = argv[i] ?? "";
  if (!/git(\.exe)?$/i.test(String(args[0])) || !CHANGES.has(verb) || argv[i + 1] === "list") return realSpawn(...args);
  const cwd = String((args[2] as { cwd?: unknown } | undefined)?.cwd ?? "").replaceAll("\\", "/");
  const inPart = /\/(p\d+-[a-e])(\/|$)/.exec(cwd)?.[1];
  const made = argv.slice(i).find((a) => /^osa\/.*\/part-/.test(a));
  const message = argv.includes("-m") ? argv[argv.indexOf("-m") + 1]?.split("\n")[0] : undefined;
  const done = moment(`git ${inPart !== undefined ? `${inPart}:` : ""}${verb}${verb === "worktree" ? ` ${argv[i + 1] ?? ""}` : ""}${made !== undefined ? ` ${plain(made)}` : ""}${verb === "commit" && message !== undefined ? ` "${plain(message)}"` : ""}`);
  const started = realSpawn(...args);
  started.once("exit", done);
  return started;
};
syncBuiltinESMExports();
