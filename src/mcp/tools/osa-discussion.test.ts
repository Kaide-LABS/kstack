// The debate before the spec, over MCP: osa_plan says how big the task is and whether the AIs will debate it, osa_spec can switch that for the run.

import assert from "node:assert/strict";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { OsaConfig } from "../../domain/osa-config.ts";
import { fakeModel, researchFetch, samplePrd, tempGitRepo } from "../../osa/fixtures.test.ts";
import { processLevelPath } from "../../osa/process-level.ts";
import { discussionModel } from "../../osa/spec-discussion-fixtures.test.ts";
import type { TextCall } from "../../ports/text-provider.ts";
import { MinIntervalLimiter } from "../../research/net/http.ts";
import { NoopTrimmer } from "../../trim/trimmer.ts";
import { cancelOsaRun, discussionOfRun, osaRunStatus, planOsaRun, startOsaBuild, startOsaSpec, waitForJobs } from "./osa.ts";
import type { OsaToolDeps } from "./osa.ts";

const LARGE = { grade: "large", separateParts: 5, unknowns: 4, outsideServices: 1, code: "new", reason: "r" };

function setUp(grade: unknown, discussion?: Record<string, unknown>, providers: Record<string, unknown> = { pair: ["claude-code", "codex-cli"] }): { deps: OsaToolDeps; calls: string[]; seats: Set<string>; hold: { at: string | null } } {
  const base = fakeModel({ prd: { ...samplePrd(), taskGrade: grade } as never });
  const debate = discussionModel();
  const calls: string[] = [];
  const seats = new Set<string>();
  const hold: { at: string | null } = { at: null };
  const textCall: TextCall = async (provider, req, purpose) => {
    calls.push(purpose);
    if (purpose.startsWith("spec-debate:")) seats.add(`${provider} (${req.modelOverride ?? "its default model"})`);
    while (purpose === hold.at) await new Promise((next) => setTimeout(next, 20));
    return purpose.startsWith("spec-debate:") || (purpose === "spec" && req.prompt.includes("=== SETTLED POINTS ===")) ? debate.call(provider, req, purpose) : base.call(provider, req, purpose);
  };
  return {
    calls,
    seats,
    hold,
    deps: {
      pipeline: {
        config: OsaConfig.parse({ providers, ...(discussion === undefined ? {} : { spec: { discussion } }) }),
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

test("one provider: the line of osa_plan, the line made again from the saved run, and the calls name the same two models", async () => {
  const repoDir = await tempGitRepo();
  const { deps, seats } = setUp(LARGE, undefined, { pair: ["claude-code", "claude-code"] });
  const plan = await planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, deps);
  assert.match(plan.task_size?.line ?? "", /: claude-code \(opus\) and claude-code \(sonnet\)\. The debate costs more: usually 6 more AI calls/);
  assert.match(plan.next_step, /that they can say no to the debate; if they do, call osa_spec with discussion "off"/);
  assert.equal((await discussionOfRun(repoDir, plan.run_id, deps))?.line, plan.task_size?.line, "made with the models of the seats, not only their providers");
  await toGateAndBack(repoDir, plan, deps);
  assert.deepEqual([...seats].sort(), ["claude-code (opus)", "claude-code (sonnet)"]);
});

test("a stop in the debate: carried on, the finished calls are kept, and the line says how many there are", async () => {
  const repoDir = await tempGitRepo();
  const { deps, calls, hold } = setUp(LARGE);
  const plan = await planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, deps);
  hold.at = "spec-debate:attack";
  await startOsaSpec({ repo_dir: repoDir, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" }, deps);
  for (let i = 0; i < 600 && !calls.includes("spec-debate:attack"); i++) await new Promise((next) => setTimeout(next, 50));
  await cancelOsaRun({ repo_dir: repoDir, run_id: plan.run_id });
  hold.at = null;
  await waitForJobs();
  const before = calls.length;
  const gate = await toGateAndBack(repoDir, plan, deps, "on");
  assert.match(gate.message, /usually 6 more AI calls.* This run has 2 of them already; what still fits is not asked again\./);
  assert.match(gate.tldr, /The AIs debated the plan/);
  assert.deepEqual(calls.slice(before).filter((c) => c.startsWith("spec-debate:")), ["spec-debate:attack", "spec-debate:attack", "spec-debate:defend", "spec-debate:defend"], "neither AI makes its plan a second time");
});

test("a debate the person asked for over a config that has it off does not warn that its push does nothing", async () => {
  for (const [word, warns] of [["on", false], [undefined, true]] as const) {
    const repoDir = await tempGitRepo();
    const { deps, calls } = setUp(LARGE, { enabled: false, push: true });
    const plan = await planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, deps);
    const { run_id, plan_sha256 } = plan;
    await startOsaSpec({ repo_dir: repoDir, run_id, plan_sha256, decision: "go", ...(word !== undefined ? { discussion: word } : {}) }, deps);
    let gate = await osaRunStatus({ repo_dir: repoDir, run_id });
    for (let i = 0; i < 600 && !("spec_sha256" in gate && gate.spec_sha256 !== null && gate.state === "awaiting_confirmation"); i++) {
      await new Promise((next) => setTimeout(next, 50));
      gate = await osaRunStatus({ repo_dir: repoDir, run_id });
    }
    assert.ok("spec_sha256" in gate && gate.spec_sha256 !== null);
    await startOsaBuild({ repo_dir: repoDir, run_id, spec_sha256: gate.spec_sha256, decision: "cancel", accept_risky_assumptions: false }, deps);
    await waitForJobs();
    assert.equal(debated(calls), !warns);
    const files = await readdir(`${repoDir}/.osa/runs/${run_id}`, { recursive: true, withFileTypes: true });
    const kept = (await Promise.all(files.filter((f) => f.isFile()).map((f) => readFile(`${f.parentPath}/${f.name}`, "utf8")))).join("\n");
    assert.equal(/the ambition push does nothing/.test(kept), warns);
  }
});

test("models that came from a provider's own listing: the line made again from the saved run names those, not the ones KStack would guess", async () => {
  const repoDir = await tempGitRepo();
  const { deps } = setUp(LARGE, undefined, { pair: ["kiro-cli", "kiro-cli"] });
  const listed: OsaToolDeps = { ...deps, pipeline: { ...deps.pipeline, kiroModels: () => Promise.resolve(["claude-opus-7", "qwen9-max"].map((id) => ({ id, description: "", kiroExcluded: false }))) } };
  const plan = await planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, listed);
  assert.match(plan.task_size?.line ?? "", /kiro-cli \((claude-opus-7|qwen9-max)\) and kiro-cli \((claude-opus-7|qwen9-max)\)\./);
  assert.equal((await discussionOfRun(repoDir, plan.run_id, listed))?.line, plan.task_size?.line);
});
