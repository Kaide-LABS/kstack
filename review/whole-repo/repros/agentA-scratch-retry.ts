// Repro: the adversarial reviewer's throwaway script is set aside on a clean turn, but committed when the attempt that wrote it failed and was re-run.
import { writeFile } from "node:fs/promises";
import { runDispatch } from "../../../src/dispatch/run-loop.ts";
import { RUN_ID, NEXT_SPEC, FakeAdapter, commitFile, draft, fakeHealthyPreflight, freshRepoWithSpec, git, handoffPath, lightConfig, looprRefs, rm, sha256File, writeHandoffRecord } from "./agentA-kit.ts";

async function scenario(networkDrop: boolean): Promise<void> {
  const dir = await freshRepoWithSpec();
  let call = 0;
  let dropped = false;
  const runProcessFn: any = async () => {
    const turnIndex = call;
    call += 1;
    const refs = await looprRefs(dir);
    const read = [refs.babyPrd, refs.context, refs.spec];
    if (turnIndex === 0) {
      await commitFile(dir, "bar.txt", "v1\n", `turn${turnIndex}`);
      await writeHandoffRecord(handoffPath(dir, RUN_ID, 1, turnIndex, "executor", "codex-cli"), draft({ artifactsRead: read, artifactsWritten: [{ path: "bar.txt", sha256: "a".repeat(64) }] }));
      return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    }
    if (networkDrop && !dropped) {
      dropped = true;
      await writeFile(`${dir}/repro_defect.js`, "// throwaway reviewer script\n", "utf8"); // written, then the provider drops
      return { exitCode: 1, signal: null, stdout: "", stderr: "Error: read ECONNRESET", durationMs: 1, timedOut: false };
    }
    if (!networkDrop) await writeFile(`${dir}/repro_defect.js`, "// throwaway reviewer script\n", "utf8");
    await commitFile(dir, NEXT_SPEC, `phase 2 spec\n`, `turn${turnIndex}`);
    await writeHandoffRecord(handoffPath(dir, RUN_ID, 1, turnIndex, "reviewer", "claude-code"), draft({ role: "reviewer", provider: "claude-code", artifactsRead: [...read, { path: "bar.txt", sha256: "a".repeat(64) }], artifactsWritten: [{ path: NEXT_SPEC, sha256: await sha256File(`${dir}/${NEXT_SPEC}`) }] }));
    return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
  };
  try {
    const result = await runDispatch(lightConfig(dir), { adapters: { "claude-code": new FakeAdapter("claude-code"), "codex-cli": new FakeAdapter("codex-cli") } as any, runProcessFn, preflightFn: fakeHealthyPreflight as any, sleepFn: async () => undefined, networkRetryDelaysMs: [1] });
    const tracked = (await git(dir, ["ls-files"])).trim().split("\n");
    console.log(`networkDrop=${networkDrop} ok=${result.ok} | repro_defect.js committed to the project: ${tracked.includes("repro_defect.js")} | set-aside warning: ${result.warnings.some((w) => w.includes("repro_defect.js"))}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
await scenario(false);
await scenario(true);
