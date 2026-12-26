// The debate before the spec, over MCP: osa_plan says how big the task is and whether the AIs will debate it, osa_spec can switch that for the run.

import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { OsaConfig } from "../../domain/osa-config.ts";
import { fakeModel, researchFetch, samplePrd, tempGitRepo } from "../../osa/fixtures.test.ts";
import { processLevelPath } from "../../osa/process-level.ts";
import { discussionModel } from "../../osa/spec-discussion-fixtures.test.ts";
import type { TextCall } from "../../ports/text-provider.ts";
import { MinIntervalLimiter } from "../../research/net/http.ts";
import { NoopTrimmer } from "../../trim/trimmer.ts";
import { osaRunStatus, planOsaRun, startOsaBuild, startOsaSpec, waitForJobs } from "./osa.ts";
import type { OsaToolDeps } from "./osa.ts";

const LARGE = { grade: "large", separateParts: 5, unknowns: 4, outsideServices: 1, code: "new", reason: "r" };

function setUp(grade: unknown, discussion?: Record<string, unknown>): { deps: OsaToolDeps; calls: string[] } {
  const base = fakeModel({ prd: { ...samplePrd(), taskGrade: grade } as never });
  const debate = discussionModel();
  const calls: string[] = [];
  const textCall: TextCall = (provider, req, purpose) => {
    calls.push(purpose);
    return purpose.startsWith("spec-debate:") || (purpose === "spec" && req.prompt.includes("=== SETTLED POINTS ===")) ? debate.call(provider, req, purpose) : base.call(provider, req, purpose);
  };
  return {
    calls,
    deps: {
      pipeline: {
        config: OsaConfig.parse({ providers: { pair: ["claude-code", "codex-cli"] }, ...(discussion === undefined ? {} : { spec: { discussion } }) }),
        textCall,
        research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
        trimmer: { trimmer: new NoopTrimmer("noop"), note: null },
      },
    },
  };
}

/** Starts the spec, waits for the gate, declines there. Returns what osa_spec said and the summary at the gate. */
async function toGateAndBack(repoDir: string, plan: { run_id: string; plan_sha256: string }, deps: OsaToolDeps, discussion?: "auto" | "on" | "off"): Promise<{ message: string; tldr: string }> {
  const r = await startOsaSpec({ repo_dir: repoDir, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go", ...(discussion !== undefined ? { discussion } : {}) }, deps);
  assert.ok(!("refusal" in r), JSON.stringify(r));
  for (let i = 0; i < 600; i++) {
    const st = await osaRunStatus({ repo_dir: repoDir, run_id: plan.run_id });
    if (!("refusal" in st) && st.state === "awaiting_confirmation" && st.stage === "spec") {
      await startOsaBuild({ repo_dir: repoDir, run_id: plan.run_id, spec_sha256: st.spec_sha256 as string, decision: "cancel", accept_risky_assumptions: false }, deps);
      await waitForJobs();
      return { message: r.message, tldr: (st.tldr ?? []).join("\n") };
    }
    if (!("refusal" in st) && st.state === "stopped") throw new Error(st.message);
    await new Promise((next) => setTimeout(next, 100));
  }
  throw new Error("the run never reached the gate");
}
const debated = (calls: readonly string[]): boolean => calls.includes("spec-debate:brainstorm");

test("a large task: osa_plan says the grade, that it costs more and how to change it; osa_spec without a word holds the debate", async () => {
  const repoDir = await tempGitRepo();
  const { deps, calls } = setUp(LARGE);
  const plan = await planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, deps);
  assert.deepEqual([plan.task_size?.grade, plan.task_size?.discussion], ["large", true]);
  assert.match(plan.task_size?.line ?? "", /large .*will debate the plan .*costs more/);
  assert.match(plan.next_step, /osa_spec with discussion "off"/);
  assert.deepEqual(calls, ["intake"], "nothing but the plan is paid for yet");
  const gate = await toGateAndBack(repoDir, plan, deps);
  assert.ok(debated(calls));
  assert.match(gate.tldr, /The AIs debated the plan/);
});

test("osa_spec with discussion \"off\" skips it, and the word stays with the run when it is carried on later without one", async () => {
  const repoDir = await tempGitRepo();
  const { deps, calls } = setUp(LARGE);
  const plan = await planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, deps);
  const gate = await toGateAndBack(repoDir, plan, deps, "off");
  assert.match(gate.message, /will not debate the plan: you turned that off/);
  assert.ok(!debated(calls));
  // The saved spec is taken away, so the carried-on run must write it again.
  for (const f of ["resume-state.json", "spec-gate.json"]) await rm(`${repoDir}/.osa/runs/${plan.run_id}/${f}`, { force: true });
  await toGateAndBack(repoDir, plan, deps);
  assert.ok(calls.filter((c) => c === "spec").length >= 2, "the spec was written again");
  assert.ok(!debated(calls));
});

test("a medium task has no debate, and discussion \"on\" holds one; osa_plan takes the word too", async () => {
  const repoDir = await tempGitRepo();
  const { deps, calls } = setUp({ ...LARGE, grade: "medium" });
  const plan = await planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, deps);
  assert.equal(plan.task_size?.discussion, false);
  assert.match(plan.next_step, /osa_spec with discussion "on"/);
  await toGateAndBack(repoDir, plan, deps, "on");
  assert.ok(debated(calls));
  const told = await planOsaRun({ repo_dir: await tempGitRepo(), prompt: "make a word counter", files: [], answers: {}, discussion: "on" }, setUp({ ...LARGE, grade: "medium" }).deps);
  assert.equal(told.task_size?.discussion, true);
});

test("a plan of an older version, without a grade, runs as it did: no debate, nothing said", async () => {
  const repoDir = await tempGitRepo();
  const { deps, calls } = setUp(LARGE);
  const plan = await planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, deps);
  const path = processLevelPath(repoDir, plan.run_id);
  const { task_grade, ...old } = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  assert.ok(task_grade !== undefined);
  await writeFile(path, JSON.stringify(old));
  const gate = await toGateAndBack(repoDir, plan, deps);
  assert.ok(!debated(calls));
  assert.doesNotMatch(gate.tldr, /Task size|debate/);
});

test("switched off in the config: osa_plan says nothing about it, and a word that cannot be kept is refused before anything starts", async () => {
  const repoDir = await tempGitRepo();
  const { deps, calls } = setUp(LARGE, { enabled: false });
  const plan = await planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, deps);
  assert.equal("task_size" in plan, false);
  assert.doesNotMatch(plan.next_step, /discussion|debate/);
  await rm(processLevelPath(repoDir, plan.run_id));
  const refused = await startOsaSpec({ repo_dir: repoDir, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go", discussion: "on" }, deps);
  assert.ok("refusal" in refused && /Nothing was started/.test(refused.refusal));
  assert.deepEqual(calls, ["intake"]);
});
