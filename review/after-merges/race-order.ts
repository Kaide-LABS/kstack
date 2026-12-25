// N-2 without luck: the order of the two processes is forced. "window" = both have passed every check before either takes the record.
// "later" = the second starts 0.7 s after the first, which is still working. Shows which orders let both work. ROOT=<checkout>.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, info } from "./kit.ts";
import { HUGE, brief, capped, setCap } from "./kit2.ts";
const go = (r: any, way: string, hold: number, log: string, at = 0): Promise<string> => new Promise((ok) => { let out = ""; const c = spawn(process.execPath, ["--import", join(import.meta.dirname, "hold-rename.mjs"), join(import.meta.dirname, "carry-child.ts"), r.repo, r.id, r.go.plan_sha256, way, "none", "no", "150", log, String(at)], { env: { ...process.env, ROOT, HOLD: String(hold) } }); c.stdout.on("data", (x) => (out += x)); c.on("exit", () => ok(out.trim().replace(/\n/g, " / "))); });
const workers = (log: string): number => new Set((existsSync(log) ? readFileSync(log, "utf8") : "").split("\n").filter((l) => l.startsWith("S")).map((l) => l.split(" ")[1])).size;
await Promise.all([["resume", "resume"], ["osa_spec", "resume"], ["osa_spec", "osa_spec"]].map(async ([a = "", b = ""]) => {
  let both = 0, sample = ""; for (let i = 0; i < 3; i++) { const r = await capped(); setCap(r.repo, HUGE); const log = join(r.repo, ".osa", "c.log"); const at = Date.now() + 1500; const out = await Promise.all([go(r, a, 1200, log, at), go(r, b, 1200, log, at)]); if (workers(log) > 1) both++; sample = out.map((x) => brief(x, 110)).join(" || "); }
  info(`window, ${a} + ${b}: both worked in ${both} of 3 -- ${sample}`);
}));
await Promise.all(([["resume", "osa_spec"], ["osa_spec", "resume"], ["osa_spec", "osa_spec"], ["resume", "resume"]] as const).map(async ([a, b]) => {
  let both = 0; for (let i = 0; i < 2; i++) { const r = await capped(); setCap(r.repo, HUGE); const log = join(r.repo, ".osa", "c.log"); const at = Date.now() + 2000; await Promise.all([go(r, a, 0, log, at), go(r, b, 0, log, at + 700)]); if (workers(log) > 1) both++; }
  info(`${a} first, ${b} 700 ms later, while the first still works: both worked in ${both} of 2`);
}));
process.exit(0);
