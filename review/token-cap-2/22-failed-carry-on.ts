// Is the "one failure ends the run" rule old? A run stopped with osa_cancel (which could always be carried on), then osa_spec with a broken config, or while
// an AI tool cannot be started. Run with ROOT=<3c9d3da> and ROOT=<branch>; on the branch the same is done with a cap stop.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, done, info } from "./kit.ts";
import { HUGE, brief, build, capped, mcp, pause, rig, setCap } from "./kit2.ts";
const isNew = readFileSync(join(ROOT, "src/mcp/tools/osa.ts"), "utf8").includes("stoppedByCap");
for (const start of isNew ? ["cancelled", "cap stop"] : ["cancelled"]) for (const fault of ["broken config", "AI tool not signed in"]) {
  let r: any;
  if (start === "cap stop") r = await capped();
  else { let hit = false; r = await rig(null, {}, async (p: string) => { if (p === "spec" && !hit) { hit = true; await pause(400); } }); await mcp.startOsaSpec(r.go, r.tool()); while (!r.m.purposes.includes("spec")) await pause(10); await mcp.cancelOsaRun({ repo_dir: r.repo, run_id: r.id }); await r.settle(); }
  setCap(r.repo, HUGE);
  let tool = r.tool();
  if (fault === "broken config") writeFileSync(join(r.repo, "osa.config.json"), "{ oops"); else tool = r.tool({ preflight: () => Promise.reject(new Error("claude-code is not signed in")), probeProvider: () => Promise.reject(new Error("claude-code is not signed in")) });
  const a = await mcp.startOsaSpec(r.go, tool); const s = await r.settle();
  if (s.state === "awaiting_confirmation" && s.spec_sha256) { info(`${start}, ${fault}: the fault was not reached`); await build(r, s.spec_sha256, "cancel"); await r.settle(); continue; }
  setCap(r.repo, HUGE);
  const b = await mcp.startOsaSpec(r.go, r.tool());
  info(`${start}, then osa_spec with ${fault} -> ${brief(a.refusal ?? a.status, 80)}; ${s.state}: ${brief(s.message, 130)}`); info(`   fault gone, osa_spec again -> ${brief(b.refusal ?? b.status, 110)}`);
  if (b.refusal === undefined) { const g = await r.settle(); await build(r, g.spec_sha256, "cancel"); await r.settle(); }
}
done();
