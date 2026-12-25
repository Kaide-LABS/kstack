// Question 8, on a merge with feat/acp: does a run stopped the way the ACP agent stops one give its owner back, can the same process and another one carry it on,
// and does releaseUnstartedBuild (called before every ACP approval) respect another process's run? ROOT=<merged checkout> node acp-owner.ts 2>/dev/null
import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs"; import { join } from "node:path";
import { ROOT, check, done, info } from "./kit.ts"; import { brief, decide, events, field, lines, pause, rescue, start, until } from "./field.ts"; import { build, mcp } from "./kit2.ts";
const own = await import(join(ROOT, "src/osa/run-owner.ts")); const look = async (r: any): Promise<string | null> => (await own.lookAtRun(r.dir)).heldBy;
await Promise.all([async () => {
  const r = await field(); const slow = r.tool(); const inner = slow.pipeline.textCall; let n = 0; slow.pipeline.textCall = async (...a: any[]) => { n++; await pause(400); return inner(...a); };
  await mcp.startOsaSpec(r.go, slow); await until(() => n > 0); check("while it works, this process owns the run", (await look(r)) === "this process"); await mcp.interruptOsaRun(r.id, 5000); await pause(300);
  check("stopped as ACP stops a run: the run is free again", (await look(r)) === null); const a = await mcp.startOsaSpec(r.go, r.tool()); const s = await r.settle(); check("the same process carries it on, not refused as its own", a.refusal === undefined && s.state === "awaiting_confirmation", brief(a.refusal ?? s.state));
  check("waiting at the approval: still owned", (await look(r)) === "this process"); const t = r.tool(); const turn = t.pipeline.drive.runProcessFn; void turn; await build(r, s.spec_sha256); await until(() => events(r).includes("build_started")); await mcp.interruptOsaRun(r.id, 8000); await pause(500);
  check("a build stopped as ACP stops it: free", (await look(r)) === null); await mcp.releaseUnstartedBuild(r.repo, r.id); const how = await rescue(r); check("and it can be finished", !how.startsWith("LOST"), how); check("free at the end", (await look(r)) === null);
}, async () => {
  const r = await field(); const c = start(r, "osa_spec", { say: r.say }); await until(() => lines(r).some((l) => l.kind === "G")); const s = await r.status(); info(`a run waiting at the approval in another living process: osa_status here says ${s.state}: ${brief(s.message, 150)}`);
  const b = await build(r, s.spec_sha256); info(`   osa_build here: ${brief(b.refusal ?? b.status, 330)}`); const no = await build(r, s.spec_sha256, "cancel"); info(`   osa_build cancel here: ${brief(no.refusal ?? no.status, 120)}`);
  appendFileSync(join(r.dir, "events.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), event: "build_started", data: {} })}\n`); // the moment after its approval
  if (mcp.releaseUnstartedBuild) { await mcp.releaseUnstartedBuild(r.repo, r.id); const f = join(r.dir, "mcp-result.json"); check("releaseUnstartedBuild leaves another process's run alone", !existsSync(f), existsSync(f) ? `wrote ${brief(readFileSync(f, "utf8"), 160)}` : ""); }
  decide(r, "no"); await c.ended; info(`   files ${readdirSync(r.dir).filter((n: string) => /result|owner/.test(n)).join(" ")}`);
}].map((f) => f().catch((e: any) => info(`SCRIPT FAILED ${String(e?.stack).slice(0, 400)}`)))); done();
