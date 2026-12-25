// N-1 / N-2: kill -9 just before and just after EVERY step on a run record (moved aside, put back, written), for both ways, a carry-on that works and one with no AI tool,
// and a run stopped over MCP, in a terminal, or with both records. Afterwards: can the run still be carried on to the gate, was anything built, was a yes ever skipped?
import { spawn } from "node:child_process";
import { copyFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, check, done, info } from "./kit.ts";
import { HUGE, brief, build, capped, events, mcp, resume, setCap } from "./kit2.ts";
const spawnAsync = (args: string[], env: any): Promise<string> => new Promise((ok) => { let out = ""; const c = spawn(process.execPath, args, { env }); c.stdout.on("data", (x) => (out += x)); c.on("exit", (code, sig) => ok(`${sig ?? code} ${out}`)); });
const child = join(import.meta.dirname, "carry-child.ts"), die = join(import.meta.dirname, "die-at.mjs"); let lost = 0, runs = 0, wrongWord = 0;
async function one(way: string, fault: string, stopped: string, at: number): Promise<boolean> {
  const r = await capped(); setCap(r.repo, HUGE); const mcpFile = join(r.dir, "mcp-result.json"), cliFile = join(r.dir, "cli-result.json");
  if (stopped === "terminal") renameSync(mcpFile, cliFile); if (stopped === "both") copyFileSync(mcpFile, cliFile);
  const steps = join(r.repo, ".osa", "steps.log"); writeFileSync(steps, "");
  const out = await spawnAsync(["--import", die, child, r.repo, r.id, r.go.plan_sha256, way, fault, "no", "0", "/dev/null"], { ...process.env, ROOT, DIE_AT: String(at), STEP_LOG: steps });
  const last = readFileSync(steps, "utf8").trim().split("\n").at(-1) ?? ""; const killed = out.startsWith("SIGKILL"); if (!killed) return false; runs++;
  const files = r.names().join(" "), st = await r.status(); const label = `${way}, ${fault}, stopped ${stopped}, killed ${last}`;
  const viaResume = await resume(r, { answer: false }); let how = /harnessify run -- CANCELLED \(exit 22/.test(viaResume.text) ? "resume" : "";
  if (/already being carried on/.test(viaResume.text)) wrongWord++;
  if (how === "") { const a = await mcp.startOsaSpec(r.go, r.tool()); const s = await r.settle(); if (a.refusal === undefined && s.state === "awaiting_confirmation") { how = "osa_spec"; await build(r, s.spec_sha256, "cancel"); await r.settle(); } else how = `LOST ${brief(a.refusal ?? s.message, 100)}`; }
  if (how.startsWith("LOST")) lost++; check(`${label}: still carried on by ${how}; nothing built`, !how.startsWith("LOST") && !events(r).includes("build_started"), `files ${files}; osa_status ${st.state}; resume said: ${brief(viaResume.text, 110)}`); return true;
}
const jobs = ["osa_spec", "resume"].flatMap((w) => ["notool", "none"].flatMap((f) => ["MCP", "terminal", "both"].map((s) => async () => { for (let at = 1; at < 40; at++) if (!(await one(w, f, s, at))) break; })));
await Promise.all([0, 1, 2, 3, 4, 5].map(async (k) => { for (let i = k; i < jobs.length; i += 6) await jobs[i]?.(); }));
info(`${runs} kills, ${lost} runs lost, ${wrongWord} times the reason given was "already being carried on" although nobody was`); done();
