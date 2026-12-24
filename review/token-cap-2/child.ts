// One process that carries a run on: node child.ts <repo> <run> <plan sha> <osa_spec|resume> <yes|no> <delay ms per call> <start at, epoch ms> [log]
// Every fake call is written to <log> as "S <pid> <purpose>" when it starts and "E <pid> <tokens>" when it ends.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { FakeWorld, Meter, config, deps, model } from "./kit.ts";
import { build, control, mcp, pause, runHarnessify } from "./kit2.ts";
const [repo = "", id = "", sha = "", way = "", yes = "", delay = "0", at = "0", log = "/dev/null"] = process.argv.slice(2);
const m = new Meter();
const add = m.add.bind(m);
m.add = (kind: any, sent: number, got: number) => { const b = m.total; add(kind, sent, got); appendFileSync(log, `E ${process.pid} ${m.total - b}\n`); };
const w = new FakeWorld(repo, id);
const d = deps(w, config(null), model(m, { delayMs: Number(delay), hook: (p) => appendFileSync(log, `S ${process.pid} ${p}\n`) }), m);
delete d.config; delete d.runId; delete d.gateIo;
const say = (s: string): void => { process.stdout.write(`${s.replace(/\s+/g, " ").slice(0, 260)}\n`); };
await pause(Math.max(0, Number(at) - Date.now()));
if (way === "osa_spec") {
  const a = await mcp.startOsaSpec({ repo_dir: repo, run_id: id, plan_sha256: sha, decision: "go" }, { pipeline: d });
  say(`osa_spec: ${a.refusal ?? a.status}`);
  if (a.refusal === undefined) {
    let s: any;
    do { await pause(30); s = await mcp.osaRunStatus({ repo_dir: repo, run_id: id }, { pipeline: d }); } while (s.state === "running");
    say(`then ${s.state}: ${s.message}`);
    if (s.state === "awaiting_confirmation") { const r: any = { repo, id, tool: () => ({ pipeline: d }) }; const b = await build(r, s.spec_sha256, yes === "yes" ? "lock" : "cancel"); say(`osa_build: ${b.refusal ?? b.status}`); await mcp.waitForJobs(); s = await mcp.osaRunStatus({ repo_dir: repo, run_id: id }, { pipeline: d }); say(`end ${s.state}: ${s.message}`); }
  }
} else {
  let text = "";
  const io = { write: (s: string) => void (text += s) };
  const pipeline = { ...d, interactive: true, gateIo: { show: () => undefined, confirm: () => { appendFileSync(log, `G ${process.pid}\n`); return yes === "hang" ? new Promise(() => setInterval(() => undefined, 1000)) : Promise.resolve(yes === "yes"); } } };
  const runsDir = join(repo, ".osa", "runs");
  const code = await runHarnessify(["resume", id], { runsDir, now: () => Date.now(), out: io, err: io, resume: (i: string, x: any) => control.defaultResume(repo, runsDir, i, x, io, { pipeline }) } as any);
  say(`resume: exit ${code}: ${text}`);
}
process.exit(0);
