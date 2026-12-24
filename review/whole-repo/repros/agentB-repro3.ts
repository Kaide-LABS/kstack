// Repro: osa_cancel while a part's install step (build.parallel.installCommand) runs. The part is recorded "failed", which is final: the carry-on refuses it.
import { mkdtemp, writeFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
const K = "../../../src";
const { runPart } = await import(`${K}/dispatch/parts-run.ts`);
const { runParts } = await import(`${K}/dispatch/parts-swarm.ts`);
const { readPartsIndex } = await import(`${K}/dispatch/parts-index.ts`);
const { RunConfig } = await import(`${K}/domain/run.ts`);
const { runCancelScope } = await import(`${K}/util/exec.ts`);
const here = import.meta.dirname;
const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const repo = await realpath(await mkdtemp(join(here, "repo3-")));
const root = await realpath(await mkdtemp(join(here, "wt3-")));
g(repo, "init", "-q", "-b", "main"); g(repo, "config", "user.email", "t@e.x"); g(repo, "config", "user.name", "T");
await writeFile(join(repo, "PHASE_1_SPEC.md"), "spec\n"); await writeFile(join(repo, ".gitignore"), ".osa/\n");
g(repo, "add", "."); g(repo, "commit", "-q", "-m", "base");
const base = g(repo, "rev-parse", "HEAD");
const OSA = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";
const baseConfig = RunConfig.parse({ run_id: "3fa85f64-5717-4562-b3fc-2c963f66afa6", repo_dir: repo, executor_providers: ["claude-code", "codex-cli"], turn_timeout_ms: 60000, phase: 1, spec_path: "PHASE_1_SPEC.md", baby_prd_path: "baby_prd.md", context_path: "context.md" });
const parts = [{ letter: "A", phaseRunId: "3fa85f64-5717-4562-b3fc-2c963f66afa1", files: ["a.txt"] }, { letter: "B", phaseRunId: "3fa85f64-5717-4562-b3fc-2c963f66afa2", files: ["b.txt"] }];
const input = { repoDir: repo, osaRunId: OSA, phase: 1, baseSha: base, baseConfig, worktreeRoot: root, parts, installCommand: [process.execPath, "-e", "setTimeout(()=>{},60000)"] };
let builders = 0;
const noBuilder = { runDispatchFn: async () => { builders += 1; throw new Error("no builder may run"); } };
const ac = new AbortController();
setTimeout(() => ac.abort(), 1500); // osa_cancel while both installs run
const first = await runCancelScope(ac.signal, () => runParts(input, { limits: { "claude-code": 1, "codex-cli": 1 }, signal: ac.signal }));
console.log("cancelled run:", JSON.stringify({ halted: first.halted, resumable: first.resumable, parts: first.parts.map((p: any) => ({ name: p.name, state: p.state, reason: p.reason })) }));
console.log("parts index:", JSON.stringify((await readPartsIndex(repo, OSA))?.entries.map((e: any) => ({ name: e.name, state: e.state }))));
// The carry-on: a new process, nothing cancelled, the same part run ids.
const again = await runParts(input, { limits: { "claude-code": 1, "codex-cli": 1 } });
console.log("carry-on:", JSON.stringify({ halted: again.halted, resumable: again.resumable, parts: again.parts.map((p: any) => ({ name: p.name, state: p.state, reason: p.reason })) }));
