// Check 1: stops, declines, cancels and approvals around a carry-on, and whether the approval question is always asked.
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, done, info } from "./kit.ts";
import { HUGE, brief, build, capped, events, mcp, pause, resume, setCap, used, rig } from "./kit2.ts";
const jobs: (() => Promise<void>)[] = [
  async () => { // two cap stops in a row, then the gate, both ways mixed
    const r = await capped();
    const u1 = used(r);
    setCap(r.repo, u1 + 500);
    const a = await mcp.startOsaSpec(r.go, r.tool());
    const s = await r.settle();
    info(`cap raised by too little: osa_spec -> ${a.status ?? a.refusal}; ${s.state}: ${brief(s.message, 150)}; used ${u1} -> ${used(r)}; ${r.names().join(" ")}`);
    check("a second cap stop is again carried on, and says so", s.state === "stopped" && /osa_spec again/.test(s.message));
    setCap(r.repo, HUGE);
    const seen = { asked: 0 };
    const t = await resume(r, { answer: true, seen });
    check("MCP stop, carried on by `harnessify resume`: asked once, built", t.code === 0 && seen.asked === 1 && events(r).includes("build_started"), `${t.code} ${brief(t.text, 90)}; ${r.names().join(" ")}`);
    check("saved total = the fakes' own count", used(r) === r.m.total, `${used(r)}/${r.m.total}`);
    // the finished run
    { const st = await r.status(); check("osa_status of that finished run does not call it interrupted", st.state === "finished", `${st.state}: ${brief(st.message, 260)}`); }
    const n = r.calls();
    const again = await mcp.startOsaSpec(r.go, r.tool());
    if (again.refusal === undefined) { const x = await r.settle(); info(`  osa_spec on the finished run -> started; then ${x.state}: ${brief(x.message, 200)}; new calls ${r.calls() - n}`); if (x.state === "awaiting_confirmation") { await build(r, x.spec_sha256, "cancel"); await r.settle(); } }
    check("a run built by that resume is not started again by osa_spec", again.refusal !== undefined, brief(again.refusal ?? again.message));
  },
  async () => { // declined at the terminal gate
    const r = await capped(); setCap(r.repo, HUGE);
    const seen = { asked: 0 };
    const t = await resume(r, { answer: false, seen });
    check("answering no at the gate builds nothing", seen.asked === 1 && !events(r).includes("build_started") && t.code === 1, brief(t.text, 200));
    const t2 = await resume(r, { answer: true, seen });
    info(`  declined, then resume again: ${t2.code} ${brief(t2.text)} asked ${seen.asked} built ${events(r).includes("build_started")}`);
    check("a declined run is not taken for a cap stop", !events(r).includes("build_started"));
    const s = await r.status();
    info(`  osa_status then: ${s.state}: ${brief(s.message, 300)}`);
  },
  async () => { // cancelled over MCP while carried on
    const r = await capped(LOWCAP, { spec: 200_000 }); setCap(r.repo, HUGE);
    await mcp.startOsaSpec(r.go, r.tool());
    const c = await mcp.cancelOsaRun?.({ repo_dir: r.repo, run_id: r.id }, r.tool());
    await mcp.waitForJobs().catch(() => undefined);
    const s = await r.settle();
    info(`cancel during the carry-on: ${brief(JSON.stringify(c), 120)}; ${s.state}: ${brief(s.message, 200)}; ${r.names().join(" ")}`);
    const t = await resume(r, { answer: true });
    check("a carry-on that was cancelled is not carried on by resume", !events(r).includes("build_started"), `${t.code} ${brief(t.text, 160)}`);
  },
  async () => { // the live gate after osa_spec, approved with osa_build: hash still bound
    const r = await capped(); setCap(r.repo, HUGE);
    await mcp.startOsaSpec(r.go, r.tool());
    const s = await r.settle();
    const bad = await build(r, "0".repeat(64));
    check("after a carry-on osa_build still needs the spec hash", bad.refusal !== undefined && !events(r).includes("build_started"), brief(bad.refusal, 90));
    const ok = await build(r, s.spec_sha256);
    await mcp.waitForJobs(); const e = await r.settle();
    check("then it builds, and the count is right", ok.status === "started" && e.state === "finished" && used(r) === r.m.total, `${e.state} ${used(r)}/${r.m.total}`);
    const again = await mcp.startOsaSpec(r.go, r.tool());
    check("a run built over MCP after a cap stop is final for osa_spec", again.refusal !== undefined, brief(again.refusal, 80));
  },
  async () => { // cap not raised, equal, and barely raised: nothing changed
    const r = await capped(); const before = r.names().join(" ") + JSON.stringify(r.file("mcp-result.json")); const n = r.calls();
    for (const cap of [30_000, 1_000, used(r)]) { setCap(r.repo, cap); const a = await mcp.startOsaSpec(r.go, r.tool()); const t = await resume(r, { answer: true }); check(`cap ${cap} with ${used(r)} used: both refuse and nothing changes`, !!a.refusal && t.code === 1 && r.calls() === n && before === r.names().join(" ") + JSON.stringify(r.file("mcp-result.json")), brief(t.text, 60)); }
    setCap(r.repo, null);
    const t = await resume(r, { answer: true });
    check("cap removed: carried on to the end", t.code === 0, brief(t.text, 60));
  },
  async () => { // what following osa_status does after a terminal finish
    const r = await capped(); setCap(r.repo, HUGE);
    await resume(r, { answer: true });
    const st = await r.status(); const turns = r.w.log.length; const n = r.calls();
    if (st.state !== "finished") { const b = await build(r, st.spec_sha256); await mcp.waitForJobs(); const e = await r.settle(); info(`finished in the terminal, osa_status "${st.state}", osa_build as it advises -> ${brief(b.refusal ?? b.message, 150)}; then ${e.state}: ${brief(e.message, 160)}; new turns ${r.w.log.length - turns}, new calls ${r.calls() - n}`); }
  },
  async () => { // approving the restarted finished run
    const r = await capped(); setCap(r.repo, HUGE);
    await resume(r, { answer: true });
    const turns = r.w.log.length;
    const a = await mcp.startOsaSpec(r.go, r.tool()); const s = await r.settle();
    if (a.refusal === undefined && s.spec_sha256) { const b = await build(r, s.spec_sha256); await mcp.waitForJobs(); const e = await r.settle(); info(`finished in the terminal, osa_spec again and approved -> ${brief(b.refusal ?? b.status, 100)}; ${e.state}: ${brief(e.message, 220)}; new turns ${r.w.log.length - turns}`); }
  },
  async () => { // a cancel request that came too late, then the carry-on
    const r = await capped(); setCap(r.repo, HUGE);
    renameSync(join(r.dir, "mcp-result.json"), join(r.dir, "cli-result.json"));
    writeFileSync(join(r.dir, "cancel-request.json"), JSON.stringify({ runId: r.id, requestedAt: new Date().toISOString() }));
    const slow = r.tool; const seen = { asked: 0 };
    r.tool = (o: any = {}) => { const t = slow(o); const c = t.pipeline.textCall; t.pipeline.textCall = async (...x: any[]) => { await pause(200); return c(...x); }; return t; };
    const t = await resume(r, { answer: true, seen });
    info(`terminal cap stop with a cancel request left beside it, resume -> ${t.code} ${brief(t.text, 220)}; asked ${seen.asked}; ${r.names().join(" ")}`);
    const t2 = await resume(r, { answer: true }); info(`  resume again -> ${t2.code} ${brief(t2.text, 140)}`);
  },
  async () => { // stop while planning
    const r = await rig(1000, { intake: 100_000 }).catch((e) => e);
    info(`cap crossed while planning: ${r instanceof Error ? brief(r.message) : `plan ok, used ${used(r)}`}`);
  },
];
const LOWCAP = 30_000;
// one job map per process: only one run may work per repository, and these use their own repositories, so they may overlap except for waitForJobs
for (const j of jobs) { try { await j(); } catch (e: any) { check(`script error ${brief(e.stack, 400)}`, false); } }
done();
