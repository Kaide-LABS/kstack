// A stand-in for KStack: one AI call through the real wrapper, as the plan, the research and the spec make it. Usage: stand.ts <checkout> <folder> <mode>
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [checkout = ".", dir = ".", mode = "hang", n = "1"] = process.argv.slice(2);
const { runProcess, runCancelScope } = (await import(pathToFileURL(join(checkout, "src/util/exec.ts")).href)) as typeof import("../../src/util/exec.ts");
const log = (t: string): void => appendFileSync(join(dir, "log.txt"), `${t}\n`);
const env = process.env as Record<string, string>;
const scripts: Record<string, string> = {
  // The tool starts a second program, and both stay.
  hang: `echo $$ >> "${dir}/pids"; sleep 300 & echo $! >> "${dir}/pids"; wait`,
  // Ends by itself after four seconds.
  short: `echo $$ >> "${dir}/pids"; sleep 4; echo answer`,
  // A sign-in question on the terminal itself.
  ask: `echo $$ >> "${dir}/pids"; if printf 'Code: ' > /dev/tty && read -r a < /dev/tty; then echo "got $a"; else echo "no terminal"; fi`,
  quick: "exit 0",
};
log(`kstack ${process.pid}`);
const call = (script: string) => runProcess({ command: "/bin/sh", args: ["-c", script], cwd: dir, env, timeoutMs: 60_000, ownGroup: true } as never);
await runCancelScope(new AbortController().signal, async () => {
  if (mode === "quick") {
    const t = performance.now();
    for (let i = 0; i < Number(n); i++) await call(scripts["quick"] as string);
    console.log(((performance.now() - t) / Number(n)).toFixed(2));
    return;
  }
  try { const r = await call(scripts[mode] as string); log(`result ${r.exitCode ?? r.signal} ${r.stdout.trim()}`); } catch (e) { log(`threw ${String(e).slice(0, 120)}`); if (mode === "hang") await new Promise((r) => setTimeout(r, 3000)); }
});
