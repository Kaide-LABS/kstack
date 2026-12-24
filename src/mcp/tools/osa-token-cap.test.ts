// The token cap over the MCP server's separate calls (osa_plan, osa_spec, osa_build). A run that has used its cap is refused before anything is changed,
// so it can be carried on after the cap is raised; a finished build whose final check the cap stopped is offered to osa_build again. Fake providers only.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { fakeModel, researchFetch, samplePrd, tempGitRepo } from "../../osa/fixtures.test.ts";
import { tokenTotalsPath } from "../../osa/token-totals.ts";
import { MinIntervalLimiter } from "../../research/net/http.ts";
import { NoopTrimmer } from "../../trim/trimmer.ts";
import type { TextCall } from "../../ports/text-provider.ts";
import { forgetJobsAsIfRestarted, osaRunStatus, planOsaRun, startOsaBuild, startOsaSpec, waitForJobs } from "./osa.ts";
import type { OsaToolDeps } from "./osa.ts";

const unwrap = <T extends object>(v: T): Exclude<T, { readonly refusal: string }> => {
  assert.ok(!("refusal" in v), JSON.stringify(v));
  return v as Exclude<T, { readonly refusal: string }>;
};

function deps(repoDir: string, pad: Readonly<Record<string, number>> = {}): OsaToolDeps {
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
  const base = fakeModel({ prd: samplePrd({ risky: false }) });
  const textCall: TextCall = async (provider, req, purpose) => {
    const res = await base.call(provider, req, purpose);
    const n = pad[purpose] ?? 0;
    return res.outcome.text === null || n === 0 ? res : { ...res, outcome: { ...res.outcome, text: `${res.outcome.text}\n${"x".repeat(n)}` } };
  };
  const runDispatchFn = (async (rc: { spec_path: string; phase: number; is_final_phase: boolean }) => {
    const dir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
    await mkdir(`${repoDir}/${dir}`, { recursive: true });
    await writeFile(`${repoDir}/work-phase${String(rc.phase)}.txt`, "done\n", "utf8");
    await writeFile(rc.is_final_phase ? `${repoDir}/BUILD_COMPLETE.md` : `${repoDir}/${dir}PHASE_${String(rc.phase + 1)}_SPEC.md`, "x\n", "utf8");
    git("add", "-A");
    git("commit", "-q", "-m", `phase ${String(rc.phase)} work`);
    return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
  }) as never;
  return {
    pipeline: {
      textCall,
      research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
      trimmer: { trimmer: new NoopTrimmer("noop"), note: null },
      drive: { runDispatchFn },
    },
  };
}

const writeConfig = (repoDir: string, maxRunTokens: number, application: boolean): Promise<void> =>
  writeFile(`${repoDir}/osa.config.json`, JSON.stringify({ providers: { pair: ["codex-cli", "claude-code"], maxRunTokens }, agents: { application }, memory: { global: { capture: false, reuse: { enabled: false } } } }), "utf8");

const used = async (repoDir: string, runId: string): Promise<number> =>
  (JSON.parse(await readFile(tokenTotalsPath(repoDir, runId), "utf8")) as { sessions: { total: number }[] }).sessions.reduce((n, s) => n + s.total, 0);

async function toGate(repoDir: string, d: OsaToolDeps): Promise<{ runId: string; sha: string }> {
  const plan = unwrap(await planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, d));
  unwrap(await startOsaSpec({ repo_dir: repoDir, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" }, d));
  for (let i = 0; i < 2000; i++) {
    const s = unwrap(await osaRunStatus({ repo_dir: repoDir, run_id: plan.run_id }, d));
    if (s.state === "awaiting_confirmation") return { runId: plan.run_id, sha: s.spec_sha256 as string };
    assert.notEqual(s.state, "failed", s.message);
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("the spec never reached the gate");
}

test("after a restart at the gate, a run over its cap is refused untouched, and builds once the cap is raised", { timeout: 360_000 }, async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, 5_000_000, false);
  const d = deps(repoDir);
  const { runId, sha } = await toGate(repoDir, d);
  const atGate = await used(repoDir, runId);
  forgetJobsAsIfRestarted();
  await writeConfig(repoDir, 1000, false);
  const refused = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: sha, decision: "lock", accept_risky_assumptions: false }, d);
  assert.ok("refusal" in refused, JSON.stringify(refused));
  assert.match(refused.refusal, new RegExp(`already used its token cap: about ${String(atGate)} tokens used, limit 1000`));
  assert.equal(unwrap(await osaRunStatus({ repo_dir: repoDir, run_id: runId }, d)).state, "awaiting_confirmation");
  await writeConfig(repoDir, 5_000_000, false);
  unwrap(await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: sha, decision: "lock", accept_risky_assumptions: false }, d));
  await waitForJobs();
  assert.equal(unwrap(await osaRunStatus({ repo_dir: repoDir, run_id: runId }, d)).state, "finished");
  assert.ok((await used(repoDir, runId)) > atGate, "the build added to what plan and spec had used");
});

test("a finished build whose final check the cap stopped is offered again, and the raised cap runs the check", { timeout: 360_000 }, async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, 200_000, true);
  // The plain-words and step-14 calls come after the build, so the phase summary takes the run past its cap before the check.
  const d = deps(repoDir, { "step14-summary-1": 500_000, "step14-summary-2": 500_000 });
  const { runId, sha } = await toGate(repoDir, d);
  forgetJobsAsIfRestarted();
  const build = { repo_dir: repoDir, run_id: runId, spec_sha256: sha, decision: "lock" as const, accept_risky_assumptions: false };
  unwrap(await startOsaBuild(build, d));
  await waitForJobs();
  const stopped = unwrap(await osaRunStatus({ repo_dir: repoDir, run_id: runId }, d));
  assert.equal(stopped.state, "stopped", stopped.message);
  assert.match(stopped.message, /final application check did not run.*token cap of 200000.*work is kept/is);
  const over = await startOsaBuild(build, d);
  assert.ok("refusal" in over);
  await writeConfig(repoDir, 5_000_000, true);
  unwrap(await startOsaBuild(build, d));
  await waitForJobs();
  const done = unwrap(await osaRunStatus({ repo_dir: repoDir, run_id: runId }, d));
  assert.equal(done.state, "finished", done.message);
  assert.equal((done.report as { agents?: { application?: { passed: boolean } } }).agents?.application?.passed, true);
});
