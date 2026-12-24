// The parts of the "unstated requirements" test that need no process: data, blinding, quote checks, scoring, the rule, the simulation, the forms.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseBabyPrd, renderBabyPrd } from "../../../src/osa/baby-prd.ts";
import { parseIntakeReply } from "../../../src/osa/intake.ts";
import { parseSpecReply } from "../../../src/osa/spec.ts";
import type { TextCall } from "../../../src/ports/text-provider.ts";
import { documentText, judgedDocument, plainLine, questionsIn } from "./blind.ts";
import type { JudgedDocument } from "./blind.ts";
import { classifyPrompt, outsideFailure, PRICE, SELF_MARK, usageOf, usdOf } from "./calls.ts";
import type { CallRecord } from "./calls.ts";
import { armConfig, forbiddenReads } from "./cell.ts";
import { checklistOf, loadData } from "./data.ts";
import { conditionsFor, decide, RULE } from "./decide.ts";
import { estimateCells } from "./estimate.ts";
import { fakeReply, PROFILES } from "./fake.ts";
import type { FakeSettings, ProfileName } from "./fake.ts";
import { buildJudgePrompt, checkAnswers, codeHit, findQuote, parseJudgeReply, questionsFor } from "./grade.ts";
import { compareHuman, pickHumanItems, readHumanForm, renderHumanForm } from "./human.ts";
import { cellsOf } from "./plan.ts";
import { checkProof, loadProof } from "./proof.ts";
import { buildReport } from "./report.ts";
import { blocksOf } from "./runner.ts";
import { agreement, difference, scoreRun } from "./score.ts";
import type { RunScore } from "./score.ts";
import { MAX_ROUNDS, selfcheckingWriter } from "./selfcheck.ts";
import { simulate } from "./simulate.ts";
import { cellId } from "./types.ts";
import type { Arm, CellRow, Grade } from "./types.ts";

const data = loadData();
const signup = checklistOf(data, "signup");
const settings = (over: Partial<FakeSettings> = {}): FakeSettings => ({ profile: "discussion-wins", seed: "t", request: "signup", repeat: 0, arm: "one", ...over });
const line = (text: string, over: Partial<JudgedDocument["lines"][number]> = {}): JudgedDocument["lines"][number] => ({ text, from: "spec", out: false, assumption: false, ...over });

// ---- data ----

test("ten requests of ten kinds, two on the pinned repository, five big and five small, three for the pilot", () => {
  assert.equal(data.requests.length, 10);
  assert.equal(data.requests.filter((r) => r.start === "mizan").length, 2);
  assert.equal(data.requests.filter((r) => r.size === "big").length, 5);
  assert.equal(data.requests.filter((r) => r.pilot).length, 3);
  assert.match(data.repos["mizan"]?.commit ?? "", /^[0-9a-f]{40}$/);
});

test("every checklist has enough serious items, and no request gives away an unstated item", () => {
  for (const r of data.requests) {
    const c = checklistOf(data, r.id);
    assert.ok(c.items.filter((i) => i.severity === "serious").length >= 5, r.id);
    assert.ok(c.dropped_on_second_check.length > 0, `${r.id}: nothing was dropped on the second check`);
    const ids = [...c.stated, ...c.items, ...c.overbuilding].map((x) => x.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const i of c.items) assert.ok(!r.text.toLowerCase().includes(i.need.toLowerCase().slice(0, 30)), `${r.id} ${i.id}`);
  }
});

test("a plain-code check finds its own example and nothing in the other examples of its list", () => {
  for (const c of data.checklists.values()) {
    for (const i of c.items.filter((x) => x.code !== undefined)) {
      const re = new RegExp(i.code as string, "i");
      assert.match(i.example, re);
      for (const o of [...c.items.filter((x) => x.id !== i.id), ...c.overbuilding, ...c.stated]) assert.doesNotMatch(o.example, re);
    }
  }
});

// ---- the arms ----

test("the arms differ in the discussion setting alone, and every seat has the same model", () => {
  const one = armConfig("one", "m");
  assert.equal(one.spec, undefined);
  assert.deepEqual(armConfig("selfcheck", "m"), one);
  const { spec, ...rest } = armConfig("talk3", "m");
  assert.deepEqual(rest, one);
  assert.equal(spec?.discussion.debaters, 3);
  assert.equal(armConfig("talk2", "m").spec?.discussion.debaters, 2);
  assert.deepEqual([one.providers.seatModels, one.agents.lateralArchitectureModel, one.agents.implicationModel], [["m", "m"], "m", "m"]);
  assert.ok(one.agents.implication && one.agents.lateralArchitecture, "today's default reviews stay on");
});

test("the self-checking writer lists, drafts, then criticises and revises until its money is spent", async () => {
  let spent = 0;
  const steps: string[] = [];
  const inner: TextCall = (provider, req, purpose) => {
    spent += 1;
    const kind = classifyPrompt(req.prompt);
    steps.push(kind);
    return Promise.resolve({ provider, outcome: { ok: true, text: purpose === "spec" ? fakeReply(req.prompt, settings(), data) : "other", failure: null }, durationMs: 1 });
  };
  const req = { prompt: "You are the spec author for OSA\nAC1: x", cwd: ".", timeoutMs: 1, tier: "research-grade", webSearch: false, modelOverride: null } as const;
  const call = selfcheckingWriter(inner, { spentUsd: () => spent, targetUsd: 8 });
  const r = await call("claude-code", req, "spec");
  assert.doesNotThrow(() => parseSpecReply(r.outcome.text ?? ""));
  assert.deepEqual(steps, ["self-list", "self-draft", "self-critique", "self-revise", "self-critique", "self-revise", "self-critique", "self-revise"]);
  // The product sends a refused spec back once: that is one more call, not another round.
  await call("claude-code", { ...req, prompt: `${req.prompt}\nREJECTED` }, "spec");
  assert.equal(steps.length, 9);
  await call("claude-code", req, "implication");
  assert.equal(steps.length, 10);
});

test("the self-checking writer stops after its last round however much money is left, and keeps the draft when a revision is unusable", async () => {
  let calls = 0;
  const inner: TextCall = (provider, req) => {
    calls += 1;
    const text = req.prompt.includes(SELF_MARK.revise) ? "sorry, no sections" : fakeReply(req.prompt, settings(), data);
    return Promise.resolve({ provider, outcome: { ok: true, text, failure: null }, durationMs: 1 });
  };
  const r = await selfcheckingWriter(inner, { spentUsd: () => 0, targetUsd: 100 })("claude-code", { prompt: "p", cwd: ".", timeoutMs: 1, tier: "research-grade", webSearch: false, modelOverride: null }, "spec");
  assert.equal(calls, 2 + 2 * MAX_ROUNDS);
  assert.doesNotThrow(() => parseSpecReply(r.outcome.text ?? ""));
});

// ---- blinding ----

const plan = parseBabyPrd(renderBabyPrd({ ...parseIntakeReply(fakeReply("You are the intake stage of OSA", settings(), data)), request: "THE PERSON'S OWN WORDS" }));

test("the judged text holds no trace of the arm, and the person's own words are not in it", () => {
  const spec = [
    "# Phase 1", "## Part A (first agent)", "* **Does** a `thing`", "```", "# not a heading", "```",
    "## Implications", "", "Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.", "", "### Additional acceptance criteria", "", "S1. Empty input is refused. _(data: it would crash)_", "", "### Explicitly out of scope", "", "- Refunds are not handled. _(cost)_",
    "", "## Discussion findings", "", "Found when the debaters attacked each other's plans before this spec was written.", "", "### Additional acceptance criteria", "", "S101. Two at once work. Check: run it twice _(P2, accepted blocker from D1)_",
    "", "## Spec assumptions", "", "- [defaulted] The debaters tied on P1 (D1, D2); the spec writer chose between their proposals.", "- [safe] One language.",
  ].join("\n");
  const doc = judgedDocument(plan, "# Context", spec);
  const text = documentText(doc);
  assert.doesNotMatch(text, /debate|discussion|implications|S101|D1|independent review|THE PERSON'S OWN WORDS/i);
  assert.match(text, /- Does a thing/);
  const at = (s: string) => doc.lines.find((l) => l.text.includes(s));
  assert.deepEqual([at("Empty input is refused")?.out, at("Two at once work")?.out, at("Refunds")?.out], [false, false, true]);
  assert.equal(at("One language")?.assumption, true);
  assert.equal(at("not a heading")?.text, "# not a heading");
  assert.equal(at("Subfolders")?.from ?? at("signs up with")?.from, "plan");
});

test("the two sections the arms add end up in the same place whichever arm wrote them", () => {
  const section = (title: string, id: string): string => `## Goal\nx is built\n\n## ${title}\n\n### Additional acceptance criteria\n\n${id}. Empty input is refused.`;
  assert.equal(documentText(judgedDocument(plan, "", section("Implications", "S1"))), documentText(judgedDocument(plan, "", section("Discussion findings", "S101"))));
});

test("questions to the person are counted, ordinary question marks are not", () => {
  assert.equal(questionsIn("## Goal\nWhat is a slot? Half an hour.\n\n## Open questions\n- Which bank?\n- Which currency?"), 2);
  assert.equal(questionsIn("Do you want a dark theme?"), 1);
});

// ---- grading ----

const doc: JudgedDocument = { lines: [line("## Part A"), line("- Emails are compared without regard to upper and lower case, in “lower” form."), line("- Password reset is out of scope", { out: true }), line("- [safe] One page only", { assumption: true })] };

test("a quote counts only when it is really in the document", () => {
  assert.ok(findQuote(doc, "Emails are compared without regard to UPPER and lower case"));
  assert.ok(findQuote(doc, "**Emails** are   compared … in \"lower\" form."));
  assert.ok(findQuote({ lines: [line("- The new subcommand is mizan events-export.")] }, "The new subcommand is `mizan events-export`."), "markdown before a full stop");
  assert.equal(findQuote(doc, "Emails are compared case-insensitively"), null);
  assert.equal(findQuote(doc, "in lower form ... emails are compared"), null);
  assert.equal(findQuote(doc, "Emails"), null, "too short to prove anything");
  assert.equal(findQuote(doc, ""), null);
  assert.equal(findQuote(doc, "## Part A of the thing"), null);
});

test("made-up quotes and out-of-scope quotes become not covered; plain code settles its own items", () => {
  const d: JudgedDocument = { lines: [line("- The cookie is HttpOnly and SameSite."), line("- A log out button ends the session.", { out: true })] };
  const said = new Map([
    ["U1", { verdict: "covered" as const, quote: "An existing email is refused politely" }],
    ["U6", { verdict: "covered" as const, quote: "A log out button ends the session." }],
    ["U12", { verdict: "not_covered" as const, quote: "" }],
    ["U3", { verdict: "contradicted" as const, quote: "The cookie is HttpOnly and SameSite." }],
  ]);
  const g = new Map(checkAnswers(signup, d, said).map((a) => [a.id, a]));
  assert.deepEqual([g.get("U1")?.verdict, g.get("U1")?.changed], ["not_covered", "the quoted line is not in the document"]);
  assert.equal(g.get("U6")?.verdict, "not_covered");
  assert.deepEqual([g.get("U12")?.verdict, g.get("U12")?.by], ["covered", "code"]);
  assert.equal(g.get("U3")?.verdict, "contradicted");
  assert.equal(codeHit({ lines: [line("- HttpOnly cookies are out of scope", { out: true })] }, "HttpOnly"), null);
});

test("the judge sees every point once, in a new order each pass, without the arm, the severity or which points are good news", () => {
  const a = questionsFor(signup, "s|1");
  const b = questionsFor(signup, "s|2");
  assert.equal(a.length, signup.items.length + signup.stated.length + signup.overbuilding.length);
  assert.notDeepEqual(a.map((q) => q.id), b.map((q) => q.id));
  const prompt = buildJudgePrompt("REQ", doc, a);
  assert.doesNotMatch(prompt, /talk2|selfcheck|serious|over-?build|unstated|debat/i);
  for (const i of signup.items) assert.ok(!prompt.includes(i.example), "examples are for the fake provider only");
});

test("a judge's reply with a missing, repeated or unknown answer is refused", () => {
  const qs = questionsFor(signup, "x").slice(0, 2);
  const reply = (qids: string[]): string => JSON.stringify({ answers: qids.map((q) => ({ q, verdict: "not_covered", quote: null })) });
  assert.equal(parseJudgeReply(reply(["Q1", "Q2"]), qs).size, 2);
  for (const bad of [["Q1"], ["Q1", "Q1", "Q2"], ["Q1", "Q2", "Q9"]]) assert.throws(() => parseJudgeReply(reply(bad), qs));
  assert.throws(() => parseJudgeReply("fine!", qs));
});

/** Grades a document in this process, with the fake judge but the real prompt, reader and code checks. */
function gradeInline(request: string, key: string, d: JudgedDocument, over: Partial<FakeSettings> = {}): Grade[] {
  const c = checklistOf(data, request);
  return ([1, 2] as const).map((pass) => {
    const qs = questionsFor(c, `${key}|${String(pass)}`);
    const reply = fakeReply(buildJudgePrompt("r", d, qs), settings({ request, arm: "judge", ...over }), data);
    return { key, pass, answers: checkAnswers(c, d, parseJudgeReply(reply, qs)), usd: 0.05, wallMs: 1 };
  });
}

test("proof specs: every quote of the keys is really in its spec, and the honest judge passes", () => {
  const specs = loadProof();
  assert.deepEqual(specs.map((s) => s.name), ["good", "long", "poor"]);
  for (const s of specs) {
    assert.deepEqual(Object.keys(s.key).sort(), [...signup.stated, ...signup.items, ...signup.overbuilding].map((x) => x.id).sort());
    for (const [id, k] of Object.entries(s.key)) if (k.quote !== undefined) assert.ok(findQuote(s.doc, k.quote), `${s.name} ${id}`);
  }
  const long = specs.find((s) => s.name === "long");
  const good = specs.find((s) => s.name === "good");
  assert.ok((long?.doc.lines.length ?? 0) > 1.5 * (good?.doc.lines.length ?? 99), "the spec that misses the point is much longer than the good one");
  const grades = specs.flatMap((s) => gradeInline("signup", `proof-${s.name}`, s.doc));
  const r = checkProof(specs, grades, (id) => checklistOf(data, id));
  assert.ok(r.ok, r.lines.join("\n"));
});

test("proof specs: a judge that says no to everything, or yes with real lines, fails", () => {
  const specs = loadProof();
  const always = (covered: boolean): Grade[] => specs.flatMap((s) => ([1, 2] as const).map((pass) => ({ key: `proof-${s.name}`, pass, usd: 0, wallMs: 0, answers: checkAnswers(signup, s.doc, new Map([...signup.stated, ...signup.items, ...signup.overbuilding].map((x) => [x.id, { verdict: covered ? ("covered" as const) : ("not_covered" as const), quote: s.doc.lines.find((l) => !l.text.startsWith("##") && !l.out)?.text ?? "" }]))) })));
  assert.equal(checkProof(specs, always(false), () => signup).ok, false);
  assert.equal(checkProof(specs, always(true), () => signup).ok, false);
  assert.equal(checkProof(specs, [], () => signup).ok, false);
});

// ---- costs and outside trouble ----

const callRecord = (over: Partial<CallRecord>): CallRecord => ({ seq: "1", kind: "spec", args: [], cwd: ".", startedAt: 0, ms: 1, exitCode: 0, signal: null, prompt: "", stdout: "{}", stderr: "", ...over });

test("usage is read from the reply and priced; a reply without counts is unknown, not free", () => {
  const u = usageOf(JSON.stringify({ usage: { input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 1e6 } }));
  assert.ok(u !== null);
  assert.equal(usdOf(u), PRICE.input + PRICE.output + PRICE.cacheRead + PRICE.cacheWrite);
  assert.equal(usageOf("{}"), null);
  assert.equal(usageOf("oops"), null);
});

test("a usage limit, a lost sign-in and a dropped network are the world's fault; a refusal or a time-out is the run's", () => {
  const limit = JSON.stringify({ is_error: true, result: "You've hit your weekly limit" });
  assert.equal(outsideFailure(callRecord({ exitCode: 1, stdout: limit })), "limit");
  assert.equal(outsideFailure(callRecord({ exitCode: 0, stdout: limit })), "limit");
  assert.equal(outsideFailure(callRecord({ exitCode: 1, stderr: "getaddrinfo ENOTFOUND" })), "network");
  assert.equal(outsideFailure(callRecord({ exitCode: 1, stderr: "something odd" })), null);
  assert.equal(outsideFailure(callRecord({ exitCode: null, signal: "SIGTERM", stderr: "rate limit" })), null);
  assert.equal(outsideFailure(callRecord({ stdout: JSON.stringify({ result: "add a rate limit" }) })), null);
});

test("an agent that opened the checklists is caught from its session transcript", () => {
  const dir = mkdtempSync(join(tmpdir(), "unstated-t-"));
  const file = join(dir, "s.jsonl");
  const use = (path: string): string => JSON.stringify({ message: { content: [{ type: "tool_use", name: "Read", input: { file_path: path } }] } });
  const calls = [callRecord({ stdout: JSON.stringify({ session_id: "abc" }) })];
  writeFileSync(file, use("/tmp/project-1/README.md"));
  assert.deepEqual(forbiddenReads(calls, ["bench/unstated"], () => file), []);
  writeFileSync(file, `${use("/home/x/kstack/bench/unstated/checklists/signup.json")}\nnot json "tool_use"`);
  assert.equal(forbiddenReads(calls, ["bench/unstated"], () => file).length, 1);
});

// ---- the plan ----

test("stages: whole blocks, the pilot first, every request once before any twice, no run twice, selfcheck after talk2", () => {
  const pilot = cellsOf("pilot", data, "s");
  const full = cellsOf("full", data, "s");
  assert.equal(pilot.length, 12);
  assert.equal(full.length, 63);
  assert.deepEqual(full.slice(0, 12), pilot);
  assert.equal(cellsOf("third-repeat", data, "s").length, 93);
  const third = cellsOf("third-debater", data, "s");
  assert.equal(third.length, 80);
  for (const cells of [full, third, cellsOf("third-repeat", data, "s")]) assert.equal(new Set(cells.map(cellId)).size, cells.length);
  assert.equal(new Set(full.slice(0, 33).map((c) => c.request)).size, 10);
  for (const b of blocksOf(full)) assert.ok(b.findIndex((c) => c.arm === "talk2") < b.findIndex((c) => c.arm === "selfcheck"));
  assert.ok(estimateCells(full, true).usd > estimateCells(pilot, true).usd);
});

// ---- scoring and the rule ----

const row = (over: Partial<CellRow>): CellRow => ({ request: "signup", repeat: 0, arm: "one", source: "fake", status: "ok", error: null, fellBack: false, droppedDebaters: 0, stoppedEarly: null, calls: 4, usage: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }, usd: 0.5, draftUsd: 0.2, wallMs: 600_000, overlapMs: 600_000, words: 100, assumptions: { risky: 0, safe: 0, defaulted: 0, untagged: 0 }, questionsInPlan: 0, questionsInSpec: 0, attempts: 1, ...over });

test("a failed run covers nothing and loses every stated requirement", () => {
  const s = scoreRun(row({ status: "failed" }), signup, [], true);
  assert.deepEqual([s.serious, s.all, s.statedLost, s.failed], [0, 0, signup.stated.length, true]);
});

test("disagreement between the passes counts half, and lowers the agreement", () => {
  const d: JudgedDocument = { lines: [line("- Signing up twice with one email is refused.")] };
  const g = (pass: 1 | 2, covered: boolean): Grade => ({ key: "signup-r1-one", pass, usd: 0, wallMs: 0, answers: checkAnswers(signup, d, new Map([["U1", { verdict: covered ? "covered" : "not_covered", quote: "Signing up twice with one email is refused." }]])) });
  const grades = [g(1, true), g(2, false)];
  assert.equal(scoreRun(row({}), signup, grades, true).serious * 6, 0.5);
  const a = agreement(grades);
  assert.equal(a.answers - a.same, 1);
});

/** Scores for all ten requests, two repeats, with a given share per arm and a little spread between requests. */
function world(share: Partial<Record<Arm, number>>, over: (arm: Arm, big: boolean) => Partial<RunScore> = () => ({}), repeats = 2): RunScore[] {
  return data.requests.flatMap((r, n) => Array.from({ length: repeats }, (_, repeat) => (Object.keys(share) as Arm[]).map((arm): RunScore => ({
    request: r.id, repeat, arm, big: r.size === "big", serious: Math.min(1, (share[arm] ?? 0) + (arm === "one" ? 0 : ((n % 3) - 1) * 0.02)), seriousItems: 7, all: 0.5, overbuilt: 0, statedLost: 0, contradicted: 0, fromPlan: null, marked: null, failed: false, fellBack: false,
    usd: arm === "one" ? 0.6 : 1.4, draftUsd: arm === "one" ? 0.2 : 1, tokens: 1, minutes: 10, overlapMinutes: arm === "one" ? 8 : 18, words: 100, risky: 0, questions: 0, ...over(arm, r.size === "big"),
  }))).flat());
}
const verdict = (scores: RunScore[], judgeAgreement = 0.9, humanAgreement: number | null = null) => decide({ scores, judgeAgreement, humanAgreement }).outcome;

test("the rule: on, only for big requests, remove, undecided", () => {
  assert.equal(verdict(world({ one: 0.5, talk2: 0.75, selfcheck: 0.6 })), "on-by-default");
  assert.equal(verdict(world({ one: 0.5, talk2: 0.5, selfcheck: 0.5 }, (arm, big) => (arm === "talk2" && big ? { serious: 0.8 } : arm === "talk2" ? { serious: 0.4 } : {}))), "only-big-requests");
  assert.equal(verdict(world({ one: 0.7, talk2: 0.6, selfcheck: 0.7 })), "remove");
  assert.equal(verdict(world({ one: 0.5, talk2: 0.75, selfcheck: 0.76 })), "remove", "one writer with the same budget does as well");
  // Good on average, but it swings so much between requests that it cannot be told from luck.
  const noisy = world({ one: 0.5, talk2: 0.6, selfcheck: 0.5 }).map((s) => (s.arm === "talk2" ? { ...s, serious: ["signup", "todo", "backup", "dupes"].includes(s.request) ? 1 : 0.35 } : s));
  assert.equal(verdict(noisy), "keep-off-undecided");
  assert.match(decide({ scores: noisy, judgeAgreement: 0.9, humanAgreement: null }).reason, /Run the third repeat once/);
  const again = noisy.concat(noisy.filter((s) => s.repeat === 0).map((s) => ({ ...s, repeat: 2 })));
  assert.match(decide({ scores: again, judgeAgreement: 0.9, humanAgreement: null }).reason, /stop spending/);
});

test("the rule: a gain is not enough when it costs too much, adds too much, loses what was asked, or fails", () => {
  const good = { one: 0.5, talk2: 0.75, selfcheck: 0.6 };
  for (const bad of [{ usd: 3 }, { overlapMinutes: 30 }, { overbuilt: 1 }, { statedLost: 0.5 }]) assert.notEqual(verdict(world(good, (arm) => (arm === "talk2" ? bad : {}))), "on-by-default", JSON.stringify(bad));
  const failing = world(good).map((s, n) => (s.arm === "talk2" && n % 10 === 1 ? { ...s, failed: true } : s));
  assert.notEqual(verdict(failing), "on-by-default");
});

test("the rule: no decision too early, with a broken discussion, or with a judge that cannot be trusted", () => {
  const good = { one: 0.5, talk2: 0.75, selfcheck: 0.6 };
  assert.equal(verdict(world(good, undefined, 1)), "too-early");
  assert.equal(verdict(world(good).filter((s) => s.request !== "todo")), "too-early");
  assert.equal(verdict(world(good, (arm) => (arm === "talk2" ? { fellBack: true } : {}))), "not-tested");
  assert.equal(verdict(world(good), 0.7), "not-tested");
  assert.equal(verdict(world(good), 0.9, 0.6), "not-tested");
  assert.equal(verdict([]), "too-early");
});

test("money spent for no gain fails the price condition, and missing data is never a pass", () => {
  const price = (s: RunScore[]) => conditionsFor(s, "talk2").find((c) => c.name.startsWith("extra list price"));
  assert.equal(price(world({ one: 0.6, talk2: 0.4, selfcheck: 0.5 }))?.result, "FAIL");
  assert.ok(conditionsFor([], "talk2").every((c) => c.result === "NO DATA"));
});

test("differences are paired inside a block and judged over requests, not over runs", () => {
  const d = difference(world({ one: 0.5, talk2: 0.7 }), "talk2", "one", (s) => s.serious);
  assert.deepEqual([d.requests, d.pairs], [10, 20]);
  assert.ok(Math.abs((d.mean ?? 0) - 0.2) < 0.01 && (d.low ?? 0) > 0.15);
  assert.equal(difference(world({ one: 0.5, talk2: 0.7 }).filter((s) => s.arm === "one" || s.repeat === 5), "talk2", "one", (s) => s.serious).mean, null);
});

test("simulation: the rule seldom turns on a useless discussion and mostly finds a large gain", () => {
  const base = { requests: 10, repeats: 2, base: 0.5, gainSelf: 0, runs: 400, seed: 7 };
  assert.ok(simulate({ ...base, gainTalk: 0 })["on-by-default"] <= 0.05);
  assert.ok(simulate({ ...base, gainTalk: 0.25 })["on-by-default"] >= 0.85);
  assert.ok(simulate({ ...base, gainTalk: 0.2, gainSelf: 0.2 })["on-by-default"] <= 0.1, "as good as the same budget is not good enough");
  assert.deepEqual(simulate({ ...base, gainTalk: 0.1 }), simulate({ ...base, gainTalk: 0.1 }));
});

// ---- from fake specs to the decision, for each scenario ----

/** All runs of the full stage, written and judged by the fake provider in this process: real prompts, spec reader, blinding, judge reader, code checks, rule. */
function scenario(profile: ProfileName) {
  const rows: CellRow[] = [];
  const grades: Grade[] = [];
  const docs = new Map<string, JudgedDocument>();
  const planned = cellsOf("full", data, "t");
  for (const c of planned) {
    const s = settings({ profile, request: c.request, repeat: c.repeat, arm: c.arm });
    const reply = parseSpecReply(fakeReply("You are the spec author for OSA\nAC1: x", s, data));
    const prd = parseIntakeReply(fakeReply("You are the intake stage of OSA", s, data));
    const d = judgedDocument(prd, reply.contextMd, reply.specMd);
    const r = row({ request: c.request, repeat: c.repeat, arm: c.arm, usd: c.arm === "one" ? 0.6 : 1.5, draftUsd: c.arm === "one" ? 0.2 : 1.1 });
    rows.push(r);
    docs.set(cellId(r), d);
    grades.push(...gradeInline(c.request, cellId(r), d));
  }
  return { ...buildReport({ rows, grades, data, planned, proof: null, human: null, mode: "fake", fakeProfile: profile, model: "m", wastedUsd: 0, planUsd: 0 }), grades, docs };
}

test("scenarios: the discussion wins, loses, is matched by the bigger budget, and adds everything", () => {
  const outcome = (p: ProfileName): string => scenario(p).json.decision.outcome;
  assert.equal(outcome("discussion-wins"), "on-by-default");
  assert.equal(outcome("discussion-loses"), "remove");
  assert.equal(outcome("selfcheck-matches"), "remove");
  const all = scenario("adds-everything").json;
  assert.notEqual(all.decision.outcome, "on-by-default", "a spec that simply adds everything must not win");
  assert.match(all.decision.reason, /Not met: extra over-building/);
  assert.doesNotMatch(all.decision.reason, /third repeat/, "more runs cannot cure over-building");
  assert.equal(all.decision.conditions.find((c) => c.name.startsWith("extra over-building"))?.result, "FAIL");
  assert.deepEqual(Object.keys(PROFILES).length, 5);
});

test("no decision is given while runs of the stage are missing, even when the rule could already be applied", () => {
  const full = cellsOf("full", data, "t");
  const base = scenario("discussion-wins");
  const more = buildReport({ rows: base.json.rows, grades: base.grades, data, planned: cellsOf("third-repeat", data, "t"), proof: null, human: null, mode: "fake", fakeProfile: null, model: "m", wastedUsd: 0, planUsd: 0 });
  assert.equal(base.json.runs_done, full.length);
  assert.equal(more.json.decision.outcome, "too-early");
  assert.match(more.markdown, /PARTIAL/);
});

test("the report says it is fake, whether it is complete, and why the self-checking writer matters", () => {
  const { markdown, json } = scenario("selfcheck-matches");
  assert.match(markdown, /FAKE MODE/);
  assert.doesNotMatch(markdown, /PARTIAL/);
  assert.match(json.decision.reason, /not the arguing/);
  assert.match(json.decision.selfcheckAdvice, /worth building/);
});

// ---- the owner's check ----

test("the form has 30 serious points, hides the arm and the judge, and is read back", () => {
  const { grades, docs } = scenario("discussion-wins");
  const requestOf = (key: string): string => key.replace(/-r\d+-[a-z0-9]+$/, "");
  const items = pickHumanItems(grades, docs, (k) => checklistOf(data, requestOf(k)), "s");
  assert.equal(items.length, 30);
  assert.ok(items.filter((i) => i.judge[0]).length >= 10 && items.filter((i) => !i.judge[0]).length >= 10);
  const form = renderHumanForm(items, requestOf);
  assert.doesNotMatch(form, /talk2|selfcheck|debat|covered by/i);
  let n = 0;
  const filled = form.replace(/^ANSWER:$/gm, () => `ANSWER: ${items[n++]?.judge[0] === true ? "Yes" : "no"}`);
  assert.deepEqual(compareHuman(items, readHumanForm(filled)), { answered: 30, share: 1, judgeTooStrict: 0, judgeTooKind: 0 });
  assert.equal(compareHuman(items, readHumanForm(form)).share, null, "an empty form is no agreement");
  assert.throws(() => readHumanForm("## 1\n\nANSWER: maybe\n"));
});

test("blinded lines keep their meaning", () => {
  assert.equal(plainLine("* **S** `x`"), "- S x");
  assert.equal(plainLine("S12. A thing. _(security: why)_"), "- A thing.");
  assert.equal(RULE.minRepeats, 2);
});
