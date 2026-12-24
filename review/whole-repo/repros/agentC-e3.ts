import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { hostname } from "node:os";
const R = "../../../src";
const { OsaConfig } = await import(`${R}/domain/osa-config.ts`);
const { MinIntervalLimiter } = await import(`${R}/research/net/http.ts`);
const { NoopTrimmer } = await import(`${R}/trim/trimmer.ts`);
const { fakeModel, researchFetch, samplePrd, tempGitRepo } = await import(`${R}/osa/fixtures.test.ts`);
const { runOsaCommand } = await import(`${R}/osa/pipeline.ts`);
const mcp = await import(`${R}/mcp/tools/osa.ts`);
const { runForeground } = await import(`${R}/cli/harnessify/control.ts`);
const { readRunSnapshot } = await import(`${R}/cli/harnessify/run-store.ts`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const RUN_ID = "6e6e6e6e-6e6e-4e6e-8e6e-6e6e6e6e6e6e";
const repoDir = await tempGitRepo();
const git = (...args: string[]): string => execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
const calls: string[] = [];
let n = 0; let release!: () => void; const gate = new Promise<void>((r) => (release = r));
const runDispatchFn = (async (rc: any) => {
  const me = ++n; calls.push(`call#${me}:phase${rc.phase}`);
  if (me === 1) await gate;           // the terminal run's phase 1 turn is "still working"
  const dir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
  await mkdir(`${repoDir}/${dir}`, { recursive: true });
  await writeFile(`${repoDir}/work-phase${rc.phase}-by-call${me}.txt`, "x\n", "utf8");
  await writeFile(rc.is_final_phase ? `${repoDir}/BUILD_COMPLETE.md` : `${repoDir}/${dir}PHASE_${rc.phase + 1}_SPEC.md`, "x\n", "utf8");
  try { git("add", "-A"); git("commit", "-q", "-m", `phase ${rc.phase} work by call ${me}`); } catch (e: any) { calls.push(`call#${me} commit failed: ${String(e.message).split("\n")[0]}`); }
  return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
}) as never;
const pipeline: any = {
  config: OsaConfig.parse({}), textCall: fakeModel({ prd: samplePrd({ risky: false }) }).call,
  research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
  trimmer: { trimmer: new NoopTrimmer("noop"), note: null }, drive: { runDispatchFn }, planOut: { write() {} },
};
const runsDir = `${repoDir}/.osa/runs`;
const errw = { write: (_: string) => {} };
const realOut = process.stdout.write.bind(process.stdout);
// terminal run (as main.ts does it), parked inside phase 1
const cli = runForeground({ runsDir, runId: RUN_ID, pid: process.pid, host: hostname(), pollIntervalMs: 50, err: errw, now: () => new Date(),
  run: () => runOsaCommand({ prompt: "make a word counter", files: [], repoDir, yes: true, json: false, build: true }, { ...pipeline, runId: RUN_ID, interactive: false, gateIo: { show() {}, confirm: async () => true } }) });
for (let i = 0; i < 400 && n === 0; i++) await sleep(50);
console.log("E6 terminal run is inside phase 1; cli snapshot:", (await readRunSnapshot(runsDir, RUN_ID))?.status, "| pid alive:", process.pid);
const s: any = await mcp.osaRunStatus({ repo_dir: repoDir, run_id: RUN_ID }, { pipeline });
console.log("E6 osa_status (as a server that did not start it):", s.state, s.stage, "|", String(s.message).slice(0, 150), "| spec_sha256 offered:", typeof s.spec_sha256 === "string");
const s0: any = await mcp.osaRunStatus({ repo_dir: repoDir }, { pipeline });
console.log("E6 osa_status with no run_id ->", "refusal" in s0 ? s0.refusal : s0.run_id, "| dirs in .osa/runs:", (await readdir(runsDir)).length);
const head0 = git("rev-parse", "HEAD");
const b: any = await mcp.startOsaBuild({ repo_dir: repoDir, run_id: RUN_ID, spec_sha256: s.spec_sha256, decision: "lock" }, { pipeline });
console.log("E6 osa_build on the live terminal run:", "refusal" in b ? "REFUSED: " + b.refusal.slice(0, 200) : b.status + " | " + b.message.slice(0, 140));
await mcp.waitForJobs();
console.log("E6 dispatch calls so far:", calls.join(" ; "));
console.log("E6 HEAD moved while terminal turn still running:", head0 !== git("rev-parse", "HEAD"), "| log:", git("log", "--oneline", "-6").split("\n").map((l) => l.slice(8)).join(" | "));
const s2: any = await mcp.osaRunStatus({ repo_dir: repoDir, run_id: RUN_ID }, { pipeline });
console.log("E6 osa_status now:", s2.state, s2.stage, "| cli snapshot:", (await readRunSnapshot(runsDir, RUN_ID))?.status);
release();
const rep: any = await cli.catch((e: any) => ({ threw: e.message }));
console.log("E6 the terminal run then ended:", JSON.stringify({ ok: rep.ok, stage: rep.stage, threw: rep.threw, problems: rep.problems?.slice(0, 2) }).slice(0, 500));
console.log("E6 all dispatch calls:", calls.join(" ; "));
