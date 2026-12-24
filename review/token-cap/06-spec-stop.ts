// Check 6: the cap reached during plan or spec, through the MCP calls. Run it with ROOT=<main checkout> too.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Meter, ROOT, config, deps, info, model, tempGitRepo, FakeWorld } from "./kit.ts";
const mcp = await import(join(ROOT, "src/mcp/tools/osa.ts"));
const usage = { plan: 0, spec: 0 };
async function attempt(label: string, cap: number, pad: Record<string, number>): Promise<void> {
  const repo = await tempGitRepo();
  const m = new Meter();
  const w = new FakeWorld(repo, "x");
  const tool = (c: number): any => { const d = deps(w, config(c), model(m, { pad }), m); delete d.runId; delete d.gateIo; return { pipeline: d }; };
  const plan = await mcp.planOsaRun({ repo_dir: repo, prompt: "make a word counter", files: [], answers: {} }, tool(cap));
  usage.plan = m.total;
  const go = { repo_dir: repo, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" };
  const first = await mcp.startOsaSpec(go, tool(cap));
  info(`${label}: osa_spec -> ${first.refusal ?? first.status}`);
  const state = async (): Promise<any> => mcp.osaRunStatus({ repo_dir: repo, run_id: plan.run_id }, tool(cap));
  for (let i = 0; i < 400; i++) { const s = await state(); if (s.state !== "running") break; await new Promise((r) => setTimeout(r, 25)); }
  usage.spec = m.total - usage.plan;
  const s = await state();
  info(`  plan used ${String(usage.plan)}, spec used ${String(usage.spec)}, cap ${String(cap)}`);
  info(`  osa_status: ${s.state} / ${s.stage}: ${String(s.message).split("\n")[0]?.slice(0, 330)}`);
  if (s.state === "awaiting_confirmation" && first.refusal === undefined) { const c = await mcp.startOsaBuild({ repo_dir: repo, run_id: plan.run_id, spec_sha256: s.spec_sha256, decision: "cancel" }, tool(cap)); await mcp.waitForJobs(); void c; return; }
  const retry = await mcp.startOsaSpec(go, tool(50_000_000));
  info(`  cap raised, osa_spec again -> ${retry.refusal ?? retry.status}`);
  const build = await mcp.startOsaBuild({ repo_dir: repo, run_id: plan.run_id, spec_sha256: "0".repeat(64), decision: "lock" }, tool(50_000_000));
  info(`  cap raised, osa_build -> ${(build.refusal ?? build.status).slice(0, 140)}`);
  if (retry.refusal !== undefined) { // by hand: what is missing for a carry-on is only that the recorded stop blocks it
    rmSync(join(repo, ".osa/runs", plan.run_id, "mcp-result.json"));
    const n = m.purposes.length;
    const hand = await mcp.startOsaSpec(go, tool(50_000_000));
    for (let i = 0; i < 400; i++) { if ((await state()).state !== "running") break; await new Promise((r) => setTimeout(r, 25)); }
    const h = await state();
    info(`  mcp-result.json deleted by hand, osa_spec -> ${hand.refusal ?? hand.status}, then ${h.state}/${h.stage}; calls repeated: ${m.purposes.slice(n).join(",").slice(0, 160)}`);
    await mcp.startOsaBuild({ repo_dir: repo, run_id: plan.run_id, spec_sha256: h.spec_sha256, decision: "cancel" }, tool(50_000_000));
    await mcp.waitForJobs();
  }
  if (retry.refusal === undefined) {
    for (let i = 0; i < 400; i++) { if ((await state()).state !== "running") break; await new Promise((r) => setTimeout(r, 25)); }
    info(`  then: ${(await state()).state}`);
    await mcp.startOsaBuild({ repo_dir: repo, run_id: plan.run_id, spec_sha256: (await state()).spec_sha256, decision: "cancel" }, tool(50_000_000));
    await mcp.waitForJobs();
  }
}
await attempt("cap crossed in the spec stage alone", 30_000, { spec: 200_000 });
await attempt("cap crossed in the research stage", 12_000, { "research:node-cli-conventions": 200_000 });
await attempt("plan alone over the cap", 5_000, { intake: 100_000 });
await attempt("plan and spec each under the cap, together over it", 50_000, { intake: 100_000, spec: 60_000 });
process.exit(0);
