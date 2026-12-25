// One process that carries a run on, as the MCP server ("osa_spec", "osa_build") or as a terminal ("resume"). Fake AI tools only.
// node worker.ts <repo> <run> <plan sha> <way> <log> [json]. json: say (file whose content is the person's answer, "yes" or "no"; waited for), textMs, turnMs.
// The log gets "S pid what ms" when an AI tool starts, "D pid what ms" when it is done, "G pid" at the approval question.
import { pathToFileURL } from "node:url";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FakeWorld, Meter, ROOT, config, deps, model } from "./kit.ts";
import { control, mcp, pause, runHarnessify } from "./kit2.ts";
const [repo = "", id = "", sha = "", way = "", log = "/dev/null", raw = "{}"] = process.argv.slice(2);
const o = JSON.parse(raw) as { say?: string; textMs?: number; turnMs?: number; spec?: string; startAt?: number };
const { runProcess } = await import(pathToFileURL(join(ROOT, "src/util/exec.ts")).href);
const note = (k: string, what: string): void => appendFileSync(log, `${k} ${process.pid} ${what.replaceAll(" ", "-")} ${Date.now()}\n`);
// The waiting is a real child process, so a cancel kills it as it kills a real AI tool.
const tool = async (ms: number): Promise<void> => { if (ms > 0) await runProcess({ command: process.execPath, args: ["-e", `setTimeout(()=>{},${String(ms)})`], cwd: repo, timeoutMs: 600_000 }); };
const m = new Meter(); const w = new FakeWorld(repo, id); const inner = model(m);
const call = async (p: string, req: any, purpose: string): Promise<any> => { note("S", purpose); await tool(o.textMs ?? 0); const r = await inner(p, req, purpose); note("D", purpose); return r; };
const d = deps(w, config(null), call, m); delete d.config; delete d.runId; delete d.gateIo;
const turn = d.drive.runProcessFn; let n = 0;
d.drive.runProcessFn = async (x: any) => { const k = `turn${String(++n)}`; note("S", k); await tool(o.turnMs ?? 0); const r = await turn(x); note("D", k); return r; };
const answer = async (): Promise<boolean> => { note("G", "gate"); while (o.say !== undefined && !existsSync(o.say)) await pause(20); return o.say === undefined || readFileSync(o.say, "utf8").trim() === "yes"; };
const say = (s: string): void => void process.stdout.write(`${s.replace(/\s+/g, " ").slice(0, 420)}\n`);
await pause(Math.max(0, (o.startAt ?? 0) - Date.now()));
const t = { pipeline: d }; const status = (): Promise<any> => mcp.osaRunStatus({ repo_dir: repo, run_id: id }, t);
const build = (h: string, decision: string): Promise<any> => mcp.startOsaBuild({ repo_dir: repo, run_id: id, spec_sha256: h, decision, accept_risky_assumptions: false }, t);
try {
  if (way === "osa_spec") {
    const a = await mcp.startOsaSpec({ repo_dir: repo, run_id: id, plan_sha256: sha, decision: "go" }, t); say(`osa_spec: ${a.refusal ?? a.status}`);
    if (a.refusal === undefined) {
      let s: any; do { await pause(20); s = await status(); } while (s.state === "running"); say(`state ${s.state} ${s.state === "awaiting_confirmation" ? "" : s.message}`);
      if (s.state === "awaiting_confirmation") { const yes = await answer(); const b = await build(s.spec_sha256, yes ? "lock" : "cancel"); say(`osa_build: ${b.refusal ?? b.status}`); await mcp.waitForJobs(); s = await status(); say(`ends ${s.state}: ${s.message}`); }
    }
  } else if (way === "osa_build") {
    const s0 = await status(); say(`status before: ${s0.state}`); const b = await build(o.spec ?? s0.spec_sha256 ?? "0".repeat(64), "lock"); say(`osa_build: ${b.refusal ?? b.status}`); await mcp.waitForJobs(); const s = await status(); say(`ends ${s.state}: ${s.message}`);
  } else {
    let text = ""; const io = { write: (x: string) => void (text += x) }; const runsDir = join(repo, ".osa", "runs");
    const pipeline = { ...d, interactive: true, gateIo: { show: () => undefined, confirm: answer } };
    const code = await runHarnessify(["resume", id], { runsDir, now: () => Date.now(), out: io, err: io, resume: (i: string, x: any) => control.defaultResume(repo, runsDir, i, x, io, { pipeline }) } as any); say(`resume: exit ${String(code)}: ${text}`);
  }
} catch (e: any) { say(`THREW ${String(e?.stack ?? e)}`); }
process.exit(0);
