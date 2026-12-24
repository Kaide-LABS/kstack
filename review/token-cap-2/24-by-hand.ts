// N-1: after a carry-on used up by a broken config, does putting the record of the stop back by hand bring the run back? And a provider that fails in mid carry-on?
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, done, info } from "./kit.ts";
import { HUGE, brief, build, capped, mcp, setCap } from "./kit2.ts";
{
  const r = await capped(); writeFileSync(join(r.repo, "osa.config.json"), "{ oops");
  await mcp.startOsaSpec(r.go, r.tool()); await mcp.waitForJobs(); setCap(r.repo, HUGE);
  renameSync(join(r.dir, "mcp-result.capped.json"), join(r.dir, "mcp-result.json"));
  const a = await mcp.startOsaSpec(r.go, r.tool()); const s = await r.settle();
  check("record put back by hand: carried on to the gate", a.refusal === undefined && s.state === "awaiting_confirmation", brief(a.refusal ?? s.state));
  if (s.spec_sha256) { await build(r, s.spec_sha256, "cancel"); await mcp.waitForJobs(); }
}
{
  let broken = false;
  const r = await capped(30_000, { spec: 200_000 }, (p: string) => { if (broken && p === "spec") throw new Error("the AI tool went away"); });
  setCap(r.repo, HUGE); broken = true;
  await mcp.startOsaSpec(r.go, r.tool()); const s = await r.settle(); broken = false;
  const a = await mcp.startOsaSpec(r.go, r.tool()); info(`an AI tool that fails in mid carry-on: ${s.state}: ${brief(s.message, 120)}; osa_spec again -> ${brief(a.refusal ?? a.status, 90)}`);
}
done();
