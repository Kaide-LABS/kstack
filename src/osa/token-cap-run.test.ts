// `providers.maxRunTokens` is one cap over a whole RUN, not over a session: the total is saved in `.osa/runs/<id>/token-totals.json` as the run goes and
// read back by every later session. A cap that stops the final application check ends the run as not ok, and a raised cap lets a resume run the check.
// Fake providers only.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { runHarnessify } from "../cli/harnessify/index.ts";
import type { HarnessifyDeps } from "../cli/harnessify/index.ts";
import { defaultResume, runForeground } from "../cli/harnessify/control.ts";
import { ExitCode, TurnTimeoutError } from "../domain/errors.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import { ClaudeCodeAdapter } from "../adapters/claude-code.ts";
import { purposeWords } from "../cli/harnessify/turn-words.ts";
import { readLiveFile } from "../cli/harnessify/live-view.ts";
import { liveTurnsWritten } from "../dispatch/live-turn.ts";
import { makeTextCall } from "../dispatch/text-call.ts";
import type { TextCall } from "../ports/text-provider.ts";
import { runCancelScope } from "../util/exec.ts";
import type { runProcess } from "../util/exec.ts";
import { FAKE_SPEC_REPLY, fakeModel, samplePrd, tempGitRepo } from "./fixtures.test.ts";
import { FakeWorld, fakeSuite, gate, healthyPreflight, opts } from "./legacy-world.test.ts";
import { finalCheckOpen } from "./errored-build.ts";
import { renderOsaRunReport, runOsaCommand } from "./pipeline.ts";
import type { OsaCommandOptions, OsaDeps, OsaRunReport } from "./pipeline.ts";
import { tokenTotalsPath } from "./token-totals.ts";

const RUN = "7c7c7c7c-7c7c-4c7c-8c7c-7c7c7c7c7c7c";
const HUGE = 50_000_000;
const PRD = samplePrd({ risky: false });
/** One phase, so a build is three turns: two builders and the reviewer. */
const SPEC_REPLY = FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2", "=== TOTAL_PHASES ===\n1");
const SUITE = await fakeSuite();

function config(maxRunTokens: number | null, extra: { application?: boolean } = {}): OsaConfig {
  return OsaConfig.parse({
    providers: { pair: ["codex-cli", "claude-code"], ...(maxRunTokens === null ? {} : { maxRunTokens }) },
    agents: { application: extra.application ?? false },
    memory: { global: { capture: false, reuse: { enabled: false } } },
    tests: { command: [...SUITE.argv] },
  });
}

/** The fake model, with `pad` extra characters on the replies to the named purposes, keeping count of what was sent and received by the same rule. */
function model(pad: Readonly<Record<string, number>> = {}): { call: TextCall; purposes: string[]; tokens: () => number } {
  const base = fakeModel({ prd: PRD, spec: SPEC_REPLY });
  const purposes: string[] = [];
  let tokens = 0;
  const call: TextCall = async (provider, req, purpose) => {
    purposes.push(purpose);
    const res = await base.call(provider, req, purpose);
    const n = pad[purpose] ?? 0;
    const out = res.outcome.text === null || n === 0 ? res : { ...res, outcome: { ...res.outcome, text: `${res.outcome.text}\n${"x".repeat(n)}` } };
    tokens += Math.ceil(req.prompt.length / 4) + Math.ceil((out.outcome.text?.length ?? 0) / 4);
    return out;
  };
  return { call, purposes, tokens: () => tokens };
}

interface Saved {
  readonly sessions: { readonly total: number; readonly session_id: string }[];
}
async function saved(repo: string, runId = RUN): Promise<{ total: number; sessions: number }> {
  const file = JSON.parse(await readFile(tokenTotalsPath(repo, runId), "utf8")) as Saved;
  return { total: file.sessions.reduce((n, s) => n + s.total, 0), sessions: file.sessions.length };
}

/** A session's end, whether it returned a report or threw. */
async function session(o: OsaCommandOptions, deps: OsaDeps): Promise<{ exit: number | undefined; ok: boolean; text: string; report: OsaRunReport | null }> {
  try {
    const report = await runOsaCommand(o, deps);
    return { exit: report.exit_code, ok: report.ok, text: [...report.problems, ...report.warnings].join(" "), report };
  } catch (err) {
    return { exit: (err as { exitCode?: number }).exitCode, ok: false, text: String((err as Error).message), report: null };
  }
}

const PLAN = { stopAfterPlan: true } as const;
const SPEC = { fromDraft: true, stopAfterSpec: true } as const;
const BUILD = { fromDraft: true, fromSpec: true } as const;
const RESUME = { fromDraft: true, fromSpec: true, resumeBuild: true } as const;

async function world(): Promise<{ repo: string; w: FakeWorld }> {
  const repo = await tempGitRepo();
  return { repo, w: new FakeWorld(repo, RUN) };
}

const deps = (w: FakeWorld, c: OsaConfig, call: TextCall, extra: Partial<OsaDeps> = {}): OsaDeps => w.deps(c, "", { textCall: call, gateIo: gate(), ...extra });

test("plan, spec and build started as separate sessions share one budget", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  // The plan alone uses over 100,000 tokens; no later session comes near that on its own.
  const m = model({ intake: 400_000 });
  const c = config(100_000);
  await session(opts(repo, PLAN), deps(w, c, m.call));
  assert.ok((await saved(repo)).total > 100_000, "the plan session saved its usage");
  const before = m.purposes.length;
  const spec = await session(opts(repo, SPEC), deps(w, c, m.call));
  assert.equal(spec.exit, ExitCode.RUN_HALTED, spec.text);
  assert.match(spec.text, /already used its token cap: about \d+ tokens used, limit 100000 \(providers\.maxRunTokens\)/);
  assert.match(spec.text, /raise providers\.maxRunTokens/i);
  assert.equal(m.purposes.length, before, "the second session made no model call");
});

test("the saved total is every model call of every session, each counted once", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  const c = config(HUGE);
  await session(opts(repo, PLAN), deps(w, c, m.call));
  assert.equal((await saved(repo)).total, m.tokens());
  await session(opts(repo, SPEC), deps(w, c, m.call));
  assert.equal((await saved(repo)).total, m.tokens(), "research, spec and reviews all count");
  for (const p of ["intake", "spec", "architecture-decision", "implication"]) assert.ok(m.purposes.includes(p), p);
  const textOnly = m.tokens();
  const turns = w.log.length;
  const built = await session(opts(repo, BUILD), deps(w, c, m.call));
  assert.equal(built.ok, true, built.text);
  assert.ok(w.log.length > turns);
  const after = await saved(repo);
  assert.ok(after.total > m.tokens(), "the build turns count on top of the text calls");
  assert.ok(m.tokens() > textOnly, "the build session made text calls of its own");
  assert.equal(after.sessions, 3);
  assert.equal(built.report?.tokens?.used, after.total);
  assert.equal(built.report?.tokens?.cap, HUGE);
});

test("a run with no cap saves its totals and is otherwise as before", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  const c = config(null);
  await session(opts(repo, PLAN), deps(w, c, m.call));
  await session(opts(repo, SPEC), deps(w, c, m.call));
  const built = await session(opts(repo, BUILD), deps(w, c, m.call));
  assert.equal(built.ok, true, built.text);
  assert.equal(built.report !== null && "tokens" in built.report, false, "no cap, no usage line in the report");
  assert.equal((await saved(repo)).sessions, 3);
});

/** Makes each reviewer turn print an answer of `chars` characters, so the last turn of a phase takes the run past its cap. */
function bigReviewer(w: FakeWorld, chars: number): typeof runProcess {
  return async (o) => {
    const reviewer = w.log.at(-1)?.archetype === "reviewer";
    const raw = await w.runProcessFn(o);
    return reviewer ? { ...raw, stdout: JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "y".repeat(chars) } }) } : raw;
  };
}

test("a cap reached by the last turn: the run is not ok, says the check did not run, and a raised cap runs it on resume", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  const capped = config(200_000, { application: true });
  const first = await session(opts(repo), deps(w, capped, m.call, { drive: { runDispatchFn: w.dispatchFn as never, runProcessFn: bigReviewer(w, 1_000_000) } }));
  assert.equal(first.ok, false, "a run whose final check the cap stopped is not ok");
  assert.equal(first.exit, ExitCode.RUN_HALTED);
  assert.equal(first.report?.stage, "verify");
  assert.equal(first.report?.build?.ok, true, "the build itself finished and is kept");
  assert.match(first.report?.problems.join(" ") ?? "", /final application check did not run.*token cap of 200000.*work is kept.*resume/is);
  assert.ok(!m.purposes.includes("application"));
  assert.ok((await saved(repo)).total > 200_000);

  // Carried on with the same cap: said at once, nothing run.
  const turns = w.log.length;
  const calls = m.purposes.length;
  const same = await session(opts(repo, RESUME), deps(w, capped, m.call));
  assert.equal(same.exit, ExitCode.RUN_HALTED);
  assert.match(same.text, /already used its token cap: about \d+ tokens used, limit 200000/);
  assert.equal(m.purposes.length, calls);

  const usedBefore = (await saved(repo)).total;
  const raised = await session(opts(repo, RESUME), deps(w, config(2_000_000, { application: true }), m.call));
  assert.equal(raised.ok, true, raised.text);
  assert.equal(raised.report?.stage, "done");
  assert.equal(raised.report?.agents?.application?.passed, true);
  assert.equal(w.log.length, turns, "no turn was run again");
  const after = (await saved(repo)).total;
  assert.ok(after - usedBefore < 100_000, `turns recorded before the stop are not counted again (${String(after - usedBefore)})`);
});

test("a final check that gets no answer: the run is not finished, says so, and carrying it on makes only that check; a check that passed before a cut-off is not made again", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  const c = config(null, { application: true });
  let slow = true;
  const said: string[] = [];
  const call: TextCall = async (provider, req, purpose) => {
    const res = await m.call(provider, req, purpose);
    return slow && purpose === "application" ? { ...res, outcome: { ok: false, text: null, failure: new TurnTimeoutError("turn timed out") } } : res;
  };
  const checks = (): number => m.purposes.filter((p) => p === "application").length;
  const first = await session(opts(repo), deps(w, c, call, { say: (l) => said.push(l) }));
  assert.equal(first.exit, ExitCode.APPLICATION_CHECK_FAILED);
  assert.equal(first.report?.build?.ok, true);
  assert.equal(checks(), 2);
  assert.match(first.report?.problems[0] ?? "", /The build is finished and kept, but the final check, .*could not be carried out \(\S+ gave no answer within 15 minutes, twice\)\. Nothing was seen failing, but KStack does not call it finished/);
  assert.equal(finalCheckOpen(first.report), true, "it can be carried on");
  assert.equal(said.filter((l) => /tries the finished project|tries it once more/.test(l)).length, 2);
  const summary = await readFile(join(repo, first.report?.summary_path ?? ""), "utf8");
  assert.match(summary, /## It did not finish\nThe build is finished and kept, but the final check/);
  assert.doesNotMatch(summary, /did not pass the final check/);

  slow = false;
  const turns = w.log.length;
  const again = await session(opts(repo, RESUME), deps(w, c, call));
  assert.equal(again.ok, true, again.text);
  assert.equal(checks(), 3);
  assert.equal(w.log.length, turns, "no builder worked again");

  // As if KStack had been killed between the check and the summary.
  const cut = await session(opts(repo, RESUME), deps(w, c, call));
  assert.equal(cut.ok, true, cut.text);
  assert.equal(cut.report?.agents?.application?.passed, true);
  assert.equal(checks(), 3, "the same check of the same files is not paid for again");
});

test("a cap reached in the middle of a build stops it; the resumed build adds only what it runs", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  // The first executor turn alone passes the cap.
  const bigFirst: typeof runProcess = async (o) => {
    const first = w.log.length === 1;
    const raw = await w.runProcessFn(o);
    return first ? { ...raw, stdout: JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "z".repeat(1_000_000) } }) } : raw;
  };
  const stopped = await session(opts(repo), deps(w, config(200_000), m.call, { drive: { runDispatchFn: w.dispatchFn as never, runProcessFn: bigFirst } }));
  assert.equal(stopped.exit, ExitCode.RUN_HALTED, stopped.text);
  assert.match(stopped.text, /token cap of 200000/);
  const atStop = (await saved(repo)).total;
  assert.ok(atStop > 250_000, "the big turn was saved");
  const turns = w.log.length;
  const resumed = await session(opts(repo, RESUME), deps(w, config(2_000_000), m.call));
  assert.equal(resumed.ok, true, resumed.text);
  assert.ok(w.log.length > turns, "the remaining turns ran");
  const added = (await saved(repo)).total - atStop;
  assert.ok(added > 0 && added < 100_000, `the finished turn is not counted twice (${String(added)})`);
});

test("a cancelled run keeps what it had used, and the resume carries the total on", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  const abort = new AbortController();
  // The first turn is cancelled while it runs: it has done nothing in the repository, and what its process printed is still counted.
  const printed = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "c".repeat(400_000) } });
  const cancelling: typeof runProcess = () => {
    abort.abort();
    return Promise.resolve({ exitCode: null, signal: "SIGTERM", stdout: printed, stderr: "", durationMs: 1, timedOut: false });
  };
  const c = config(HUGE);
  const cancelled = await runCancelScope(abort.signal, () => session(opts(repo), deps(w, c, m.call, { drive: { runDispatchFn: w.dispatchFn as never, runProcessFn: cancelling } })));
  assert.equal(cancelled.ok, false);
  const kept = (await saved(repo)).total;
  assert.ok(kept >= m.tokens() + 100_000, "every call made before the cancel is saved, the cancelled turn's output included");
  const resumed = await session(opts(repo, RESUME), deps(w, c, m.call));
  assert.equal(resumed.ok, true, resumed.text);
  const after = (await saved(repo)).total;
  assert.ok(after > kept && after - kept < 100_000, "the cancelled turn's tokens are not counted again");
  assert.equal((await saved(repo)).sessions, 2);
});

test("a session that throws keeps what it had used", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  const throwing: TextCall = (provider, req, purpose) => (purpose === "spec" ? Promise.reject(new Error("boom")) : m.call(provider, req, purpose));
  const failed = await session(opts(repo), deps(w, config(HUGE), throwing));
  assert.equal(failed.ok, false);
  assert.equal((await saved(repo)).total, m.tokens());
});

test("a killed process loses at most the call in progress", { timeout: 360_000 }, async () => {
  const repo = await tempGitRepo();
  const script = join(repo, ".osa", "kill-child.ts");
  await mkdir(dirname(script), { recursive: true });
  const here = (p: string): string => JSON.stringify(new URL(p, import.meta.url).href);
  await writeFile(
    script,
    `import { writeFileSync } from "node:fs";
import { OsaConfig } from ${here("../domain/osa-config.ts")};
import { fakeModel, samplePrd } from ${here("./fixtures.test.ts")};
import { FakeWorld, gate, opts } from ${here("./legacy-world.test.ts")};
import { runOsaCommand } from ${here("./pipeline.ts")};
const repo = ${JSON.stringify(repo)};
const base = fakeModel({ prd: samplePrd({ risky: false }), spec: ${JSON.stringify(SPEC_REPLY)} });
let tokens = 0;
const call = async (provider, req, purpose) => {
  if (purpose === "spec") { writeFileSync(repo + "/.osa/hung", String(tokens)); return new Promise(() => setInterval(() => {}, 1000)); }
  const res = await base.call(provider, req, purpose);
  tokens += Math.ceil(req.prompt.length / 4) + Math.ceil((res.outcome.text?.length ?? 0) / 4);
  return res;
};
const config = OsaConfig.parse({ providers: { pair: ["codex-cli", "claude-code"] }, agents: { application: false }, memory: { global: { capture: false, reuse: { enabled: false } } } });
await runOsaCommand(opts(repo), new FakeWorld(repo, ${JSON.stringify(RUN)}).deps(config, "", { textCall: call, gateIo: gate() }));
`,
    "utf8",
  );
  const child = spawn(process.execPath, [script], { stdio: "ignore" });
  const exited = new Promise((r) => child.once("exit", r));
  let atHang = "";
  for (let i = 0; i < 1200 && atHang === "" && child.exitCode === null; i++) {
    atHang = await readFile(join(repo, ".osa", "hung"), "utf8").catch(() => "");
    if (atHang === "") await new Promise((r) => setTimeout(r, 100));
  }
  child.kill("SIGKILL");
  await exited;
  assert.ok(Number(atHang) > 0, "the child reached its hanging call");
  assert.equal((await saved(repo)).total, Number(atHang));
  assert.deepEqual((await readdir(dirname(tokenTotalsPath(repo, RUN)))).filter((f) => f.startsWith("token-totals") && f.endsWith(".tmp")), []);
});

test("a run from before there was a totals file counts as zero", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  const c = config(HUGE);
  await session(opts(repo, PLAN), deps(w, c, m.call));
  await rm(tokenTotalsPath(repo, RUN));
  const before = m.tokens();
  const spec = await session(opts(repo, SPEC), deps(w, c, m.call));
  assert.equal(spec.ok, true, spec.text);
  assert.equal((await saved(repo)).total, m.tokens() - before);
});

test("a damaged totals file is never read as zero: a capped session stops, an uncapped one warns and leaves it alone", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  await session(opts(repo, PLAN), deps(w, config(HUGE), m.call));
  await writeFile(tokenTotalsPath(repo, RUN), "{ half a fi", "utf8");
  const calls = m.purposes.length;
  const stopped = await session(opts(repo, SPEC), deps(w, config(HUGE), m.call));
  assert.equal(stopped.exit, ExitCode.RUN_HALTED);
  assert.match(stopped.text, /token-totals\.json cannot be read.*unknown.*delete/is);
  assert.equal(m.purposes.length, calls);
  const uncapped = await session(opts(repo, SPEC), deps(w, config(null), m.call));
  assert.equal(uncapped.ok, true, uncapped.text);
  assert.match(uncapped.text, /token-totals\.json cannot be read/);
  assert.equal(await readFile(tokenTotalsPath(repo, RUN), "utf8"), "{ half a fi");
});

test("the live provider probes count toward the run", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  let probes = 0;
  const probeTextCall: TextCall = (provider) => {
    probes += 1;
    return Promise.resolve({ provider, outcome: { ok: true, text: "O".repeat(400_000), failure: null }, durationMs: 1 });
  };
  const d: OsaDeps = { ...deps(w, config(HUGE), m.call), preflightFn: healthyPreflight, probeTextCall };
  delete (d as { config?: unknown }).config;
  await writeFile(join(repo, "osa.config.json"), JSON.stringify({ agents: { application: false }, memory: { global: { capture: false, reuse: { enabled: false } } } }), "utf8");
  await session(opts(repo, PLAN), d);
  assert.ok(probes > 0);
  assert.ok((await saved(repo)).total >= probes * 100_000 + m.tokens());
});

test("the trial calls before the plan are shown to who watches the run", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const claude = new ClaudeCodeAdapter();
  const answer = { exitCode: 0, signal: null, stdout: JSON.stringify({ type: "result", is_error: false, result: "OK" }), stderr: "", durationMs: 1, timedOut: false };
  const probeTextCall = makeTextCall({ adapters: { "claude-code": claude, "codex-cli": claude }, runProcessFn: () => Promise.resolve(answer) });
  const d: OsaDeps = { ...deps(w, config(HUGE), model().call), preflightFn: healthyPreflight, probeTextCall };
  delete (d as { config?: unknown }).config;
  await writeFile(join(repo, "osa.config.json"), JSON.stringify({ agents: { application: false }, memory: { global: { capture: false, reuse: { enabled: false } } } }), "utf8");
  await session(opts(repo, PLAN), d);
  await liveTurnsWritten();
  const file = await readLiveFile(join(repo, ".osa", "runs", RUN));
  assert.deepEqual(file.turns, [], "none of them is left running");
  assert.deepEqual(file.ended.filter((t) => t.purpose === "provider-probe").map(purposeWords).filter((w) => w === "Trying out claude-code" || w === "Trying out codex-cli").sort(), ["Trying out claude-code", "Trying out codex-cli"]);
});

test("status shows the usage against the cap, and nothing about it without one", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  await session(opts(repo, PLAN), deps(w, config(null), m.call));
  const status = async (json: boolean): Promise<string> => {
    let out = "";
    const h = { runsDir: join(repo, ".osa", "runs"), now: () => Date.now(), out: { write: (s: string) => void (out += s) }, err: { write: () => undefined } } as unknown as HarnessifyDeps;
    await runHarnessify(["status", RUN, ...(json ? ["--json"] : [])], h);
    return out;
  };
  assert.ok(!(await status(false)).includes("tokens:"));
  await writeFile(join(repo, "osa.config.json"), JSON.stringify({ providers: { maxRunTokens: 900_000 } }), "utf8");
  const used = (await saved(repo)).total;
  assert.match(await status(false), new RegExp(`tokens: about ${String(used)} of the run's cap of 900000 \\(providers\\.maxRunTokens\\)`));
  assert.deepEqual((JSON.parse(await status(true)) as { tokens: unknown }).tokens, { used, cap: 900_000 });
});

/** A terminal run (`harnessify "<prompt>"`) under a cap of 30,000 that the spec stage passes, recorded the way the command records it. */
async function terminalSpecStop(): Promise<{ repo: string; w: FakeWorld; runsDir: string; report: OsaRunReport; m: ReturnType<typeof model>; resume: (cap: number, extra?: Partial<OsaDeps>) => Promise<{ code: number; err: string }> }> {
  const { repo, w } = await world();
  const runsDir = join(repo, ".osa", "runs");
  const m = model({ spec: 200_000 });
  const report = await runForeground({ runsDir, runId: RUN, pid: process.pid, host: "h", pollIntervalMs: 500, err: { write: () => undefined }, now: () => new Date(), run: () => runOsaCommand(opts(repo), deps(w, config(30_000), m.call)) });
  const resume = async (cap: number, extra: Partial<OsaDeps> = {}): Promise<{ code: number; err: string }> => {
    let err = "";
    const io = { write: (s: string) => void (err += s) };
    const h = { runsDir, now: () => Date.now(), out: io, err: io, resume: (id: string, o: { acceptRisky: boolean }) => defaultResume(repo, runsDir, id, o, io, { pipeline: deps(w, config(cap), m.call, extra) }) } as unknown as HarnessifyDeps;
    return { code: await runHarnessify(["resume", RUN], h), err };
  };
  return { repo, w, runsDir, report, m, resume };
}

test("a terminal run the cap stopped in the spec stage names `harnessify resume`, which carries it to the gate once the cap is raised", { timeout: 360_000 }, async () => {
  const t = await terminalSpecStop();
  assert.equal(t.report.exit_code, ExitCode.RUN_HALTED);
  const shown = renderOsaRunReport(t.report);
  assert.match(shown, new RegExp(`Next: .*harnessify resume ${RUN}`));
  assert.doesNotMatch(shown, /run it again to carry on|nothing to carry on from/);

  const calls = t.m.purposes.length;
  const usedBefore = (await saved(t.repo)).total;
  const record = await readFile(join(t.runsDir, RUN, "cli-result.json"), "utf8");
  const same = await t.resume(30_000);
  assert.equal(same.code, 1);
  assert.match(same.err, /already used its token cap.*raise providers\.maxRunTokens/is);
  const noTerminal = await t.resume(HUGE, { interactive: false });
  assert.equal(noTerminal.code, 1);
  assert.match(noTerminal.err, /interactive terminal/);
  assert.equal(t.m.purposes.length, calls);
  assert.equal(await readFile(join(t.runsDir, RUN, "cli-result.json"), "utf8"), record, "a refused resume changes nothing");

  let asked = 0;
  const raised = await t.resume(HUGE, { gateIo: { show: () => undefined, confirm: () => Promise.resolve(++asked > 0) } });
  assert.equal(raised.code, 0, raised.err);
  assert.equal(asked, 1, "the person was asked at the approval gate");
  const later = t.m.purposes.slice(calls);
  assert.ok(!later.includes("intake") && !later.some((p) => p.startsWith("research:")), later.join(","));
  assert.ok((await saved(t.repo)).total > usedBefore);
});

test("a finished run resumed after the cap still says its pre-mortem was skipped", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  const first = await session(opts(repo), deps(w, config(200_000, { application: true }), m.call, { drive: { runDispatchFn: w.dispatchFn as never, runProcessFn: bigReviewer(w, 1_000_000) } }));
  assert.match(first.text, /pre-mortem of stage 1 was not run/);
  const resumed = await session(opts(repo, RESUME), deps(w, config(2_000_000, { application: true }), m.call));
  assert.equal(resumed.ok, true, resumed.text);
  assert.match(resumed.report?.warnings.join(" ") ?? "", /pre-mortem of stage 1 was not run/);
});

test("a call the cap refused after the build does not say the run stopped or can be run again", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  const first = await session(opts(repo), deps(w, config(200_000), m.call, { drive: { runDispatchFn: w.dispatchFn as never, runProcessFn: bigReviewer(w, 1_000_000) } }));
  assert.match(first.text, /token cap of 200000/);
  assert.doesNotMatch(first.text, /run stopped before the call|run it again to carry on/);
});

test("a totals file from a newer version is said to be that, and deleting it is not offered", { timeout: 360_000 }, async () => {
  const { repo, w } = await world();
  const m = model();
  await session(opts(repo, PLAN), deps(w, config(HUGE), m.call));
  const file = JSON.parse(await readFile(tokenTotalsPath(repo, RUN), "utf8")) as Record<string, unknown>;
  for (const newer of [{ ...file, schema_version: 2 }, { ...file, extra: true }]) {
    await writeFile(tokenTotalsPath(repo, RUN), JSON.stringify(newer), "utf8");
    const stopped = await session(opts(repo, SPEC), deps(w, config(HUGE), m.call));
    assert.equal(stopped.exit, ExitCode.RUN_HALTED);
    assert.match(stopped.text, /newer version of KStack/);
    assert.doesNotMatch(stopped.text, /delete/i);
  }
});
