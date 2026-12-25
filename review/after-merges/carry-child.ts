// One process that carries a run on. node [--import die-at.mjs] carry-child.ts <repo> <run> <plan sha> <osa_spec|resume> <FAULT> <answer> <delay ms> <log> [start at, epoch ms]
// FAULT: none | notool (every call fails as if the tool cannot start) | throws (the call itself throws) | half (the spec call fails, earlier ones answer). Answer: yes | no.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { FakeWorld, Meter, ROOT, config, deps, model } from "./kit.ts";
import { build, control, mcp, pause, runHarnessify } from "./kit2.ts";
const [repo = "", id = "", sha = "", way = "", fault = "none", answer = "no", delay = "0", log = "/dev/null", at = "0"] = process.argv.slice(2);
const { InternalError } = await import(join(ROOT, "src/domain/errors.ts"));
const m = new Meter(); const w = new FakeWorld(repo, id); const ok = model(m, { delayMs: Number(delay) });
const call = async (provider: string, req: any, purpose: string): Promise<any> => {
  appendFileSync(log, `S ${process.pid} ${purpose.replaceAll(" ", "-")} ${Date.now()}\n`); await pause(Number(delay));
  if (fault === "throws") throw new Error("spawn ENOENT");
  if (fault === "notool" || (fault === "half" && purpose === "spec")) return { provider, outcome: { ok: false, text: null, failure: new InternalError("the AI tool could not be started", { provider }) }, durationMs: 1 };
  return ok(provider, req, purpose);
};
const d = deps(w, config(null), call, m); delete d.config; delete d.runId; delete d.gateIo;
await pause(Math.max(0, Number(at) - Date.now()));
const say = (s: string): void => void process.stdout.write(`${s.replace(/\s+/g, " ").slice(0, 300)}\n`);
if (way === "osa_spec") {
  const a = await mcp.startOsaSpec({ repo_dir: repo, run_id: id, plan_sha256: sha, decision: "go" }, { pipeline: d }); say(`osa_spec: ${a.refusal ?? a.status}`);
  if (a.refusal === undefined) {
    let s: any; do { await pause(20); s = await mcp.osaRunStatus({ repo_dir: repo, run_id: id }, { pipeline: d }); } while (s.state === "running"); say(`then ${s.state}: ${s.message}`);
    if (s.state === "awaiting_confirmation") { appendFileSync(log, `G ${process.pid}\n`); if (answer === "hang") await pause(1e6); const b = await build({ repo, id, tool: () => ({ pipeline: d }) } as any, s.spec_sha256, answer === "yes" ? "lock" : "cancel"); say(`osa_build: ${b.refusal ?? b.status}`); await mcp.waitForJobs(); }
  }
} else {
  let text = ""; const io = { write: (s: string) => void (text += s) };
  const pipeline = { ...d, interactive: true, gateIo: { show: () => undefined, confirm: () => { appendFileSync(log, `G ${process.pid}\n`); return Promise.resolve(answer === "yes"); } } }; const runsDir = join(repo, ".osa", "runs");
  const code = await runHarnessify(["resume", id], { runsDir, now: () => Date.now(), out: io, err: io, resume: (i: string, x: any) => control.defaultResume(repo, runsDir, i, x, io, { pipeline }) } as any); say(`resume: exit ${code}: ${text}`);
}
process.exit(0);
