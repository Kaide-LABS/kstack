// `harnessify resume` for a run started from the terminal: the pipeline writes the plan record, an older run gets it made from its own files, and a run
// missing something the carry-on needs is refused with that exact reason. The carry-on's own checks (spec hashes, ledger, attestation, continuity) are the
// existing ones, reached through the same function osa_build uses.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { OsaConfig } from "../../domain/osa-config.ts";
import { MinIntervalLimiter } from "../../research/net/http.ts";
import { NoopTrimmer } from "../../trim/trimmer.ts";
import { fakeModel, researchFetch, samplePrd, tempGitRepo } from "../../osa/fixtures.test.ts";
import { runOsaCommand } from "../../osa/pipeline.ts";
import type { OsaDeps, OsaRunReport } from "../../osa/pipeline.ts";
import { planRequestPath } from "../../osa/plan-request.ts";
import { osaRunStatus, waitForJobs } from "../../mcp/tools/osa.ts";
import type { OsaToolDeps } from "../../mcp/tools/osa.ts";
import { labelFailure } from "../../dispatch/failure-kind.ts";
import { InternalError } from "../../domain/errors.ts";
import type { RawInvocationResult } from "../../domain/run.ts";
import type { TextCall } from "../../ports/text-provider.ts";
import { defaultResume, runForeground, runForegroundCommand } from "./control.ts";
import { runHarnessify } from "./index.ts";
import { liveTurnsWritten, startLiveTurnFromContext } from "../../dispatch/live-turn.ts";
import { upsertTurnLedgerEntry } from "../../dispatch/turn-ledger.ts";

const RUN_ID = "5e5e5e5e-5e5e-4e5e-8e5e-5e5e5e5e5e5e";

interface Terminal {
  repoDir: string;
  runsDir: string;
  report: OsaRunReport;
  dispatched: number[];
  toolDeps: OsaToolDeps;
  failPhase2: { value: boolean };
}

/** Runs the pipeline exactly as the terminal command does (a real event log on disk, no MCP involved); phase 2's dispatch fails the first time. */
async function terminalRunThatFails(): Promise<Terminal> {
  const repoDir = await tempGitRepo();
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
  const dispatched: number[] = [];
  const failPhase2 = { value: true };
  const runDispatchFn = (async (rc: { spec_path: string; phase: number; is_final_phase: boolean }) => {
    dispatched.push(rc.phase);
    const dir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
    await mkdir(`${repoDir}/${dir}`, { recursive: true });
    if (rc.phase === 2 && failPhase2.value) return { ok: false, exitCode: 1, turns: [], halt: null, problems: ["phase 2 dispatch failed"], warnings: [] };
    await writeFile(`${repoDir}/work-phase${String(rc.phase)}.txt`, `phase ${String(rc.phase)} done\n`, "utf8");
    await writeFile(rc.is_final_phase ? `${repoDir}/BUILD_COMPLETE.md` : `${repoDir}/${dir}PHASE_${String(rc.phase + 1)}_SPEC.md`, "x\n", "utf8");
    git("add", "-A");
    git("commit", "-q", "-m", `phase ${String(rc.phase)} work`);
    return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
  }) as never;
  const pipeline: Partial<OsaDeps> = {
    config: OsaConfig.parse({}),
    textCall: fakeModel({ prd: samplePrd({ risky: false }) }).call,
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop"), note: null },
    drive: { runDispatchFn },
  };
  const report = await runOsaCommand({ prompt: "make a word counter", files: [], repoDir, yes: true, json: false, build: true }, { ...pipeline, runId: RUN_ID, interactive: false });
  return { repoDir, runsDir: `${repoDir}/.osa/runs`, report, dispatched, toolDeps: { pipeline }, failPhase2 };
}

const sink = (): { out: string[]; write(c: string): void } => {
  const out: string[] = [];
  return { out, write: (c) => void out.push(c) };
};

test("a terminal run that fails in phase 2 keeps a plan record, then `resume` carries it on from phase 2 and it finishes", async () => {
  const t = await terminalRunThatFails();
  assert.equal(t.report.ok, false);
  assert.equal(t.report.stage, "build");
  assert.deepEqual(t.dispatched, [1, 2]);
  const record = JSON.parse(await readFile(planRequestPath(t.repoDir, RUN_ID), "utf8")) as { prompt: string; plan_sha256: string; backfilled?: boolean };
  assert.equal(record.prompt, "make a word counter");
  assert.equal(record.backfilled, undefined, "the pipeline wrote it at the start, it was not backfilled");

  t.failPhase2.value = false;
  t.dispatched.length = 0;
  const err = sink();
  const code = await defaultResume(t.repoDir, t.runsDir, RUN_ID, { acceptRisky: false }, err, t.toolDeps);
  assert.equal(code, 0, err.out.join(""));
  await waitForJobs();
  assert.deepEqual(t.dispatched, [2], "phase 1 was kept; only phase 2 was redone");
  assert.equal(await readFile(`${t.repoDir}/work-phase1.txt`, "utf8"), "phase 1 done\n");
  const done = await osaRunStatus({ repo_dir: t.repoDir, run_id: RUN_ID });
  assert.ok(!("refusal" in done) && done.state === "finished", JSON.stringify(done));
  assert.doesNotMatch(err.out.join(""), /original prompt was not saved/, "nothing was backfilled");
});

test("while `resume` builds on after a failed terminal run, `status` says running and its phase, and the end replaces the old result", { timeout: 120_000 }, async () => {
  const t = await terminalRunThatFails();
  const err = sink();
  // The terminal's own record of the failure, as main.ts writes it. `resume` leaves it where it is.
  await runForeground({ runsDir: t.runsDir, runId: RUN_ID, pid: process.pid, host: "h", pollIntervalMs: 50, err, now: () => new Date(), run: () => Promise.resolve(t.report) });
  const status = async (): Promise<string> => {
    const out = sink();
    const never = (): Promise<never> => Promise.reject(new Error("not called"));
    await runHarnessify(["status", RUN_ID], { runsDir: t.runsDir, pollIntervalMs: 20, now: () => Date.now(), out, err: out, runFlow: never, resume: never, cancel: never, hostName: () => "h", notify: never, notifyConfig: false });
    return out.out.join("");
  };
  assert.match(await status(), /^status: failed$/m);

  t.failPhase2.value = false;
  const drive = t.toolDeps.pipeline?.drive as { runDispatchFn: (rc: { phase: number }) => Promise<unknown> };
  const build = drive.runDispatchFn;
  let during = "";
  const phase = randomUUID();
  drive.runDispatchFn = async (rc) => {
    await upsertTurnLedgerEntry(t.repoDir, RUN_ID, { phase: rc.phase, phase_run_id: phase, turn_index: 0, slot_index: 0, archetype: "executor", provider: "codex-cli", session: { support: "none", id: null, mode: "none" }, state: "started", head_before: "a".repeat(40), commits: [], handoff_path: "h.json", failure_kind: null, started_at: new Date().toISOString(), ended_at: null });
    const live = startLiveTurnFromContext({ turnId: `${phase}/t0`, role: "executor", part: null, provider: "codex-cli", repoDir: t.repoDir });
    await liveTurnsWritten();
    during = await status();
    live?.finish();
    return build(rc);
  };
  assert.equal(await defaultResume(t.repoDir, t.runsDir, RUN_ID, { acceptRisky: false }, err, t.toolDeps), 0, err.out.join(""));
  assert.match(during, /^status: running$/m);
  assert.match(during, /^stage: build$/m);
  assert.match(during, /^phase: 2 of 2$/m);
  assert.match(during, /running turns:\n {2}codex-cli \| executor \| /);
  assert.match(await status(), /^status: completed$/m);
});

test("a terminal run from before the plan record existed is backfilled from its own files, says so, and resumes", async () => {
  const t = await terminalRunThatFails();
  await rm(planRequestPath(t.repoDir, RUN_ID));
  t.failPhase2.value = false;
  t.dispatched.length = 0;
  const err = sink();
  assert.equal(await defaultResume(t.repoDir, t.runsDir, RUN_ID, { acceptRisky: false }, err, t.toolDeps), 0, err.out.join(""));
  await waitForJobs();
  assert.match(err.out.join(""), /the record was made from the run's own files \(the original prompt was not saved\)/);
  const record = JSON.parse(await readFile(planRequestPath(t.repoDir, RUN_ID), "utf8")) as { backfilled?: boolean; prompt: string };
  assert.equal(record.backfilled, true);
  assert.equal(record.prompt, "");
  assert.deepEqual(t.dispatched, [2]);
  const done = await osaRunStatus({ repo_dir: t.repoDir, run_id: RUN_ID });
  assert.ok(!("refusal" in done) && done.state === "finished");
});

test("a run missing something the carry-on needs is refused with exactly what is missing, and nothing is written", async () => {
  const cases: { name: string; break: (t: Terminal) => Promise<void>; expect: RegExp }[] = [
    { name: "spec record", break: (t) => rm(`${t.runsDir}/${RUN_ID}/spec-gate.json`), expect: /spec-gate\.json is missing/ },
    { name: "resume state", break: (t) => rm(`${t.runsDir}/${RUN_ID}/resume-state.json`), expect: /resume-state\.json is missing/ },
    { name: "plan file", break: (t) => rm(`${t.repoDir}/runs/${RUN_ID}/baby-prd.md`), expect: /runs\/[0-9a-f-]+\/baby-prd\.md is missing/ },
    { name: "event log", break: (t) => rm(`${t.runsDir}/${RUN_ID}/events.jsonl`), expect: /events\.jsonl\) is missing/ },
    { name: "plan changed after lock", break: async (t) => writeFile(`${t.repoDir}/runs/${RUN_ID}/baby-prd.md`, `${await readFile(`${t.repoDir}/runs/${RUN_ID}/baby-prd.md`, "utf8")}\nSneaky.\n`, "utf8"), expect: /changed after it was locked/ },
  ];
  for (const c of cases) {
    const t = await terminalRunThatFails();
    await rm(planRequestPath(t.repoDir, RUN_ID));
    await c.break(t);
    const err = sink();
    assert.equal(await defaultResume(t.repoDir, t.runsDir, RUN_ID, { acceptRisky: false }, err, t.toolDeps), 1, c.name);
    assert.match(err.out.join(""), c.expect, c.name);
    assert.match(err.out.join(""), /Nothing was changed\./, c.name);
    await assert.rejects(readFile(planRequestPath(t.repoDir, RUN_ID), "utf8"), c.name);
  }
});

test("resume keeps the carry-on's checks: a spec file changed after the failure is refused and nothing is built", async () => {
  const t = await terminalRunThatFails();
  await writeFile(`${t.repoDir}/runs/${RUN_ID}/spec/PHASE_1_SPEC.md`, "tampered\n", "utf8");
  t.failPhase2.value = false;
  t.dispatched.length = 0;
  const err = sink();
  assert.equal(await defaultResume(t.repoDir, t.runsDir, RUN_ID, { acceptRisky: false }, err, t.toolDeps), 1);
  assert.match(err.out.join(""), /spec_sha256 does not match|not.*spec the person was shown/);
  assert.deepEqual(t.dispatched, []);
});

test("the planner's model is gone when the spec is written: `resume` carries the run on once it is back, and no research topic is read again", async () => {
  const repoDir = await tempGitRepo();
  const runsDir = `${repoDir}/.osa/runs`;
  const model = fakeModel({ prd: samplePrd({ risky: false }) }).call;
  const gone = { value: true };
  const purposes: string[] = [];
  const textCall: TextCall = async (provider, req, purpose) => {
    purposes.push(purpose);
    if (!gone.value || purpose !== "spec") return model(provider, req, purpose);
    const raw = { exitCode: 1, signal: null, timedOut: false, stdout: "", stderr: "There's an issue with the selected model (x). It may not exist or you may not have access to it." } as unknown as RawInvocationResult;
    return { provider, durationMs: 1, outcome: { ok: false, text: null, failure: labelFailure(provider, new InternalError("the call failed"), raw) } };
  };
  const pipeline: Partial<OsaDeps> = {
    config: OsaConfig.parse({}),
    textCall,
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop"), note: null },
    interactive: true,
    io: { show: () => undefined, choose: () => Promise.resolve("cancel"), edit: () => Promise.resolve() },
  };
  const err = sink();
  const first = runForegroundCommand({
    repoDir, runId: RUN_ID, indexDir: `${repoDir}/.osa/index`, pid: process.pid, host: "h", pollIntervalMs: 50, err, now: () => new Date(),
    notifyEnabled: () => Promise.resolve(false), notifier: () => Promise.resolve(), print: () => Promise.resolve(),
    run: () => runOsaCommand({ prompt: "make a word counter", files: [], repoDir, yes: true, json: false, build: true }, { ...pipeline, runId: RUN_ID }),
  });
  await assert.rejects(first, /AI model this work was approved with is not available[\s\S]*carry the run on/);
  const read = (): number => purposes.filter((p) => p.startsWith("research:")).length;
  const before = read();
  assert.ok(before > 0, "the research was paid for");

  assert.equal(await defaultResume(repoDir, runsDir, RUN_ID, { acceptRisky: false }, err, { pipeline }), 1, "still gone");
  assert.match(err.out.join(""), /carry the run on/);
  gone.value = false;
  const specs = purposes.filter((p) => p === "spec").length;
  err.out.length = 0;
  await defaultResume(repoDir, runsDir, RUN_ID, { acceptRisky: false }, err, { pipeline });
  await waitForJobs();
  assert.ok(purposes.filter((p) => p === "spec").length > specs, `the spec is written: ${err.out.join("")}`);
  assert.match(await readFile(`${repoDir}/runs/${RUN_ID}/spec/PHASE_1_SPEC.md`, "utf8"), /Part A/);
  assert.equal(read(), before, "no topic was read again");
});

