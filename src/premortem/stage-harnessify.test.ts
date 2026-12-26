// What Harnessify changed in the pre-mortem it ported from Harness Anything (see the header of ./stage.ts): the suite gate decides when a finding closes,
// the call takes a provider lease and goes through the test queue, its tokens count toward the cap, it is on by default, a timed-out call is not
// repeated, secret-looking evidence is withheld whole, and the sandbox has no origin. Fake provider calls only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterApproval } from "../util/exec.ts";
import { createSandbox } from "../agents/application.ts";
import type { Sandbox } from "../agents/application.ts";
import type { PhaseHookContext } from "../dispatch/driver-loop.ts";
import type { RunResult } from "../dispatch/run-loop.ts";
import { InternalError, TurnTimeoutError } from "../domain/errors.ts";
import { OsaConfig, defaultOsaConfig } from "../domain/osa-config.ts";
import type { RunConfig } from "../domain/run.ts";
import type { TextCall } from "../ports/text-provider.ts";
import { MemoryEventSink } from "../osa/events.ts";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import type { Finding, SuiteOutcome } from "./premortem.ts";
import { createPremortemStage } from "./stage.ts";
import type { PremortemStageInput } from "./stage.ts";

const RUN_ID = "33333333-3333-4333-8333-333333333333";
const WITHHELD = "[withheld: looks like a secret]";
const SECRET = `ghp_${"Q".repeat(36)}`;
const ok: RunResult = { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd }).toString().trim();

const earlier = (id: string): Finding => ({ id, phase: 1, claim: "the first defect", severity: "high", location: null, command: `node scripts/${id}.ts`, output: "boom", regressionTest: null });
const RECHECK_FIXED = JSON.stringify({ hypotheses: [], rechecks: [{ id: "PM1-1", status: "fixed", evidence: { command: "node scripts/PM1-1.ts", output: "ok", exit_code: 0 } }] });
const EMPTY = JSON.stringify({ hypotheses: [], rechecks: [] });

async function repo(): Promise<string> {
  const dir = await tempGitRepo();
  await writeFile(`${dir}/BUILD_COMPLETE.md`, "done\n", "utf8");
  git(dir, "add", "--", "BUILD_COMPLETE.md");
  git(dir, "commit", "-q", "-m", "build complete");
  return dir;
}

const sandbox = (): ((repoDir: string) => Promise<Sandbox>) => async () => ({ dir: await mkdtemp(join(tmpdir(), "premortem-sandbox-")), cleanup: () => Promise.resolve() });
const ctx = (phase: number, isFinalPhase: boolean): PhaseHookContext => ({ phase, specPath: "specs/PHASE_1_SPEC.md", isFinalPhase, runConfig: {} as RunConfig });

function stageFor(repoDir: string, text: string, extra: Partial<PremortemStageInput> = {}, config = defaultOsaConfig().premortem) {
  const calls: string[] = [];
  const call: TextCall = (provider) => {
    calls.push(provider);
    return Promise.resolve({ provider, outcome: { ok: true, text, failure: null }, durationMs: 1 });
  };
  const events = new MemoryEventSink(RUN_ID);
  const stage = createPremortemStage({ repoDir, runId: RUN_ID, prdPath: "prd.md", contextPath: "context.md", buildCompletePath: "BUILD_COMPLETE.md", premortem: config, provider: "claude-code", modelOverride: null, textCall: call, events, sandboxFactory: sandbox(), ...extra });
  return { stage, calls, events };
}

test("decision 3: the pre-mortem is on by default", () => {
  assert.equal(OsaConfig.parse({}).premortem.mode, "on");
  assert.equal(defaultOsaConfig().premortem.fixPhases, 2);
});

test("decision 4: with a suite gate, a finding reported fixed closes only when the gate says passed at that commit", async () => {
  const outcomes: SuiteOutcome[] = ["passed", "failed", "could_not_run"];
  const results: Record<string, { closed: number; open: string[]; asked: number }> = {};
  for (const outcome of outcomes) {
    let asked = 0;
    const { stage } = stageFor(await repo(), RECHECK_FIXED, { earlier: [earlier("PM1-1")], suiteOutcome: () => Promise.resolve((asked++, outcome)) });
    const r = await stage.afterPhase(ctx(2, false), ok);
    results[outcome] = { closed: r.verdict?.closed.length ?? -1, open: stage.open().map((f) => f.id), asked };
  }
  assert.deepEqual(results["passed"], { closed: 1, open: [], asked: 1 });
  assert.deepEqual(results["failed"], { closed: 0, open: ["PM1-1"], asked: 1 }, "a failing gate keeps the finding open");
  assert.deepEqual(results["could_not_run"], { closed: 0, open: ["PM1-1"], asked: 1 }, "a gate that cannot tell keeps it open");
});

test("decision 4: the gate is not asked when no earlier finding was reported fixed", async () => {
  let asked = 0;
  const { stage } = stageFor(await repo(), EMPTY, { earlier: [earlier("PM1-1")], suiteOutcome: () => Promise.resolve((asked++, "passed" as const)) });
  await stage.afterPhase(ctx(2, false), ok);
  assert.equal(asked, 0);
});

test("decision 4: a gate that passed does not close a finding whose repro was not shown passing", async () => {
  const text = JSON.stringify({ hypotheses: [], rechecks: [{ id: "PM1-1", status: "fixed", evidence: { command: "node scripts/PM1-1.ts", output: "still broken", exit_code: 1 } }] });
  const { stage } = stageFor(await repo(), text, { earlier: [earlier("PM1-1")], suiteOutcome: () => Promise.resolve("passed") });
  const r = await stage.afterPhase(ctx(2, false), ok);
  assert.equal(r.verdict?.closed.length, 0);
  assert.deepEqual(stage.open().map((f) => f.id), ["PM1-1"]);
});

test("decision 6: the call takes a lease of its provider and gives it back, and its usage is recorded against the cap", async () => {
  const log: string[] = [];
  let used = 100;
  const scheduler = {
    acquire: (p: string) => {
      log.push(`acquire ${p}`);
      return Promise.resolve({ release: () => void log.push("release") });
    },
    runTests: <T>(fn: () => Promise<T>) => fn(),
    recordUsage: (n: number) => void log.push(`usage ${String(n)}`),
    capReached: () => false,
  };
  const text: TextCall = (provider) => {
    log.push("call");
    used += 40;
    return Promise.resolve({ provider, outcome: { ok: true, text: EMPTY, failure: null }, durationMs: 1 });
  };
  const stage = createPremortemStage({ repoDir: await repo(), runId: RUN_ID, prdPath: "prd.md", contextPath: "context.md", buildCompletePath: "BUILD_COMPLETE.md", premortem: defaultOsaConfig().premortem, provider: "claude-code", modelOverride: null, textCall: text, events: new MemoryEventSink(RUN_ID), sandboxFactory: sandbox(), scheduler: scheduler as never, usageTotal: () => used });
  await stage.afterPhase(ctx(1, false), ok);
  assert.deepEqual(log, ["acquire claude-code", "call", "release", "usage 40"]);
});

test("decision 6: a suite run that is not the gate's goes through the shared test queue", async () => {
  const queued: number[] = [];
  const scheduler = {
    acquire: () => Promise.resolve({ release: () => undefined }),
    runTests: <T>(_fn: () => Promise<T>, waitMs: number): Promise<T> => {
      queued.push(waitMs);
      return Promise.resolve("passed" as T);
    },
    recordUsage: () => undefined,
    capReached: () => false,
  };
  const { stage } = stageFor(await repo(), RECHECK_FIXED, { earlier: [earlier("PM1-1")], scheduler: scheduler as never, testQueueWaitMs: 1234 });
  const r = await stage.afterPhase(ctx(2, false), ok);
  assert.deepEqual(queued, [1234]);
  assert.equal(r.verdict?.suite, "passed");
  assert.equal(r.verdict?.closed.length, 1);
});

test("decision 6: once the token cap is reached no call is made, and that is a warning, not a stop", async () => {
  const scheduler = { acquire: () => Promise.reject(new Error("must not lease")), runTests: <T>(fn: () => Promise<T>) => fn(), recordUsage: () => undefined, capReached: () => true };
  const { stage, calls, events } = stageFor(await repo(), EMPTY, { scheduler: scheduler as never });
  const r = await stage.afterPhase(ctx(1, true), ok);
  assert.equal(calls.length, 0);
  assert.equal(r.outcome, undefined);
  assert.equal(r.verdict, null);
  assert.ok(stage.warnings().some((w) => /token cap/.test(w)), stage.warnings().join("; "));
  assert.ok(events.events.some((e) => e.event === "premortem_skipped" && e.data["reason"] === "token_cap"));
});

test("decision 7: a call that timed out is not repeated, and the build goes on with a warning", async () => {
  for (const failure of [new TurnTimeoutError("took too long", { failureKind: "timeout" }), new InternalError("provider: took too long", { failureKind: "timeout" })]) {
    let calls = 0;
    const call: TextCall = (provider) => {
      calls++;
      return Promise.resolve({ provider, outcome: { ok: false, text: null, failure }, durationMs: 1 });
    };
    const stage = createPremortemStage({ repoDir: await repo(), runId: RUN_ID, prdPath: "prd.md", contextPath: "context.md", buildCompletePath: "BUILD_COMPLETE.md", premortem: defaultOsaConfig().premortem, provider: "claude-code", modelOverride: null, textCall: call, events: new MemoryEventSink(RUN_ID), sandboxFactory: sandbox() });
    const r = await stage.afterPhase(ctx(1, true), ok);
    assert.equal(calls, 1, "one call, no retry");
    assert.equal(r.outcome, undefined, "no fix phase");
    assert.ok(stage.warnings().some((w) => /could not be carried out/.test(w)));
  }
});

test("decision 9: evidence that looks like a secret is withheld whole: neither its command nor its output reaches the report, the context block or the fix spec", async () => {
  const dir = await repo();
  const text = JSON.stringify({
    hypotheses: [{ claim: "the config loader prints the token", severity: "high", status: "confirmed", location: null, evidence: { command: "node show.mjs", output: `token=${SECRET}` }, regression_test: null }],
    rechecks: [],
  });
  const { stage } = stageFor(dir, text);
  const r = await stage.afterPhase(ctx(1, true), ok);
  assert.equal(r.verdict?.open[0]?.command, WITHHELD, "the harmless command is withheld too");
  assert.equal(r.verdict?.open[0]?.output, WITHHELD);
  for (const file of [`runs/${RUN_ID}/premortem/phase-1.json`, `runs/${RUN_ID}/premortem/phase-1.md`, "specs/PHASE_2_SPEC.md"]) {
    const body = await readFile(join(dir, file), "utf8").catch(() => null);
    if (body === null) continue;
    assert.ok(!body.includes(SECRET), `${file} holds no secret`);
  }
  assert.ok(!r.contextBlock.includes(SECRET));
  assert.ok(!stage.warnings().join("\n").includes(SECRET));
});

test("decision 8: when Codex runs the pre-mortem, the global AGENTS.md warning is shown", async () => {
  const home = await mkdtemp(join(tmpdir(), "premortem-codex-"));
  await mkdir(home, { recursive: true });
  await writeFile(join(home, "AGENTS.md"), "personal instructions\n", "utf8");
  const saved = process.env["CODEX_HOME"];
  process.env["CODEX_HOME"] = home;
  try {
    const { stage } = stageFor(await repo(), EMPTY, { provider: "codex-cli" });
    assert.ok(stage.warnings().some((w) => w.includes(`${home}/AGENTS.md`) && /Codex will load a global instruction file/.test(w)), stage.warnings().join("; "));
    const { stage: claude } = stageFor(await repo(), EMPTY, { provider: "claude-code" });
    assert.ok(!claude.warnings().some((w) => /Codex/.test(w)), "no Codex warning for another provider");
  } finally {
    if (saved === undefined) delete process.env["CODEX_HOME"];
    else process.env["CODEX_HOME"] = saved;
  }
});

test("decision 5: the disposable copy has no origin remote, and the repository it came from keeps its own", async () => {
  const dir = await repo();
  const upstream = await tempGitRepo();
  git(dir, "remote", "add", "origin", upstream);
  const box = await afterApproval(() => createSandbox(dir));
  try {
    assert.equal(git(box.dir, "remote"), "", "no remote in the copy");
    assert.equal(git(dir, "remote"), "origin");
  } finally {
    await box.cleanup();
  }
});

// ---- the first real build (docs/osa/FIRST_REAL_RUN.md) ----

test("a finding the second AI saw repaired is not reported as still open when KStack could not run the tests", async () => {
  const { stage } = stageFor(await repo(), RECHECK_FIXED, { earlier: [earlier("PM1-1")], suiteOutcome: () => Promise.resolve("could_not_run") });
  await stage.afterPhase(ctx(2, true), ok);
  const said = stage.warnings().join("\n");
  assert.doesNotMatch(said, /still open/);
  assert.match(said, /repaired[^\n]*not run by KStack[^\n]*the first defect/);
});

test("closing standard error does not start a fix phase in a small tool for a person; it is one line", async () => {
  const exotic = JSON.stringify({ hypotheses: [{ claim: "when a script closes standard error the tool exits 120 instead of 1", severity: "medium", status: "confirmed", location: "wordcount.py:30", evidence: { command: "python3 wordcount.py missing.txt 2>&-", output: "exit 120" }, regression_test: null }], rechecks: [] });
  const dir = await repo();
  const { stage, events } = stageFor(dir, exotic);
  const r = await stage.afterPhase(ctx(1, true), ok);
  assert.equal(r.outcome, undefined, "no extra phase");
  assert.ok(!events.names().includes("premortem_fix_phase"));
  assert.equal(r.contextBlock, "");
  assert.match(stage.warnings().join("\n"), /unlikely[^\n]*closes standard error/);
});
