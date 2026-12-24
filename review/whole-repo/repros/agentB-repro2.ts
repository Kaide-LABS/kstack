// Repro: osa_cancel while `git worktree add` runs; git had already made the folder/branch. The carry-on can never create or reuse the part.
import { mkdtemp, writeFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
const K = "../../../src";
const { createPartWorktree } = await import(`${K}/verify/worktree.ts`);
const { runPart } = await import(`${K}/dispatch/parts-run.ts`);
const { readWorktreeRegistry } = await import(`${K}/dispatch/worktree-registry.ts`);
const { readPartsIndex } = await import(`${K}/dispatch/parts-index.ts`);
const { RunConfig } = await import(`${K}/domain/run.ts`);
const { runCancelScope } = await import(`${K}/util/exec.ts`);
const here = import.meta.dirname;
const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const repo = await realpath(await mkdtemp(join(here, "repo2-")));
const root = await realpath(await mkdtemp(join(here, "wt2-")));
g(repo, "init", "-q", "-b", "main"); g(repo, "config", "user.email", "t@e.x"); g(repo, "config", "user.name", "T");
await writeFile(join(repo, "PHASE_1_SPEC.md"), "spec\n"); await writeFile(join(repo, ".gitignore"), ".osa/\n");
g(repo, "add", "."); g(repo, "commit", "-q", "-m", "base");
const base = g(repo, "rev-parse", "HEAD");
const OSA = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";
const ac = new AbortController();
const first = await runCancelScope(ac.signal, () => createPartWorktree({ repoDir: repo, root, runId: OSA, part: "p1-a", baseSha: base }, {
  // git made the worktree, then the cancel killed it before it exited 0 (what a kill late in `git worktree add` leaves behind).
  runAdd: async (repoDir: string, branch: string, path: string, baseSha: string) => { g(repoDir, "worktree", "add", "-q", "-b", branch, path, baseSha); ac.abort(); return { exitCode: -1, stderr: "killed" }; },
}));
console.log("cancelled creation:", JSON.stringify(first));
console.log("registry:", JSON.stringify((await readWorktreeRegistry(repo, OSA))?.entries.map((e: any) => ({ part: e.part, state: e.state }))));
console.log("parts index:", JSON.stringify(await readPartsIndex(repo, OSA)));
const baseConfig = RunConfig.parse({ run_id: "3fa85f64-5717-4562-b3fc-2c963f66afa6", repo_dir: repo, executor_providers: ["claude-code", "codex-cli"], turn_timeout_ms: 60000, phase: 1, spec_path: "PHASE_1_SPEC.md", baby_prd_path: "baby_prd.md", context_path: "context.md" });
for (const attempt of [1, 2]) {
  const again = await runPart({ repoDir: repo, osaRunId: OSA, phaseRunId: "3fa85f64-5717-4562-b3fc-2c963f66afa1", phase: 1, letter: "A", baseSha: base, baseConfig, worktreeRoot: root },
    { runDispatchFn: async () => { throw new Error("a builder must not be reached"); } });
  console.log(`carry-on ${attempt}:`, JSON.stringify({ state: again.state, reason: again.reason }));
}
