// Question 2 and 3: kill -9 before and after every step on an owner file or a run record, then carry the run on to a finished build. PART=<i>/<n> does one share of the cases, ONLY=<way>/<stop> one.
// Stops: the cap (MCP, terminal), a cancel at the approval question, and a server lost at the question. ROOT=<checkout> node kills.ts 2>/dev/null
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { check, done, info } from "./kit.ts";
import { brief, decide, field, lines, rescue, start, until } from "./field.ts";
import { build, mcp } from "./kit2.ts";
const pre = join(import.meta.dirname, "preload.mjs"); const [part = 0, parts = 1] = (process.env["PART"] ?? "0/1").split("/").map(Number); let kills = 0, lost = 0; const where: Record<string, number> = {};
async function prepare(stop: string): Promise<any> {
  if (stop === "MCP" || stop === "terminal") return field(stop); const r = await field("MCP");
  if (stop === "lost") { const c = start(r, "osa_spec", { say: join(r.repo, ".osa", "never") }); await until(() => lines(r).some((l) => l.kind === "G")); c.kill("SIGKILL"); await c.ended; return r; } await mcp.startOsaSpec(r.go, r.tool()); const s = await r.settle();
  if (stop === "cancelled") { await build(r, s.spec_sha256, "cancel"); await r.settle(); await mcp.waitForJobs(); } return r;
}
async function one(way: string, stop: string, at: number): Promise<boolean> {
  const r = await prepare(stop); decide(r, "yes"); const steps = join(r.repo, ".osa", "steps.log"); writeFileSync(steps, ""); 
  const c = start(r, way, { say: r.say }, { PRELOAD: pre, DIE_AT: String(at), STEP_LOG: steps }); const end = await c.ended; if (end !== "SIGKILL") { if (at === 1) info(`${way}/${stop}: not killed: ${end} ${brief(c.out, 200)}`); return false; }
  kills++; const last = readFileSync(steps, "utf8").trim().split("\n").at(-1) ?? ""; const st = await r.status(); const how = await rescue(r);
  if (how.startsWith("LOST")) { lost++; where[`${way}/${stop}: ${last.replace(/^\d+ /, "")} (osa_status ${st.state})`] = 1; info(`${way}/${stop} killed ${last}: ${how.slice(0, 500)}`); } return true;
}
const all = [["osa_spec", "MCP"], ["osa_spec", "terminal"], ["osa_spec", "cancelled"], ["resume", "MCP"], ["resume", "terminal"], ["osa_build", "cancelled"], ["osa_build", "lost"]] as const;
await Promise.all(all.filter((x, i) => i % parts === part && (process.env["ONLY"] === undefined || x.join("/") === process.env["ONLY"])).map(async ([w, s]) => { for (let at = 1; at < 40; at++) if (!(await one(w, s, at))) break; }));
check(`kills ${String(kills)}, runs lost ${String(lost)}`, lost === 0, Object.keys(where).join("; ")); done();
