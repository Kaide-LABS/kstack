// Repro: cancel during a part reviewer (build.parallel.partReviewers) leaves the reviewer's half-made edits in a part recorded "built".
import { mkdtemp, writeFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
const K = "../../../src";
const { runPartReviewer } = await import(`${K}/dispatch/part-reviewer.ts`);
const { checkParts } = await import(`${K}/dispatch/parts-combine.ts`);
const { sealPartSeed } = await import(`${K}/dispatch/part-seed.ts`);
const { writeHandoffRecord } = await import(`${K}/domain/relay.ts`);
const { RunConfig } = await import(`${K}/domain/run.ts`);
const { handoffPath } = await import(`${K}/util/paths.ts`);
const { runCancelScope } = await import(`${K}/util/exec.ts`);
const { ExitCode } = await import(`${K}/domain/errors.ts`);
const here = import.meta.dirname;
const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const repo = await realpath(await mkdtemp(join(here, "repo-")));
const root = await realpath(await mkdtemp(join(here, "wt-")));
g(repo, "init", "-q", "-b", "main"); g(repo, "config", "user.email", "t@e.x"); g(repo, "config", "user.name", "T");
await writeFile(join(repo, "PHASE_1_SPEC.md"), "spec\n"); await writeFile(join(repo, ".gitignore"), ".osa/\n");
g(repo, "add", "."); g(repo, "commit", "-q", "-m", "base");
const base = g(repo, "rev-parse", "HEAD");
const wt = join(root, "p1-a"); const branch = "osa/6f1c2d3e/part-p1-a";
g(repo, "worktree", "add", "-q", "-b", branch, wt, base);
await writeFile(join(wt, "a.txt"), "part A work\n"); g(wt, "add", "a.txt"); g(wt, "commit", "-q", "-m", "part A");
const tip = g(wt, "rev-parse", "HEAD");
const RUN_A = "3fa85f64-5717-4562-b3fc-2c963f66afa1"; const OSA = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";
await writeHandoffRecord(handoffPath(wt, RUN_A, 1, 0, "executor", "claude-code"), {
  schema_version: 1, run_id: RUN_A, phase: 1, turn_index: 0, role: "executor", provider: "claude-code", model_tier: "high-volume-low-effort",
  started_at: "2026-08-16T10:00:00Z", completed_at: "2026-08-16T10:05:00Z",
  repo: { branch, head_before: base, head_after: tip, commits: [tip] }, spec_ref: { path: "PHASE_1_SPEC.md", sha256: "0".repeat(64) },
  artifacts_read: [], artifacts_written: [], status: "completed", work_done: "x", next_steps: [], open_questions: [], halt: null } as never);
const baseConfig = RunConfig.parse({ run_id: "3fa85f64-5717-4562-b3fc-2c963f66afa6", repo_dir: "/unused", executor_providers: ["claude-code", "codex-cli"], turn_timeout_ms: 60000, phase: 1, spec_path: "PHASE_1_SPEC.md", baby_prd_path: "baby_prd.md", context_path: "context.md" });
const ac = new AbortController();
const outcome = await runCancelScope(ac.signal, () => runPartReviewer(
  { repoDir: repo, osaRunId: OSA, phase: 1, letter: "A", name: "p1-a", phaseRunId: RUN_A, worktreePath: wt, baseSha: base, baseConfig, files: ["a.txt"], reviewer: "codex-cli" },
  { dispatch: async () => {
      // The reviewer's provider is half way through a fix when osa_cancel arrives: the process is killed, the edit stays on disk.
      await writeFile(join(wt, "a.txt"), "part A work\nHALF A FIX\n");
      ac.abort();
      return { ok: false, exitCode: ExitCode.RUN_CANCELLED, turns: [], halt: null, problems: ["The run was cancelled"], warnings: [] };
  } }));
console.log("reviewer outcome:", JSON.stringify({ kind: outcome.kind, complete: outcome.complete, reason: outcome.reason }));
console.log("worktree status after cancel:", JSON.stringify(g(wt, "status", "--porcelain")));
// The carry-on (a new process, no cancel): the part is recorded built, so runPart returns it as built without touching it (parts-run.ts:249-253).
console.log("carry-on, part reviewer seed:", JSON.stringify(await sealPartSeed({ worktreeDir: wt, phaseRunId: RUN_A, phase: 1, baseSha: base })));
console.log("carry-on, combine checks:", JSON.stringify(await checkParts({ repoDir: repo, baseSha: base, parts: [{ letter: "A", branch, worktreePath: wt, declaredFiles: ["a.txt"] }] })));
