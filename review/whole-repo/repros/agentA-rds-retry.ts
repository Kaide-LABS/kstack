// Repro: build.reviewDuringSuite + a reviewer continuity retry while the suite is still running, with the REAL suite gate and test runner.
import { readFile } from "node:fs/promises";
import { runDispatch } from "../../../src/dispatch/run-loop.ts";
import { createSuiteGate } from "../../../src/osa/suite-gate.ts";
import { RUN_ID, NEXT_SPEC, FakeAdapter, commitFile, draft, fakeHealthyPreflight, freshRepoWithSpec, handoffPath, lightConfig, looprRefs, rm, sha256File, writeHandoffRecord } from "./agentA-kit.ts";

const OSA_RUN = "9b2f1c3e-0a4d-4f6e-8c11-5d7a2e9b3f40";
const dir = await freshRepoWithSpec();
const steps: string[] = [];
let call = 0;
const order = ["executor", "reviewer-bad", "reviewer", "fix"];
const runProcessFn: any = async () => {
  const step = order[call] ?? "unexpected";
  const turnIndex = call;
  call += 1;
  steps.push(step);
  const refs = await looprRefs(dir);
  const read = [refs.babyPrd, refs.context, refs.spec];
  if (step === "executor") {
    await commitFile(dir, "bar.txt", "v1\n", `turn${turnIndex}`);
    await writeHandoffRecord(handoffPath(dir, RUN_ID, 1, turnIndex, "executor", "codex-cli"), draft({ artifactsRead: read, artifactsWritten: [{ path: "bar.txt", sha256: "a".repeat(64) }] }));
  } else if (step === "reviewer-bad" || step === "reviewer") {
    await commitFile(dir, NEXT_SPEC, `phase 2 spec, attempt ${call}\n`, `turn${turnIndex}`);
    // The bad attempt does not read back bar.txt -> C5 fails -> verdict IGNORED -> one continuity retry.
    const artifactsRead = step === "reviewer" ? [...read, { path: "bar.txt", sha256: "a".repeat(64) }] : read;
    await writeHandoffRecord(handoffPath(dir, RUN_ID, 1, turnIndex, "reviewer", "claude-code"), draft({ role: "reviewer", provider: "claude-code", artifactsRead, artifactsWritten: [{ path: NEXT_SPEC, sha256: await sha256File(`${dir}/${NEXT_SPEC}`) }] }));
  } else if (step === "fix") {
    await commitFile(dir, "baz.txt", "v1\n", `turn${turnIndex}`);
    await writeHandoffRecord(handoffPath(dir, RUN_ID, 1, turnIndex, "executor", "codex-cli"), draft({ artifactsRead: [...read, { path: NEXT_SPEC, sha256: await sha256File(`${dir}/${NEXT_SPEC}`) }], artifactsWritten: [{ path: "baz.txt", sha256: "a".repeat(64) }] }));
  } else throw new Error("unexpected provider call");
  return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
};
const now = new Date().toISOString();
// The "test suite": always PASSES, after 4 seconds.
const pin: any = { schema_version: 1, run_id: OSA_RUN, status: "configured", argv: [process.execPath, "-e", "setTimeout(()=>process.exit(0),4000)"], source: "config", reason: null, timeout_ms: 60000, timeout_source: "config", baseline_enabled: false, command_sha256: "b".repeat(64), script: null, approved: true, approved_at: now, pinned_at: now, drift: [] };
const gate = createSuiteGate({ repoDir: dir, osaRunId: OSA_RUN, pin, measurements: { recordSuiteRun: async () => undefined }, events: { emit: async () => undefined } as any });
try {
  const result = await runDispatch(lightConfig(dir, { review_during_suite: true }), { adapters: { "claude-code": new FakeAdapter("claude-code"), "codex-cli": new FakeAdapter("codex-cli") } as any, runProcessFn, preflightFn: fakeHealthyPreflight as any, suiteGate: gate });
  console.log("provider calls:", steps.join(" -> "));
  console.log("result.ok:", result.ok, "exitCode:", result.exitCode);
  console.log("problems:", result.problems);
  console.log("tests:", result.tests);
  console.log("turns:", result.turns.map((t) => `${t.turnIndex}:${t.archetype}:${t.status}:${t.continuityVerdict}`).join(" | "));
  const store = JSON.parse(await readFile(`${dir}/.osa/runs/${OSA_RUN}/test-suite.json`, "utf8").catch(async () => { const { readdir } = await import("node:fs/promises"); console.log(await readdir(`${dir}/.osa/runs/${OSA_RUN}`)); return "{\"runs\":[]}"; }));
  console.log("suite runs:", store.runs.map((r: any) => `${r.result}@${String(r.tested_commit).slice(0, 7)} ${r.duration_ms}ms`));
} finally {
  await rm(dir, { recursive: true, force: true });
}
