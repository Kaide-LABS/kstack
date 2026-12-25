// A Stop when the system's process list (`ps`) works, is slow, hangs or fails. The AI tool is a launcher that starts the real program as its child, as npm's
// `codex` does. Does the real program end too? Usage: node 03-slow-ps.ts <checkout>
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const { runProcess, runCancelScope } = (await import(pathToFileURL(join(process.argv[2] as string, "src/util/exec.ts")).href)) as typeof import("../../src/util/exec.ts");
const path = process.env["PATH"] as string, ps = execFileSync("sh", ["-c", "command -v ps"], { encoding: "utf8" }).trim();
const alive = (p: number): boolean => { try { process.kill(p, 0); return !execFileSync(ps, ["-o", "stat=", "-p", String(p)], { encoding: "utf8" }).startsWith("Z"); } catch { return false; } };
for (const [name, script] of [["ps works", null], ["ps takes 1 s", `sleep 1; exec ${ps} "$@"`], ["ps takes 3 s", `sleep 3; exec ${ps} "$@"`], ["ps takes 8 s", `sleep 8; exec ${ps} "$@"`], ["ps fails", "exit 1"], ["ps hangs", "exec sleep 300"]] as const) {
  const bin = await mkdtemp(join(tmpdir(), "kstack-ps-"));
  if (script !== null) { await writeFile(join(bin, "ps"), `#!/bin/sh\n${script}\n`); await chmod(join(bin, "ps"), 0o755); }
  process.env["PATH"] = script === null ? path : `${bin}:${path}`;
  const pids = join(bin, "pids");
  // The real program writes to the launcher's own output, as an AI tool does.
  await writeFile(join(bin, "launcher.sh"), `sh -c 'while :; do echo working; sleep 0.2; done' &\necho $$ $! > ${pids}\nwait\n`);
  const abort = new AbortController(); let t = 0;
  const run = runCancelScope(abort.signal, () => runProcess({ command: "/bin/sh", args: [join(bin, "launcher.sh")], cwd: tmpdir(), timeoutMs: 100_000 })).then(() => "ended", () => "ended");
  setTimeout(() => { t = Date.now(); abort.abort(); }, 500);
  const r = await Promise.race([run.then((x) => `${x} ${Date.now() - t} ms after the Stop`), new Promise((f) => setTimeout(() => f("the Stop did not come back in 25 s"), 25_500))]);
  await new Promise((f) => setTimeout(f, 17_000));
  const [launcher, real] = (await readFile(pids, "utf8")).trim().split(" ").map(Number) as [number, number];
  console.log(name.padEnd(14), String(r).padEnd(40), `17 s later: launcher ${alive(launcher) ? "RUNS" : "gone"}, real program ${alive(real) ? "STILL RUNS" : "gone"}`);
  for (const p of [launcher, real]) try { process.kill(p, "SIGKILL"); } catch { /* gone */ }
}
process.exit(0);
