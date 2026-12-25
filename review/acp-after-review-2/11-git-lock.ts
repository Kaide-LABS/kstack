// How often does a stop leave a .lock file of git behind, and does it block the person? Usage: 11-git-lock.ts <checkout> [tries]
// KStack's own git commands (add, commit, checkout, update-ref) are run as in a run, and stopped at a random moment, as `cancel` does it.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [checkout = ".", tries = "60"] = process.argv.slice(2);
const { runProcess, runCancelScope } = (await import(pathToFileURL(join(checkout, "src/util/exec.ts")).href)) as typeof import("../../src/util/exec.ts");
const top = mkdtempSync(join(tmpdir(), "ks-lock-")), env = process.env as Record<string, string>, locks: Record<string, number> = {};
const hit: Record<string, number> = {}; let control = 0, tookAll = 0, left = 0, blocked = 0, done = 0, until = Date.now() + 50_000;
await Promise.all([0, 1, 2].map(async (w) => {
  const d = join(top, String(w)); execFileSync("git", ["init", "-q", "-b", "main", d]);
  const git = (...args: string[]) => runProcess({ command: "git", args: ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], cwd: d, env, timeoutMs: 30_000 });
  for (let i = 0; i < 300; i++) writeFileSync(join(d, `f${i}.txt`), `${i}\n`); await git("add", "-A"); await git("commit", "-qm", "base");
  let took = 400, now = "";
  const step = async (...args: string[]): Promise<void> => { now = args[0] as string; await git(...args); now = ""; };
  for (let n = 0; n < Number(tries) / 3 && Date.now() < until; n++) {
    for (let i = 0; i < 2; i++) writeFileSync(join(d, `f${i}.txt`), `${n} ${i} ${Math.random()}\n`);
    const stop = new AbortController(), t = performance.now(); let whole = false; const timer = n < 5 ? undefined : setTimeout(() => { hit[now || "between two commands"] = (hit[now || "between two commands"] ?? 0) + 1; stop.abort(); }, Math.random() * took * 1.1);
    await runCancelScope(stop.signal, async () => { await step("add", "-A"); await step("commit", "-qm", String(n)); await step("checkout", "-q", "-B", "side"); await step("checkout", "-q", "-B", "main"); whole = true; }).catch(() => undefined);
    clearTimeout(timer); if (whole) took = performance.now() - t; if (n >= 5 && !whole) done += 1;
    await new Promise((r) => setTimeout(r, 150));
    const found = readdirSync(join(d, ".git"), { recursive: true }).map(String).filter((f) => f.endsWith(".lock"));
    if (n < 5) control += found.length;
    else if (found.length > 0) { left += 1; for (const f of found) locks[f.replaceAll("\\", "/")] = (locks[f.replaceAll("\\", "/")] ?? 0) + 1; const r = await git("commit", "-q", "--allow-empty", "-m", "after"); if (r.exitCode !== 0) blocked += 1; for (const f of found) rmSync(join(d, ".git", f), { force: true }); }
  }
  tookAll += took;
}));
console.log(`${process.platform}: ${done} stops in the middle of git work (one small commit of two files, ${(tookAll / 3).toFixed(0)} ms), ${left} left a .lock file ${JSON.stringify(locks)}, ${blocked} of them block the next commit; without a stop: ${control}; stopped during ${JSON.stringify(hit)}`);
rmSync(top, { recursive: true, force: true, maxRetries: 5 });
