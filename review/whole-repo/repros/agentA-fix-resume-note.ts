// Repro: a fix turn (after a failed suite) is cut off; the build is carried on. Does the resumed fix turn still get the FIX NOTICE (which tests failed, the log)?
// Also checks sameCodeState for a change under a project's own top-level runs/ folder.
import { mkdir, writeFile } from "node:fs/promises";
import { runDispatch } from "../../../src/dispatch/run-loop.ts";
import { planTurnSequence } from "../../../src/dispatch/plan.ts";
import { planTurnResumeFromLedger } from "../../../src/dispatch/turn-resume.ts";
import { sameCodeState } from "../../../src/osa/suite-gate.ts";
import { RUN_ID, NEXT_SPEC, FakeAdapter, commitFile, draft, fakeHealthyPreflight, freshRepoWithSpec, git, handoffPath, lightConfig, looprRefs, rm, sha256File, writeHandoffRecord } from "./agentA-kit.ts";

const dir = await freshRepoWithSpec();
let call = 0;
let script = ["executor", "fix-fails"];
const runProcessFn: any = async () => {
  const step = script[call] ?? "UNEXPECTED";
  const turnIndex = call;
  call += 1;
  const refs = await looprRefs(dir);
  const read = [refs.babyPrd, refs.context, refs.spec];
  if (step === "executor") {
    await commitFile(dir, "bar.txt", "v1\n", `turn${turnIndex}`);
    await writeHandoffRecord(handoffPath(dir, RUN_ID, 1, turnIndex, "executor", "codex-cli"), draft({ artifactsRead: read, artifactsWritten: [{ path: "bar.txt", sha256: "a".repeat(64) }] }));
    return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
  }
  return { exitCode: 1, signal: null, stdout: "", stderr: "boom", durationMs: 1, timedOut: false };
};
const head = async () => (await git(dir, ["rev-parse", "HEAD"])).trim();
const gate: any = { verify: async () => ({ kind: "not_passed", testedCommit: await head(), result: "failed", entryId: "e", logPath: ".osa/x.log", baseline: "new", failedTests: ["t1"] }) };
const codex = new FakeAdapter("codex-cli");
const adapters: any = { "claude-code": new FakeAdapter("claude-code"), "codex-cli": codex };
try {
  const cfg = lightConfig(dir);
  const first = await runDispatch(cfg, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight as any, suiteGate: gate });
  console.log("RUN 1 ok:", first.ok, "exit:", first.exitCode, "| codex prompts:", codex.seenRequests.length, "| fix prompt has FIX NOTICE:", codex.seenRequests[1].prompt.includes("FIX NOTICE"));
  const plan = await planTurnResumeFromLedger({ repoDir: dir, osaRunId: RUN_ID, phase: 1, plan: planTurnSequence(cfg) });
  if (plan === null || "refused" in plan) throw new Error(JSON.stringify(plan));
  console.log("RESUME unfinished:", { slot: plan.unfinished?.slotIndex, purpose: plan.unfinished?.purpose, reopen: plan.unfinished?.reopen });
  script = ["executor", "fix-fails", "fix-fails"];
  const second = await runDispatch(cfg, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight as any, suiteGate: gate, turnResume: plan });
  const resumedPrompt: string = codex.seenRequests[2].prompt;
  console.log("RUN 2 resumed fix prompt has FIX NOTICE:", resumedPrompt.includes("FIX NOTICE"), "| has RESUME NOTICE:", resumedPrompt.includes("RESUME NOTICE"), "| mentions the test log:", resumedPrompt.includes(".osa/x.log"));
  void second;

  const a = await head();
  await mkdir(`${dir}/runs`, { recursive: true });
  await writeFile(`${dir}/runs/app.js`, "module.exports = 1;\n");
  await git(dir, ["add", "runs/app.js"]);
  await git(dir, ["commit", "-q", "-m", "project code under runs/"]);
  console.log("sameCodeState(before, after adding runs/app.js):", await sameCodeState(dir, a, await head()));
} finally {
  await rm(dir, { recursive: true, force: true });
}
