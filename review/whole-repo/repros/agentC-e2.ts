import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
const R = "../../../src";
const { OsaConfig } = await import(`${R}/domain/osa-config.ts`);
const { MinIntervalLimiter } = await import(`${R}/research/net/http.ts`);
const { NoopTrimmer } = await import(`${R}/trim/trimmer.ts`);
const { fakeModel, researchFetch, samplePrd, tempGitRepo } = await import(`${R}/osa/fixtures.test.ts`);
const { runOsaCommand } = await import(`${R}/osa/pipeline.ts`);
const { MemoryEventSink } = await import(`${R}/osa/events.ts`);
const mcp = await import(`${R}/mcp/tools/osa.ts`);
const { readRunSnapshot } = await import(`${R}/cli/harnessify/run-store.ts`);

function mk(repoDir: string, risky: boolean) {
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
  const st = { block: null as Promise<void> | null, dispatched: [] as number[] };
  const runDispatchFn = (async (rc: any) => {
    st.dispatched.push(rc.phase);
    if (st.block !== null) await st.block;
    const dir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
    await mkdir(`${repoDir}/${dir}`, { recursive: true });
    await writeFile(`${repoDir}/work-phase${rc.phase}.txt`, `phase ${rc.phase} done\n`, "utf8");
    await writeFile(rc.is_final_phase ? `${repoDir}/BUILD_COMPLETE.md` : `${repoDir}/${dir}PHASE_${rc.phase + 1}_SPEC.md`, "x\n", "utf8");
    git("add", "-A"); git("commit", "-q", "-m", `phase ${rc.phase} work`);
    return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
  }) as never;
  const pipeline: any = {
    config: OsaConfig.parse({}),
    textCall: fakeModel({ prd: samplePrd({ risky }) }).call,
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop"), note: null },
    drive: { runDispatchFn }, planOut: { write() {} },
  };
  return { pipeline, st };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- E4: in-process GateIO (what an ACP agent would do)
{
  const repoDir = await tempGitRepo();
  const { pipeline } = mk(repoDir, true);
  // (a) gateIo supplied, interactive not stated, stdin is not a TTY here
  try {
    await runOsaCommand({ prompt: "make a word counter", files: [], repoDir, yes: false, json: false, build: true }, { ...pipeline, gateIo: { show() {}, confirm: async () => true } });
    console.log("E4a: ran");
  } catch (e: any) { console.log("E4a (gateIo given, interactive not given, no TTY):", e.constructor.name, "-", e.message.slice(0, 90)); }
  // (b) gateIo + interactive:true
  const sink = new MemoryEventSink("11111111-1111-4111-8111-111111111111");
  const shows: string[] = []; let atConfirm: string[] = [];
  const rep = await runOsaCommand({ prompt: "make a word counter", files: [], repoDir, yes: false, json: false, build: true },
    { ...pipeline, runId: "11111111-1111-4111-8111-111111111111", interactive: true, events: sink, gateIo: { show: (t: string) => void shows.push(t), confirm: async () => { atConfirm = sink.names().slice(-4); return true; } } });
  console.log("E4b ok:", rep.ok, rep.stage, "| show() calls:", shows.length, shows.map((s) => JSON.stringify(s.slice(0, 40))).join(" / "));
  console.log("E4b last 4 events before confirm():", atConfirm.join(" > "), "| risky in plan:", rep.assumptions.risky);
  const names = sink.names(); const i = names.lastIndexOf("prd_locked");
  console.log("E4b events around gate:", names.slice(i - 3, i + 3).join(" > "));
  console.log("E4b events.jsonl written when deps.events is injected?", await readFile(`${repoDir}/.osa/runs/11111111-1111-4111-8111-111111111111/events.jsonl`, "utf8").then(() => "yes", () => "NO (file absent)"));
  console.log("E4b cli snapshot of that run:", JSON.stringify(await readRunSnapshot(`${repoDir}/.osa/runs`, "11111111-1111-4111-8111-111111111111")).slice(0, 200));
  const s: any = await mcp.osaRunStatus({ repo_dir: repoDir, run_id: "11111111-1111-4111-8111-111111111111" }, { pipeline });
  console.log("E4b osa_status of that run:", JSON.stringify(s).slice(0, 200));
}
// ---- E5: MCP three-step with status polling
{
  const repoDir = await tempGitRepo();
  const { pipeline, st } = mk(repoDir, false);
  const deps = { pipeline, buildWarning: () => null };
  const plan = await mcp.planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, deps);
  console.log("E5 plan run:", plan.run_id.slice(0, 8), "files:", (await readdir(`${repoDir}/.osa/runs/${plan.run_id}`)).join(","));
  console.log("E5 cli snapshot after osa_plan:", (await readRunSnapshot(`${repoDir}/.osa/runs`, plan.run_id))?.status);
  const sp: any = await mcp.startOsaSpec({ repo_dir: repoDir, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" }, deps);
  let s: any;
  for (let i = 0; i < 400; i++) { s = await mcp.osaRunStatus({ repo_dir: repoDir, run_id: plan.run_id }, deps); if (s.state === "awaiting_confirmation" && s.stage === "spec") break; await sleep(50); }
  console.log("E5 at gate: state", s.state, s.stage, "| cli snapshot:", JSON.stringify(await readRunSnapshot(`${repoDir}/.osa/runs`, plan.run_id).then((x: any) => ({ status: x.status, stage: x.stage }))));
  let release!: () => void; st.block = new Promise<void>((r) => (release = r));
  const b: any = await mcp.startOsaBuild({ repo_dir: repoDir, run_id: plan.run_id, spec_sha256: s.spec_sha256, decision: "lock" }, deps);
  for (let i = 0; i < 200 && st.dispatched.length === 0; i++) await sleep(50);
  s = await mcp.osaRunStatus({ repo_dir: repoDir, run_id: plan.run_id }, deps);
  console.log("E5 during phase 1 build: state", s.state, "stage", JSON.stringify(s.stage), "recent:", s.recent_events.map((e: any) => e.event).join(","));
  const c = await mcp.cancelOsaRun({ repo_dir: repoDir, run_id: plan.run_id }, { waitMs: 300 });
  console.log("E5 cancel:", c.status, c.message.slice(0, 120));
  s = await mcp.osaRunStatus({ repo_dir: repoDir, run_id: plan.run_id }, deps);
  console.log("E5 after cancel: state", s.state, "stage", s.stage, "|", String(s.message).slice(0, 200));
  release(); st.block = null;
  await mcp.waitForAbandonedJobs(); await mcp.waitForJobs();
  const names = (await readFile(`${repoDir}/.osa/runs/${plan.run_id}/events.jsonl`, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l).event);
  console.log("E5 events after cancel+release (tail):", names.slice(-8).join(" > "));
  console.log("E5 result files:", (await readdir(`${repoDir}/.osa/runs/${plan.run_id}`)).filter((f) => /mcp-/.test(f)).join(","), "| work-phase1 exists:", await readFile(`${repoDir}/work-phase1.txt`, "utf8").then(() => true, () => false));
  s = await mcp.osaRunStatus({ repo_dir: repoDir, run_id: plan.run_id }, deps);
  console.log("E5 final status: state", s.state, "|", String(s.message).slice(0, 260));
}
