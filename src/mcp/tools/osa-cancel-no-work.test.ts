// A run stopped with osa_cancel right after its build was approved did no build work: build_started is written the instant a build is approved, so it is
// not evidence of work. Such a run is built from its saved spec; one whose build turn was started (its ledger entry), whose step 14 or application check ran,
// or whose ledger cannot be read stays final, and the refusal names the evidence. Fake providers only; the config is the repository's osa.config.json.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { planTurnSequence } from "../../dispatch/plan.ts";
import { fakeModel, researchFetch, samplePrd, tempGitRepo } from "../../osa/fixtures.test.ts";
import type { OsaDeps } from "../../osa/pipeline.ts";
import { lookAtRun, takeRun } from "../../osa/run-owner.ts";
import { MinIntervalLimiter } from "../../research/net/http.ts";
import { commitsAreWhole } from "../../util/exec.ts";
import { NoopTrimmer } from "../../trim/trimmer.ts";
import { cancelOsaRun, forgetJobsAsIfRestarted, interruptOsaRun, isInterruptedRunEnding, osaRunStatus, planOsaRun, releaseUnstartedBuild, startOsaBuild, startOsaSpec, waitForAbandonedJobs, waitForJobs } from "./osa.ts";
import type { OsaToolDeps } from "./osa.ts";

const OLD_CONFIG = { pair: ["claude-code", "codex-cli"], seatModels: ["sonnet-x", "opus-y"], independence: "off" };
const NEW_CONFIG = { pair: ["codex-cli", "claude-code"], seatModels: ["gpt-new", "sonnet-new"], independence: "off" };
const NEW_SEATS = [
  { provider: "codex-cli", model: "gpt-new" },
  { provider: "claude-code", model: "sonnet-new" },
];
const NEW_TURNS = "executor:codex-cli:gpt-new, executor:claude-code:sonnet-new, reviewer:codex-cli:gpt-new";

/** A fake build that commits each phase's work and records the turns each dispatch would run, with the config read from the repository. */
function fileDeps(repoDir: string, turns: string[] = []): OsaToolDeps {
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
  const runDispatchFn = (async (rc: { spec_path: string; phase: number; is_final_phase: boolean } & Parameters<typeof planTurnSequence>[0]) => {
    turns.push(planTurnSequence(rc).map((t) => `${t.archetype}:${t.provider}:${t.model ?? "-"}`).join(", "));
    const dir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
    await mkdir(`${repoDir}/${dir}`, { recursive: true });
    await writeFile(`${repoDir}/work-phase${String(rc.phase)}.txt`, `phase ${String(rc.phase)} done\n`, "utf8");
    await writeFile(rc.is_final_phase ? `${repoDir}/BUILD_COMPLETE.md` : `${repoDir}/${dir}PHASE_${String(rc.phase + 1)}_SPEC.md`, "x\n", "utf8");
    git("add", "-A");
    git("commit", "-q", "-m", `phase ${String(rc.phase)} work`);
    return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
  }) as never;
  const pipeline: Partial<OsaDeps> = {
    textCall: fakeModel({ prd: samplePrd({ risky: false }) }).call,
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop"), note: null },
    drive: { runDispatchFn },
  };
  return { pipeline };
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

/** Polls osa_status until the run waits at the post-spec gate. */
async function awaitGate(repoDir: string, runId: string): Promise<string> {
  for (let i = 0; i < 600; i++) {
    const st = await osaRunStatus({ repo_dir: repoDir, run_id: runId });
    if (!("refusal" in st) && st.state === "awaiting_confirmation" && st.stage === "spec") return st.spec_sha256 as string;
    if (!("refusal" in st) && (st.state === "stopped" || st.state === "finished")) throw new Error(`the run ended before the gate: ${st.message}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the run never reached the post-spec gate");
}

interface Planned {
  readonly runId: string;
  readonly planSha: string;
  readonly specSha: string;
}

/** Plans a run and takes it to the post-spec gate. */
async function gateUnderway(repoDir: string, deps: OsaToolDeps): Promise<Planned> {
  const plan = await planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, deps);
  await startOsaSpec({ repo_dir: repoDir, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" }, deps);
  return { runId: plan.run_id, planSha: plan.plan_sha256, specSha: await awaitGate(repoDir, plan.run_id) };
}

const MOVED = /has not moved|not moved/;
const runFile = (repoDir: string, runId: string, name: string): string => `${repoDir}/.osa/runs/${runId}/${name}`;

/** Deps whose build dispatch hangs until released, then fails: a build approved but stalled before it wrote any ledger entry. */
function hangingDeps(repoDir: string): { readonly deps: OsaToolDeps; readonly entered: Promise<void>; readonly release: () => void } {
  const base = fileDeps(repoDir);
  let enter: () => void = () => undefined;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  let fail: (err: Error) => void = () => undefined;
  const hold = new Promise<never>((_, reject) => {
    fail = reject;
  });
  hold.catch(() => undefined);
  const runDispatchFn = (async () => {
    enter();
    await hold;
  }) as never;
  return { deps: { pipeline: { ...base.pipeline, drive: { runDispatchFn } } }, entered, release: () => fail(new Error("released")) };
}

const lockInput = (repoDir: string, planned: Planned): Parameters<typeof startOsaBuild>[0] => ({ repo_dir: repoDir, run_id: planned.runId, spec_sha256: planned.specSha, decision: "lock", accept_risky_assumptions: false });

const eventLine = (runId: string, event: string): string => JSON.stringify({ schema_version: 1, at: new Date().toISOString(), run_id: runId, event, data: {} }) + "\n";

/** What a run approved and cancelled 0.3 seconds later leaves: the events after the lock, and a cancelled result with no report. */
async function approvedThenCancelled(repoDir: string, deps: OsaToolDeps, extraEvents: readonly string[] = []): Promise<Planned> {
  const planned = await gateUnderway(repoDir, deps);
  forgetJobsAsIfRestarted();
  for (const e of ["test_suite_run", "build_started", "assumption_accepted", "global_memory_written", ...extraEvents]) {
    await appendFile(`${repoDir}/.osa/runs/${planned.runId}/events.jsonl`, eventLine(planned.runId, e), "utf8");
  }
  await writeFile(`${repoDir}/.osa/runs/${planned.runId}/mcp-result.json`, JSON.stringify({ finished_at: new Date().toISOString(), report: null, error: null, cancelled: true }, null, 2) + "\n", "utf8");
  return planned;
}

function turnEntry(): Record<string, unknown> {
  return { phase: 1, phase_run_id: randomUUID(), turn_index: 0, slot_index: 0, archetype: "executor", provider: "claude-code", session: { support: "none", id: null, mode: "none" }, state: "started", head_before: "a".repeat(40), commits: [], handoff_path: "x", failure_kind: null, started_at: "t", ended_at: null };
}

async function writeLedger(repoDir: string, runId: string, entries: readonly unknown[]): Promise<void> {
  await writeFile(`${repoDir}/.osa/runs/${runId}/build-turns.json`, JSON.stringify({ schema_version: 1, osa_run_id: runId, entries }), "utf8");
}

/** Asserts the run is final: osa_status offers no carry-on, osa_spec and osa_build refuse and name the evidence, and nothing on disk changed. */
async function assertFinal(repoDir: string, planned: Planned, evidence: RegExp, why: string): Promise<void> {
  const st = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in st) throw new Error(st.refusal);
  assert.equal(st.state, "cancelled", why);
  assert.doesNotMatch(st.message, /call osa_spec again/, `${why}: no carry-on is offered`);
  assert.match(st.message, evidence, `${why}: osa_status names the evidence`);
  assert.equal(st.spec_sha256, null, why);
  const build = await startOsaBuild({ repo_dir: repoDir, run_id: planned.runId, spec_sha256: planned.specSha, decision: "lock", accept_risky_assumptions: false }, fileDeps(repoDir));
  if (!("refusal" in build)) throw new Error(`${why}: osa_build should have refused`);
  assert.match(build.refusal, /No spec is waiting/, why);
  assert.match(build.refusal, evidence, `${why}: the refusal names the evidence`);
  const spec = await startOsaSpec({ repo_dir: repoDir, run_id: planned.runId, plan_sha256: planned.planSha, decision: "go" }, fileDeps(repoDir));
  if (!("refusal" in spec)) throw new Error(`${why}: osa_spec should have refused`);
  assert.match(spec.refusal, /already decided/, why);
  assert.ok(await exists(`${repoDir}/.osa/runs/${planned.runId}/mcp-result.json`), `${why}: the cancelled result is untouched`);
  assert.ok(!(await exists(`${repoDir}/.osa/runs/${planned.runId}/mcp-result.cancelled.json`)), `${why}: nothing was carried on`);
}

test("a run approved and cancelled before any build turn is offered for carrying on, and osa_build lock builds it from its saved spec on the current config's seats", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const turns: string[] = [];
  const deps = fileDeps(repoDir, turns);
  const planned = await approvedThenCancelled(repoDir, deps);
  assert.ok(!(await exists(`${repoDir}/.osa/runs/${planned.runId}/build-turns.json`)), "no turn ledger: no agent was dispatched");

  const status = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in status) throw new Error(status.refusal);
  assert.equal(status.state, "cancelled");
  assert.match(status.message, /call osa_spec again/, "osa_status offers the carry-on");
  assert.match(status.message, /approved but no build turn had started/);
  assert.equal(status.spec_sha256, planned.specSha, "with the spec hash osa_build needs");

  await writeConfig(repoDir, NEW_CONFIG);
  const released = await startOsaBuild({ repo_dir: repoDir, run_id: planned.runId, spec_sha256: planned.specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in released) throw new Error(released.refusal);
  assert.equal(released.status, "started", JSON.stringify(released));
  assert.match(released.message, /stopped or its spec declined before the build began/, "it went through the carry-on from the saved spec");
  assert.deepEqual(released.seats?.seats, NEW_SEATS, "the response shows the current config's seats");
  await waitForJobs();

  assert.deepEqual(turns, [NEW_TURNS, NEW_TURNS], "both phases ran on the current config's seats");
  const rows = await eventRows(repoDir, planned.runId);
  const names = rows.map((e) => e.event);
  assert.equal(names.filter((n) => n === "run_resumed").length, 1, "the pipeline resumed from the saved spec");
  assert.equal(names.filter((n) => n === "build_started").length, 2, "the old build_started and the new one");
  assert.ok(!names.includes("build_resume_refused"), "the earlier build_started did not trip the resume");
  assert.equal(names.filter((n) => n === "spec_written").length, 1, "the spec was not written again");
  assert.equal(rows.filter((e) => e.event === "seats_resolved").at(-1)?.data["reseated"], true, "the events show the current seats");
  assert.deepEqual(rows.filter((e) => e.event === "seats_resolved").at(-1)?.data["pair"], NEW_CONFIG.pair);
  assert.ok(await exists(`${repoDir}/.osa/runs/${planned.runId}/mcp-result.cancelled.json`), "the record of the cancel is kept");
  const done = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in done) throw new Error(done.refusal);
  assert.equal(done.state, "finished", done.message);
  assert.deepEqual(done.seats?.seats, NEW_SEATS);
  assert.ok(await exists(`${repoDir}/runs/${planned.runId}/BUILD_COMPLETE.md`), "the fake build ran");
});

test("a run approved and cancelled whose turn ledger exists but holds no entry is still buildable", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const deps = fileDeps(repoDir);
  const planned = await approvedThenCancelled(repoDir, deps);
  await writeLedger(repoDir, planned.runId, []);

  const status = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in status) throw new Error(status.refusal);
  assert.match(status.message, /call osa_spec again/);
  const released = await startOsaBuild({ repo_dir: repoDir, run_id: planned.runId, spec_sha256: planned.specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in released) throw new Error(released.refusal);
  assert.equal(released.status, "started", JSON.stringify(released));
  await waitForJobs();
  const done = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in done) throw new Error(done.refusal);
  assert.equal(done.state, "finished", done.message);
});

test("a run approved and cancelled whose turn ledger holds a started turn stays final, and the refusal names the ledger", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const planned = await approvedThenCancelled(repoDir, fileDeps(repoDir));
  await writeLedger(repoDir, planned.runId, [turnEntry()]);
  await assertFinal(repoDir, planned, /a build turn had been started \(its turn ledger holds 1 entry\)/, "one started turn");
});

test("a run cancelled after step 14 or an application check ran stays final, and the refusal says which", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const planned = await approvedThenCancelled(repoDir, fileDeps(repoDir));
  const eventsFile = `${repoDir}/.osa/runs/${planned.runId}/events.jsonl`;
  const original = await readFile(eventsFile, "utf8");
  const cases: [string, RegExp][] = [
    ["step14_done", /step 14 had finished for a phase/],
    ["application_check", /an application check had run/],
    ["build_paused", /paused after a finished phase/],
    ["build_turn_resumed", /a build turn had been resumed/],
  ];
  for (const [event, evidence] of cases) {
    await writeFile(eventsFile, original + eventLine(planned.runId, event), "utf8");
    await assertFinal(repoDir, planned, evidence, event);
  }
});

test("a run approved and cancelled with a turn ledger that cannot be read stays final (fail closed), and the refusal says so", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const planned = await approvedThenCancelled(repoDir, fileDeps(repoDir));
  const ledger = `${repoDir}/.osa/runs/${planned.runId}/build-turns.json`;
  const broken: [string, string][] = [
    ["not JSON", "{ not json"],
    ["an empty file", ""],
    ["the wrong shape", JSON.stringify({ schema_version: 1 })],
    ["an entry that fails the schema", JSON.stringify({ schema_version: 1, osa_run_id: planned.runId, entries: [{ phase: 1 }] })],
  ];
  for (const [why, text] of broken) {
    await writeFile(ledger, text, "utf8");
    await assertFinal(repoDir, planned, /its turn ledger could not be read/, why);
  }
  await rm(ledger);
});

test("a build interrupted after build_started, never cancelled, behaves as before: osa_status says interrupted and osa_build carries the build on, not through the cancel path", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const deps = fileDeps(repoDir);
  const planned = await gateUnderway(repoDir, deps);
  forgetJobsAsIfRestarted();
  await appendFile(`${repoDir}/.osa/runs/${planned.runId}/events.jsonl`, eventLine(planned.runId, "build_started"), "utf8");

  const status = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in status) throw new Error(status.refusal);
  assert.equal(status.state, "interrupted");
  assert.match(status.message, /call osa_build/);
  assert.doesNotMatch(status.message, /call osa_spec again/);
  assert.equal(status.spec_sha256, planned.specSha);

  const released = await startOsaBuild({ repo_dir: repoDir, run_id: planned.runId, spec_sha256: planned.specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if ("refusal" in released) throw new Error(released.refusal);
  assert.equal(released.status, "started", JSON.stringify(released));
  assert.doesNotMatch(released.message, /stopped or its spec declined before the build began/, "the interrupted-build path, not the cancel path");
  assert.match(released.message, /The build is carried on/);
  await waitForJobs();
  assert.ok(!(await exists(`${repoDir}/.osa/runs/${planned.runId}/mcp-result.cancelled.json`)));
});

test("a spec declined at the gate, then carried on and run, stays final once its build ran: build_started without osa_cancel is still final", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const deps = fileDeps(repoDir);
  const planned = await gateUnderway(repoDir, deps);
  forgetJobsAsIfRestarted();
  await appendFile(`${repoDir}/.osa/runs/${planned.runId}/events.jsonl`, eventLine(planned.runId, "prd_lock_cancelled") + eventLine(planned.runId, "build_started"), "utf8");
  await writeFile(`${repoDir}/.osa/runs/${planned.runId}/mcp-result.json`, JSON.stringify({ finished_at: "t", report: { ok: false, stage: "build", problems: ["stopped"] }, error: null, cancelled: false }), "utf8");

  const build = await startOsaBuild({ repo_dir: repoDir, run_id: planned.runId, spec_sha256: planned.specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  if (!("refusal" in build)) throw new Error("osa_build should have refused");
  assert.match(build.refusal, /did not stop with osa_cancel/);
  const spec = await startOsaSpec({ repo_dir: repoDir, run_id: planned.runId, plan_sha256: planned.planSha, decision: "go" }, deps);
  assert.ok("refusal" in spec && /already decided/.test(spec.refusal));
});

test("osa_spec carries on a run approved and cancelled before any build turn: the spec is reused and the run comes back to the gate; with a started turn in its ledger it refuses", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const deps = fileDeps(repoDir);
  const planned = await approvedThenCancelled(repoDir, deps);

  const carried = await startOsaSpec({ repo_dir: repoDir, run_id: planned.runId, plan_sha256: planned.planSha, decision: "go" }, deps);
  if ("refusal" in carried) throw new Error(carried.refusal);
  assert.equal(carried.status, "started");
  assert.equal(carried.spec_reused, true, "the spec that was already written is reused");
  assert.equal(await awaitGate(repoDir, planned.runId), planned.specSha, "the same spec comes back to the gate");
  assert.ok(await exists(`${repoDir}/.osa/runs/${planned.runId}/mcp-result.cancelled.json`), "the record of the cancel is kept");
  const declined = await startOsaBuild({ repo_dir: repoDir, run_id: planned.runId, spec_sha256: planned.specSha, decision: "cancel", accept_risky_assumptions: false }, deps);
  assert.ok(!("refusal" in declined) && declined.status === "cancelled");
  await waitForJobs();

  const other = await tempGitRepo();
  await writeConfig(other, OLD_CONFIG);
  const final = await approvedThenCancelled(other, fileDeps(other));
  await writeLedger(other, final.runId, [turnEntry()]);
  const refused = await startOsaSpec({ repo_dir: other, run_id: final.runId, plan_sha256: final.planSha, decision: "go" }, fileDeps(other));
  assert.ok("refusal" in refused && /already decided/.test(refused.refusal));
});

test("a real osa_cancel between build_started and the first dispatch leaves a run that is carried on, and no message says the repository has not moved", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const hang = hangingDeps(repoDir);
  const planned = await gateUnderway(repoDir, hang.deps);
  const approved = await startOsaBuild(lockInput(repoDir, planned), hang.deps);
  if ("refusal" in approved) throw new Error(approved.refusal);
  await hang.entered;
  assert.ok((await eventRows(repoDir, planned.runId)).some((e) => e.event === "build_started"), "the build was approved");
  assert.ok(!(await exists(runFile(repoDir, planned.runId, "build-turns.json"))), "no turn ledger yet");

  const stopping = cancelOsaRun({ repo_dir: repoDir, run_id: planned.runId });
  hang.release();
  const cancelled = await stopping;
  assert.match(cancelled.message, /approved but no build turn had started, so nothing was built/);
  assert.match(cancelled.message, /call osa_spec again/);
  assert.doesNotMatch(cancelled.message, MOVED);
  const recorded = JSON.parse(await readFile(runFile(repoDir, planned.runId, "mcp-result.json"), "utf8")) as { cancelled?: boolean; abandoned?: boolean };
  assert.equal(recorded.cancelled, true);
  assert.notEqual(recorded.abandoned, true, "a cancel that unwound is not an abandoned one");

  const status = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in status) throw new Error(status.refusal);
  assert.equal(status.state, "cancelled");
  assert.match(status.message, /approved but no build turn had started, so nothing was built/);
  assert.match(status.message, /call osa_spec again/);
  assert.doesNotMatch(status.message, MOVED);
  assert.equal(status.spec_sha256, planned.specSha);

  const released = await startOsaBuild(lockInput(repoDir, planned), fileDeps(repoDir));
  if ("refusal" in released) throw new Error(released.refusal);
  assert.equal(released.status, "started", JSON.stringify(released));
  await waitForJobs();
  const done = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in done) throw new Error(done.refusal);
  assert.equal(done.state, "finished", done.message);
});

test("a cancel that had to abandon a still-running job is final until that job settles; a normal cancel elsewhere is not blocked", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const hang = hangingDeps(repoDir);
  const planned = await gateUnderway(repoDir, hang.deps);

  const other = await tempGitRepo();
  await writeConfig(other, OLD_CONFIG);
  const otherPlanned = await gateUnderway(other, fileDeps(other));
  assert.equal((await cancelOsaRun({ repo_dir: other, run_id: otherPlanned.runId })).status, "cancelled");

  const approved = await startOsaBuild(lockInput(repoDir, planned), hang.deps);
  if ("refusal" in approved) throw new Error(approved.refusal);
  await hang.entered;
  const cancelled = await cancelOsaRun({ repo_dir: repoDir, run_id: planned.runId }, { waitMs: 50 });
  assert.match(cancelled.message, /did not stop/);
  const recorded = JSON.parse(await readFile(runFile(repoDir, planned.runId, "mcp-result.json"), "utf8")) as { cancelled?: boolean; abandoned?: boolean };
  assert.equal(recorded.cancelled, true);
  assert.equal(recorded.abandoned, true, "the result says the job was abandoned");

  const status = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in status) throw new Error(status.refusal);
  assert.equal(status.state, "cancelled");
  assert.match(status.message, /still shutting down/);
  assert.doesNotMatch(status.message, /call osa_spec again/);
  assert.equal(status.spec_sha256, null);
  const build = await startOsaBuild(lockInput(repoDir, planned), fileDeps(repoDir));
  if (!("refusal" in build)) throw new Error("osa_build should have refused while the cancelled job is alive");
  assert.match(build.refusal, /the cancelled job is still shutting down; try again in a moment/);
  const spec = await startOsaSpec({ repo_dir: repoDir, run_id: planned.runId, plan_sha256: planned.planSha, decision: "go" }, fileDeps(repoDir));
  if (!("refusal" in spec)) throw new Error("osa_spec should have refused while the cancelled job is alive");
  assert.match(spec.refusal, /the cancelled job is still shutting down; try again in a moment/);
  assert.ok(!(await exists(runFile(repoDir, planned.runId, "mcp-result.cancelled.json"))), "nothing was carried on");
  assert.ok(await exists(runFile(repoDir, planned.runId, "mcp-result.json")), "the cancelled result is untouched");

  const otherStatus = await osaRunStatus({ repo_dir: other, run_id: otherPlanned.runId });
  if ("refusal" in otherStatus) throw new Error(otherStatus.refusal);
  assert.match(otherStatus.message, /call osa_spec again/, "a cancel that unwound is carry-on-able while another job is abandoned");
  assert.equal(otherStatus.spec_sha256, otherPlanned.specSha);

  hang.release();
  await waitForAbandonedJobs();
  const settled = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in settled) throw new Error(settled.refusal);
  assert.match(settled.message, /call osa_spec again/, "once the old job settled the evidence rule applies");
  assert.equal(settled.spec_sha256, planned.specSha);
  const released = await startOsaBuild(lockInput(repoDir, planned), fileDeps(repoDir));
  if ("refusal" in released) throw new Error(released.refusal);
  assert.equal(released.status, "started", JSON.stringify(released));
  await waitForJobs();
  const done = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in done) throw new Error(done.refusal);
  assert.equal(done.state, "finished", done.message);
});

test("osa_status and osa_build agree on whether a stopped run can be built from its saved spec: resume state missing, corrupt, intact", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const deps = fileDeps(repoDir);
  const planned = await approvedThenCancelled(repoDir, deps);
  const statePath = runFile(repoDir, planned.runId, "resume-state.json");
  const original = await readFile(statePath, "utf8");
  const broken: [string, () => Promise<void>][] = [
    ["missing", () => rm(statePath)],
    ["corrupt", () => writeFile(statePath, "{ not json", "utf8")],
  ];
  for (const [why, damage] of broken) {
    await damage();
    const status = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
    if ("refusal" in status) throw new Error(status.refusal);
    assert.equal(status.state, "cancelled", why);
    assert.equal(status.spec_sha256, null, `${why}: no spec hash is offered`);
    assert.match(status.message, /saved resume state is missing or unreadable/, why);
    assert.doesNotMatch(status.message, /builds it directly/, `${why}: osa_build is not promised`);
    const build = await startOsaBuild(lockInput(repoDir, planned), deps);
    if (!("refusal" in build)) throw new Error(`${why}: osa_build should have refused`);
    assert.match(build.refusal, /the saved resume state is missing or unreadable, so this run cannot be carried on; start again with osa_plan/, why);
    assert.doesNotMatch(build.refusal, /No spec is waiting/, why);
    assert.ok(!(await exists(runFile(repoDir, planned.runId, "mcp-result.cancelled.json"))), `${why}: nothing was carried on`);
  }
  await writeFile(statePath, original, "utf8");
  const status = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in status) throw new Error(status.refusal);
  assert.equal(status.spec_sha256, planned.specSha);
  assert.match(status.message, /builds it directly/);
  const build = await startOsaBuild(lockInput(repoDir, planned), deps);
  if ("refusal" in build) throw new Error(build.refusal);
  assert.equal(build.status, "started", JSON.stringify(build));
  await waitForJobs();
});

test("carrying on twice keeps both cancel records: each is archived under its own name and none is replaced", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const planned = await approvedThenCancelled(repoDir, fileDeps(repoDir));
  const FIRST = "2020-01-01T00:00:00.000Z";
  await writeFile(runFile(repoDir, planned.runId, "mcp-result.json"), JSON.stringify({ finished_at: FIRST, report: null, error: null, cancelled: true }, null, 2) + "\n", "utf8");

  const hang = hangingDeps(repoDir);
  const carried = await startOsaBuild(lockInput(repoDir, planned), hang.deps);
  if ("refusal" in carried) throw new Error(carried.refusal);
  await hang.entered;
  const stopping = cancelOsaRun({ repo_dir: repoDir, run_id: planned.runId });
  hang.release();
  await stopping;

  const again = await startOsaBuild(lockInput(repoDir, planned), fileDeps(repoDir));
  if ("refusal" in again) throw new Error(again.refusal);
  assert.equal(again.status, "started", JSON.stringify(again));
  await waitForJobs();

  const first = JSON.parse(await readFile(runFile(repoDir, planned.runId, "mcp-result.cancelled.json"), "utf8")) as { finished_at: string; cancelled: boolean };
  const second = JSON.parse(await readFile(runFile(repoDir, planned.runId, "mcp-result.cancelled.2.json"), "utf8")) as { finished_at: string; cancelled: boolean };
  assert.equal(first.finished_at, FIRST, "the first record is still there");
  assert.equal(second.cancelled, true);
  assert.notEqual(second.finished_at, FIRST, "the second cancel has its own record");
});

test("two concurrent osa_build calls on a cancelled run: one carries it on, the other is refused cleanly, and only one job runs", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const planned = await approvedThenCancelled(repoDir, fileDeps(repoDir));
  const calls = await Promise.all([startOsaBuild(lockInput(repoDir, planned), fileDeps(repoDir)), startOsaBuild(lockInput(repoDir, planned), fileDeps(repoDir))]);
  const refusals = calls.flatMap((c) => ("refusal" in c ? [c.refusal] : []));
  assert.equal(calls.length - refusals.length, 1, "exactly one call started the run");
  assert.equal(refusals.length, 1);
  assert.match(String(refusals[0]), /another call is already carrying this run on/);
  await waitForJobs();
  const names = (await eventRows(repoDir, planned.runId)).map((e) => e.event);
  assert.equal(names.filter((n) => n === "run_resumed").length, 1, "only one job ran");
  assert.ok(await exists(runFile(repoDir, planned.runId, "mcp-result.cancelled.json")));
  assert.ok(!(await exists(runFile(repoDir, planned.runId, "mcp-result.cancelled.2.json"))));
});

test("build_turn_commits_accepted and build_resume_refused events make a stopped run final", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const planned = await approvedThenCancelled(repoDir, fileDeps(repoDir));
  const eventsFile = runFile(repoDir, planned.runId, "events.jsonl");
  const original = await readFile(eventsFile, "utf8");
  const cases: [string, RegExp][] = [
    ["build_turn_commits_accepted", /commits of a cut-off build turn had been accepted/],
    ["build_resume_refused", /an earlier attempt to carry a started build on had been refused/],
  ];
  for (const [event, evidence] of cases) {
    await writeFile(eventsFile, original + eventLine(planned.runId, event), "utf8");
    await assertFinal(repoDir, planned, evidence, event);
  }
});

test("a turn ledger of only whitespace, with a wrong schema_version, or in place of a directory makes a stopped run final", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const planned = await approvedThenCancelled(repoDir, fileDeps(repoDir));
  const ledger = runFile(repoDir, planned.runId, "build-turns.json");
  const files: [string, string][] = [
    ["whitespace only", "  \n\t \n"],
    ["a wrong schema_version", JSON.stringify({ schema_version: 2, osa_run_id: planned.runId, entries: [] })],
  ];
  for (const [why, text] of files) {
    await writeFile(ledger, text, "utf8");
    await assertFinal(repoDir, planned, /its turn ledger could not be read/, why);
  }
  await rm(ledger);
  await mkdir(ledger);
  await assertFinal(repoDir, planned, /its turn ledger could not be read/, "a directory in place of the file");
  await rm(ledger, { recursive: true });
});

test("an empty turn ledger that names another run makes a stopped run final (fail closed)", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const planned = await approvedThenCancelled(repoDir, fileDeps(repoDir));
  await writeFile(runFile(repoDir, planned.runId, "build-turns.json"), JSON.stringify({ schema_version: 1, osa_run_id: randomUUID(), entries: [] }), "utf8");
  await assertFinal(repoDir, planned, /its turn ledger belongs to another run/, "a ledger of another run");
});

test("a turn ledger with entries on a run that was not stopped is not reported as a cancel: no carry-on is offered", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const deps = fileDeps(repoDir);
  const planned = await gateUnderway(repoDir, deps);
  forgetJobsAsIfRestarted();
  await appendFile(runFile(repoDir, planned.runId, "events.jsonl"), eventLine(planned.runId, "build_started"), "utf8");
  await writeFile(runFile(repoDir, planned.runId, "mcp-result.json"), JSON.stringify({ finished_at: "t", report: { ok: false, stage: "build", problems: ["stopped"] }, error: null, cancelled: false }), "utf8");
  await writeLedger(repoDir, planned.runId, [turnEntry()]);

  const status = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in status) throw new Error(status.refusal);
  assert.notEqual(status.state, "cancelled");
  assert.doesNotMatch(status.message, /call osa_spec again/);
  assert.doesNotMatch(status.message, /turn ledger/);
  const spec = await startOsaSpec({ repo_dir: repoDir, run_id: planned.runId, plan_sha256: planned.planSha, decision: "go" }, deps);
  assert.ok("refusal" in spec && /already decided/.test(spec.refusal));
  assert.ok(!(await exists(runFile(repoDir, planned.runId, "mcp-result.cancelled.json"))));
});

test("an interrupted build that is slow to end is known by its folder until it has ended, and can then be carried on", async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, OLD_CONFIG);
  const hang = hangingDeps(repoDir);
  const planned = await gateUnderway(repoDir, hang.deps);
  const approved = await startOsaBuild(lockInput(repoDir, planned), hang.deps);
  if ("refusal" in approved) throw new Error(approved.refusal);
  await hang.entered;
  assert.equal(await interruptOsaRun(planned.runId, 50), true);
  assert.equal(isInterruptedRunEnding(repoDir), true);
  assert.equal(isInterruptedRunEnding(await tempGitRepo()), false, "another folder is free");
  hang.release();
  await waitForAbandonedJobs();
  assert.equal(isInterruptedRunEnding(repoDir), false);
  const status = await osaRunStatus({ repo_dir: repoDir, run_id: planned.runId });
  if ("refusal" in status) throw new Error(status.refusal);
  assert.equal(status.state, "interrupted", "nobody decided to end it");
  assert.equal(status.spec_sha256, planned.specSha);
});

test("commits of a build are finished after a stop only when the caller may be stopped anywhere (the chat): over MCP a stop still ends them", async () => {
  for (const chat of [false, true]) {
    const repoDir = await tempGitRepo();
    await writeConfig(repoDir, OLD_CONFIG);
    const base = fileDeps(repoDir);
    const inner = base.pipeline?.drive?.runDispatchFn as (...args: unknown[]) => Promise<unknown>;
    const seen: boolean[] = [];
    const runDispatchFn = ((...args: unknown[]) => {
      seen.push(commitsAreWhole());
      return inner(...args);
    }) as never;
    const deps: OsaToolDeps = { pipeline: { ...base.pipeline, drive: { runDispatchFn }, ...(chat ? { stoppedAnywhere: true } : {}) } };
    const planned = await gateUnderway(repoDir, deps);
    const approved = await startOsaBuild(lockInput(repoDir, planned), deps);
    if ("refusal" in approved) throw new Error(approved.refusal);
    await waitForJobs();
    assert.ok(seen.length > 0 && seen.every((whole) => whole === chat), JSON.stringify({ chat, seen }));
  }
});

test("a build that was cut off before any work is not touched by a chat while another owner has the run; once it is free it is recorded as stopped", async () => {
  const repoDir = await tempGitRepo();
  const runId = randomUUID();
  const folder = `${repoDir}/.osa/runs/${runId}`;
  await mkdir(folder, { recursive: true });
  await writeFile(`${folder}/events.jsonl`, ["prd_locked", "build_started"].map((event) => JSON.stringify({ schema_version: 1, at: "2026-12-01T10:00:00.000Z", run_id: runId, event, data: {} })).join("\n") + "\n");
  const owner = await takeRun(folder, await lookAtRun(folder));
  assert.ok(owner !== null);
  await releaseUnstartedBuild(repoDir, runId).catch(() => undefined);
  assert.equal(await exists(`${folder}/mcp-result.json`), false);
  await owner.release();
  await releaseUnstartedBuild(repoDir, runId);
  assert.equal((JSON.parse(await readFile(`${folder}/mcp-result.json`, "utf8")) as { cancelled: boolean }).cancelled, true);
});
