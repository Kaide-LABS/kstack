// A second KStack process with the same fake AI tools. Usage: node peer.ts <mode> <repoDir> <fakeDir> [runId]
//   terminal   a whole run as src/cli/main.ts drives it (runForeground + runOsaCommand, --yes)
//   mcp        osa_plan, osa_spec, osa_build one after the other, as an MCP client calls them
//   mcp-build  osa_build on an existing run
//   mcp-status osa_status on an existing run
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { fakeToolDeps } from "../../src/acp/fakes.test.ts";
import { runForeground } from "../../src/cli/harnessify/control.ts";
import { osaRunStatus, planOsaRun, runningJobs, startOsaBuild, startOsaSpec, waitForJobs, isWaitingAtGate } from "../../src/mcp/tools/osa.ts";
import { runOsaCommand } from "../../src/osa/pipeline.ts";

const [mode, dir, fakeDir, run] = process.argv.slice(2) as [string, string, string, string | undefined];
const hang = process.env["PEER_HANG"] as "turn" | undefined;
const deps = await fakeToolDeps({ dir: fakeDir, ...(hang !== undefined ? { hang } : {}) });
const log = (t: string): void => console.log(`peer ${mode}: ${t.replace(/\s+/g, " ").slice(0, 330)}`);
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
if (mode === "terminal") {
  const runId = randomUUID();
  const r = await runForeground({
    runsDir: `${dir}/.osa/runs`, runId, pid: process.pid, host: hostname(), pollIntervalMs: 100, err: { write: () => undefined }, now: () => new Date(),
    run: () => runOsaCommand({ prompt: "make a word counter", files: [], repoDir: dir, yes: true, json: false, build: true }, { ...deps.pipeline, runId, interactive: false, gateIo: { show: () => undefined, confirm: () => Promise.resolve(true) }, planOut: { write: () => undefined } } as never),
  }).catch((e: Error) => ({ ok: false, problems: [`threw: ${e.message}`] }));
  log(`run ${runId} ok=${String(r.ok)} ${JSON.stringify((r as { problems?: unknown }).problems)}`);
} else {
  let runId = run as string;
  if (mode === "mcp") {
    const p = await planOsaRun({ repo_dir: dir, prompt: "make a word counter", files: [], answers: {} } as never, deps);
    runId = p.run_id;
    const s = await startOsaSpec({ repo_dir: dir, run_id: runId, plan_sha256: p.plan_sha256, decision: "go" }, deps);
    log("refusal" in s ? `osa_spec refused: ${s.refusal}` : "osa_spec started");
    while (runningJobs().includes(runId) && !isWaitingAtGate(runId)) await wait(50);
  }
  const st = await osaRunStatus({ repo_dir: dir, run_id: runId }, deps);
  if ("refusal" in st) log(`status refused: ${st.refusal}`);
  else {
    log(`osa_status: state=${st.state} stage=${st.stage}: ${st.message}`);
    if (mode !== "mcp-status") {
      // PEER_HOLD: a file to wait for between the question and the approval, as a person takes time to answer.
      if (process.env["PEER_HOLD"] !== undefined) while (!existsSync(process.env["PEER_HOLD"])) await wait(50);
      const b = await startOsaBuild({ repo_dir: dir, run_id: runId, spec_sha256: st.spec_sha256 as string, decision: "lock", accept_risky_assumptions: false }, deps);
      log("refusal" in b ? `osa_build REFUSED: ${b.refusal}` : `osa_build ${b.status}: ${b.message}`);
      await waitForJobs();
      const end = await osaRunStatus({ repo_dir: dir, run_id: runId }, deps);
      log("refusal" in end ? end.refusal : `ended: state=${end.state}: ${end.message}`);
    }
  }
}
process.exit(0);
