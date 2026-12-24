// Repro: the reviewer's one spec-mapping fix is denied when the reviewer slot merely had a NETWORK re-run (not a continuity retry).
import { runDispatch, slotsWithSpentRetry } from "../../../src/dispatch/run-loop.ts";
import { readTurnLedger } from "../../../src/dispatch/turn-ledger.ts";
import { RUN_ID, NEXT_SPEC, FakeAdapter, commitFile, draft, fakeHealthyPreflight, freshRepoWithSpec, handoffPath, lightConfig, looprRefs, rm, sha256File, writeHandoffRecord } from "./agentA-kit.ts";

async function scenario(networkBlip: boolean): Promise<void> {
  const dir = await freshRepoWithSpec();
  const steps: string[] = [];
  let call = 0;
  let blipped = false;
  const runProcessFn: any = async (o: any) => {
    const turnIndex = call;
    call += 1;
    const isReviewer = /reviewer/i.test(String(o.stdin).slice(0, 4000)) && turnIndex > 0;
    const refs = await looprRefs(dir);
    const read = [refs.babyPrd, refs.context, refs.spec];
    if (turnIndex === 0) {
      steps.push("executor");
      await commitFile(dir, "bar.txt", "v1\n", `turn${turnIndex}`);
      await writeHandoffRecord(handoffPath(dir, RUN_ID, 1, turnIndex, "executor", "codex-cli"), draft({ artifactsRead: read, artifactsWritten: [{ path: "bar.txt", sha256: "a".repeat(64) }] }));
    } else {
      if (networkBlip && !blipped) {
        blipped = true;
        steps.push("reviewer(network drop)");
        return { exitCode: 1, signal: null, stdout: "", stderr: "Error: read ECONNRESET", durationMs: 1, timedOut: false };
      }
      steps.push("reviewer");
      await commitFile(dir, NEXT_SPEC, `phase 2 spec, attempt ${call}\n`, `turn${turnIndex}`);
      await writeHandoffRecord(handoffPath(dir, RUN_ID, 1, turnIndex, "reviewer", "claude-code"), draft({ role: "reviewer", provider: "claude-code", artifactsRead: [...read, { path: "bar.txt", sha256: "a".repeat(64) }], artifactsWritten: [{ path: NEXT_SPEC, sha256: await sha256File(`${dir}/${NEXT_SPEC}`) }] }));
    }
    return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
  };
  let checks = 0;
  const specCheck: any = { check: async () => { checks += 1; return checks === 1 ? { ok: false, problem: "AC5 is not mapped to any phase.", unmapped: ["AC5"] } : { ok: true }; } };
  try {
    const result = await runDispatch(lightConfig(dir), { adapters: { "claude-code": new FakeAdapter("claude-code"), "codex-cli": new FakeAdapter("codex-cli") } as any, runProcessFn, preflightFn: fakeHealthyPreflight as any, specCheck, sleepFn: async () => undefined, networkRetryDelaysMs: [1] });
    const ledger = await readTurnLedger(dir, RUN_ID);
    console.log(`--- networkBlip=${networkBlip}`);
    console.log("provider calls:", steps.join(" -> "));
    console.log("ok:", result.ok, "exit:", result.exitCode, "problems:", result.problems);
    console.log("ledger:", ledger?.entries.map((e) => `t${e.turn_index}/slot${e.slot_index}/${e.state}/${e.failure_kind}/${e.purpose ?? "-"}`).join(" "));
    console.log("slotsWithSpentRetry:", [...slotsWithSpentRetry(ledger?.entries ?? [], RUN_ID)]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
await scenario(false);
await scenario(true);
