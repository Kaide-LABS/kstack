// N-2 and the new "put back" step: two processes at the same moment (both tools work, or neither), and a late failure that puts a record back while the other process works.
// ROUNDS=<n>. ROOT=<checkout>. "both worked" = both processes made model calls. No model, no cost.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { ROOT, check, done, info } from "./kit.ts";
import { HUGE, brief, build, capped, events, mcp, pause, resume, setCap, used } from "./kit2.ts";
const read = (p: string): string => (existsSync(p) ? readFileSync(p, "utf8") : "");
const wait = join(import.meta.dirname, "carry-child.ts");
const go = (r: any, way: string, fault: string, answer: string, delay: number, log: string, at = 0): Promise<string> => new Promise((ok) => { let out = ""; const c = spawn(process.execPath, [wait, r.repo, r.id, r.go.plan_sha256, way, fault, answer, String(delay), log, String(at)], { env: { ...process.env, ROOT } }); c.stdout.on("data", (x) => (out += x)); c.on("exit", () => ok(out.trim().replace(/\n/g, " / "))); });
const start = async (stopped: string): Promise<any> => { const r = await capped(); setCap(r.repo, HUGE); const a = join(r.dir, "mcp-result.json"), b = join(r.dir, "cli-result.json"); if (stopped === "terminal") renameSync(a, b); if (stopped === "both") copyFileSync(a, b); return r; };
/** True when both processes were working at the same time (a second one that starts after the first has ended and was declined is allowed). */
const overlap = (log: string): boolean => { const t = new Map<string, number[]>(); for (const l of read(log).split("\n")) { const [k, pid = "", , ms] = l.split(" "); if (k === "S") t.set(pid, [...(t.get(pid) ?? []), Number(ms)]); } const [x, y] = [...t.values()]; return x !== undefined && y !== undefined && Math.min(...x) <= Math.max(...y) && Math.min(...y) <= Math.max(...x); };
const only = process.env["ONLY"];
const rounds = Number(process.env["ROUNDS"] ?? 6); const T: Record<string, { trials: number; bothWorked: number; lostAfterwards: number; built: number }> = {};
async function same(a: string, b: string, stopped: string, fault: string): Promise<void> {
  const r = await start(stopped); const log = join(r.repo, ".osa", "calls.log"); const at = Date.now() + 2000; await Promise.all([go(r, a, fault, "no", 60, log, at), go(r, b, fault, "no", 60, log, at)]);
  const k = `${a} + ${b}, stopped ${stopped}, ${fault === "none" ? "tools work" : "no AI tool"}`; const s = (T[k] ??= { trials: 0, bothWorked: 0, lostAfterwards: 0, built: 0 }); s.trials++; if (overlap(log)) s.bothWorked++; if (events(r).includes("build_started")) s.built++;
  if (fault !== "none") { const again = await resume(r, { answer: false }); let ok = /run -- CANCELLED/.test(again.text); if (!ok) { const x = await mcp.startOsaSpec(r.go, r.tool()); ok = x.refusal === undefined; if (ok) { const g = await r.settle(); await build(r, g.spec_sha256, "cancel"); await r.settle(); } } if (!ok) s.lostAfterwards++; }
}
const jobs: (() => Promise<void>)[] = [];
for (const [a, b] of [["resume", "resume"], ["osa_spec", "resume"], ["osa_spec", "osa_spec"]] as const) for (const st of ["MCP", "terminal", "both"]) for (const f of ["none", "notool"]) for (let i = 0; i < rounds; i++) if (only === undefined || `${a} + ${b}, ${st}`.includes(only)) jobs.push(() => same(a, b, st, f));
if (process.env["LATE"] !== "only") { await Promise.all([0, 1, 2, 3].map(async (k) => { for (let i = k; i < jobs.length; i += 4) await jobs[i]?.(); })); console.table(T); }

// The late failure: a terminal carry-on without a tool is slow to notice it; meanwhile osa_spec (this process) takes the run to the gate; then the terminal puts its record back.
for (const answer of ["lock", "cancel"]) {
  const r = await start("MCP"); const slow = go(r, "resume", "notool", "no", 1500, join(r.repo, ".osa", "slow.log")); while (!r.names().includes("mcp-result.capped.json")) await pause(10);
  const a = await mcp.startOsaSpec(r.go, r.tool()); const g = await r.settle(); const calls = r.m.purposes.length; const out = await slow; const names = r.names().join(" ");
  const b = g.spec_sha256 ? await build(r, g.spec_sha256, answer) : { refusal: "no gate" }; await r.settle(); await mcp.waitForJobs(); const s = await r.status();
  info(`late failure, then ${answer}: this process then says ${g.state}: ${brief(g.message, 160)}; osa_spec ${a.refusal ?? a.status}; terminal: ${brief(out, 120)}; files ${names}; osa_build ${brief(b.refusal ?? b.status, 80)}; ends ${s.state}`);
  const n = r.calls(); const x = await mcp.startOsaSpec(r.go, r.tool()); const y = await resume(r, { answer: false });
  if (answer === "lock") check("   built once, finished, and neither way carries it on again", s.state === "finished" && x.refusal !== undefined && r.calls() === n, `${brief(x.refusal ?? x.status, 80)} | ${brief(y.text, 80)}; calls ${calls}`);
  else { check("   declined: resume does not take it for a cap stop", !/run -- /.test(y.text), brief(y.text, 100)); if (x.refusal === undefined) { const q = await r.settle(); if (q.spec_sha256) await build(r, q.spec_sha256, "cancel"); await r.settle(); } }
  void used;
}
{ // The same, but osa_spec has had no answer yet when the terminal puts the record back.
  const r = await start("MCP"); const slow = go(r, "resume", "notool", "no", 300, join(r.repo, ".osa", "slow.log")); while (!r.names().includes("mcp-result.capped.json")) await pause(10);
  const t = r.tool(); const inner = t.pipeline.textCall; let first = true; t.pipeline.textCall = async (...a: any[]) => { if (first) { first = false; await slow; await pause(200); } return inner(...a); };
  const a = await mcp.startOsaSpec(r.go, t); const out = await slow; await pause(50); const names = r.names().join(" "); let g: any; do { await pause(20); g = await r.status(); } while (g.state === "running"); await pause(3000); g = await r.status();
  const back = names.split(" ").includes("mcp-result.json"); const { specGateRecordPath } = await import(join(ROOT, "src/osa/spec-gate.ts")); const gate = JSON.parse(read(specGateRecordPath(r.repo, r.id)) || "{}"); const b = await build(r, gate.spec_gate_sha256 ?? "", "cancel"); await mcp.waitForJobs();
  info(`late failure before osa_spec had an answer: osa_spec ${a.refusal ?? a.status}; terminal ${brief(out.slice(-190), 190)}; cap record put back while osa_spec works: ${back}; files ${names}; osa_status then ${g.state}: ${brief(g.message, 200)}; osa_build with the hash from the file: ${brief(b.refusal ?? b.status, 120)}`);
}
done();
