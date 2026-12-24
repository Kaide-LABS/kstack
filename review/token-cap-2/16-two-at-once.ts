// Check 1: two processes carry the same run on at the same moment. ROUNDS=<n>. A loser must refuse; only one may make calls.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { check, done, info } from "./kit.ts";
import { HUGE, capped, setCap } from "./kit2.ts";
const read = (p: string): string => (existsSync(p) ? readFileSync(p, "utf8") : "");
const child = (r: any, way: string, at: number, log: string, delay = "5"): Promise<string> => new Promise((ok) => { let out = ""; const c = spawn(process.execPath, [join(import.meta.dirname, "child.ts"), r.repo, r.id, r.go.plan_sha256, way, "no", delay, String(at), log], { env: process.env }); c.stdout.on("data", (x) => (out += x)); c.on("exit", () => ok(out.trim())); });
const rounds = Number(process.env["ROUNDS"] ?? 5);
for (const [label, a, b, terminal, gap] of [["resume + resume, stopped over MCP", "resume", "resume", false, 0], ["osa_spec + resume, stopped over MCP", "osa_spec", "resume", false, 0], ["osa_spec + osa_spec", "osa_spec", "osa_spec", false, 0], ["resume + resume, stopped in a terminal", "resume", "resume", true, 0], ["resume, and osa_spec 1.5 s later", "resume", "osa_spec", false, 1500]] as const) {
  let both = 0; let sample = "";
  await Promise.all(Array.from({ length: rounds }, () => 0).reduce<(() => Promise<void>)[][]>((g, _, i) => { if (i % 2 === 0) g.push([]); g.at(-1)?.push(async () => {
    const r = await capped(); setCap(r.repo, HUGE);
    if (terminal) renameSync(join(r.dir, "mcp-result.json"), join(r.dir, "cli-result.json"));
    const log = join(r.repo, ".osa", "calls.log");
    const at = Date.now() + 2500;
    const out = await Promise.all([child(r, a, at, log, gap === 0 ? "5" : "400"), child(r, b, at + gap, log, gap === 0 ? "5" : "400")]);
    const pids = new Set(read(log).split("\n").filter((l) => l.startsWith("S")).map((l) => l.split(" ")[1]));
    if (pids.size > 1) { both += 1; sample = out.join(" || "); } else if (sample === "") sample = out.join(" || ");
  }); return g; }, []).map(async (g) => { for (const f of g) await f(); }));
  check(`${label}: only one process works`, both === 0, `both worked in ${both} of ${rounds}`);
  info(sample.replace(/\n/g, " / ").slice(0, 420));
}
done();
