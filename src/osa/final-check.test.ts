// The final check with many requirements, and a run that ended because it had no answer: checked in groups, what is known is kept, only what is missing is
// asked again, and nothing says that the project failed when nothing was seen failing. Fake providers only.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stoppedMessage } from "../acp/end-message.ts";
import { collectCriteria, evaluateEvidence, groupCriteria, runApplicationAgent, seenFailing, type ApplicationReport, type Criterion } from "../agents/application.ts";
import { runHarnessify, type HarnessifyDeps } from "../cli/harnessify/index.ts";
import { defaultResume, runForeground } from "../cli/harnessify/control.ts";
import { ExitCode, InternalError, TurnTimeoutError } from "../domain/errors.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import type { TextCall } from "../ports/text-provider.ts";
import { MemoryEventSink } from "./events.ts";
import { FAKE_SPEC_REPLY, fakeModel, samplePrd, tempGitRepo } from "./fixtures.test.ts";
import { FakeWorld, fakeSuite, gate, opts } from "./legacy-world.test.ts";
import { renderOsaRunReport, runOsaCommand, type OsaRunReport } from "./pipeline.ts";

const seen = { command: "node x.js", exit_code: 0, output_excerpt: "it works" };
const met = (id: string) => ({ id, status: "met", summary: "ok", evidence: [seen] });
const askedFor = (prompt: string): string[] => [...prompt.matchAll(/^- ((?:AC|S|R)\d+): /gm)].map((m) => m[1] as string);
const slow = { ok: false as const, text: null, failure: new TurnTimeoutError("turn timed out") };

/** Runs the check of `count` requirements; `answer` gets the ids asked for and the number of the call. */
async function check(count: number, answer: (ids: string[], call: number) => object[] | typeof slow | Error, earlier?: ApplicationReport) {
  const asked: string[][] = [];
  const said: string[] = [];
  const kept: ApplicationReport[] = [];
  const call: TextCall = (provider, req) => {
    const ids = askedFor(req.prompt);
    asked.push(ids);
    const a = answer(ids, asked.length);
    return Promise.resolve({ provider, durationMs: 1, outcome: Array.isArray(a) ? { ok: true, text: JSON.stringify({ criteria: a }), failure: null } : a instanceof Error ? { ok: false, text: null, failure: a as InternalError } : a });
  };
  const prd = { ...samplePrd(), acceptanceCriteria: Array.from({ length: count }, (_, n) => `requirement ${String(n + 1)}`) };
  const v = await runApplicationAgent({ repoDir: "/nowhere", prd, specMarkdown: "", prdPath: "p", specPath: "s", contextPath: "c", provider: "claude-code", textCall: call, events: new MemoryEventSink(), timeoutMs: 900_000, say: (l) => said.push(l), onReport: (_c, r) => Promise.resolve(void kept.push(r)), sandboxFactory: () => Promise.resolve({ dir: "/x", cleanup: () => Promise.resolve() }), ...(earlier !== undefined ? { earlier } : {}) });
  return { v, asked, said, kept };
}

test("39 requirements are checked in groups, each call with its own limit; every one is asked once and all are needed to pass", async () => {
  const r = await check(39, (ids) => ids.map(met));
  assert.equal(r.v.passed, true);
  assert.equal(r.asked.length, 5);
  assert.ok(r.asked.every((ids) => ids.length <= 8 && ids.length >= 7), "groups of about the same size");
  assert.deepEqual(r.asked.flat(), Array.from({ length: 39 }, (_, n) => `AC${String(n + 1)}`));
  assert.match(r.said[0] ?? "", /against the 39 things it has to do\. It does so in 5 groups, and each one can take up to 15 minutes\./);
  const few = await check(8, (ids) => ids.map(met));
  assert.equal(few.asked.length, 1, "a small check is one call, as before");
  assert.equal(groupCriteria([]).length, 0);
});

test("a group that gets no answer twice costs the others nothing, and the check says 'could not be checked', not 'failed'", async () => {
  const r = await check(39, (ids) => (ids.includes("AC9") ? slow : ids.map(met)));
  assert.equal(r.asked.length, 6, "only that group was asked twice");
  assert.equal(r.v.passed, false);
  assert.equal(r.v.results.filter((x) => x.status === "met").length, 31);
  assert.match(r.v.couldNotRun ?? "", /^8 of 39 requirements could not be checked: claude-code gave no answer within 15 minutes, twice$/);
  assert.equal(r.kept.at(-1)?.criteria.length, 31, "what the other groups found is kept");
  // Carried on: only the eight are asked for, and the answers together make the pass.
  const again = await check(39, (ids) => ids.map(met), r.kept.at(-1));
  assert.deepEqual(again.asked, [["AC9", "AC10", "AC11", "AC12", "AC13", "AC14", "AC15", "AC16"]]);
  assert.equal(again.v.passed, true);
});

test("inside a group only what has no answer is asked again; a reply speaks only for what it was asked; what was seen failing is not asked again", async () => {
  const r = await check(3, (ids, call) => (call === 1 ? [met("AC1"), { id: "AC2", status: "unmet", summary: "broken", evidence: [seen] }, { id: "AC3", status: "met", summary: "trust me", evidence: [] }] : [met("AC2"), met("AC3")]));
  assert.deepEqual(r.asked, [["AC1", "AC2", "AC3"], ["AC3"]]);
  assert.deepEqual(r.v.unmet.map((u) => u.id), ["AC2"], "the second reply was not asked about AC2");
  assert.equal(r.v.couldNotRun, null, "something was seen failing: the project did not pass");
  assert.equal(seenFailing(r.v.unmet[0] as (typeof r.v.unmet)[number]), true);
});

test("a provider that does not answer at all is not asked for the other groups", async () => {
  const r = await check(39, () => new InternalError("signed out"));
  assert.equal(r.asked.length, 2);
  assert.equal(r.v.couldNotRun, "signed out");
});

test("blocked, missing and evidence-free are no pass and no failure; one seen failing is a failure", () => {
  const criteria: Criterion[] = ["AC1", "AC2"].map((id) => ({ id, text: id, source: "prd" }));
  const judge = (...c: object[]) => evaluateEvidence(criteria, { criteria: c, notes: "" } as unknown as ApplicationReport);
  for (const second of [[], [{ id: "AC2", status: "blocked", summary: "b", evidence: [] }], [{ id: "AC2", status: "met", summary: "m", evidence: [] }]]) {
    const v = judge(met("AC1"), ...second);
    assert.equal(v.passed, false);
    assert.equal(v.couldNotRun, "1 of 2 requirements could not be checked");
  }
  assert.equal(judge({ id: "AC1", status: "unmet", summary: "u", evidence: [] }).couldNotRun, null);
});

test("a requirement answered twice with different verdicts has no answer; one that was left out or invented changes nothing", async () => {
  const unmet = (id: string) => ({ id, status: "unmet", summary: "broken", evidence: [seen] });
  const r = await check(2, (ids, call) => (call === 1 ? [unmet("AC1"), met("AC1"), met("AC2"), met("AC9")] : [unmet("AC1"), met("AC1")]));
  assert.deepEqual(r.asked, [["AC1", "AC2"], ["AC1"]], "asked again");
  assert.equal(r.v.passed, false);
  assert.equal(r.v.couldNotRun, "1 of 2 requirements could not be checked");
  assert.equal((await check(2, () => [met("AC1"), met("AC1"), met("AC2")])).v.passed, true, "the same answer twice is one answer");
});

test("two requirements of the spec with one number are two requirements, also in different groups", async () => {
  const spec = `R1. A rule of the spec itself.\n${Array.from({ length: 9 }, (_, n) => `S${String(n + 1)}. Point ${String(n + 1)}.`).join("\n")}\nR1. What the red team asked for.\nS1. Point 1.`;
  const criteria = collectCriteria({ ...samplePrd(), acceptanceCriteria: [] }, spec);
  assert.equal(criteria.length, 11, "a line that stands there twice is one");
  assert.equal(new Set(criteria.map((c) => c.id)).size, 11);
  const only = (n: number) => evaluateEvidence(criteria, { criteria: criteria.filter((_, i) => i !== n).map((c) => met(c.id)), notes: "" } as unknown as ApplicationReport);
  assert.ok(criteria.every((_, n) => !only(n).passed), "each needs its own answer");
});

test("each group finds the project as it was built, and is told that its copy was used before", async () => {
  const did: string[] = [];
  const call: TextCall = (provider, req) => {
    did.push(/used this copy before you/.test(req.prompt) ? "told" : "first");
    return Promise.resolve({ provider, durationMs: 1, outcome: { ok: true, text: JSON.stringify({ criteria: askedFor(req.prompt).map(met) }), failure: null } });
  };
  const prd = { ...samplePrd(), acceptanceCriteria: Array.from({ length: 17 }, (_, n) => `requirement ${String(n + 1)}`) };
  await runApplicationAgent({ repoDir: "/nowhere", prd, specMarkdown: "", prdPath: "p", specPath: "s", contextPath: "c", provider: "claude-code", textCall: call, events: new MemoryEventSink(), timeoutMs: 900_000, sandboxFactory: () => Promise.resolve({ dir: "/x", restore: () => Promise.resolve(void did.push("put back")), cleanup: () => Promise.resolve() }) });
  assert.deepEqual(did, ["first", "put back", "told", "put back", "told"]);
});

// ---- the whole run, its status, and carrying it on in a terminal ----

const RUN = "5d5d5d5d-5d5d-4d5d-8d5d-5d5d5d5d5d5d";
const SUITE = await fakeSuite();
const CONFIG = OsaConfig.parse({ providers: { pair: ["codex-cli", "claude-code"] }, agents: { application: true }, memory: { global: { capture: false, reuse: { enabled: false } } }, tests: { command: [...SUITE.argv] } });

async function builtUnchecked() {
  const repo = await tempGitRepo();
  const w = new FakeWorld(repo, RUN);
  const runsDir = join(repo, ".osa", "runs");
  const base = fakeModel({ prd: samplePrd({ risky: false }), spec: FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2", "=== TOTAL_PHASES ===\n1") });
  const asked: string[][] = [];
  let answers: (ids: string[]) => object[] | null = () => null;
  const call: TextCall = async (provider, req, purpose) => {
    if (purpose !== "application") return base.call(provider, req, purpose);
    const ids = askedFor(req.prompt);
    asked.push(ids);
    const a = answers(ids);
    return { provider, durationMs: 1, outcome: a === null ? slow : { ok: true, text: JSON.stringify({ criteria: a }), failure: null } };
  };
  const pipeline = w.deps(CONFIG, "", { textCall: call, gateIo: gate() });
  const first: OsaRunReport = await runForeground({ runsDir, runId: RUN, pid: process.pid, host: hostname(), pollIntervalMs: 500, err: { write: () => undefined }, now: () => new Date(), run: () => runOsaCommand(opts(repo), pipeline) });
  const harnessify = async (...argv: string[]): Promise<{ code: number; text: string }> => {
    let text = "";
    const io = { write: (s: string) => void (text += s) };
    const h = { runsDir, now: () => Date.now(), out: io, err: io, resume: (id: string, o: { acceptRisky: boolean }) => defaultResume(repo, runsDir, id, o, io, { pipeline }) } as unknown as HarnessifyDeps;
    return { code: await runHarnessify(argv, h), text };
  };
  return { repo, w, first, asked, harnessify, answerWith: (a: typeof answers) => void (answers = a) };
}

test("a run whose final check got no answer: report, summary, status and chat say so, and `resume` makes only that check, as often as it takes", { timeout: 360_000 }, async () => {
  const t = await builtUnchecked();
  assert.equal(t.first.exit_code, ExitCode.APPLICATION_CHECK_FAILED);
  const summary = await readFile(join(t.repo, t.first.summary_path ?? ""), "utf8");
  const status = await t.harnessify("status", RUN);
  const chat = await stoppedMessage(t.repo, join(t.repo, ".osa"), RUN, t.first);
  const shown = renderOsaRunReport(t.first);
  for (const [where, text] of Object.entries({ summary, status: status.text, chat, shown })) {
    assert.match(text, /final check[^\n]*could not be carried out|FINAL CHECK COULD NOT BE CARRIED OUT/, where);
    assert.doesNotMatch(text, /did not pass|FAILED|failed/, where);
  }
  assert.match(status.text, new RegExp(`next: harnessify resume ${RUN}`));

  // Carried on, it gets through in part: that is still no pass, and still can be carried on.
  const turns = t.w.log.length;
  t.answerWith((ids) => ids.slice(0, 1).map(met).concat(ids.slice(1).map((id) => ({ id, status: "blocked", summary: "no", evidence: [] })) as never));
  const all = t.asked[0] ?? [];
  const before = t.asked.length;
  const half = await t.harnessify("resume", RUN);
  assert.equal(half.code, 1);
  assert.doesNotMatch(half.text, /no spec to carry on from/);
  assert.deepEqual(t.asked[before], all);
  const status2 = await t.harnessify("status", RUN);
  assert.match(status2.text, /status: built, but the final check could not be carried out/);

  const kept = new Set(all);
  for (const ids of t.asked.slice(before)) kept.delete(ids[0] as string);
  t.answerWith((ids) => ids.map(met));
  const calls = t.asked.length;
  const done = await t.harnessify("resume", RUN);
  assert.equal(done.code, 0, done.text);
  assert.deepEqual(t.asked.slice(calls), kept.size === 0 ? [] : [[...kept]], "only what had no answer was asked");
  assert.equal(t.w.log.length, turns, "no builder worked again");
});

test("a project that is not as the run left it is told, and is checked whole", { timeout: 360_000 }, async () => {
  const t = await builtUnchecked();
  t.answerWith((ids) => (ids.length > 1 ? [met(ids[0] as string)] : []));
  await t.harnessify("resume", RUN);
  await writeFile(join(t.repo, "mine.txt"), "changed by a person\n");
  execFileSync("git", ["add", "mine.txt"], { cwd: t.repo });
  execFileSync("git", ["commit", "-qm", "mine"], { cwd: t.repo });
  await writeFile(join(t.repo, "loose.txt"), "not saved\n");
  t.answerWith((ids) => ids.map(met));
  const calls = t.asked.length;
  const done = await t.harnessify("resume", RUN);
  assert.match(done.text, /The project is not as this run left it/);
  assert.match(done.text, /not saved in git/);
  assert.deepEqual(t.asked.slice(calls), [t.asked[0]], "no earlier answer counts for another project");
});

test("a file saved while the check runs is not in the copy it tries, so what it found does not count for that file", { timeout: 360_000 }, async () => {
  const t = await builtUnchecked();
  let saved = false;
  t.answerWith((ids) => {
    if (!saved) {
      writeFileSync(join(t.repo, "mine.txt"), "changed by a person\n");
      execFileSync("git", ["add", "mine.txt"], { cwd: t.repo });
      execFileSync("git", ["commit", "-qm", "mine"], { cwd: t.repo });
      saved = true;
    }
    return ids.length > 1 ? [met(ids[0] as string)] : [];
  });
  await t.harnessify("resume", RUN);
  t.answerWith((ids) => ids.map(met));
  const calls = t.asked.length;
  const done = await t.harnessify("resume", RUN);
  assert.match(done.text, /The project is not as this run left it/);
  assert.deepEqual(t.asked.slice(calls), [t.asked[0]], "every requirement is asked again");
  assert.equal(done.code, 0, done.text);
});
