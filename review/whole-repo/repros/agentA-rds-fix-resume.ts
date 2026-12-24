// Repro: build.reviewDuringSuite, the suite fails during the review, the fix turn runs AFTER the review, the phase stops as "not accepted in this run".
// Then the build is carried on. Question: is the fix turn's code ever reviewed or risk-checked before the phase is accepted?
import { runDispatch } from "../../../src/dispatch/run-loop.ts";
import { planTurnSequence } from "../../../src/dispatch/plan.ts";
import { planTurnResumeFromLedger } from "../../../src/dispatch/turn-resume.ts";
import { RUN_ID, NEXT_SPEC, FakeAdapter, commitFile, draft, fakeHealthyPreflight, freshRepoWithSpec, git, handoffPath, lightConfig, looprRefs, rm, sha256File, writeHandoffRecord } from "./agentA-kit.ts";

const dir = await freshRepoWithSpec();
const steps: string[] = [];
let call = 0;
const order = ["executor", "reviewer", "fix"];
const runProcessFn: any = async () => {
  const step = order[call] ?? "UNEXPECTED-PROVIDER-CALL";
  const turnIndex = call;
  call += 1;
  steps.push(step);
  const refs = await looprRefs(dir);
  const read = [refs.babyPrd, refs.context, refs.spec];
  if (step === "executor") {
    await commitFile(dir, "bar.txt", "v1\n", `turn${turnIndex}`);
    await writeHandoffRecord(handoffPath(dir, RUN_ID, 1, turnIndex, "executor", "codex-cli"), draft({ artifactsRead: read, artifactsWritten: [{ path: "bar.txt", sha256: "a".repeat(64) }] }));
  } else if (step === "reviewer") {
    await commitFile(dir, NEXT_SPEC, `phase 2 spec\n`, `turn${turnIndex}`);
    await writeHandoffRecord(handoffPath(dir, RUN_ID, 1, turnIndex, "reviewer", "claude-code"), draft({ role: "reviewer", provider: "claude-code", artifactsRead: [...read, { path: "bar.txt", sha256: "a".repeat(64) }], artifactsWritten: [{ path: NEXT_SPEC, sha256: await sha256File(`${dir}/${NEXT_SPEC}`) }] }));
  } else if (step === "fix") {
    // The fix turn touches a file in a "risky area" that neither the reviewer nor the risk check has seen.
    await commitFile(dir, "auth-secrets.txt", "written by the fix turn, after the review\n", `turn${turnIndex}`);
    await writeHandoffRecord(handoffPath(dir, RUN_ID, 1, turnIndex, "executor", "codex-cli"), draft({ artifactsRead: [...read, { path: NEXT_SPEC, sha256: await sha256File(`${dir}/${NEXT_SPEC}`) }], artifactsWritten: [{ path: "auth-secrets.txt", sha256: "a".repeat(64) }] }));
  } else throw new Error("unexpected provider call");
  return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
};
const head = async () => (await git(dir, ["rev-parse", "HEAD"])).trim();
function gateOf(script: ("pass" | "fail")[]) {
  let i = 0;
  const log: string[] = [];
  return {
    log,
    gate: {
      sameCodeState: async (a: string, b: string) => a === b,
      verify: async ({ point }: any) => {
        const h = await head();
        const r = script[Math.min(i, script.length - 1)];
        i += 1;
        log.push(`${point}:${r}@${h.slice(0, 7)}`);
        return r === "pass" ? { kind: "passed", testedCommit: h, reused: false, entryId: `e${i}`, durationMs: 1 } : { kind: "not_passed", testedCommit: h, result: "failed", entryId: `e${i}`, logPath: null, baseline: "new" };
      },
    } as any,
  };
}
const riskRanges: string[] = [];
const riskCheck: any = {
  check: async ({ baseSha, headSha }: any) => {
    const paths = (await git(dir, ["diff", "--name-only", `${baseSha}..${headSha}`])).trim().split("\n");
    riskRanges.push(paths.join(","));
    return paths.includes("auth-secrets.txt") ? { ok: false, paths: ["auth-secrets.txt"], problem: "risky path changed" } : { ok: true };
  },
};
const adapters: any = { "claude-code": new FakeAdapter("claude-code"), "codex-cli": new FakeAdapter("codex-cli") };
try {
  const g1 = gateOf(["fail", "pass"]);
  const cfg = lightConfig(dir, { review_during_suite: true });
  const first = await runDispatch(cfg, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight as any, suiteGate: g1.gate, riskCheck });
  console.log("RUN 1 provider calls:", steps.join(" -> "), "| ok:", first.ok, "exit:", first.exitCode);
  console.log("RUN 1 problem:", first.problems[0]);
  console.log("RUN 1 gate:", g1.log.join(" "), "| risk checks:", JSON.stringify(riskRanges));
  const plan = await planTurnResumeFromLedger({ repoDir: dir, osaRunId: RUN_ID, phase: 1, plan: planTurnSequence(cfg) });
  if (plan === null || "refused" in plan) throw new Error(`no plan: ${JSON.stringify(plan)}`);
  console.log("RESUME plan: completed slots", plan.completed.map((c) => `slot${c.slotIndex}=turn${c.turnIndex}`).join(","), "| unfinished:", plan.unfinished);
  const before = steps.length;
  const g2 = gateOf(["pass"]);
  const second = await runDispatch(cfg, { adapters, runProcessFn, preflightFn: fakeHealthyPreflight as any, suiteGate: g2.gate, riskCheck, turnResume: plan });
  console.log("RUN 2 (carry-on) provider calls:", steps.slice(before).join(" -> ") || "(none)", "| ok:", second.ok, "exit:", second.exitCode, "problems:", second.problems);
  console.log("RUN 2 gate:", g2.log.join(" "), "| risk checks (files in each checked range):", JSON.stringify(riskRanges));
  console.log("files changed by the phase at HEAD:", (await git(dir, ["diff", "--name-only", `${plan.firstSlotHeadBefore}..HEAD`])).trim().split("\n").join(","));
} finally {
  await rm(dir, { recursive: true, force: true });
}
