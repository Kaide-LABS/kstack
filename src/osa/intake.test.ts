import { test } from "node:test";
import assert from "node:assert/strict";
import { InternalError, IntakeError } from "../domain/errors.ts";
import { MemoryEventSink } from "./events.ts";
import { ACCEPTANCE_CRITERIA_MAX, BabyPrdSchema, REQUEST_MAX_CHARS, requestCutMarker } from "../domain/intake.ts";
import { parseBabyPrd, renderBabyPrd } from "./baby-prd.ts";
import { buildIntakePrompt, extractJsonObject, extractLinks, requestCutNotice, requestCutOf, retryNoteFor, runIntake, verifiedQuotes, withRequest, withStatedRequirements } from "./intake.ts";
import { samplePrd, scriptedTextCall } from "./fixtures.test.ts";

const input = {
  prompt: "build a word counter, see https://example.org/spec",
  files: [{ path: "notes.md", content: "must run offline" }],
  memory: null,
  maxItems: 8,
};

function deps(call: ReturnType<typeof scriptedTextCall>["call"], events = new MemoryEventSink()) {
  return { textCall: call, provider: "claude-code" as const, cwd: "/tmp", timeoutMs: 1000, events };
}

test("buildIntakePrompt: what the person stated is a requirement, never an assumption, and an assumption may not contradict it (found by the live e2e run: a stated ASCII-only rule came back as the risky assumption 'includes Unicode letters', so --yes refused a fully specified request)", () => {
  const p = buildIntakePrompt({ ...input, memory: null });
  assert.match(p, /stated explicitly is a REQUIREMENT, not an assumption/);
  assert.match(p, /do NOT list it as an assumption/);
  assert.match(p, /Never write an assumption that contradicts or narrows what they stated/);
  assert.ok(p.indexOf("REQUIREMENT") < p.indexOf("JSON shape:"), "the rule is part of the rules, before the schema");
});

test("buildIntakePrompt forbids questions, defines safe/risky, inlines files, lists links and memory", () => {
  const p = buildIntakePrompt({ ...input, memory: "- prefers pnpm" });
  assert.match(p, /NEVER ask a question/);
  assert.match(p, /"safe"\s+= reversible/);
  assert.match(p, /"risky" = would change scope, architecture, data handling, cost, or security/);
  assert.match(p, /ATTACHED FILE: notes\.md/);
  assert.match(p, /must run offline/);
  assert.match(p, /LINKS PROVIDED[\s\S]*https:\/\/example\.org\/spec/);
  assert.match(p, /PROJECT MEMORY[\s\S]*prefers pnpm/);
});

const criteria = (n: number): string[] => Array.from({ length: n }, (_, i) => `Criterion number ${String(i + 1)} can be checked by running the tool.`);

test("the limit on acceptance criteria stays 40, and the FIRST intake prompt now states every limit (item 1 of the swarm-finish round: the model learned the 40 only from a rejection)", () => {
  assert.equal(ACCEPTANCE_CRITERIA_MAX, 40);
  assert.ok(BabyPrdSchema.safeParse({ ...samplePrd(), acceptanceCriteria: criteria(40) }).success);
  assert.ok(!BabyPrdSchema.safeParse({ ...samplePrd(), acceptanceCriteria: criteria(41) }).success, "the cap is not raised");
  const p = buildIntakePrompt(input);
  assert.match(p, /Hard limits/);
  assert.match(p, /"acceptanceCriteria": 1 to 40 items, each at most 500 characters/);
  assert.match(p, /merge related ones into one/);
  assert.match(p, /Never leave out a requirement the person stated/);
  assert.match(p, /ONE JSON object and nothing after it/);
  assert.doesNotMatch(p, /silently cut/);
  assert.match(p, /too many or too few items, or with a key that is not in the shape, is rejected; a text over its limit is cut to it, with a visible marker/);
  assert.ok(p.indexOf("Hard limits") < p.indexOf("JSON shape:"), "the limits come before the schema");
  assert.doesNotMatch(p, /YOUR PREVIOUS REPLY WAS REJECTED/);
});

test("extractJsonObject reads the first complete object when only prose follows, even prose with braces in it", () => {
  assert.deepEqual(extractJsonObject('{"a": 1}\nHope this helps! (note: {not json} here)'), { a: 1 });
  assert.deepEqual(extractJsonObject('{"a": "x } y"}\nThanks }'), { a: "x } y" });
  assert.deepEqual(extractJsonObject('{"a": 1}\n\nLet me know if you want changes.'), { a: 1 });
});

test("extractJsonObject refuses a reply with a second, different answer: an object or an array of objects (a list like [1, 2] is a citation)", () => {
  assert.throws(() => extractJsonObject('{"a": 1}\n{"b": 2}'), /more than one JSON value/);
  assert.throws(() => extractJsonObject('{"a": 1} and also {"b": 2}'), /more than one JSON value/);
  assert.throws(() => extractJsonObject('{"a": 1}\n[{"b": 2}]'), /more than one JSON value/);
  const F = "`".repeat(3);
  assert.throws(() => extractJsonObject(`${F}json\n{"a": 1}\n${F}\n${F}json\n{"b": 2}\n${F}`), /more than one JSON value/);
});

test("a reply with a valid PRD followed by prose is accepted by intake on the first attempt (the real 'Unexpected non-whitespace character after JSON' failure)", async () => {
  const reply = `${JSON.stringify(samplePrd())}\n\nI kept the criteria short. {Let me know} if you want more.`;
  const { call, requests } = scriptedTextCall([reply]);
  const r = await runIntake(input, deps(call));
  assert.equal(requests.length, 1);
  assert.equal(r.prd.acceptanceCriteria.length, samplePrd().acceptanceCriteria.length);
});

test("what the first prompt says about its limits is what intake does: a text that is too long is cut with a marker and accepted, one item too many is rejected", async () => {
  const long = { ...samplePrd(), problem: "p".repeat(5000) };
  const { call, requests } = scriptedTextCall([JSON.stringify(long)]);
  const r = await runIntake(input, deps(call));
  assert.equal(requests.length, 1, "not rejected");
  assert.equal(r.prd.problem.length, 1500);
  assert.doesNotMatch(r.prd.problem.slice(-20), /^p+$/, "the cut is marked");
  const many = JSON.stringify({ ...samplePrd(), acceptanceCriteria: criteria(41) });
  await assert.rejects(runIntake(input, deps(scriptedTextCall([many, many]).call)), IntakeError);
});

test("a valid PRD followed by citations, a checkbox or an empty list is accepted by intake in one call, as on main", async () => {
  for (const tail of ["\nSources: [1], [2].", "\n- [ ] please review", "\nAssumptions left out: []", "\nI left {} empty."]) {
    const { call, requests } = scriptedTextCall([JSON.stringify(samplePrd()) + tail]);
    await runIntake(input, deps(call));
    assert.equal(requests.length, 1, tail);
  }
});

test("a PRD followed by a second JSON object is not accepted: the retry note says so, and a clean second reply then passes", async () => {
  const { call, requests } = scriptedTextCall([`${JSON.stringify(samplePrd())}\n${JSON.stringify({ note: "extra" })}`, JSON.stringify(samplePrd())]);
  await runIntake(input, deps(call));
  assert.equal(requests.length, 2);
  assert.match(requests[1]?.req.prompt ?? "", /more than one JSON value/);
});

test("a shape failure of any kind names the exact rule: unknown key, too few tldr lines, too many scope items (the unexplained 2026-12-24 failure)", async () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ ...samplePrd(), surprise: 1 }, /"the reply"|the reply: these keys are not allowed: "surprise"/],
    [{ ...samplePrd(), tldr: ["one", "two"] }, /"tldr": at least 3 items, your reply had 2\./],
    [{ ...samplePrd(), inScope: Array.from({ length: 31 }, (_, i) => `item ${String(i)}`) }, /"inScope": at most 30 items, your reply had 31\./],
  ];
  for (const [reply, expected] of cases) {
    const bad = JSON.stringify(reply);
    const { call, requests } = scriptedTextCall([bad, bad]);
    await assert.rejects(runIntake(input, deps(call)), (e: unknown) => e instanceof IntakeError && expected.test(e.message) && /after 2 attempts/.test(e.message));
    assert.match(requests[1]?.req.prompt ?? "", expected, "the retry note names the rule too");
  }
});

test("quoteStatedRules: a stated rule that finds no room among the 40 criteria is named in a risky assumption, not dropped silently", async () => {
  const asked = "The tool must print the word count followed by a newline always.";
  const full = { ...samplePrd(), acceptanceCriteria: criteria(40) };
  const reply = { ...full, statedRequirements: ["must print the word count followed by a newline always"] };
  const { prd } = await runIntake({ prompt: asked, files: [], memory: null, maxItems: 8, quoteStatedRules: true }, deps(scriptedTextCall([JSON.stringify(reply)]).call));
  assert.equal(prd.acceptanceCriteria.length, 40);
  assert.ok(prd.assumptions.some((a) => a.risk === "risky" && /1 stated rule\(s\).*maximum of 40/.test(a.text)));
});

test("the re-ask after 41 or more criteria names the failed rule and says to merge into at most 40; a retry that obeys succeeds (the same mistake came back on the retry in real runs)", async () => {
  const { call, requests } = scriptedTextCall([JSON.stringify({ ...samplePrd(), acceptanceCriteria: criteria(47) }), JSON.stringify({ ...samplePrd(), acceptanceCriteria: criteria(38) })]);
  const r = await runIntake(input, deps(call));
  assert.equal(requests.length, 2);
  assert.equal(r.prd.acceptanceCriteria.length, 38);
  const second = requests[1]?.req.prompt ?? "";
  assert.match(second, /YOUR PREVIOUS REPLY WAS REJECTED/);
  assert.match(second, /<=40 items/, "the validation message is still quoted");
  assert.match(second, /The rule that failed: "acceptanceCriteria" may have at most 40 items, and your reply had 47\./);
  assert.match(second, /Merge related criteria into at most 40/);
  assert.match(second, /Do not drop requirements/);
  assert.doesNotMatch(requests[0]?.req.prompt ?? "", /YOUR PREVIOUS REPLY WAS REJECTED/);
});

test("retryNoteFor adds the criteria sentence only for a reply that really has more than 40; any other problem is quoted as it was", () => {
  const over = JSON.stringify({ ...samplePrd(), acceptanceCriteria: criteria(41) });
  assert.match(retryNoteFor("problem text", over), /^problem text\n\nThe rule that failed: "acceptanceCriteria" may have at most 40 items, and your reply had 41\./);
  assert.equal(retryNoteFor("problem text", JSON.stringify({ ...samplePrd(), acceptanceCriteria: criteria(40) })), "problem text");
  assert.equal(retryNoteFor("problem text", '{"tldr": []}'), "problem text");
  assert.equal(retryNoteFor("problem text", "not json"), "problem text");
});

test("two replies over the limit still fail with IntakeError naming the rule, and the second prompt carried the retry note naming the rule and the 60 criteria (the cap is not raised and nothing is dropped silently)", async () => {
  const bad = JSON.stringify({ ...samplePrd(), acceptanceCriteria: criteria(60) });
  const { call, requests } = scriptedTextCall([bad, bad]);
  await assert.rejects(runIntake(input, deps(call)), (e: unknown) => e instanceof IntakeError && /<=40 items/.test(e.message) && /acceptanceCriteria/.test(e.message));
  assert.equal(requests.length, 2);
  const second = requests[1]?.req.prompt ?? "";
  assert.match(second, /The rule that failed: "acceptanceCriteria" may have at most 40 items, and your reply had 60\./);
  assert.match(second, /Merge related criteria into at most 40/);
  assert.doesNotMatch(requests[0]?.req.prompt ?? "", /The rule that failed|Merge related criteria/);
});

test("extractLinks / extractJsonObject tolerate fences and surrounding prose", () => {
  assert.deepEqual(extractLinks("a https://x.io/a b https://x.io/a c http://y.io"), ["https://x.io/a", "http://y.io"]);
  assert.deepEqual(extractJsonObject('Sure!\n```json\n{"a":1}\n```'), { a: 1 });
  assert.throws(() => extractJsonObject("no json here"), IntakeError);
});

test("intake with missing info yields tagged assumptions and emits assumptions_generated (WS2.4 test 1)", async () => {
  const { call, requests } = scriptedTextCall([JSON.stringify(samplePrd({ risky: true }))]);
  const events = new MemoryEventSink();
  const r = await runIntake(input, deps(call, events));
  assert.ok(r.prd.assumptions.length >= 2);
  assert.ok(r.prd.assumptions.every((a) => a.risk === "safe" || a.risk === "risky"));
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.purpose, "intake");
  assert.equal(requests[0]?.req.webSearch, false);
  const ev = events.events.find((e) => e.event === "assumptions_generated");
  assert.equal(ev?.data["risky"], 1);
  assert.equal(ev?.data["safe"], 1);
});

test("runIntake truncates an over-long plan string with a marker, emits plan_truncated, and does not retry (AC1 plan side)", async () => {
  const prd = { ...samplePrd(), inScope: ["z".repeat(600), "Print a total"], researchPlan: { ...samplePrd().researchPlan, topic: "t".repeat(300) } };
  const { call, requests } = scriptedTextCall([JSON.stringify(prd)]);
  const events = new MemoryEventSink();
  const r = await runIntake(input, deps(call, events));
  assert.equal(requests.length, 1, "an over-long plan is clamped on the first attempt, no retry");
  assert.ok((r.prd.inScope[0] ?? "").length <= 400);
  assert.ok(r.prd.researchPlan.topic.length <= 200);
  assert.match(r.prd.inScope[0] ?? "", /\[OSA: truncated, the planner wrote 600 characters\]$/);
  assert.match(r.prd.researchPlan.topic, /\[OSA: truncated, the planner wrote 300 characters\]$/);
  const ev = events.events.find((e) => e.event === "plan_truncated");
  assert.ok(ev, "a plan_truncated event is emitted");
  const fields = ev?.data["fields"] as string[];
  assert.ok(fields.includes("inScope[0]"));
  assert.ok(fields.includes("researchPlan.topic"));
});

test("intake retries once with the validation errors quoted, then succeeds", async () => {
  const { call, requests } = scriptedTextCall(['{"tldr": []}', JSON.stringify(samplePrd())]);
  const r = await runIntake(input, deps(call));
  assert.equal(requests.length, 2);
  assert.match(requests[1]?.req.prompt ?? "", /YOUR PREVIOUS REPLY WAS REJECTED/);
  assert.equal(r.prd.researchPlan.topic, "Word counting CLI");
});

test("intake keeps structural faults as hard errors and retries exactly once", async () => {
  const cases: Array<[string, unknown]> = [
    ["missing problem", (() => { const p = { ...samplePrd() }; delete (p as { problem?: string }).problem; return p; })()],
    ["wrong tldr type", { ...samplePrd(), tldr: 123 }],
    ["over-long slug", { ...samplePrd(), researchPlan: { ...samplePrd().researchPlan, items: [{ ...samplePrd().researchPlan.items[0], slug: "s".repeat(80) }] } }],
    ["unknown module", { ...samplePrd(), researchPlan: { ...samplePrd().researchPlan, items: [{ ...samplePrd().researchPlan.items[0], modules: ["not-a-module"] }] } }],
  ];
  for (const [label, bad] of cases) {
    const { call, requests } = scriptedTextCall([JSON.stringify(bad), JSON.stringify(bad)]);
    await assert.rejects(runIntake(input, deps(call)), (error: unknown) => error instanceof IntakeError, label);
    assert.equal(requests.length, 2, `${label} should use the one structural retry`);
  }
});

test("intake fails loudly (IntakeError) after two bad replies, and on provider failure", async () => {
  await assert.rejects(runIntake(input, deps(scriptedTextCall(["nope", "still nope"]).call)), IntakeError);
  await assert.rejects(
    runIntake(input, deps(scriptedTextCall([new InternalError("boom")]).call)),
    (e: unknown) => e instanceof IntakeError && /boom/.test(e.message),
  );
});

test("the deterministic backstop upgrades a safe-tagged password assumption during intake", async () => {
  const prd = { ...samplePrd(), assumptions: [{ text: "Users log in with a password.", risk: "safe" as const }] };
  const r = await runIntake(input, deps(scriptedTextCall([JSON.stringify(prd)]).call));
  assert.equal(r.prd.assumptions[0]?.risk, "risky");
  assert.equal(r.upgraded.length, 1);
});

test("research items beyond research.maxItems are truncated and the truncation is recorded as an assumption", async () => {
  const base = samplePrd();
  const items = Array.from({ length: 5 }, (_, i) => ({ slug: `item-${String(i)}`, title: `T${String(i)}`, question: "q", modules: ["general-web" as const] }));
  const prd = { ...base, researchPlan: { ...base.researchPlan, items } };
  const r = await runIntake({ ...input, maxItems: 3 }, deps(scriptedTextCall([JSON.stringify(prd)]).call));
  // The limit covers the plan's documentation target as well as its five items.
  assert.equal(base.researchPlan.docsTargets.length, 1);
  assert.deepEqual(r.prd.researchPlan.items.map((i) => i.slug), ["item-0", "item-1"]);
  assert.deepEqual(r.prd.researchPlan.docsTargets, base.researchPlan.docsTargets);
  assert.ok(r.prd.assumptions.some((a) => a.risk === "safe" && /limited to 3 of 6 planned topics \(research\.maxItems is 3\)\. Not read: T2; T3; T4\.$/.test(a.text)));
});

test("stray list markers a model puts on items are stripped so rendering never doubles them ('1. 1. ...')", async () => {
  const prd = { ...samplePrd(), acceptanceCriteria: ["1. First thing works.", "2) Second thing works.", "- Third thing works."], inScope: ["* Do the thing"] };
  const r = await runIntake(input, deps(scriptedTextCall([JSON.stringify(prd)]).call));
  assert.deepEqual(r.prd.acceptanceCriteria, ["First thing works.", "Second thing works.", "Third thing works."]);
  assert.deepEqual(r.prd.inScope, ["Do the thing"]);
  const { renderBabyPrd } = await import("./baby-prd.ts");
  assert.match(renderBabyPrd(r.prd), /^1\. First thing works\.$/m);
});

test("withRequest / runIntake: the locked PRD carries the person's words verbatim whatever the model wrote, capped at REQUEST_MAX_CHARS (found by the live e2e run: 'ASCII letters only' came back as 'includes Unicode letters')", async () => {
  const asked = "Count words: a word is ASCII letters a-z/A-Z plus apostrophe only.\r\nUnicode letters are separators.";
  const modelReply = { ...samplePrd(), request: "THE MODEL TRIED TO WRITE THIS FIELD ITSELF" };
  const events = new MemoryEventSink();
  const { prd } = await runIntake(
    { prompt: asked, files: [], memory: null, maxItems: 8 },
    { textCall: scriptedTextCall([JSON.stringify(modelReply)]).call, provider: "claude-code", cwd: process.cwd(), timeoutMs: 1000, events },
  );
  assert.equal(prd.request, "Count words: a word is ASCII letters a-z/A-Z plus apostrophe only.\nUnicode letters are separators.", "the person's words, newlines normalised, not the model's");
  const long = withRequest(samplePrd(), "x".repeat(REQUEST_MAX_CHARS + 500));
  assert.ok((long.request ?? "").length <= REQUEST_MAX_CHARS + 100);
  assert.match(long.request ?? "", /not repeated here/);
  assert.equal(withRequest(samplePrd(), "  short  ").request, "short");
});

test("the request limit is 16000 characters: an 11000-character request is kept whole, and a longer one ends with a marker that says how many characters were dropped", async () => {
  assert.equal(REQUEST_MAX_CHARS, 16000);
  const words = (n: number): string => Array.from({ length: Math.ceil(n / 10) }, (_, i) => `word${String(i).padStart(5, "0")}`.slice(0, 9) + " ").join("").slice(0, n);
  const eleven = words(11_000);
  assert.equal(withRequest(samplePrd(), eleven).request, eleven.trim(), "no cut below the limit (the old limit of 8000 cut this one)");
  assert.equal(withRequest(samplePrd(), "y".repeat(REQUEST_MAX_CHARS)).request, "y".repeat(REQUEST_MAX_CHARS), "exactly the limit is kept whole");
  const cut = withRequest(samplePrd(), "z".repeat(REQUEST_MAX_CHARS + 1)).request ?? "";
  assert.equal(cut, `${"z".repeat(REQUEST_MAX_CHARS)}\n${requestCutMarker(1)}`);
  assert.match(cut, /\[\.\.\. the rest of the request is not repeated here: 1 characters dropped \.\.\.\]$/);
  const long = withRequest(samplePrd(), "q".repeat(REQUEST_MAX_CHARS + 5000)).request ?? "";
  assert.match(long, /: 5000 characters dropped \.\.\.\]$/);
  const huge = withRequest(samplePrd(), "h".repeat(9_999_999)).request ?? "";
  assert.ok(huge.endsWith(requestCutMarker(9_999_999 - REQUEST_MAX_CHARS)));
  assert.ok(BabyPrdSchema.safeParse({ ...samplePrd(), request: huge }).success, "the longest cut request, marker included, passes the schema");
  const md = renderBabyPrd({ ...samplePrd(), request: long });
  assert.equal(parseBabyPrd(md).request, long, "the marker survives the PRD file round trip");
  const { call } = scriptedTextCall([JSON.stringify(samplePrd())]);
  const r = await runIntake({ ...input, prompt: eleven, files: [] }, deps(call));
  assert.equal(r.prd.request, eleven.trim(), "through runIntake too");
});

test("a request cut at 16000 characters is reported at intake: a request_cut event with the count, and the notice in the result (the run report's warning); a request within the limit gets neither", async () => {
  const long = "w".repeat(REQUEST_MAX_CHARS + 321);
  const events = new MemoryEventSink();
  const { call } = scriptedTextCall([JSON.stringify(samplePrd())]);
  const r = await runIntake({ ...input, prompt: long, files: [] }, deps(call, events));
  const cutEvents = events.events.filter((e) => e.event === "request_cut");
  assert.equal(cutEvents.length, 1);
  assert.equal(cutEvents[0]?.data["dropped"], 321);
  assert.equal(cutEvents[0]?.data["kept"], REQUEST_MAX_CHARS);
  assert.equal(r.requestCutNotice, requestCutNotice(321), "the result carries the notice for the run report's warnings");
  assert.ok(!r.prd.assumptions.some((a) => a.text === requestCutNotice(321)), "it is no longer an assumption, so no assumption cap can drop it");
  assert.match(r.requestCutNotice ?? "", /drops the last 321/);
  // A second intake over the same request (announceCut false) emits no second event, and still carries the notice.
  const again = new MemoryEventSink();
  const { call: callAgain } = scriptedTextCall([JSON.stringify(samplePrd())]);
  const r3 = await runIntake({ ...input, prompt: long, files: [], announceCut: false }, deps(callAgain, again));
  assert.equal(again.events.filter((e) => e.event === "request_cut").length, 0);
  assert.equal(r3.requestCutNotice, requestCutNotice(321));
  assert.equal(requestCutOf("a".repeat(REQUEST_MAX_CHARS)), 0);
  assert.equal(requestCutOf(`  ${"a".repeat(REQUEST_MAX_CHARS + 2)}\r\n`), 2, "counted the way the PRD cuts it, after trimming");
  const events2 = new MemoryEventSink();
  const { call: call2 } = scriptedTextCall([JSON.stringify(samplePrd())]);
  const r2 = await runIntake({ ...input, prompt: "w".repeat(REQUEST_MAX_CHARS), files: [] }, deps(call2, events2));
  assert.equal(events2.events.filter((e) => e.event === "request_cut").length, 0);
  assert.equal(r2.requestCutNotice, null);
});

test("stated requirements: only quotes that are really in the person's prompt are kept (a paraphrase is dropped), and each becomes an acceptance criterion 'exactly as stated'", () => {
  const prompt = "A word is a maximal run of ASCII letters a-z and A-Z plus the apostrophe,\neverything else (digits, punctuation, other Unicode) separates words. A missing file exits with status 2.";
  const kept = verifiedQuotes(prompt, [
    "A word is a maximal run of ASCII letters a-z and A-Z plus the apostrophe,   everything else (digits, punctuation, other Unicode) separates words.",
    "words are made of letters, possibly with accents", // a paraphrase / invention: dropped
    "a missing file exits with status 2.", // case differs: kept
    "A missing file exits with status 2.", // repeat: dropped
    "short", // too short: dropped
  ]);
  assert.equal(kept.length, 2);
  assert.match(kept[0] ?? "", /^A word is a maximal run of ASCII letters/);
  const prd = withStatedRequirements(samplePrd(), kept);
  assert.equal(prd.acceptanceCriteria.length, samplePrd().acceptanceCriteria.length + 2);
  assert.match(prd.acceptanceCriteria.at(-1) ?? "", /^The finished project satisfies this requirement from the request, exactly as stated: "a missing file exits with status 2\."$/);
  assert.deepEqual(withStatedRequirements(samplePrd(), []), samplePrd(), "no quotes, no change");
  const many = withStatedRequirements({ ...samplePrd(), acceptanceCriteria: Array.from({ length: 38 }, (_, i) => `criterion ${String(i)}`) }, ["quote number one ok", "quote number two ok", "quote number three"]);
  assert.equal(many.acceptanceCriteria.length, 40, "never beyond the criteria limit");
});

test("runIntake: the person's own rules end up verbatim in the acceptance criteria even when the model's summary contradicts them (found by the live e2e run: 'ASCII only' became 'includes Unicode letters' in the summary AND the build)", async () => {
  const asked = "Count words. A word is a maximal run of ASCII letters a-z and A-Z plus the apostrophe; other Unicode separates words.";
  const reply = { ...samplePrd(), assumptions: [{ text: "'Letters' includes Unicode letters.", risk: "risky" }], statedRequirements: ["A word is a maximal run of ASCII letters a-z and A-Z plus the apostrophe; other Unicode separates words.", "the model made this quote up entirely"] };
  const { prd } = await runIntake({ prompt: asked, files: [], memory: null, maxItems: 8, quoteStatedRules: true }, { textCall: scriptedTextCall([JSON.stringify(reply)]).call, provider: "claude-code", cwd: process.cwd(), timeoutMs: 1000, events: new MemoryEventSink() });
  const added = prd.acceptanceCriteria.filter((c) => c.startsWith("The finished project satisfies this requirement from the request"));
  assert.equal(added.length, 1, "the made-up quote was dropped");
  assert.match(added[0] ?? "", /ASCII letters a-z and A-Z plus the apostrophe; other Unicode separates words\./);
  assert.ok(buildIntakePrompt({ prompt: asked, files: [], memory: null, maxItems: 8, quoteStatedRules: true }).includes('"statedRequirements"'), "the model is asked for them");
});

test("buildIntakePrompt describes scope and recommended questions to the model", () => {
  const p = buildIntakePrompt(input);
  assert.match(p, /Scope: classify as 'narrow'/);
  assert.match(p, /When broad, provide up to 3 recommended questions/);
  assert.ok(p.includes('"scope": "narrow | broad'), "schema includes scope field");
  assert.ok(p.includes('"recommendedQuestions":'), "schema includes recommendedQuestions field");
});

test("buildIntakePrompt appends clarifications block when answers are provided", () => {
  const p = buildIntakePrompt({ ...input, answers: { "Question 1": "Answer 1", "Question 2": "Answer 2" } });
  assert.match(p, /=== CLARIFICATIONS FROM THE PERSON ===/);
  assert.match(p, /Clarifications from the person:/);
  assert.match(p, /- Question 1: Answer 1/);
  assert.match(p, /- Question 2: Answer 2/);
  assert.match(p, /Treat each clarification as a stated requirement, not an assumption/);
});

test("buildIntakePrompt does not append clarifications block for empty answers", () => {
  const p = buildIntakePrompt({ ...input, answers: {} });
  assert.ok(!p.includes("CLARIFICATIONS FROM THE PERSON"));
});

test("intake with broad scope yields scope 'broad' and 1-3 recommended questions, no answers -> defaulted assumptions", async () => {
  const reply = samplePrd({ broad: true });
  const { call } = scriptedTextCall([JSON.stringify(reply)]);
  const events = new MemoryEventSink();
  const r = await runIntake(input, deps(call, events));
  assert.equal(r.prd.scope, "broad");
  assert.ok(r.prd.recommendedQuestions.length >= 1 && r.prd.recommendedQuestions.length <= 3);
  const defaultedAssumptions = r.prd.assumptions.filter((a) => a.risk === "defaulted");
  assert.equal(defaultedAssumptions.length, r.prd.recommendedQuestions.length, "one defaulted assumption per unanswered question");
  assert.ok(defaultedAssumptions.every((a) => a.text === r.prd.recommendedQuestions.find((q) => q.default === a.text)?.default));
  const ev = events.events.find((e) => e.event === "assumptions_generated");
  assert.equal(ev?.data["defaulted"], r.prd.recommendedQuestions.length);
});

test("intake with narrow scope yields scope 'narrow' and empty recommended questions, no defaulted assumptions", async () => {
  const reply = samplePrd({ broad: false });
  const { call } = scriptedTextCall([JSON.stringify(reply)]);
  const events = new MemoryEventSink();
  const r = await runIntake(input, deps(call, events));
  assert.equal(r.prd.scope, "narrow");
  assert.deepEqual(r.prd.recommendedQuestions, []);
  assert.ok(r.prd.assumptions.every((a) => a.risk !== "defaulted"), "no defaulted assumptions when narrow");
  const ev = events.events.find((e) => e.event === "assumptions_generated");
  assert.equal(ev?.data["defaulted"], 0);
});

test("intake with answers matching recommended questions does not create defaulted assumptions for those questions", async () => {
  const reply = { ...samplePrd({ broad: true }), recommendedQuestions: [
    { question: "Q1", default: "D1" },
    { question: "Q2", default: "D2" },
  ] };
  const { call } = scriptedTextCall([JSON.stringify(reply)]);
  const events = new MemoryEventSink();
  const r = await runIntake({ ...input, answers: { "Q1": "User Answer 1" } }, deps(call, events));
  const defaultedAssumptions = r.prd.assumptions.filter((a) => a.risk === "defaulted");
  assert.equal(defaultedAssumptions.length, 1, "only Q2 is unanswered");
  assert.equal(defaultedAssumptions[0]?.text, "D2");
});

test("intake normalizes recommended questions: narrow clears them, broad truncates to 3", async () => {
  const manyQuestions = { ...samplePrd({ broad: true }), recommendedQuestions: [
    { question: "Q1", default: "D1" },
    { question: "Q2", default: "D2" },
    { question: "Q3", default: "D3" },
    { question: "Q4", default: "D4" },
    { question: "Q5", default: "D5" },
  ] };
  const { call: call1 } = scriptedTextCall([JSON.stringify(manyQuestions)]);
  const r1 = await runIntake(input, deps(call1));
  assert.equal(r1.prd.recommendedQuestions.length, 3, "truncated to 3");
  assert.equal(r1.prd.assumptions.filter((a) => a.risk === "defaulted").length, 3);

  const narrowWithQuestions = { ...manyQuestions, scope: "narrow" as const };
  const { call: call2 } = scriptedTextCall([JSON.stringify(narrowWithQuestions)]);
  const r2 = await runIntake(input, deps(call2));
  assert.deepEqual(r2.prd.recommendedQuestions, [], "cleared when narrow");
  assert.equal(r2.prd.assumptions.filter((a) => a.risk === "defaulted").length, 0);
});

test("intake with answers to some recommended questions creates defaulted for unanswered ones", async () => {
  const reply = {
    ...samplePrd({ broad: true }),
    recommendedQuestions: [
      { question: "Should it count words, characters, or lines?", default: "words" },
      { question: "How should it handle non-ASCII text?", default: "Count all characters as words if separated by whitespace" },
    ],
  };
  const { call } = scriptedTextCall([JSON.stringify(reply)]);
  const events = new MemoryEventSink();
  const r = await runIntake(
    { ...input, answers: { "Should it count words, characters, or lines?": "lines" } },
    deps(call, events),
  );
  const defaulted = r.prd.assumptions.filter((a) => a.risk === "defaulted");
  assert.equal(defaulted.length, 1, "one question was answered, so only one defaulted assumption");
  assert.equal(defaulted[0]?.text, "Count all characters as words if separated by whitespace", "the unanswered question's default becomes the defaulted assumption text");
});

test("intake with non-matching answer keys ignores them; all questions still become defaulted", async () => {
  const reply = samplePrd({ broad: true });
  const { call } = scriptedTextCall([JSON.stringify(reply)]);
  const events = new MemoryEventSink();
  const r = await runIntake(
    { ...input, answers: { "Question with no match": "ignored answer" } },
    deps(call, events),
  );
  assert.equal(r.prd.assumptions.filter((a) => a.risk === "defaulted").length, r.prd.recommendedQuestions.length, "all questions become defaulted when no answers match");
});

test("buildIntakePrompt includes the built prompt in the request when answers are provided", async () => {
  const { call, requests } = scriptedTextCall([JSON.stringify(samplePrd({ broad: true }))]);
  await runIntake(
    {
      ...input,
      answers: { "Should it count words, characters, or lines?": "lines" },
    },
    deps(call),
  );
  const builtPrompt = requests[0]?.req.prompt ?? "";
  assert.match(builtPrompt, /=== CLARIFICATIONS FROM THE PERSON ===/);
  assert.match(builtPrompt, /Should it count words, characters, or lines\?: lines/);
});
