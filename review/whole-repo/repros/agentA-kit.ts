// Shared fixture helpers for throwaway repro scripts (copied in shape from src/dispatch/review-during-suite.test.ts).
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { InternalError, TurnTimeoutError } from "../../../src/domain/errors.ts";
import { writeHandoffRecord } from "../../../src/domain/relay.ts";
import { runProcess } from "../../../src/util/exec.ts";
import { handoffPath } from "../../../src/util/paths.ts";
import { sha256File } from "../../../src/util/hash.ts";

export const RUN_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
export const NEXT_SPEC = "PHASE_2_SPEC.md";

export function fakeHealthyPreflight(): Promise<any> {
  return Promise.resolve({
    node: { found: true, version: "24.15.0", inRange: true },
    git: { found: true, version: "2.54.0", inRange: true },
    providers: [
      { provider: "claude-code", cliFound: true, version: "2.1.211", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] },
      { provider: "codex-cli", cliFound: true, version: "0.128.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] },
    ],
    ok: true,
    problems: [],
  });
}
export async function git(repoDir: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ command: "git", args, cwd: repoDir, timeoutMs: 120000 });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout;
}
export async function commitFile(dir: string, relPath: string, content: string, message: string): Promise<void> {
  await writeFile(`${dir}/${relPath}`, content, "utf8");
  await git(dir, ["add", relPath]);
  await git(dir, ["commit", "--quiet", "-m", message]);
}
export async function freshRepoWithSpec(): Promise<string> {
  const dir = await mkdtemp(`${await realpath(tmpdir())}/agentA-repro-`);
  await git(dir, ["init", "--quiet", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test"]);
  await commitFile(dir, "PHASE_1_SPEC.md", "spec content\n", "add spec");
  await commitFile(dir, "baby_prd.md", "baby prd content\n", "add baby_prd.md");
  await commitFile(dir, "context.md", "context content\n", "add context.md");
  await commitFile(dir, "foo.txt", "v0\n", "add foo.txt");
  return dir;
}
export function lightConfig(dir: string, overrides: any = {}): any {
  return {
    run_id: RUN_ID, repo_dir: dir, executor_providers: ["claude-code", "codex-cli"], reviewer_provider: null, turn_timeout_ms: 60000, phase: 1,
    spec_path: "PHASE_1_SPEC.md", baby_prd_path: "baby_prd.md", context_path: "context.md", is_final_phase: false, chat_log_gitignored: true,
    process_level: "light", ...overrides,
  };
}
export class FakeAdapter {
  id: string;
  seenRequests: any[] = [];
  constructor(id: string) { this.id = id; }
  preflight(): Promise<any> { return Promise.resolve({ provider: this.id, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] }); }
  resolveEffort(): string { return "low"; }
  buildInvocation(req: any): any { this.seenRequests.push(req); return { command: "fake-cli", args: [], env: {}, cwd: req.repoDir, stdin: req.prompt }; }
  interpretResult(raw: any): any {
    if (raw.timedOut) return { ok: false, record: null, failure: new TurnTimeoutError("fake-cli timed out") };
    if (raw.exitCode !== 0) return { ok: false, record: null, failure: new InternalError(raw.stderr || "fake-cli failed") };
    return { ok: true, record: null, failure: null };
  }
}
export function draft(o: any): any {
  return {
    schema_version: 1, run_id: RUN_ID, phase: 1, turn_index: 0, role: o.role ?? "executor", provider: o.provider ?? "codex-cli", model_tier: "high-volume-low-effort",
    started_at: "2026-08-16T10:00:00Z", completed_at: "2026-08-16T10:05:00Z",
    repo: { branch: "placeholder", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: ["1".repeat(40)] },
    spec_ref: { path: "PLACEHOLDER.md", sha256: "0".repeat(64) },
    artifacts_read: o.artifactsRead ? [...o.artifactsRead] : [], artifacts_written: o.artifactsWritten ? [...o.artifactsWritten] : [],
    status: "completed", work_done: "did work", next_steps: [], open_questions: [], halt: null,
  };
}
export async function looprRefs(dir: string): Promise<any> {
  return {
    babyPrd: { path: "baby_prd.md", sha256: await sha256File(`${dir}/baby_prd.md`) },
    context: { path: "context.md", sha256: await sha256File(`${dir}/context.md`) },
    spec: { path: "PHASE_1_SPEC.md", sha256: await sha256File(`${dir}/PHASE_1_SPEC.md`) },
  };
}
export { writeHandoffRecord, handoffPath, sha256File, rm };
