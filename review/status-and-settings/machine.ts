// One "computer": plans a run of its own in a folder it is given, and builds it. Writes when its builder turns start and end.   node machine.ts <repo> <name> <log>
import { appendFileSync } from "node:fs"; import { join } from "node:path";
import { FakeWorld, Meter, ROOT, config, deps, model } from "./kit.ts"; import { mcp, pause, setCap } from "./kit2.ts";
const [repo = "", name = "", log = ""] = process.argv.slice(2); const say = (s: string): void => appendFileSync(log, `${String(Date.now() % 1e6)} ${name} (pid ${String(process.pid)}) ${s}\n`); void ROOT; void join;
if (name === "B") await pause(1500); const m = new Meter(); const w = new FakeWorld(repo, "x"); const call = model(m); const d = deps(w, config(null), call, m); delete d.runId; delete d.config; delete d.gateIo; let n = 0;
const turn = d.drive.runProcessFn; d.drive.runProcessFn = async (x: any) => { const k = ++n; say(`builder turn ${String(k)} starts`); await pause(1500); const r = await turn(x); say(`builder turn ${String(k)} ends`); return r; };
const t = { pipeline: d }; const p = await mcp.planOsaRun({ repo_dir: repo, prompt: "make a word counter", files: [], answers: {} }, t); w.runId = p.run_id; const st = () => mcp.osaRunStatus({ repo_dir: repo, run_id: p.run_id }, t);
await mcp.startOsaSpec({ repo_dir: repo, run_id: p.run_id, plan_sha256: p.plan_sha256, decision: "go" }, t); let s: any; do { await pause(30); s = await st(); } while (s.state === "running"); say(`at the approval: ${s.state}`);
if (name === "B") await pause(1200);
const b = await mcp.startOsaBuild({ repo_dir: repo, run_id: p.run_id, spec_sha256: s.spec_sha256, decision: "lock", accept_risky_assumptions: false }, t); say(`yes: ${b.refusal ?? b.status}`); await mcp.waitForJobs(); s = await st(); say(`ends ${s.state} ${String(s.message).replace(/\s+/g, " ").slice(0, 120)} ${JSON.stringify(s.report?.problems ?? s.report ?? "").slice(0, 260)}`); void setCap; process.exit(0);
