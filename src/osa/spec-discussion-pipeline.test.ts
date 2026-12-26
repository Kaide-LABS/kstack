// The spec discussion inside the real pipeline (fake provider): off changes nothing, on writes a spec that passes every existing spec check and goes through
// the same tail, and the token cap stops it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { RunHaltedError } from "../domain/errors.ts";
import { OsaConfig, defaultOsaConfig } from "../domain/osa-config.ts";
import type { OsaConfig as OsaConfigType } from "../domain/osa-config.ts";
import { createScheduler } from "../dispatch/scheduler.ts";
import type { Scheduler } from "../dispatch/scheduler.ts";
import { planPartSplit } from "../dispatch/part-split.ts";
import { MinIntervalLimiter } from "../research/net/http.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { knownModels } from "../adapters/model-classes.ts";
import type { TextCall } from "../ports/text-provider.ts";
import { collectCriteria } from "../agents/application.ts";
import { checkCoverage } from "./criteria-map.ts";
import { MemoryEventSink } from "./events.ts";
import { runOsaCommand } from "./pipeline.ts";
import type { OsaDeps } from "./pipeline.ts";
import type { LockChoice, LockIO } from "./lock.ts";
import { assertPartCount, assertNoPlantedDirectives } from "./spec.ts";
import { assumptionsHeadingProblem, readAssumptionsSection } from "./spec-risky.ts";
import { FAKE_SPEC_REPLY, fakeModel, researchFetch, tempGitRepo } from "./fixtures.test.ts";
import type { Recorded } from "./fixtures.test.ts";
import { discussionModel } from "./spec-discussion-fixtures.test.ts";
import type { ModelOptions } from "./spec-discussion-fixtures.test.ts";

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const GOLDEN_SPEC_GATE_SHA = "3c33f72ebb8212a7d67e9506aa6d96f118101283eb9d189e5259094ec0ca99b6";
const PROMPT = "make me a word counter";
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd }).toString().trim();

function io(choices: LockChoice[]): LockIO {
  const q = [...choices];
  return { show: () => undefined, choose: () => Promise.resolve(q.shift() ?? "cancel"), edit: () => Promise.resolve() };
}

function deps(over: Partial<OsaDeps> = {}): OsaDeps {
  return {
    events: new MemoryEventSink(RUN_ID),
    io: io([]),
    interactive: false,
    runId: RUN_ID,
    config: defaultOsaConfig(),
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
    drive: { runDispatchFn: () => Promise.reject(new Error("this test must not reach the build stage")) },
    ...over,
  };
}

function withDiscussion(discussion: Record<string, unknown> | null, base: OsaConfigType = defaultOsaConfig()): OsaConfigType {
  return discussion === null ? base : OsaConfig.parse({ ...base, spec: { discussion } });
}

/** The pipeline's fake model, with the debater and spec calls answered by the discussion's fake provider. */
function combined(opts: ModelOptions = {}): { call: TextCall; log: Recorded[] } {
  const base = fakeModel();
  const disc = discussionModel(opts);
  const log: Recorded[] = [];
  const call: TextCall = (provider, req, purpose) => {
    log.push({ provider, purpose, req });
    return purpose.startsWith("spec-debate:") || (purpose === "spec" && req.prompt.includes("=== SETTLED POINTS ===")) ? disc.call(provider, req, purpose) : base.call(provider, req, purpose);
  };
  return { call, log };
}

const run = (repoDir: string, d: OsaDeps, extra: { level?: "light" | "full" } = {}) => runOsaCommand({ prompt: PROMPT, files: [], repoDir, yes: true, json: false, build: false, ...extra }, d);

test("setting off changes nothing: with spec.discussion.enabled false (or no spec key) the calls, the events and the spec hash are exactly today's", async () => {
  const outcomes: { purposes: string[]; events: string[]; sha: string | undefined }[] = [];
  for (const config of [defaultOsaConfig(), withDiscussion({ enabled: false }), withDiscussion({ enabled: false, debaters: 4 })]) {
    const repoDir = await tempGitRepo();
    const model = fakeModel();
    const events = new MemoryEventSink(RUN_ID);
    const report = await run(repoDir, deps({ config, textCall: model.call, events }));
    assert.equal(report.ok, true, report.problems.join(" | "));
    assert.ok(!events.names().some((n) => n.startsWith("spec_discussion")));
    await assert.rejects(stat(`${repoDir}/runs/${RUN_ID}/spec-discussion`), "no notes folder");
    outcomes.push({ purposes: model.log.map((l) => l.purpose).filter((p) => !p.startsWith("research:")), events: [...events.names()].sort(), sha: report.spec_gate?.spec_gate_sha256 });
  }
  assert.deepEqual(outcomes[1], outcomes[0]);
  assert.deepEqual(outcomes[2], outcomes[0]);
  assert.equal(outcomes[0]?.sha, GOLDEN_SPEC_GATE_SHA, "the spec hash is the same as before the discussion existed");
  assert.deepEqual(outcomes[0]?.purposes, ["intake", "github-lookup-summary", "research-crosscheck", "spec", "lateral-architecture", "architecture-decision", "implication"]);
});

test("setting on: the debaters, then one writer, then the same tail; the spec passes every existing check and carries the discussion's criteria and assumptions", async () => {
  const repoDir = await tempGitRepo();
  const model = combined();
  const events = new MemoryEventSink(RUN_ID);
  const report = await run(repoDir, deps({ config: withDiscussion({ enabled: true }), textCall: model.call, events }));
  assert.equal(report.ok, true, report.problems.join(" | "));

  const purposes = model.log.map((l) => l.purpose).filter((p) => !p.startsWith("research:"));
  assert.deepEqual(purposes, ["intake", "github-lookup-summary", "research-crosscheck", "spec-debate:brainstorm", "spec-debate:brainstorm", "spec-debate:attack", "spec-debate:attack", "spec-debate:defend", "spec-debate:defend", "spec", "lateral-architecture", "architecture-decision", "implication"], "the discussion replaces only the one spec call; the old agents run after it as they do today");

  const specPath = `${repoDir}/runs/${RUN_ID}/spec/PHASE_1_SPEC.md`;
  const spec = await readFile(specPath, "utf8");
  const context = await readFile(`${repoDir}/runs/${RUN_ID}/spec/context.md`, "utf8");
  assertPartCount(spec);
  assert.deepEqual(checkCoverage({ criteriaCount: 2, totalPhases: 2, context, phaseSpecs: [{ phase: 1, text: spec }], upTo: 1 }).ok, true);
  await assertNoPlantedDirectives(`${spec}\n${context}`, "", new MemoryEventSink());
  assert.equal(assumptionsHeadingProblem(spec), null);
  const section = readAssumptionsSection(spec);
  assert.equal(section.kind, "ok");
  assert.ok(section.kind === "ok" && section.items.includes("[defaulted] An empty file counts as zero words."), "the debaters' assumption is in the spec's list");
  assert.ok(section.kind === "ok" && section.items.some((i) => /^\[defaulted\] The debaters tied on Parts/.test(i)), "a tied point is an assumption the person sees");
  assert.equal(spec.split("\n").filter((l) => l.startsWith("## Spec assumptions")).length, 1);

  const criteria = collectCriteria({ acceptanceCriteria: ["a", "b"] } as never, spec).map((c) => c.id);
  assert.deepEqual(criteria, ["AC1", "AC2", "S1", "S101"], "the implication agent's S1 and the discussion's S101 do not collide");
  assert.match(spec, /^## Discussion findings$/m);
  assert.ok(spec.indexOf("## Discussion findings") < spec.indexOf("## Spec assumptions"));

  assert.equal(report.spec?.assumptions, section.kind === "ok" ? section.items.length : -1, "the report counts the final list");
  assert.ok(report.spec_gate?.spec_gate_sha256 !== GOLDEN_SPEC_GATE_SHA);
  for (const n of ["spec_discussion_started", "spec_discussion_progress", "spec_discussion_settled", "spec_discussion_checks", "spec_discussion_done", "spec_written", "implication_done", "progress_marked"] as const) assert.ok(events.names().includes(n), n);
  assert.equal(git(repoDir, "ls-files", `runs/${RUN_ID}/spec-discussion/ledger.json`), `runs/${RUN_ID}/spec-discussion/ledger.json`, "the notes are committed with the spec, outside the spec folder");
  assert.ok(git(repoDir, "ls-files", `runs/${RUN_ID}/spec-discussion`).split("\n").length >= 8);
});

test("setting on with parallel parts: the written spec declares the settled Files lines and a Contract section, so the parts can be built at once", async () => {
  const repoDir = await tempGitRepo();
  const model = combined({ plans: { 1: { proof: "someone should look at it" } } });
  const base = defaultOsaConfig();
  const config = withDiscussion({ enabled: true }, { ...base, build: { ...base.build, parallel: { ...base.build.parallel, enabled: true } } });
  const events = new MemoryEventSink(RUN_ID);
  const report = await run(repoDir, deps({ config, textCall: model.call, events }));
  assert.equal(report.ok, true, report.problems.join(" | "));
  const spec = await readFile(`${repoDir}/runs/${RUN_ID}/spec/PHASE_1_SPEC.md`, "utf8");
  const plan = planPartSplit(spec);
  assert.equal(plan.parallel, true, plan.parallel ? "" : plan.reason);
  assert.match(spec, /^## Contract between parts$/m);
  const checks = events.events.find((e) => e.event === "spec_discussion_checks")?.data["checks"] as { ok: boolean }[];
  assert.deepEqual(checks.map((c) => c.ok), [true, true, true]);
});

test("setting on with a provider pool: the spec swarm runs after the discussion exactly as before, and the discussion's criteria survive the final writer", async () => {
  const repoDir = await tempGitRepo();
  const base = fakeModel();
  const disc = discussionModel();
  const MERGED = ["=== ARCHITECTURE_DECISION ===", "Chosen: planned", "Why: The planned architecture is simpler and meets every criterion.", "=== FIDELITY_DISPOSITIONS ===", "F1: addressed: Behaviour section, the total is printed on its own line.", FAKE_SPEC_REPLY].join("\n");
  const log: Recorded[] = [];
  const call: TextCall = (provider, req, purpose) => {
    log.push({ provider, purpose, req });
    if (purpose.startsWith("spec-debate:") || (purpose === "spec" && req.prompt.includes("=== SETTLED POINTS ==="))) return disc.call(provider, req, purpose);
    if (purpose === "fidelity") return Promise.resolve({ provider, outcome: { ok: true, text: JSON.stringify({ findings: [] }), failure: null }, durationMs: 1 });
    if (purpose === "spec-merge") return Promise.resolve({ provider, outcome: { ok: true, text: MERGED, failure: null }, durationMs: 1 });
    return base.call(provider, req, purpose);
  };
  const config = OsaConfig.parse({ providers: { pair: ["claude-code", "codex-cli"], pool: [{ provider: "claude-code" }, { provider: "codex-cli" }] }, spec: { discussion: { enabled: true } } });
  const events = new MemoryEventSink(RUN_ID);
  const report = await run(repoDir, deps({ config, textCall: call, events }));
  assert.equal(report.ok, true, report.problems.join(" | "));
  const purposes = log.map((l) => l.purpose);
  assert.ok(purposes.indexOf("spec") > purposes.lastIndexOf("spec-debate:defend"));
  assert.ok(purposes.indexOf("spec-merge") > purposes.indexOf("spec"));
  assert.ok(events.names().includes("spec_swarm_merged"));
  const spec = await readFile(`${repoDir}/runs/${RUN_ID}/spec/PHASE_1_SPEC.md`, "utf8");
  assert.match(spec, /^S101\. /m, "appended after the merge, so the merge could not drop it");
  assert.match(spec, /^## Implications$/m);
  assert.ok(git(repoDir, "ls-files", `runs/${RUN_ID}/spec-swarm/merge.json`) !== "" && git(repoDir, "ls-files", `runs/${RUN_ID}/spec-discussion/ledger.json`) !== "", "both notes folders are committed");
});

test("a discussion that cannot give a spec (a debater fails, two debaters) costs the one-agent spec and says so: the run goes on exactly as without the setting", async () => {
  const repoDir = await tempGitRepo();
  const model = combined({ brainstorm: (d) => (d === 1 ? new Error("provider down") : undefined) });
  const events = new MemoryEventSink(RUN_ID);
  const report = await run(repoDir, deps({ config: withDiscussion({ enabled: true }), textCall: model.call, events }));
  assert.equal(report.ok, true, report.problems.join(" | "));
  assert.ok(events.names().includes("spec_discussion_fallback"));
  assert.ok(report.warnings.some((w) => /one-agent spec was written instead/.test(w) && /about \d+ tokens/.test(w)));
  const spec = await readFile(`${repoDir}/runs/${RUN_ID}/spec/PHASE_1_SPEC.md`, "utf8");
  assert.ok(!/## Discussion findings/.test(spec));
  assert.equal(model.log.filter((l) => l.purpose === "spec").length, 1);
  assert.equal(report.spec?.assumptions, 2, "the one-agent spec's own two assumptions");
});

test("a light run never has a discussion", async () => {
  const repoDir = await tempGitRepo();
  const model = combined();
  const events = new MemoryEventSink(RUN_ID);
  const report = await run(repoDir, deps({ config: withDiscussion({ enabled: true }), textCall: model.call, events }), { level: "light" });
  assert.equal(report.ok, true, report.problems.join(" | "));
  assert.ok(!model.log.some((l) => l.purpose.startsWith("spec-debate:")));
  assert.ok(!events.names().some((n) => n.startsWith("spec_discussion")));
});

test("a spec that is reused takes no discussion: the second run calls no debater and no writer", async () => {
  const repoDir = await tempGitRepo();
  const first = combined();
  await run(repoDir, deps({ config: withDiscussion({ enabled: true }), textCall: first.call }));
  const second = combined();
  const events = new MemoryEventSink(RUN_ID);
  const r2 = await run(repoDir, deps({ config: withDiscussion({ enabled: true }), textCall: second.call, events }));
  assert.equal(r2.stage, "spec");
  assert.ok(events.names().includes("spec_reused"));
  assert.deepEqual(second.log.filter((l) => l.purpose.startsWith("spec-debate:") || l.purpose === "spec"), []);
});

test("a run carried on from its saved spec (fromSpec) takes no discussion and writes no spec", async () => {
  const repoDir = await tempGitRepo();
  await run(repoDir, deps({ config: withDiscussion({ enabled: true }), textCall: combined().call }));
  const carried = combined();
  const events = new MemoryEventSink(RUN_ID);
  const r2 = await runOsaCommand({ prompt: PROMPT, files: [], repoDir, yes: true, json: false, build: false, fromSpec: true }, deps({ config: withDiscussion({ enabled: true }), textCall: carried.call, events }));
  assert.equal(r2.stage, "spec");
  assert.ok(events.names().includes("run_resumed"));
  assert.ok(!events.names().includes("spec_written"));
  assert.ok(!events.names().some((n) => n.startsWith("spec_discussion")));
  assert.deepEqual(carried.log.filter((l) => l.purpose.startsWith("spec-debate:") || l.purpose === "spec"), []);
});

test("the run's token cap covers every debater call: usage reaches the scheduler once per call, and a cap reached in the middle of the discussion halts the run with the cap named", async () => {
  const measure = async (tokenCap: number) => {
    const model = combined({ pad: 400_000 });
    const inner = createScheduler({ limits: {}, tokenCap });
    const records: { tag: string; tokens: number }[] = [];
    let tag = "";
    const textCall: TextCall = (provider, req, purpose) => {
      tag = purpose;
      return model.call(provider, req, purpose);
    };
    const scheduler: Scheduler = { ...inner, recordUsage: (t: number) => { records.push({ tag, tokens: t }); inner.recordUsage(t); } };
    const config = withDiscussion({ enabled: true, maxTokens: 1_000_000_000 }, { ...defaultOsaConfig(), providers: { ...defaultOsaConfig().providers, maxRunTokens: tokenCap } });
    const events = new MemoryEventSink(RUN_ID);
    const outcome = await run(await tempGitRepo(), deps({ config, textCall, scheduler, events })).then((report) => ({ report, error: null as unknown }), (error: unknown) => ({ report: null, error }));
    return { ...outcome, records, events, model };
  };

  const open = await measure(1_000_000_000);
  assert.equal(open.error, null);
  const debateRecords = open.records.filter((r) => r.tag.startsWith("spec-debate:"));
  assert.equal(debateRecords.length, 6, "all six debater calls reached the scheduler, once each");
  assert.ok(debateRecords.every((r) => r.tokens > 50_000), "with their real size (the padded replies)");
  const before = open.records.slice(0, open.records.findIndex((r) => r.tag.startsWith("spec-debate:"))).reduce((n, r) => n + r.tokens, 0);
  const estimate = open.events.events.find((e) => e.event === "spec_discussion_started")?.data["estimate_tokens"] as number;
  assert.ok(estimate > 0);

  const cap = before + estimate + 100;
  const capped = await measure(cap);
  assert.ok(capped.error instanceof RunHaltedError, "the run is halted by the cap");
  assert.match((capped.error as Error).message, new RegExp(`token cap of ${String(cap)} \\(providers\\.maxRunTokens\\)`));
  const brainstormCalls = capped.model.log.filter((l) => l.purpose === "spec-debate:brainstorm").length;
  assert.ok(brainstormCalls >= 1 && brainstormCalls <= 2, "the first step began and paid more than the paper estimate (a call that starts after the cap is reached is refused)");
  assert.equal(capped.model.log.filter((l) => l.purpose === "spec-debate:attack").length, 0, "no step started after the cap was reached");
  assert.ok(capped.events.names().includes("spec_discussion_fallback"), "no pair of debaters was left, so the one-agent spec was tried, and refused by the same cap");
  assert.ok(!capped.events.names().includes("spec_written"), "no spec was written; a rerun redoes the stage");
});

test("one provider on both build seats: the seat plan gives two models and the discussion runs on them without any permission", async () => {
  const [top, mid] = knownModels("claude-code") as [string, string];
  const repoDir = await tempGitRepo();
  const model = combined();
  const base = OsaConfig.parse({ providers: { pair: ["claude-code", "claude-code"] } });
  const report = await run(repoDir, deps({ config: withDiscussion({ enabled: true }, base), textCall: model.call }));
  assert.equal(report.ok, true, report.problems.join(" | "));
  const asked = new Set(model.log.filter((l) => l.purpose.startsWith("spec-debate:")).map((l) => l.req.modelOverride));
  assert.deepEqual([...asked].sort(), [top, mid].sort());
  assert.ok(report.warnings.some((w) => /different models of one provider/.test(w)));
  assert.ok(!report.warnings.some((w) => /one-agent spec was written instead/.test(w)));
});
