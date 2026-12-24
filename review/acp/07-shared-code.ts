// The changed kill in src/util/exec.ts as the terminal and the MCP server use it. Usage: node 07-shared-code.ts [path to another checkout's src]
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const src = process.argv[2] !== undefined ? resolve(process.argv[2]) : new URL("../../src", import.meta.url).pathname;
const { runProcess, runCancelScope } = (await import(`${src}/util/exec.ts`)) as typeof import("../../src/util/exec.ts");
// A killed process whose new parent has not collected it yet (state Z) still answers signal 0, so the state is read (Linux only).
const alive = (p: number): boolean => { try { return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${String(p)}/stat`, "utf8")); } catch { return false; } };
const dir = mkdtempSync(join(tmpdir(), "kstack-kill-"));
const js = join(dir, "launcher.mjs");
writeFileSync(js, 'import{spawn}from"node:child_process";import{writeFileSync}from"node:fs";const c=spawn(process.execPath,["-e","setInterval(()=>{},1e3)"],{stdio:"ignore"});writeFileSync(process.argv[2],`${process.pid} ${c.pid}`);setInterval(()=>{},1e3);');
const times: number[] = []; let orphans = 0;
for (let i = 0; i < 5; i++) {
  const f = join(dir, `p${String(i)}`); const abort = new AbortController();
  const run = runCancelScope(abort.signal, () => runProcess({ command: process.execPath, args: [js, f], cwd: dir, timeoutMs: 60_000, env: { ...(process.env as Record<string, string>) } }));
  while (!existsSync(f) || readFileSync(f, "utf8") === "") await new Promise((r) => setTimeout(r, 20));
  const t = Date.now(); abort.abort(); await run; times.push(Date.now() - t);
  await new Promise((r) => setTimeout(r, 100));
  for (const p of readFileSync(f, "utf8").split(" ").map(Number)) if (alive(p)) { orphans++; process.kill(p, "SIGKILL"); }
}
console.log(`cancel returned after ${times.join(", ")} ms; processes left running: ${String(orphans)} of 10`);
