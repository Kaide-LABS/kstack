// Check 2 (R-3): the cap configured at osa_build governs the build turns themselves. Turn 1 prints about 250,000 tokens; the cap in question is 200,000.
import { check, config, deps, done, FakeWorld, Meter, model, tempGitRepo } from "./kit.ts";
import { HUGE, brief, mcp, pause, setCap } from "./kit2.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
await (async () => { for (const [label, before, after, stops] of [["unchanged", 200_000, 200_000, true], ["raised", 200_000, HUGE, false], ["lowered", HUGE, 200_000, true], ["added", null, 200_000, true], ["removed", 200_000, null, false]] as const) {
  const repo = await tempGitRepo(); const m = new Meter(); const w = new FakeWorld(repo, "x"); setCap(repo, before);
  const d = deps(w, config(null), model(m), m, {}, (i: number) => (i === 1 ? 1_000_000 : 400)); delete d.config; delete d.runId; delete d.gateIo; const tool = { pipeline: d };
  const plan = await mcp.planOsaRun({ repo_dir: repo, prompt: "make a word counter", files: [], answers: {} }, tool); w.runId = plan.run_id;
  const st = async (): Promise<any> => { for (;;) { const s = await mcp.osaRunStatus({ repo_dir: repo, run_id: plan.run_id }, tool); if (s.state !== "running") return s; await pause(20); } };
  await mcp.startOsaSpec({ repo_dir: repo, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" }, tool);
  const g = await st(); setCap(repo, after);
  const b = await mcp.startOsaBuild({ repo_dir: repo, run_id: plan.run_id, spec_sha256: g.spec_sha256, decision: "lock" }, tool); await mcp.waitForJobs(); const e = await st();
  const f = join(repo, ".osa/runs", plan.run_id, "token-totals.json"); const saved = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).sessions.reduce((n: number, s: any) => n + s.total, 0) : 0;
  check(`${label}: ${stops ? "stops after the big turn, naming 200000" : "finishes"}`, b.status === "started" && (stops ? e.state === "stopped" && /cap of 200000/.test(JSON.stringify(e.report?.problems)) : e.state === "finished") && saved === m.total, `${e.state}; turns ${w.log.length}; saved ${saved}/${m.total}; ${brief(e.report?.problems?.[0], 190)}`);
} })();
done();
