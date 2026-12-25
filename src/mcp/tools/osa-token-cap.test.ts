// The token cap over the MCP server's separate calls (osa_plan, osa_spec, osa_build). A run that has used its cap is refused before anything is changed,
// so it can be carried on after the cap is raised; a finished build whose final check the cap stopped is offered to osa_build again. Fake providers only.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { fakeModel, researchFetch, samplePrd, tempGitRepo } from "../../osa/fixtures.test.ts";
import { defaultResume } from "../../cli/harnessify/control.ts";
import { InternalError } from "../../domain/errors.ts";
import { tokenTotalsPath } from "../../osa/token-totals.ts";
import { MinIntervalLimiter } from "../../research/net/http.ts";
import { NoopTrimmer } from "../../trim/trimmer.ts";
import type { TextCall } from "../../ports/text-provider.ts";
import { lookAtRun, takeRun } from "../../osa/run-owner.ts";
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

const writeConfig = (repoDir: string, maxRunTokens: number | null, application: boolean): Promise<void> =>
  writeFile(`${repoDir}/osa.config.json`, JSON.stringify({ providers: { pair: ["codex-cli", "claude-code"], ...(maxRunTokens === null ? {} : { maxRunTokens }) }, agents: { application }, memory: { global: { capture: false, reuse: { enabled: false } } } }), "utf8");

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

/** The fake model of `deps`, keeping the purposes it was asked. */
function counted(d: OsaToolDeps, purposes: string[]): OsaToolDeps {
  const inner = d.pipeline?.textCall as TextCall;
  const textCall: TextCall = (provider, req, purpose) => {
    purposes.push(purpose);
    return inner(provider, req, purpose);
  };
  return { pipeline: { ...d.pipeline, textCall } };
}

async function toStop(repoDir: string, d: OsaToolDeps): Promise<{ runId: string; go: { repo_dir: string; run_id: string; plan_sha256: string; decision: "go" }; message: string }> {
  const plan = unwrap(await planOsaRun({ repo_dir: repoDir, prompt: "make a word counter", files: [], answers: {} }, d));
  const go = { repo_dir: repoDir, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" as const };
  unwrap(await startOsaSpec(go, d));
  await waitForJobs();
  const s = unwrap(await osaRunStatus({ repo_dir: repoDir, run_id: plan.run_id }, d));
  assert.equal(s.state, "stopped", s.message);
  return { runId: plan.run_id, go, message: s.message };
}

const resultText = (repoDir: string, runId: string): Promise<string> => readFile(`${repoDir}/.osa/runs/${runId}/mcp-result.json`, "utf8");

for (const [label, cap, pad] of [
  ["spec stage", 30_000, { spec: 200_000 }],
  ["research stage", 12_000, { "research:node-cli-conventions": 200_000 }],
] as const) {
  test(`a run the cap stopped in the ${label} is carried on by osa_spec once the cap is raised`, { timeout: 360_000 }, async () => {
    const repoDir = await tempGitRepo();
    await writeConfig(repoDir, cap, false);
    const first: string[] = [];
    const { runId, go, message } = await toStop(repoDir, counted(deps(repoDir, pad), first));
    assert.match(message, new RegExp(`token cap of ${String(cap)}`));
    assert.match(message, /osa_spec/);
    assert.match(message, new RegExp(`harnessify resume ${runId}`));
    assert.ok(message.includes(go.plan_sha256));
    assert.doesNotMatch(message, /run it again to carry on/);

    // The cap not raised: refused before anything changes, and said how.
    const later: string[] = [];
    const d = counted(deps(repoDir), later);
    const before = await resultText(repoDir, runId);
    const usedBefore = await used(repoDir, runId);
    const refused = await startOsaSpec(go, d);
    assert.ok("refusal" in refused);
    assert.match(refused.refusal, /already used its token cap.*raise providers\.maxRunTokens/is);
    const build = await startOsaBuild({ repo_dir: repoDir, run_id: runId, spec_sha256: "0".repeat(64), decision: "lock" }, d);
    assert.ok("refusal" in build);
    assert.match(build.refusal, /osa_spec/);
    assert.equal(await resultText(repoDir, runId), before);
    assert.equal(later.length, 0);

    await writeConfig(repoDir, 50_000_000, false);
    unwrap(await startOsaSpec(go, d));
    await reachesGate(repoDir, runId, d);
    assert.ok(!later.includes("intake"), "the plan is kept");
    const finished = first.filter((p) => p.startsWith("research:") && pad[p as keyof typeof pad] === undefined);
    for (const p of finished) assert.ok(!later.includes(p), `${p} had finished and is not repeated`);
    assert.ok((await used(repoDir, runId)) > usedBefore, "the earlier tokens are still counted");
  });
}

/** Waits for the run to reach the gate, and checks it did. */
async function reachesGate(repoDir: string, runId: string, d: OsaToolDeps): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    const s = unwrap(await osaRunStatus({ repo_dir: repoDir, run_id: runId }, d));
    if (s.state === "awaiting_confirmation") return forgetJobsAsIfRestarted(); // the job parked at the gate must not hold up the next test
    assert.equal(s.state, "running", s.message);
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail("never reached the gate");
}

test("a stop the cap caused by a stage that threw is carried on too", { timeout: 360_000 }, async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, 100_000, false);
  const d = deps(repoDir);
  const inner = d.pipeline?.textCall as TextCall;
  // A huge, unreadable spec: the stage asks again, the cap refuses that call, and the stage throws.
  const bad: TextCall = async (provider, req, purpose) => {
    const res = await inner(provider, req, purpose);
    return purpose === "spec" ? { ...res, outcome: { ...res.outcome, text: "x".repeat(600_000) } } : res;
  };
  const { runId, go, message } = await toStop(repoDir, { pipeline: { ...d.pipeline, textCall: bad } });
  assert.match(message, /stopped with an error.*token cap of 100000/is);
  assert.match(message, new RegExp(`harnessify resume ${runId}`));
  await writeConfig(repoDir, 50_000_000, false);
  unwrap(await startOsaSpec(go, d));
  await reachesGate(repoDir, runId, d);
});

test("a run that failed for another reason before the build is not carried on", { timeout: 360_000 }, async () => {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, 50_000_000, false);
  const d = deps(repoDir);
  const inner = d.pipeline?.textCall as TextCall;
  const broken: TextCall = (provider, req, purpose) => (purpose === "spec" ? Promise.reject(new Error("boom")) : inner(provider, req, purpose));
  const { go } = await toStop(repoDir, { pipeline: { ...d.pipeline, textCall: broken } });
  const again = await startOsaSpec(go, d);
  assert.ok("refusal" in again);
  assert.match(again.refusal, /already decided/);
});

/** A run waiting at the live gate, started under `capBefore`; the phase summaries, which come after the build, are huge. */
async function atLiveGate(capBefore: number | null): Promise<{ repoDir: string; d: OsaToolDeps; runId: string; build: Parameters<typeof startOsaBuild>[0] }> {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, capBefore, true);
  const d = deps(repoDir, { "step14-summary-1": 500_000, "step14-summary-2": 500_000 });
  const { runId, sha } = await toGate(repoDir, d);
  return { repoDir, d, runId, build: { repo_dir: repoDir, run_id: runId, spec_sha256: sha, decision: "lock", accept_risky_assumptions: false } };
}

async function built(g: { repoDir: string; d: OsaToolDeps; runId: string; build: Parameters<typeof startOsaBuild>[0] }): Promise<{ state: string; message: string; cap: number | null }> {
  unwrap(await startOsaBuild(g.build, g.d));
  await waitForJobs();
  const s = unwrap(await osaRunStatus({ repo_dir: g.repoDir, run_id: g.runId }, g.d));
  return { state: s.state, message: s.message, cap: (s.report as { tokens?: { cap: number } } | null)?.tokens?.cap ?? null };
}

test("a cap raised while the run waits at the gate is the one the build uses", { timeout: 360_000 }, async () => {
  const g = await atLiveGate(200_000);
  await writeConfig(g.repoDir, 5_000_000, true);
  const r = await built(g);
  assert.equal(r.state, "finished", r.message);
  assert.equal(r.cap, 5_000_000);
});

test("a cap lowered at the gate, still above what was used, is the one the build uses", { timeout: 360_000 }, async () => {
  const g = await atLiveGate(5_000_000);
  await writeConfig(g.repoDir, 200_000, true);
  const r = await built(g);
  assert.equal(r.state, "stopped", r.message);
  assert.match(r.message, /did not run.*token cap of 200000/is);
});

test("a cap added at the gate is the one the build uses", { timeout: 360_000 }, async () => {
  const g = await atLiveGate(null);
  await writeConfig(g.repoDir, 200_000, true);
  const r = await built(g);
  assert.equal(r.state, "stopped", r.message);
  assert.match(r.message, /did not run.*token cap of 200000/is);
});

test("a cap removed at the gate no longer stops the build", { timeout: 360_000 }, async () => {
  const g = await atLiveGate(200_000);
  await writeConfig(g.repoDir, null, true);
  const r = await built(g);
  assert.equal(r.state, "finished", r.message);
  assert.equal(r.cap, null);
});

test("a cap lowered below what was used refuses the build at the gate, which keeps waiting", { timeout: 360_000 }, async () => {
  const g = await atLiveGate(5_000_000);
  await writeConfig(g.repoDir, 1_000, true);
  const refused = await startOsaBuild(g.build, g.d);
  assert.ok("refusal" in refused, JSON.stringify(refused));
  assert.match(refused.refusal, /already used its token cap.*limit 1000 /is);
  const s = unwrap(await osaRunStatus({ repo_dir: g.repoDir, run_id: g.runId }, g.d));
  assert.equal(s.state, "awaiting_confirmation", s.message);
  await writeConfig(g.repoDir, 5_000_000, true);
  const r = await built(g);
  assert.equal(r.state, "finished", r.message);
});

// ---- carrying on must not use up the chance -----------------------------------------------------------------------------------

/** A run the cap stopped in the spec stage, with the cap raised again. `terminal`: the record of the stop is the terminal's. */
async function raisedAfterStop(terminal = false): Promise<{ repoDir: string; runId: string; go: Parameters<typeof startOsaSpec>[0]; records: () => Promise<string> }> {
  const repoDir = await tempGitRepo();
  await writeConfig(repoDir, 30_000, false);
  const { runId, go } = await toStop(repoDir, deps(repoDir, { spec: 200_000 }));
  const dir = `${repoDir}/.osa/runs/${runId}`;
  if (terminal) await rename(`${dir}/mcp-result.json`, `${dir}/cli-result.json`);
  await writeConfig(repoDir, 50_000_000, false);
  const records = async (): Promise<string> => {
    const names = (await readdir(dir)).filter((n) => n.includes("-result")).sort();
    return (await Promise.all(names.map(async (n) => `${n}: ${await readFile(`${dir}/${n}`, "utf8")}`))).join("\n");
  };
  return { repoDir, runId, go, records };
}

/** `harnessify resume <id>` in a terminal where the person says no at the approval question. */
async function resumeInTerminal(repoDir: string, runId: string, d: OsaToolDeps): Promise<{ code: number; text: string }> {
  let text = "";
  const t: OsaToolDeps = { pipeline: { ...d.pipeline, interactive: true, gateIo: { show: () => undefined, confirm: () => Promise.resolve(false) } } };
  const code = await defaultResume(repoDir, `${repoDir}/.osa/runs`, runId, { acceptRisky: false }, { write: (c: string) => void (text += c) }, t);
  return { code, text };
}

/** Every model call fails the way it does when the AI tool cannot be started. */
const noTool = (d: OsaToolDeps): OsaToolDeps => ({
  pipeline: { ...d.pipeline, textCall: ((provider) => Promise.resolve({ provider, outcome: { ok: false, text: null, failure: new InternalError("the AI tool could not be started", { provider }) }, durationMs: 1 })) satisfies TextCall },
});

for (const terminal of [false, true]) {
  const stoppedIn = terminal ? "a terminal" : "the MCP server";
  test(`a config that cannot be read is refused before anything changes, both ways (stopped in ${stoppedIn})`, { timeout: 360_000 }, async () => {
    const r = await raisedAfterStop(terminal);
    await writeFile(`${r.repoDir}/osa.config.json`, '{ "providers": { "maxRunTokens": "5000000" } }', "utf8");
    const before = await r.records();
    const spec = await startOsaSpec(r.go, deps(r.repoDir));
    await waitForJobs();
    assert.ok("refusal" in spec, JSON.stringify(spec));
    assert.match(spec.refusal, /osa\.config\.json.*maxRunTokens.*Nothing was changed/s);
    const cli = await resumeInTerminal(r.repoDir, r.runId, deps(r.repoDir));
    assert.equal(cli.code, 1);
    assert.match(cli.text, /osa\.config\.json.*maxRunTokens.*Nothing was changed/s);
    assert.equal(await r.records(), before);
  });

  test(`a terminal carry-on that no model answered leaves the run able to be carried on (stopped in ${stoppedIn})`, { timeout: 360_000 }, async () => {
    const r = await raisedAfterStop(terminal);
    const failed = await resumeInTerminal(r.repoDir, r.runId, noTool(deps(r.repoDir)));
    assert.equal(failed.code, 1);
    assert.match(failed.text, /can still be carried on/);
    const asked: string[] = [];
    const again = await resumeInTerminal(r.repoDir, r.runId, counted(deps(r.repoDir), asked));
    assert.ok(asked.includes("spec"), again.text);
  });

  test(`an osa_spec carry-on that no model answered leaves the run able to be carried on (stopped in ${stoppedIn})`, { timeout: 360_000 }, async () => {
    const r = await raisedAfterStop(terminal);
    unwrap(await startOsaSpec(r.go, noTool(deps(r.repoDir))));
    await waitForJobs();
    const s = unwrap(await osaRunStatus({ repo_dir: r.repoDir, run_id: r.runId }, deps(r.repoDir)));
    assert.match(s.message, /can still be carried on/);
    unwrap(await startOsaSpec(r.go, deps(r.repoDir)));
    await reachesGate(r.repoDir, r.runId, deps(r.repoDir));
  });
}

test("a carry-on in which a model answered before it failed is not offered again", { timeout: 360_000 }, async () => {
  const r = await raisedAfterStop();
  const d = deps(r.repoDir);
  const inner = d.pipeline?.textCall as TextCall;
  const broken: TextCall = (provider, req, purpose) => (purpose === "spec" ? Promise.reject(new Error("boom")) : inner(provider, req, purpose));
  unwrap(await startOsaSpec(r.go, { pipeline: { ...d.pipeline, textCall: async (provider, req, purpose) => {
    if (purpose === "spec") await inner(provider, req, "anything-else"); // a model did answer in this carry-on
    return broken(provider, req, purpose);
  } } }));
  await waitForJobs();
  const again = await startOsaSpec(r.go, d);
  assert.ok("refusal" in again, JSON.stringify(again));
});

for (const first of ["resume", "osa_spec"] as const) {
  test(`${first} and resume at the same moment on a run stopped over MCP: one carries on, the other says so`, { timeout: 360_000 }, async () => {
    const r = await raisedAfterStop();
    const d = deps(r.repoDir);
    const specCalls: string[] = [];
    const one = first === "resume" ? resumeInTerminal(r.repoDir, r.runId, counted(d, specCalls)) : startOsaSpec(r.go, counted(d, specCalls));
    const [a, b] = await Promise.all([one, resumeInTerminal(r.repoDir, r.runId, counted(d, specCalls))]);
    await (first === "osa_spec" && !("refusal" in a) ? reachesGate(r.repoDir, r.runId, d) : waitForJobs());
    assert.equal(specCalls.filter((p) => p === "spec").length, 1, "the spec was written once");
    const lost = [a, b].map((x) => ("refusal" in x ? String(x.refusal) : "text" in x ? String(x.text) : "")).filter((t) => /already (being carried on|carrying|decided)/.test(t));
    assert.equal(lost.length, 1, JSON.stringify([a, b]));
  });
}

/** A terminal carry-on whose first model call waits: `working` resolves when that call is made, `goOn` lets it (and the later ones) continue. */
function slowResume(r: { repoDir: string; runId: string }, d: OsaToolDeps): { ended: ReturnType<typeof resumeInTerminal>; working: Promise<void>; goOn: () => void } {
  let goOn = (): void => undefined;
  const held = new Promise<void>((resolve) => (goOn = resolve));
  let started = (): void => undefined;
  const working = new Promise<void>((resolve) => (started = resolve));
  const inner = d.pipeline?.textCall as TextCall;
  const textCall: TextCall = async (provider, req, purpose) => {
    started();
    await held;
    return inner(provider, req, purpose);
  };
  return { ended: resumeInTerminal(r.repoDir, r.runId, { pipeline: { ...d.pipeline, textCall } }), working, goOn };
}

for (const terminal of [false, true]) {
  const stoppedIn = terminal ? "a terminal" : "the MCP server";
  test(`osa_spec started while a terminal already works on the run is refused, and may carry on once that one has failed (stopped in ${stoppedIn})`, { timeout: 360_000 }, async () => {
    const r = await raisedAfterStop(terminal);
    const d = deps(r.repoDir);
    const first = slowResume(r, noTool(d));
    await first.working;
    const during = await r.records();
    const late = await startOsaSpec(r.go, d);
    assert.ok("refusal" in late, "osa_spec must not work beside the terminal");
    assert.match(late.refusal, /already being carried on.*Nothing was changed/s);
    const lateToo = await resumeInTerminal(r.repoDir, r.runId, d);
    assert.equal(lateToo.code, 1);
    assert.equal(await r.records(), during);
    first.goOn();
    assert.match((await first.ended).text, /can still be carried on/);
    unwrap(await startOsaSpec(r.go, d));
    await reachesGate(r.repoDir, r.runId, d);
  });
}

test("a terminal carry-on that fails after another process took the run over does not put the old record back", { timeout: 360_000 }, async () => {
  const r = await raisedAfterStop();
  const first = slowResume(r, noTool(deps(r.repoDir)));
  await first.working;
  const dir = `${r.repoDir}/.osa/runs/${r.runId}`;
  const highest = Math.max(...(await readdir(dir)).map((n) => Number(/^owner\.(\d+)\.json$/.exec(n)?.[1] ?? 0)));
  await writeFile(`${dir}/owner.${String(highest + 1)}.json`, JSON.stringify({ pid: 1, host: "elsewhere", process: "another", since: "now" }), "utf8");
  const before = await r.records();
  first.goOn();
  const ended = await first.ended;
  assert.equal(ended.code, 1);
  assert.match(ended.text, /taken over by another process/);
  assert.equal(await r.records(), before, "neither the old record nor a result of its own");
});

test("osa_build does not carry a run on that another process owns, and does once that one is gone", { timeout: 360_000 }, async () => {
  const g = await atLiveGate(5_000_000);
  forgetJobsAsIfRestarted();
  const dir = `${g.repoDir}/.osa/runs/${g.runId}`;
  const look = await lookAtRun(dir);
  assert.equal(look.heldBy, null);
  const other = await takeRun(dir, look);
  assert.ok(other !== null);
  const refused = await startOsaBuild(g.build, g.d);
  assert.ok("refusal" in refused, JSON.stringify(refused));
  assert.match(refused.refusal, /already being carried on/);
  await other.release();
  const r = await built(g);
  assert.equal(r.state, "finished", r.message);
});

test("a damaged event log is given as the reason a resume is refused", { timeout: 360_000 }, async () => {
  const r = await raisedAfterStop();
  await writeFile(`${r.repoDir}/.osa/runs/${r.runId}/events.jsonl`, "\u0000\u0000 damaged\n", "utf8");
  const cli = await resumeInTerminal(r.repoDir, r.runId, deps(r.repoDir));
  assert.equal(cli.code, 1);
  assert.match(cli.text, /event log.*missing or damaged/s);
});

test("a config that cannot be read at osa_build is said: the earlier cap stays", { timeout: 360_000 }, async () => {
  const g = await atLiveGate(5_000_000);
  await writeFile(`${g.repoDir}/osa.config.json`, "{ ,", "utf8");
  const out = unwrap(await startOsaBuild(g.build, g.d));
  await writeConfig(g.repoDir, 5_000_000, true);
  await waitForJobs();
  assert.match(out.message, /config could not be read.*stays in force.*osa\.config\.json/s);
});
