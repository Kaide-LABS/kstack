#!/usr/bin/env node
// Stands in front of the real `claude` on PATH, for every arm alike, and writes down each session: what was asked, how long it took, and the CLI's
// own report of tokens and cost. That is how KStack's many sessions and the single session of plain Claude Code are counted in the same way.
//
// It changes three things on a `-p` call and nothing else: the model is always the one of the test, a session id is added when none was given (so the
// session file can be found when the process is killed before it reports), and the real program is started so that it dies with this one.
// Calls without -p (`--version`, `auth status`) are passed on untouched and not counted.
//
// Settings come from the environment: CLW_REAL (the real program), CLW_LOG (folder for the records), CLW_MODEL.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, createWriteStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const real = process.env.CLW_REAL;
const log = process.env.CLW_LOG;
const model = process.env.CLW_MODEL;
if (!real || !log || !model) {
  console.error("claude wrapper: CLW_REAL, CLW_LOG and CLW_MODEL must be set");
  process.exit(127);
}
let args = process.argv.slice(2);
const printing = args.includes("-p") || args.includes("--print");

if (!printing) {
  const r = spawnSync(real, args, { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

/** The value of `--name value` or `--name=value`; undefined when it is not there. */
const valueOf = (...names) => {
  for (let i = 0; i < args.length; i++) for (const n of names) {
    if (args[i] === n) return args[i + 1];
    if (args[i].startsWith(`${n}=`)) return args[i].slice(n.length + 1);
  }
  return undefined;
};
const asked = valueOf("--model") ?? null;
if (asked === null) args = [...args, "--model", model];
else if (asked !== model) args = args.map((a, i) => (args[i - 1] === "--model" ? model : a.startsWith("--model=") ? `--model=${model}` : a));
const resumed = valueOf("--resume", "-r");
let session = valueOf("--session-id") ?? resumed;
if (session === undefined && !args.includes("--continue") && !args.includes("-c")) {
  session = randomUUID();
  args = [...args, "--session-id", session];
}

mkdirSync(log, { recursive: true });
const id = randomUUID();
const file = (ext) => join(log, `${id}.${ext}`);
const started = Date.now();
writeFileSync(file("start.json"), JSON.stringify({ id, session: session ?? null, resumed: resumed !== undefined, asked_model: asked, args, cwd: process.cwd(), started_at: new Date(started).toISOString() }));

// PR_SET_PDEATHSIG through setpriv: KStack may stop a call with SIGKILL, which cannot be passed on, and the real program would go on spending.
const guard = ["/usr/bin/setpriv", "/bin/setpriv"].find((p) => existsSync(p));
const [command, commandArgs] = guard === undefined ? [real, args] : [guard, ["--pdeathsig", "KILL", "--", real, ...args]];
const child = spawn(command, commandArgs, { stdio: ["pipe", "pipe", "inherit"] });
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => child.kill(sig));

const promptCopy = createWriteStream(file("prompt.txt"));
process.stdin.on("data", (d) => {
  promptCopy.write(d);
  child.stdin.write(d);
});
process.stdin.on("end", () => {
  promptCopy.end();
  child.stdin.end();
});
child.stdin.on("error", () => undefined);
const answer = file("stdout.txt");
writeFileSync(answer, "");
child.stdout.on("data", (d) => {
  appendFileSync(answer, d);
  process.stdout.write(d);
});
child.on("error", (err) => {
  console.error(`claude wrapper: cannot start ${real}: ${err.message}`);
  process.exitCode = 127;
});
child.on("close", (code, signal) => {
  writeFileSync(file("end.json"), JSON.stringify({ id, code, signal, wall_ms: Date.now() - started, ended_at: new Date().toISOString() }));
  process.exitCode = code ?? 1;
  process.stdin.destroy();
});
