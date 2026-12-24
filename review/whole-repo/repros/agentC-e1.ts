import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile, readdir } from "node:fs/promises";
const R = "../../../src";
const { OsaConfig } = await import(`${R}/domain/osa-config.ts`);
const { MinIntervalLimiter } = await import(`${R}/research/net/http.ts`);
const { NoopTrimmer } = await import(`${R}/trim/trimmer.ts`);
const { fakeModel, researchFetch, samplePrd, tempGitRepo } = await import(`${R}/osa/fixtures.test.ts`);
const { runOsaCommand } = await import(`${R}/osa/pipeline.ts`);
const mcp = await import(`${R}/mcp/tools/osa.ts`);
const { defaultResume, runForeground } = await import(`${R}/cli/harnessify/control.ts`);
const { readRunSnapshot } = await import(`${R}/cli/harnessify/run-store.ts`);
const { runHarnessify } = await import(`${R}/cli/harnessify/index.ts`);
const { hostname } = await import("node:os");

const RUN_ID = "5e5e5e5e-5e5e-4e5e-8e5e-5e5e5e5e5e5e";
const repoDir = await tempGitRepo();
const git = (...args: string[]): string => execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
const failPhase2 = { value: true };
let block: Promise<void> | null = null;
const dispatched: number[] = [];
const runDispatchFn = (async (rc: any) => {
  dispatched.push(rc.phase);
  if (block !== null) await block;
  const dir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
  await mkdir(`${repoDir}/${dir}`, { recursive: true });
  if (rc.phase === 2 && failPhase2.value) return { ok: false, exitCode: 1, turns: [], halt: null, problems: ["phase 2 dispatch failed"], warnings: [] };
  await writeFile(`${repoDir}/work-phase${rc.phase}.txt`, `phase ${rc.phase} done\n`, "utf8");
  await writeFile(rc.is_final_phase ? `${repoDir}/BUILD_COMPLETE.md` : `${repoDir}/${dir}PHASE_${rc.phase + 1}_SPEC.md`, "x\n", "utf8");
  git("add", "-A"); git("commit", "-q", "-m", `phase ${rc.phase} work`);
  return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
}) as never;
const pipeline: any = {
  config: OsaConfig.parse({}),
  textCall: fakeModel({ prd: samplePrd({ risky: false }) }).call,
  research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
  trimmer: { trimmer: new NoopTrimmer("noop"), note: null },
  drive: { runDispatchFn },
  planOut: { write() {} },
};
const runsDir = `${repoDir}/.osa/runs`;
const errw = { write: (c: string) => void process.stdout.write("  [err] " + c) };
// --- E1: run exactly as the CLI foreground wrapper does
const report = await runForeground({ runsDir, runId: RUN_ID, pid: process.pid, host: hostname(), pollIntervalMs: 50, err: errw, now: () => new Date(),
  run: () => runOsaCommand({ prompt: "make a word counter", files: [], repoDir, yes: true, json: false, build: true }, { ...pipeline, runId: RUN_ID, interactive: false }) });
console.log("E1 report ok/stage:", report.ok, report.stage, "files:", (await readdir(`${runsDir}/${RUN_ID}`)).join(","));
const evs = (await readFile(`${runsDir}/${RUN_ID}/events.jsonl`, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
console.log("E1 events:", evs.map((e: any) => e.event + (e.event === "prd_integrity_verified" ? `(${e.data.where})` : e.event === "prd_locked" ? `(unattended=${e.data.unattended})` : "")).join(" > "));
console.log("E1 keys of one line:", Object.keys(evs[0]).join(","));
console.log("E1 snapshot:", JSON.stringify(await readRunSnapshot(runsDir, RUN_ID)));
console.log("E1 mcp status:", JSON.stringify(await mcp.osaRunStatus({ repo_dir: repoDir, run_id: RUN_ID }, { pipeline })).slice(0, 260));

// --- E3: crashed CLI run (no cli-result.json)
const saved = await readFile(`${runsDir}/${RUN_ID}/cli-result.json`, "utf8");
await rm(`${runsDir}/${RUN_ID}/cli-result.json`);
console.log("E3 snapshot without cli-result (process dead):", (await readRunSnapshot(runsDir, RUN_ID))?.status);
let out = ""; let err = "";
const hd: any = { runsDir, pollIntervalMs: 50, now: () => Date.now(), out: { write: (c: string) => void (out += c) }, err: { write: (c: string) => void (err += c) }, runFlow: async () => 99,
  resume: (id: string, o: any) => defaultResume(repoDir, runsDir, id, o, errw, { pipeline }), cancel: async () => 77, hostName: () => hostname(), notify: async () => {}, notifyConfig: false };
console.log("E3 resume verb exit:", await runHarnessify(["resume", RUN_ID], hd), "|", err.trim()); err = "";
await writeFile(`${runsDir}/${RUN_ID}/cli-result.json`, saved);

// --- E2: resume, blocked mid-phase
failPhase2.value = false; dispatched.length = 0;
let release!: () => void; block = new Promise<void>((r) => (release = r));
const p = runHarnessify(["resume", RUN_ID], hd);
for (let i = 0; i < 200 && dispatched.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
console.log("E2 dispatched during resume:", dispatched, "jobs:", mcp.runningJobs());
console.log("E2 CLI snapshot while resumed build is running:", (await readRunSnapshot(runsDir, RUN_ID))?.status);
const st: any = await mcp.osaRunStatus({ repo_dir: repoDir, run_id: RUN_ID }, { pipeline });
console.log("E2 osa_status while running: state=", st.state, "stage=", st.stage, "| msg:", String(st.message).slice(0, 80));
const hd2 = { ...hd, cancel: async () => 77 };
console.log("E2 cancel verb exit:", await runHarnessify(["cancel", RUN_ID], hd2), "|", err.trim()); err = "";
console.log("E2 files:", (await readdir(`${runsDir}/${RUN_ID}`)).filter((f) => /cli-|mcp-|cancel/.test(f)).join(","));
release(); block = null;
console.log("E2 resume exit:", await p);
console.log("E2 final snapshot:", (await readRunSnapshot(runsDir, RUN_ID))?.status, "files:", (await readdir(`${runsDir}/${RUN_ID}`)).filter((f) => /cli-|mcp-|cancel/.test(f)).join(","));
const evs2 = (await readFile(`${runsDir}/${RUN_ID}/events.jsonl`, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
console.log("E2 events of resumed session:", evs2.slice(evs.length).map((e: any) => e.event).join(" > "));
