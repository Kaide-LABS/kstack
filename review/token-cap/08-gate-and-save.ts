// Checks 2, 4, 7: a cap changed while the run waits at a live gate; a save that fails; the price of a save.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { FakeWorld, Meter, PLAN, ROOT, SPEC, check, config, deps, done, info, model, opts, session, tempGitRepo, totals, totalsFile, world } from "./kit.ts";
const mcp = await import(join(ROOT, "src/mcp/tools/osa.ts"));
for (const [label, before, after] of [["lowered below what was used", 50_000_000, 5_000], ["raised", 14_000, 50_000_000]] as const) {
  const repo = await tempGitRepo();
  const m = new Meter();
  const w = new FakeWorld(repo, "x");
  const tool = (c: number): any => { const d = deps(w, config(c), model(m), m, {}, () => 40_000); delete d.runId; delete d.gateIo; return { pipeline: d }; };
  const plan = await mcp.planOsaRun({ repo_dir: repo, prompt: "make a word counter", files: [], answers: {} }, tool(before));
  w.runId = plan.run_id;
  await mcp.startOsaSpec({ repo_dir: repo, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" }, tool(before));
  const state = async (): Promise<any> => mcp.osaRunStatus({ repo_dir: repo, run_id: plan.run_id }, tool(after));
  for (let i = 0; i < 400; i++) { if ((await state()).state !== "running") break; await new Promise((r) => setTimeout(r, 25)); }
  const g = await state();
  const used = m.total;
  const b = await mcp.startOsaBuild({ repo_dir: repo, run_id: plan.run_id, spec_sha256: g.spec_sha256, decision: "lock" }, tool(after));
  await mcp.waitForJobs();
  const e = await state();
  info(`cap ${label} at a live gate (${String(before)} -> ${String(after)}): used ${String(used)} at the gate; osa_build -> ${(b.refusal ?? b.status).slice(0, 90)}; used after ${String(m.total)}; ${e.state}: ${String(e.report?.problems?.[0] ?? "").slice(0, 160)}`);
  check(`a cap ${label} while the run waits at a live gate is followed`, label === "raised" ? e.state === "finished" : m.total === used);
}
{ // the save fails in mid-session
  const { repo, w } = await world();
  const m = new Meter();
  await session(opts(repo, PLAN), deps(w, config(50_000_000), model(m), m));
  let once = false;
  const s = await session(opts(repo, SPEC), deps(w, config(50_000_000), model(m, { hook: (p) => { if (p === "spec" && !once) { once = true; rmSync(totalsFile(repo)); mkdirSync(totalsFile(repo)); } } }), m));
  check("a save that fails is said, and does not stop the run", s.ok && s.warnings.some((x) => x.includes("could not be saved")), s.warnings.filter((x) => x.includes("token")).join(" | "));
}
{ // the price of one save, small file and one with 200 sessions
  const repo = await tempGitRepo();
  const { emptyTally } = await import(join(ROOT, "src/osa/tokens.ts"));
  for (const n of [1, 200]) {
    for (let k = 0; k < n; k++) await totals.recordSessionTokens(repo, `r${String(n)}`, `s${String(k)}`, emptyTally());
    const l = await totals.RunTokenLedger.open(repo, `r${String(n)}`);
    const t = performance.now();
    for (let k = 0; k < 100; k++) await l.save(emptyTally());
    info(`one save with ${String(n)} earlier session(s): ${((performance.now() - t) / 100).toFixed(2)} ms`);
  }
}
done();
