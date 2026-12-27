// A usage limit of the person's account in the middle of a run ("You've hit your 5-hour limit, resets 3:10am"): no debater is dropped, no other spec is
// written, no build "fails". The run starts no further call, keeps what is finished, says what happened and when it can go on, and goes on from there.
// Fake providers only.

import assert from "node:assert/strict";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stoppedMessage } from "../acp/end-message.ts";
import { runHarnessify, type HarnessifyDeps } from "../cli/harnessify/index.ts";
import { defaultResume, runForeground } from "../cli/harnessify/control.ts";
import { labelFailure } from "../dispatch/failure-kind.ts";
import { ExitCode, InternalError } from "../domain/errors.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import type { ProviderId } from "../domain/run.ts";
import type { TextCall } from "../ports/text-provider.ts";
import type { runProcess } from "../util/exec.ts";
import { FileEventSink } from "./events.ts";
import { FAKE_SPEC_REPLY, fakeModel, samplePrd, tempGitRepo } from "./fixtures.test.ts";
import { FakeWorld, fakeSuite, gate, opts } from "./legacy-world.test.ts";
import { renderOsaRunReport, runOsaCommand, type OsaCommandOptions, type OsaDeps, type OsaRunReport } from "./pipeline.ts";
import { discussionModel } from "./spec-discussion-fixtures.test.ts";
import { readFile } from "node:fs/promises";

const RUN = "6e6e6e6e-6e6e-4e6e-8e6e-6e6e6e6e6e6e";
const SAID = "You've hit your 5-hour limit, resets 3:10am";
const SUITE = await fakeSuite();
const LIMITED = { exitCode: 1, signal: null, stdout: "", stderr: SAID, durationMs: 1, timedOut: false } as const;
const failure = (provider: ProviderId) => labelFailure(provider, new InternalError(`${provider} exited 1`), LIMITED);

/** A run started in a terminal, and that terminal's commands afterwards. `limit` says which text calls meet the limit. */
async function terminal(o: { readonly run?: Partial<OsaCommandOptions>; readonly spec?: string; readonly config?: Record<string, unknown>; readonly deps?: Partial<OsaDeps>; readonly turnLimit?: (n: number) => boolean }) {
  const repo = await tempGitRepo();
  const runsDir = join(repo, ".osa", "runs");
  const w = new FakeWorld(repo, RUN);
  const base = fakeModel({ prd: { ...samplePrd({ risky: true }) }, spec: o.spec ?? FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2", "=== TOTAL_PHASES ===\n1") });
  const debate = discussionModel();
  const calls: string[] = [];
  const state = { limit: (_purpose: string): boolean => false, turnLimit: o.turnLimit ?? (() => false) };
  const call: TextCall = async (provider, req, purpose) => {
    calls.push(purpose);
    if (state.limit(purpose)) return { provider, durationMs: 1, outcome: { ok: false, text: null, failure: failure(provider) } };
    return purpose.startsWith("spec-debate:") || (purpose === "spec" && req.prompt.includes("=== SETTLED POINTS ===")) ? debate.call(provider, req, purpose) : base.call(provider, req, purpose);
  };
  const turns: typeof runProcess = (p) => (state.turnLimit(w.log.length) ? Promise.resolve({ ...LIMITED }) : w.runProcessFn(p));
  const config = OsaConfig.parse({ providers: { pair: ["codex-cli", "claude-code"] }, agents: { application: true }, memory: { global: { capture: false, reuse: { enabled: false } } }, tests: { command: [...SUITE.argv] }, ...o.config });
  const pipeline: OsaDeps = { ...w.deps(config, "", { textCall: call, gateIo: gate(), drive: { runDispatchFn: w.dispatchFn as never, runProcessFn: turns } }), events: new FileEventSink(repo, RUN), ...o.deps };
  const start = async (): Promise<OsaRunReport> => runForeground({ runsDir, runId: RUN, pid: process.pid, host: hostname(), pollIntervalMs: 500, err: { write: () => undefined }, now: () => new Date(), run: () => runOsaCommand({ ...opts(repo), ...o.run }, pipeline) });
  const harnessify = async (...argv: string[]): Promise<{ code: number; text: string }> => {
    let text = "";
    const io = { write: (s: string) => void (text += s) };
    const h = { runsDir, now: () => Date.now(), out: io, err: io, resume: (id: string, a: { acceptRisky: boolean }) => defaultResume(repo, runsDir, id, a, io, { pipeline }) } as unknown as HarnessifyDeps;
    return { code: await runHarnessify(argv, h), text };
  };
  const events = async (): Promise<string> => readFile(join(runsDir, RUN, "events.jsonl"), "utf8");
  return { repo, w, calls, state, start, harnessify, events };
}

const DEBATE = { spec: { discussion: { enabled: true } } };

test("in a debate: no debater is dropped, no other spec is written, and `resume --accept-risky` carries a --spec-only run on without a terminal", { timeout: 360_000 }, async () => {
  const t = await terminal({ run: { build: false, yes: true }, config: DEBATE, deps: { interactive: false } });
  t.state.limit = (p) => p === "spec-debate:attack";
  const stopped = await t.start().then(() => null, (e: unknown) => e as { exitCode: number; message: string });
  assert.equal(stopped?.exitCode, ExitCode.RUN_HALTED, "as at the token cap");
  assert.match(stopped?.message ?? "", /^The usage limit of your account with \S+ is reached, so KStack stopped and starts no further AI call\. The provider says it lifts at 3:10am\. Nothing is wrong with your project, and what is finished is kept\. When the limit has lifted, `harnessify resume 6e6e/);
  assert.equal(t.calls.at(-1), "spec-debate:attack", "nothing was asked after it");
  assert.ok(!t.calls.includes("spec"));
  assert.doesNotMatch(await t.events(), /spec_discussion_debater_dropped|spec_discussion_fallback/);
  const status = await t.harnessify("status", RUN);
  assert.match(status.text, /status: stopped at the usage limit of the AI provider; what is finished is kept\nnext: harnessify resume \S+ \(when the limit has lifted, the provider says at 3:10am\)/);

  // Still limited: it says so again, and can still be carried on.
  const before = t.calls.length;
  assert.equal((await t.harnessify("resume", RUN, "--accept-risky")).code, 1);
  assert.equal(t.calls.at(-1), "spec-debate:attack", t.calls.slice(before).join());
  assert.ok(!t.calls.slice(before).includes("spec-debate:brainstorm"));

  t.state.limit = () => false;
  const calls = t.calls.length;
  const on = await t.harnessify("resume", RUN, "--accept-risky");
  assert.equal(on.code, 0, on.text);
  assert.match(on.text, /started with --spec-only, so it goes on up to its spec and ends there: nothing is approved and nothing is built/);
  const later = t.calls.slice(calls);
  assert.ok(!later.some((p) => p === "intake" || p.startsWith("research:") || p === "spec-debate:brainstorm"), `finished work is not paid for again: ${later.join()}`);
  assert.ok(later.includes("spec"));
  assert.equal(t.w.log.length, 0, "nothing was built");
  assert.doesNotMatch(await t.events(), /"event":"build_started"/);
});

test("a run that is to build is not carried on past its approval without a terminal", { timeout: 360_000 }, async () => {
  const t = await terminal({ run: { yes: true, acceptRisky: true }, deps: { interactive: false } });
  t.state.limit = (p) => p === "spec";
  await assert.rejects(t.start(), /The usage limit of your account with \S+ is reached.*harnessify resume/);
  t.state.limit = () => false;
  const calls = t.calls.length;
  const on = await t.harnessify("resume", RUN, "--accept-risky");
  assert.equal(on.code, 1);
  assert.match(on.text, /reaches the approval gate, which asks you/);
  assert.equal(t.calls.length, calls);
});

test("in a build turn: the run stops as at the token cap, no further call starts, and resume goes on at that turn", { timeout: 360_000 }, async () => {
  const t = await terminal({ turnLimit: (n) => n === 2 });
  const r = await t.start();
  assert.equal(r.exit_code, ExitCode.RUN_HALTED, r.problems.join(" "));
  assert.equal(r.stage, "build");
  assert.deepEqual(r.usage_limit, { provider: "claude-code", resets: "at 3:10am" });
  assert.equal(t.w.log.length, 2);
  const at = t.calls.findIndex((p) => p.startsWith("step14"));
  assert.equal(at, -1, "no AI was asked for the words of the stop either");
  const summary = await readFile(join(t.repo, r.summary_path ?? ""), "utf8");
  const chat = await stoppedMessage(t.repo, join(t.repo, ".osa"), RUN, r);
  for (const text of [renderOsaRunReport(r).split("\nBuild:")[0] ?? "", summary.split("## For engineers")[0] ?? "", chat]) {
    assert.match(text, /The usage limit of your account with claude-code is reached/);
    assert.match(text, /it lifts at 3:10am/);
    assert.doesNotMatch(text, /did not complete successfully|FAILED/);
  }
  t.state.turnLimit = () => false;
  const on = await t.harnessify("resume", RUN, "--accept-risky");
  assert.equal(on.code, 0, on.text);
  assert.equal(t.w.log.filter((q) => q.archetype === "executor" && q.provider === "codex-cli").length, 1, "the finished turn was not made again");
});

test("in the final check: the build is kept, and only the check is made when the run goes on", { timeout: 360_000 }, async () => {
  const t = await terminal({});
  t.state.limit = (p) => p === "application";
  const r = await t.start();
  assert.equal(r.exit_code, ExitCode.RUN_HALTED);
  assert.equal(r.stage, "verify");
  assert.equal(t.calls.filter((p) => p === "application").length, 1, "no second try");
  assert.match(r.problems[0] ?? "", /usage limit.*3:10am.*The build itself is finished; only the final check.*harnessify resume/);
  t.state.limit = () => false;
  const turns = t.w.log.length;
  const on = await t.harnessify("resume", RUN, "--accept-risky");
  assert.equal(on.code, 0, on.text);
  assert.equal(t.w.log.length, turns);
});

test("in the research, on every topic: the run can be carried on, and is", { timeout: 360_000 }, async () => {
  const t = await terminal({ run: { build: false, yes: true }, deps: { interactive: false } });
  t.state.limit = (p) => p.startsWith("research:");
  await assert.rejects(t.start(), /The usage limit of your account with \S+ is reached.*lifts at 3:10am.*harnessify resume/);
  assert.ok(!t.calls.includes("spec"));
  t.state.limit = () => false;
  const on = await t.harnessify("resume", RUN);
  assert.equal(on.code, 0, on.text);
  assert.equal(t.calls.filter((p) => p === "intake").length, 1);
});

test("before there is a plan: the status does not name a command that would be refused", { timeout: 360_000 }, async () => {
  const t = await terminal({});
  t.state.limit = (p) => p === "intake";
  await assert.rejects(t.start(), /There is no plan yet, so nothing is lost: send the same request again then/);
  const status = await t.harnessify("status", RUN);
  assert.match(status.text, /next: send the same request again when the limit has lifted \(the provider says at 3:10am\)/);
  assert.doesNotMatch(status.text, /harnessify resume/);
});
