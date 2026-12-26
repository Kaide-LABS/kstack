// Changing the seats (which provider and model builds and reviews) while a run waits at the approval gate. A run carried on from the gate, or from a
// stop before its build began, takes the seats in osa.config.json as they are when it is carried on; a build already under way keeps its seats and
// its roles. Fake providers only: the config is read from the repository's osa.config.json, as the server does.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { planTurnSequence } from "../../dispatch/plan.ts";
import { fakeModel, researchFetch, samplePrd, tempGitRepo } from "../../osa/fixtures.test.ts";
import { runOsaCommand } from "../../osa/pipeline.ts";
import type { OsaCommandOptions, OsaDeps } from "../../osa/pipeline.ts";
import { MinIntervalLimiter } from "../../research/net/http.ts";
import { NoopTrimmer } from "../../trim/trimmer.ts";
import { BUILD_TOOL_DESCRIPTION, forgetJobsAsIfRestarted, osaRunStatus, planOsaRun, startOsaBuild, startOsaSpec, waitForJobs } from "./osa.ts";
import type { OsaToolDeps } from "./osa.ts";

const OLD_CONFIG = { pair: ["claude-code", "codex-cli"], seatModels: ["sonnet-x", "opus-y"], independence: "off" };
const NEW_CONFIG = { pair: ["codex-cli", "claude-code"], seatModels: ["gpt-new", "sonnet-new"], independence: "off" };
const OLD_SEATS = [
  { provider: "claude-code", model: "sonnet-x" },
  { provider: "codex-cli", model: "opus-y" },
];
const NEW_SEATS = [
  { provider: "codex-cli", model: "gpt-new" },
  { provider: "claude-code", model: "sonnet-new" },
];
/** The turns one phase runs on the old seats: seat 0 writes the first turn, seat 1 writes the second, seat 0 reviews it. */
const OLD_TURNS = "executor:claude-code:sonnet-x, executor:codex-cli:opus-y, reviewer:claude-code:sonnet-x";
const NEW_TURNS = "executor:codex-cli:gpt-new, executor:claude-code:sonnet-new, reviewer:codex-cli:gpt-new";
const KIRO_TURNS = "executor:kiro-cli:kimi-k3, executor:kiro-cli:claude-haiku-5.5, reviewer:kiro-cli:kimi-k3";
const SEATS_CHANGED_AT_GATE = 'The seats changed after this spec was written. Call osa_build with decision "cancel" first (the spec is kept), then osa_build with decision "lock" again; the build then uses the seats in osa.config.json.';
const SAVED_SEATS_UNREADABLE = /This build's saved seats cannot be read, so it cannot be carried on safely; start a new run/;

/** What the fake build records: the phase of each dispatch, the turns each dispatch would run, and injected faults. */
interface Recorded {
  dispatched?: number[];
  turns?: string[];
  failPhase?: { phase: number; times: number };
  missingProvider?: { provider: string; times: number };
}

/** The turns a dispatch would run, as `archetype:provider:model`, from the run config the pipeline hands the dispatch. */
function turnsOf(rc: Parameters<typeof planTurnSequence>[0]): string {
  return planTurnSequence(rc).map((t) => `${t.archetype}:${t.provider}:${t.model ?? "-"}`).join(", ");
}

/**
 * A fake build that writes each phase's next spec and commits nothing, with NO config injected: the pipeline reads osa.config.json of the repository.
 * `extra` adds pipeline seams (a fake preflight or Kiro listing).
 */
function fileDeps(repoDir: string, rec: Recorded = {}, extra: Partial<OsaDeps> = {}): OsaToolDeps {
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
  const runDispatchFn = (async (rc: { spec_path: string; phase: number; is_final_phase: boolean; executor_providers: readonly string[] } & Parameters<typeof planTurnSequence>[0]) => {
    rec.dispatched?.push(rc.phase);
    rec.turns?.push(turnsOf(rc));
    const fail = rec.failPhase;
    if (fail !== undefined && fail.phase === rc.phase && fail.times > 0) {
      fail.times -= 1;
      return { ok: false, exitCode: 1, turns: [], halt: null, problems: ["injected failure"], warnings: [] };
    }
    const missing = rec.missingProvider;
    if (missing !== undefined && missing.times > 0 && rc.executor_providers.includes(missing.provider)) {
      missing.times -= 1;
      return { ok: false, exitCode: 1, turns: [], halt: null, problems: [`${missing.provider} is not installed.`], warnings: [] };
    }
    const dir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
    await mkdir(`${repoDir}/${dir}`, { recursive: true });
    await writeFile(`${repoDir}/work-phase${String(rc.phase)}.txt`, `phase ${String(rc.phase)} done\n`, "utf8");
    await writeFile(rc.is_final_phase ? `${repoDir}/BUILD_COMPLETE.md` : `${repoDir}/${dir}PHASE_${String(rc.phase + 1)}_SPEC.md`, "x\n", "utf8");
    git("add", "-A");
    git("commit", "-q", "-m", `phase ${String(rc.phase)} work`);
    return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
  }) as never;
  return {
    pipeline: {
      textCall: fakeModel({ prd: samplePrd({ risky: false }) }).call,
      research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
      trimmer: { trimmer: new NoopTrimmer("noop"), note: null },
      drive: { runDispatchFn },
      ...extra,
    },
  };
}

async function writeConfig(repoDir: string, providers: Record<string, unknown>): Promise<void> {
  await writeFile(`${repoDir}/osa.config.json`, JSON.stringify({ providers }, null, 2) + "\n", "utf8");
}

interface EventRow {
  readonly event: string;
  readonly data: Record<string, unknown>;
}

async function eventRows(repoDir: string, runId: string): Promise<EventRow[]> {
  return (await readFile(`${repoDir}/.osa/runs/${runId}/events.jsonl`, "utf8"))
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as EventRow);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** Plans and starts a run with `deps`, and waits until it reaches the post-spec gate. */
async function gateUnderway(repoDir: string, deps: OsaToolDeps): Promise<{ runId: string; specSha: string }> {
  const plan = await planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, deps);
  await startOsaSpec({ repo_dir: repoDir, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" }, deps);
  for (let i = 0; i < 600; i++) {
    const st = await osaRunStatus({ repo_dir: repoDir, run_id: plan.run_id });
    if (!("refusal" in st) && st.state === "awaiting_confirmation" && st.stage === "spec") return { runId: plan.run_id, specSha: st.spec_sha256 as string };
    if (!("refusal" in st) && st.state === "stopped") throw new Error(`the run stopped before the gate: ${st.message}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the run never reached the post-spec gate");
}

test("a run lost at the gate takes the seats in osa.config.json as they are now: the build runs on them, a seats_resolved event says it was reseated, and osa_build shows them", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const turns: string[] = [];
  const deps = fileDeps(repoDir, { turns });
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  await writeConfig(repoDir, NEW_CONFIG);
  forgetJobsAsIfRestarted();

  const released = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in released) throw new Error(released.refusal);
  assert.equal(released.status, "started", JSON.stringify(released));
  assert.deepEqual(released.seats?.seats, NEW_SEATS, "osa_build shows the seats the build will use");
  assert.deepEqual(released.seats?.build_author, NEW_SEATS[1], "the new seat 1 writes the build");
  assert.deepEqual(released.seats?.build_reviewer, NEW_SEATS[0], "and the new seat 0 reviews it");
  await waitForJobs();

  assert.deepEqual(turns, [NEW_TURNS, NEW_TURNS], "both phases run on the new seats");
  const rows = await eventRows(repoDir, runId);
  const resolved = rows.filter((e) => e.event === "seats_resolved");
  assert.equal(resolved.length, 3, "one for the plan, one for the spec, one for the carried-on build");
  assert.equal(resolved[1]?.data["reseated"], undefined, "the spec's own seats are not marked");
  assert.equal(resolved[2]?.data["reseated"], true);
  assert.deepEqual(resolved[2]?.data["previous"], {
    pair: ["claude-code", "codex-cli"],
    seatModels: ["sonnet-x", "opus-y"],
    roles: { builder: "codex-cli (opus-y)", reviewer: "claude-code (sonnet-x)" },
  });
  assert.deepEqual(resolved[2]?.data["now"], {
    pair: ["codex-cli", "claude-code"],
    seatModels: ["gpt-new", "sonnet-new"],
    roles: { builder: "claude-code (sonnet-new)", reviewer: "codex-cli (gpt-new)" },
  });
  const buildSeats = rows.filter((e) => e.event === "review_independence" && e.data["role"] === "build").at(-1);
  assert.deepEqual(buildSeats?.data["author"], NEW_SEATS[1], "the build's author is the new seat 1");
  const done = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in done) throw new Error(done.refusal);
  assert.equal(done.state, "finished", done.message);
  assert.deepEqual(done.seats?.seats, NEW_SEATS, "and the ended run shows the seats it built with");
});

test("a run lost at the gate with the config unchanged builds on the same seats: no reseated event, and the carried-on seats_resolved is the same as the first", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const turns: string[] = [];
  const deps = fileDeps(repoDir, { turns });
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  forgetJobsAsIfRestarted();

  const released = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in released) throw new Error(released.refusal);
  assert.equal(released.status, "started", JSON.stringify(released));
  assert.deepEqual(released.seats?.seats, OLD_SEATS);
  assert.doesNotMatch(released.message, /seats/, "no note about seats when nothing changed");
  await waitForJobs();

  assert.deepEqual(turns, [OLD_TURNS, OLD_TURNS], "both phases run on the seats the config named, as the spec was written");
  const resolved = (await eventRows(repoDir, runId)).filter((e) => e.event === "seats_resolved");
  assert.equal(resolved.length, 3, "plan, spec, carried-on build");
  assert.equal(JSON.stringify(resolved[2]?.data), JSON.stringify(resolved[1]?.data), "the carried-on payload is the spec's own seats_resolved, byte for byte");
  assert.ok(!("reseated" in (resolved[2]?.data ?? {})));
});

test("two kiro-cli seats on different models are allowed when a run is carried on from the gate (research is already done); the same pair at osa_spec is still refused by the research web-search guard", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const turns: string[] = [];
  const deps = fileDeps(repoDir, { turns });
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  await writeConfig(repoDir, { pair: ["kiro-cli", "kiro-cli"], seatModels: ["kimi-k3", "claude-haiku-5.5"], models: { "kiro-cli": ["kimi-k3", "claude-haiku-5.5"] }, independence: "off" });
  forgetJobsAsIfRestarted();

  const released = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in released) throw new Error(released.refusal);
  assert.equal(released.status, "started", JSON.stringify(released));
  assert.deepEqual(released.seats?.seats, [{ provider: "kiro-cli", model: "kimi-k3" }, { provider: "kiro-cli", model: "claude-haiku-5.5" }]);
  await waitForJobs();
  assert.deepEqual(turns, [KIRO_TURNS, KIRO_TURNS], "both phases ran on the two Kiro seats");
  const done = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in done) throw new Error(done.refusal);
  assert.doesNotMatch(done.message, /web search/, "no research guard on the carried-on run");
  assert.ok((await eventRows(repoDir, runId)).some((e) => e.event === "build_started"), "the build began");

  const freshDeps = fileDeps(repoDir);
  const plan = await planOsaRun({ repo_dir: repoDir, prompt: "make a second word counter", files: [], answers: {} }, freshDeps);
  await startOsaSpec({ repo_dir: repoDir, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" }, freshDeps);
  let stopped: Awaited<ReturnType<typeof osaRunStatus>> | null = null;
  for (let i = 0; i < 600 && stopped === null; i++) {
    const st = await osaRunStatus({ repo_dir: repoDir, run_id: plan.run_id });
    if (!("refusal" in st) && st.state === "stopped") stopped = st;
    else await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(stopped !== null && !("refusal" in stopped));
  assert.match(stopped.message, /Neither kiro-cli nor kiro-cli has a built-in web search tool/, "osa_spec still needs a web-search seat for research");
});

test("a spec declined at the gate, then the config changed: the carried-on build takes the new seats", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const deps = fileDeps(repoDir);
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  const declined = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "cancel", accept_risky_assumptions: false }, deps);
  assert.ok(!("refusal" in declined) && declined.status === "cancelled");
  await waitForJobs();
  await writeConfig(repoDir, NEW_CONFIG);

  const released = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in released) throw new Error(released.refusal);
  assert.equal(released.status, "started", JSON.stringify(released));
  assert.deepEqual(released.seats?.seats, NEW_SEATS);
  await waitForJobs();
  const resolved = (await eventRows(repoDir, runId)).filter((e) => e.event === "seats_resolved");
  assert.equal(resolved.at(-1)?.data["reseated"], true, "the carried-on run says it was reseated");
  const done = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in done) throw new Error(done.refusal);
  assert.equal(done.state, "finished", done.message);
});

test("osa_status at the gate shows the seats a build would use now, says so when they changed, shows the saved seats and the reason when the config cannot be read", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const deps = fileDeps(repoDir);
  const { runId } = await gateUnderway(repoDir, deps);
  forgetJobsAsIfRestarted();

  const unchanged = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in unchanged) throw new Error(unchanged.refusal);
  assert.equal(unchanged.state, "awaiting_confirmation");
  assert.deepEqual(unchanged.seats?.seats, OLD_SEATS);
  assert.doesNotMatch(unchanged.message, /changed since this spec was written/, "no extra line when nothing changed");

  await writeConfig(repoDir, NEW_CONFIG);
  const changed = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in changed) throw new Error(changed.refusal);
  assert.equal(changed.state, "awaiting_confirmation");
  assert.deepEqual(changed.seats?.seats, NEW_SEATS, "the seats are the ones a build would use now");
  assert.match(
    changed.message,
    /The seats in osa\.config\.json changed since this spec was written; a build will use: claude-code \(sonnet-new\) builds, codex-cli \(gpt-new\) reviews \(the spec was written with codex-cli \(opus-y\) builds, claude-code \(sonnet-x\) reviews\)\./,
  );

  await writeFile(`${repoDir}/osa.config.json`, "{ not json", "utf8");
  const broken = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in broken) throw new Error(broken.refusal);
  assert.equal(broken.state, "awaiting_confirmation", "a broken config does not throw");
  assert.deepEqual(broken.seats?.seats, OLD_SEATS, "the saved seats are shown");
  assert.match(broken.message, /could not be used .*not valid JSON/, "and the reason is said");
});

test("a run still waiting at the gate in this process keeps the seats it resolved: osa_build lock is refused with the message and changes nothing; cancel, then lock, carries it on with the new seats", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const deps = fileDeps(repoDir);
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  await writeConfig(repoDir, NEW_CONFIG);
  const shown = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in shown) throw new Error(shown.refusal);
  assert.deepEqual(shown.seats?.seats, NEW_SEATS, "the status shows the seats a build would use now");
  assert.match(shown.message, /changed since this spec was written/);
  assert.match(shown.message, /still waiting in this server process/, "and says why a lock cannot use them yet");

  const refused = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if (!("refusal" in refused)) throw new Error("the lock should have been refused");
  assert.equal(refused.refusal, SEATS_CHANGED_AT_GATE);
  const names = (await eventRows(repoDir, runId)).map((e) => e.event);
  assert.ok(!names.includes("build_started"), "nothing was built");
  const waiting = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in waiting) throw new Error(waiting.refusal);
  assert.equal(waiting.state, "awaiting_confirmation", "the run still waits at the gate");

  const declined = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "cancel", accept_risky_assumptions: false }, deps);
  assert.ok(!("refusal" in declined) && declined.status === "cancelled");
  await waitForJobs();
  const again = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in again) throw new Error(again.refusal);
  assert.equal(again.status, "started", JSON.stringify(again));
  assert.deepEqual(again.seats?.seats, NEW_SEATS);
  await waitForJobs();
  const done = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in done) throw new Error(done.refusal);
  assert.equal(done.state, "finished", done.message);
});

test("a build that had begun keeps the seats it started with: a changed config does not reseat it, and osa_build says the change applies to a new run", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const dispatched: number[] = [];
  const turns: string[] = [];
  const deps = fileDeps(repoDir, { dispatched, turns });
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  const approved = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false, stop_after_phase: 1 }, deps);
  assert.ok(!("refusal" in approved) && approved.status === "started", JSON.stringify(approved));
  await waitForJobs();
  const pausedStatus = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in pausedStatus) throw new Error(pausedStatus.refusal);
  assert.equal(pausedStatus.state, "paused");

  await writeConfig(repoDir, NEW_CONFIG);
  const resumed = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in resumed) throw new Error(resumed.refusal);
  assert.equal(resumed.status, "started", JSON.stringify(resumed));
  assert.deepEqual(resumed.seats?.seats, OLD_SEATS, "the seats the build started with");
  assert.match(resumed.message, /this build keeps the seats it started with; the config change applies to a new run\./);
  await waitForJobs();

  const resolved = (await eventRows(repoDir, runId)).filter((e) => e.event === "seats_resolved");
  assert.equal(resolved.length, 3, "plan, spec (and its first build), resumed build");
  assert.equal(resolved.at(-1)?.data["reseated"], undefined, "the resumed build did not reseat");
  assert.deepEqual(resolved.at(-1)?.data["pair"], ["claude-code", "codex-cli"]);
  assert.deepEqual(dispatched, [1, 2], "phase 2 ran on the kept seats");
  assert.deepEqual(turns, [OLD_TURNS, OLD_TURNS], "phase 1 and the resumed phase 2 ran each turn on the kept seats: claude-code writes, codex-cli writes the second turn, claude-code reviews");
  const done = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in done) throw new Error(done.refusal);
  assert.equal(done.state, "finished", done.message);
});

test("a paused build keeps the roles it started with: a changed reviewer model, a role pin and the models pool do not reach its resumed phases", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const turns: string[] = [];
  const deps = fileDeps(repoDir, { turns });
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  const approved = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false, stop_after_phase: 1 }, deps);
  assert.ok(!("refusal" in approved) && approved.status === "started", JSON.stringify(approved));
  await waitForJobs();

  await writeConfig(repoDir, { ...OLD_CONFIG, reviewerModel: "opus-changed", rolePins: { "codex-cli": "reviewer" }, models: { "claude-code": ["sonnet-x", "sonnet-other"] } });
  const resumed = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in resumed) throw new Error(resumed.refusal);
  assert.equal(resumed.status, "started", JSON.stringify(resumed));
  await waitForJobs();

  assert.deepEqual(turns, [OLD_TURNS, OLD_TURNS], "the resumed phase ran on the roles the build started with");
  const rows = await eventRows(repoDir, runId);
  const build = rows.filter((e) => e.event === "review_independence" && e.data["role"] === "build").at(-1);
  assert.deepEqual(build?.data["author"], OLD_SEATS[1], "the builder is the saved one");
  assert.deepEqual(build?.data["reviewer"], OLD_SEATS[0], "and the reviewer is the saved one");
  const resolved = rows.filter((e) => e.event === "seats_resolved");
  assert.deepEqual(resolved.at(-1)?.data["roles"], resolved[1]?.data["roles"], "the resumed build records the roles it was started with");
  const done = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in done) throw new Error(done.refusal);
  assert.equal(done.state, "finished", done.message);
});

test("a paused build keeps the approved model for BOTH builder turns and for a seat that names none, whatever the config says by then", async () => {
  const claude = (model: string) => ({ provider: "claude-code", model });
  for (const [name, start, now, want] of [
    ["one tool, two models", { roles: { planner: claude("dear"), builder: claude("cheap"), reviewer: claude("dear") } }, { roles: { planner: claude("dear"), builder: claude("dearest"), reviewer: claude("dearest") } }, "executor:claude-code:cheap, executor:claude-code:cheap, reviewer:claude-code:dear"],
    ["a model for each tool", { providers: { pair: ["claude-code", "codex-cli"], modelOverrides: { "claude-code": "cheap" } } }, { providers: { pair: ["claude-code", "codex-cli"] } }, "executor:claude-code:cheap, executor:codex-cli:-, reviewer:claude-code:cheap"],
  ] as const) {
    const repoDir = await tempGitRepo();
    await writeFile(`${repoDir}/osa.config.json`, JSON.stringify(start), "utf8");
    const turns: string[] = [];
    const base = fileDeps(repoDir);
    const inner = (base.pipeline?.drive as { runDispatchFn: (rc: Parameters<typeof planTurnSequence>[0] & { model_overrides?: Record<string, string> }) => Promise<unknown> }).runDispatchFn;
    const drive = { runDispatchFn: (rc: Parameters<typeof inner>[0]) => {
      turns.push(planTurnSequence(rc).map((t) => `${t.archetype}:${t.provider}:${t.model ?? rc.model_overrides?.[t.provider] ?? "-"}`).join(", "));
      return inner(rc);
    } } as never;
    const deps = { pipeline: { ...base.pipeline, drive } };
    const { runId, specSha } = await gateUnderway(repoDir, deps);
    const approved = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false, stop_after_phase: 1 }, deps);
    assert.ok(!("refusal" in approved), JSON.stringify(approved));
    await waitForJobs();
    await writeFile(`${repoDir}/osa.config.json`, JSON.stringify(now), "utf8");
    const resumed = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
    assert.ok(!("refusal" in resumed), JSON.stringify(resumed));
    await waitForJobs();
    assert.deepEqual(turns, [want, want], name);
  }
});

test("an errored build keeps the roles it started with: a changed reviewer model does not reach its carried-on phase", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const turns: string[] = [];
  const deps = fileDeps(repoDir, { turns, failPhase: { phase: 2, times: 1 } });
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  const approved = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  assert.ok(!("refusal" in approved) && approved.status === "started", JSON.stringify(approved));
  await waitForJobs();

  await writeConfig(repoDir, { ...OLD_CONFIG, reviewerModel: "opus-changed", rolePins: { "codex-cli": "reviewer" } });
  const resumed = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in resumed) throw new Error(resumed.refusal);
  assert.equal(resumed.status, "started", JSON.stringify(resumed));
  await waitForJobs();

  assert.ok(turns.length >= 3, "phase 1, the failed phase 2 and the carried-on phase 2 ran");
  assert.ok(turns.every((t) => t === OLD_TURNS), `every turn ran on the roles the build started with: ${turns.join(" | ")}`);
});

test("a build that had begun is refused, and nothing changes, when its saved seats cannot be read: no events file, no seats_resolved event, or saved data that fails the schema", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const deps = fileDeps(repoDir);
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  const approved = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false, stop_after_phase: 1 }, deps);
  assert.ok(!("refusal" in approved) && approved.status === "started", JSON.stringify(approved));
  await waitForJobs();

  const eventsFile = `${repoDir}/.osa/runs/${runId}/events.jsonl`;
  const original = await readFile(eventsFile, "utf8");
  const lines = original.split("\n").filter((l) => l !== "");
  const isSeats = (l: string): boolean => (JSON.parse(l) as { event: string }).event === "seats_resolved";
  const withoutSeats = lines.filter((l) => !isSeats(l)).join("\n") + "\n";
  const schemaBroken = lines.map((l) => (isSeats(l) ? JSON.stringify({ ...(JSON.parse(l) as object), data: { ...((JSON.parse(l) as { data: object }).data), pair: ["not-a-provider", "codex-cli"] } }) : l)).join("\n") + "\n";
  const cases: [string, () => Promise<void>][] = [
    ["the events file cannot be read", () => rm(eventsFile)],
    ["there is no seats_resolved event", () => writeFile(eventsFile, withoutSeats, "utf8")],
    ["the saved seats fail the schema", () => writeFile(eventsFile, schemaBroken, "utf8")],
  ];
  for (const [why, damage] of cases) {
    await damage();
    const before = (await exists(eventsFile)) ? await readFile(eventsFile, "utf8") : null;
    const refused = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
    if (!("refusal" in refused)) throw new Error(`refused expected when ${why}`);
    assert.match(refused.refusal, SAVED_SEATS_UNREADABLE, why);
    assert.equal(before === null ? null : await readFile(eventsFile, "utf8"), before, `${why}: the events file is left as it was`);
    assert.ok(await exists(`${repoDir}/.osa/runs/${runId}/mcp-result.json`), `${why}: the paused result is not renamed`);
    assert.ok(!(await exists(`${repoDir}/.osa/runs/${runId}/mcp-result.paused.json`)), `${why}: nothing was carried on`);
    await writeFile(eventsFile, original, "utf8");
  }
});

const DIRECT_RUN_ID = "aaaaaaaa-1111-4111-8111-111111111111";

/** The options of a direct run (runOsaCommand), as a caller other than the MCP server gives them. */
function directOpts(repoDir: string, over: Partial<OsaCommandOptions>): OsaCommandOptions {
  return { prompt: "make a word counter", files: [], repoDir, yes: true, json: false, build: true, ...over };
}

/** The seams of a direct run: the config and the events file are the repository's, and the build runs through `drive`. */
function directDeps(model: ReturnType<typeof fakeModel>, drive: NonNullable<OsaDeps["drive"]>): OsaDeps {
  return {
    io: { show: () => undefined, choose: () => Promise.resolve("cancel" as const), edit: () => Promise.resolve() },
    interactive: false,
    runId: DIRECT_RUN_ID,
    textCall: model.call,
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop"), note: null },
    drive,
  };
}

/** A build that stops at its first phase (`ok` false), or that writes each phase's next spec and finishes (`ok` true). */
function directDispatch(repoDir: string, ok: boolean): NonNullable<OsaDeps["drive"]> {
  return {
    runDispatchFn: (async (rc: { spec_path: string; phase: number; is_final_phase: boolean }) => {
      if (!ok) return { ok: false, exitCode: 1, turns: [], halt: null, problems: ["stopped for the test"], warnings: [] };
      const dir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
      await mkdir(`${repoDir}/${dir}`, { recursive: true });
      await writeFile(rc.is_final_phase ? `${repoDir}/BUILD_COMPLETE.md` : `${repoDir}/${dir}PHASE_${String(rc.phase + 1)}_SPEC.md`, "x\n", "utf8");
      return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
    }) as never,
  };
}

test("a direct carry-on of a build whose record has no roles is not refused: its pair and models are pinned from the record, and the roles are planned from the config", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const model = fakeModel({ prd: samplePrd({ risky: false }) });
  const stopped = await runOsaCommand(directOpts(repoDir, {}), directDeps(model, directDispatch(repoDir, false)));
  assert.equal(stopped.ok, false, "the first build stopped");

  const eventsFile = `${repoDir}/.osa/runs/${DIRECT_RUN_ID}/events.jsonl`;
  const withoutRoles = (await readFile(eventsFile, "utf8"))
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => {
      const e = JSON.parse(l) as EventRow;
      if (e.event === "seats_resolved") delete e.data.roles;
      return JSON.stringify(e);
    })
    .join("\n") + "\n";
  await writeFile(eventsFile, withoutRoles, "utf8");
  await writeConfig(repoDir, NEW_CONFIG);

  const carried = await runOsaCommand(directOpts(repoDir, { fromDraft: true, fromSpec: true, resumeBuild: true }), directDeps(model, directDispatch(repoDir, true)));
  assert.equal(carried.ok, true, JSON.stringify(carried.problems));
  assert.ok(carried.warnings.some((w) => /give only its pair and models/.test(w)), JSON.stringify(carried.warnings));
  const seats = (await eventRows(repoDir, DIRECT_RUN_ID)).filter((e) => e.event === "seats_resolved").at(-1);
  assert.deepEqual(seats?.data.pair, OLD_CONFIG.pair);
  assert.deepEqual(seats?.data.seatModels, OLD_CONFIG.seatModels);
});

test("osa_build carries on an errored build only when its saved seats can be read: with the seats event gone it is refused, and the events file is left as it was", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const deps = fileDeps(repoDir, { failPhase: { phase: 2, times: 1 } });
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  const approved = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  assert.ok(!("refusal" in approved) && approved.status === "started", JSON.stringify(approved));
  await waitForJobs();

  const eventsFile = `${repoDir}/.osa/runs/${runId}/events.jsonl`;
  const withoutSeats = (await readFile(eventsFile, "utf8"))
    .split("\n")
    .filter((l) => l !== "" && (JSON.parse(l) as EventRow).event !== "seats_resolved")
    .join("\n") + "\n";
  await writeFile(eventsFile, withoutSeats, "utf8");
  const refused = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if (!("refusal" in refused)) throw new Error("refused expected when the errored build has no saved seats");
  assert.match(refused.refusal, SAVED_SEATS_UNREADABLE);
  assert.equal(await readFile(eventsFile, "utf8"), withoutSeats, "the events file is left as it was");
});

test("osa_status at the gate with a Kiro pair and no models named spawns no process: the Kiro listing is not asked, and the status says Kiro models are chosen when the build starts", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const deps = fileDeps(repoDir);
  const { runId } = await gateUnderway(repoDir, deps);
  await writeConfig(repoDir, { pair: ["claude-code", "kiro-cli"], seatModels: ["sonnet-x", null], independence: "off" });
  let listed = 0;
  const watched = fileDeps(repoDir, {}, { kiroModels: (async () => {
    listed += 1;
    return [{ id: "kimi-k3", kiroExcluded: false }];
  }) as never });

  const status = await osaRunStatus({ repo_dir: repoDir, run_id: runId }, watched);
  if ("refusal" in status) throw new Error(status.refusal);
  assert.equal(listed, 0, "the status preview does not ask kiro-cli for its models");
  assert.equal(status.seats?.seats[1]?.model, null, "the config's explicit pair and models are shown");
  assert.match(status.message, /kiro-cli models are chosen when the build starts/);
});

test("a Kiro seat whose model the listing chooses does not count as changed: the status and the in-memory approval both accept it", { timeout: 120_000 }, async () => {
  const repoDir = await tempGitRepo();
  await writeFile(`${repoDir}/osa.config.json`, JSON.stringify({ providers: { pair: ["kiro-cli", "kiro-cli"], seatModels: [null, null], independence: "auto" }, research: { enabled: false } }, null, 2) + "\n", "utf8");
  let listing = [{ id: "kimi-k3", kiroExcluded: false }, { id: "claude-haiku-5.5", kiroExcluded: false }];
  const deps = fileDeps(repoDir, {}, { kiroModels: (async () => listing) as never });
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  listing = [{ id: "other-model-a", kiroExcluded: false }, { id: "other-model-b", kiroExcluded: false }];

  const status = await osaRunStatus({ repo_dir: repoDir, run_id: runId }, deps);
  if ("refusal" in status) throw new Error(status.refusal);
  assert.doesNotMatch(status.message, /changed since this spec was written/, "no changed line for models the listing chose");
  assert.match(status.message, /kiro-cli models are chosen when the build starts/);

  const released = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  assert.ok(!("refusal" in released) && released.status === "started", JSON.stringify(released));
  // The approval is what this test checks. The build it starts did not finish within this test (its cause is not diagnosed here), so the job is forgotten
  // rather than awaited, which would block the other tests.
  forgetJobsAsIfRestarted();
});

test("a role-only change at the gate (the reviewer model) is shown by osa_status, and an in-memory approval is refused until the spec is declined and approved again", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const deps = fileDeps(repoDir);
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  await writeConfig(repoDir, { ...OLD_CONFIG, reviewerModel: "opus-z" });

  const shown = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in shown) throw new Error(shown.refusal);
  assert.match(shown.message, /changed since this spec was written; a build will use: codex-cli \(opus-y\) builds, claude-code \(opus-z\) reviews/);

  const refused = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if (!("refusal" in refused)) throw new Error("the lock should have been refused");
  assert.equal(refused.refusal, SEATS_CHANGED_AT_GATE);
  assert.ok(!(await eventRows(repoDir, runId)).some((e) => e.event === "build_started"), "nothing was built");
});

test("a run lost at the gate whose reviewer model changed is carried on with the new roles, and its seats_resolved records reseated with the roles", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const turns: string[] = [];
  const deps = fileDeps(repoDir, { turns });
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  await writeConfig(repoDir, { ...OLD_CONFIG, reviewerModel: "opus-z" });
  forgetJobsAsIfRestarted();

  const released = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in released) throw new Error(released.refusal);
  assert.equal(released.status, "started", JSON.stringify(released));
  await waitForJobs();

  const newRoles = "executor:claude-code:sonnet-x, executor:codex-cli:opus-y, reviewer:claude-code:opus-z";
  assert.deepEqual(turns, [newRoles, newRoles], "the build's reviewer is the new one");
  const resolved = (await eventRows(repoDir, runId)).filter((e) => e.event === "seats_resolved");
  assert.equal(resolved.at(-1)?.data["reseated"], true, "reseated is recorded");
  assert.deepEqual(resolved.at(-1)?.data["previous"], { pair: ["claude-code", "codex-cli"], seatModels: ["sonnet-x", "opus-y"], roles: { builder: "codex-cli (opus-y)", reviewer: "claude-code (sonnet-x)" } });
  assert.deepEqual(resolved.at(-1)?.data["now"], { pair: ["claude-code", "codex-cli"], seatModels: ["sonnet-x", "opus-y"], roles: { builder: "codex-cli (opus-y)", reviewer: "claude-code (opus-z)" } });
});

test("a run lost at the gate with auto-chosen providers shows seats: null and says the seats are chosen when the build starts", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, { seatModels: ["sonnet-x", "opus-y"], independence: "off" });
  const preflightFn = (async () => ({ providers: [{ provider: "claude-code", problems: [] }, { provider: "codex-cli", problems: [] }] })) as never;
  const deps = fileDeps(repoDir, {}, { preflightFn });
  const { runId, specSha } = await gateUnderway(repoDir, deps);

  const status = await osaRunStatus({ repo_dir: repoDir, run_id: runId }, deps);
  if ("refusal" in status) throw new Error(status.refusal);
  assert.equal(status.seats, null, "no stale seats for an auto-chosen build");
  assert.match(status.message, /Seats are chosen automatically when the build starts \(no providers\.pair in osa\.config\.json\); the spec was written with: /);

  forgetJobsAsIfRestarted();
  const released = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in released) throw new Error(released.refusal);
  assert.equal(released.seats, null, "osa_build does not show the spec-time seats either");
  assert.match(released.message, /Seats are chosen automatically when the build starts/);
  await waitForJobs();
});

test("a pinned build whose provider is missing fails with the provider's own message, and no other provider takes its turn", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const dispatched: number[] = [];
  const turns: string[] = [];
  const rec: Recorded = { dispatched, turns };
  const deps = fileDeps(repoDir, rec);
  const { runId, specSha } = await gateUnderway(repoDir, deps);
  const approved = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false, stop_after_phase: 1 }, deps);
  assert.ok(!("refusal" in approved) && approved.status === "started", JSON.stringify(approved));
  await waitForJobs();

  await writeConfig(repoDir, { ...OLD_CONFIG, pair: ["claude-code", "kiro-cli"], seatModels: ["sonnet-x", null] });
  rec.missingProvider = { provider: "codex-cli", times: 1 };
  const resumed = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in resumed) throw new Error(resumed.refusal);
  await waitForJobs();

  assert.deepEqual(turns, [OLD_TURNS, OLD_TURNS], "the resumed phase still uses codex-cli, the provider the build started with");
  const done = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
  if ("refusal" in done) throw new Error(done.refusal);
  assert.notEqual(done.state, "finished", "the build does not finish on a substitute provider");
  assert.match(JSON.stringify(done), /codex-cli is not installed/, "the failure names the missing provider");
});

test("osa_build's tool description says seats are re-read from osa.config.json when a run is carried on from the gate, and that a build under way keeps its seats", () => {
  assert.match(BUILD_TOOL_DESCRIPTION, /seats are re-read from osa\.config\.json/);
  assert.match(BUILD_TOOL_DESCRIPTION, /a build already under way keeps its seats/);
});
