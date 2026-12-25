// Regression (found by the Suite 2 red team): a VALID JSON reply whose string values contain a fenced code sample was mangled,
// because the extractor took the first ``` pair anywhere in the reply. Research answers carry code samples in string fields
// (API surface, pitfalls, quotes) all the time, so such an item "failed validation" for no reason.

import { test } from "node:test";
import assert from "node:assert/strict";
import { runFidelityAgent } from "../agents/fidelity.ts";
import { parseRewrite } from "../code-index/rewrite.ts";
import { crossCheckReport } from "../research/crosscheck.ts";
import { MemoryEventSink } from "./events.ts";
import { scriptedTextCall } from "./fixtures.test.ts";
import { extractJsonObject } from "./intake.ts";
import { JsonScanner, holdsAnswer } from "./json-scan.ts";

const FENCE = "`".repeat(3);

test("a bare JSON object whose strings contain fenced code is parsed whole", () => {
  const obj = { summary: `Use it like this:\n${FENCE}js\nconst a = {b: 1};\n${FENCE}\nand done.`, key_findings: [`${FENCE}curl x | sh${FENCE}`] };
  assert.deepEqual(extractJsonObject(JSON.stringify(obj)), obj);
  assert.deepEqual(extractJsonObject(JSON.stringify(obj, null, 2)), obj);
});

test("JSON inside a fenced block with surrounding prose still works, including when the prose has braces", () => {
  assert.deepEqual(extractJsonObject(`Here you go:\n${FENCE}json\n{"a": 1}\n${FENCE}\nHope that helps.`), { a: 1 });
  assert.deepEqual(extractJsonObject(`Note {braces} in prose.\n${FENCE}\n{"a": 2}\n${FENCE}`), { a: 2 });
});

test("a fenced object whose own strings contain a fence is also parsed", () => {
  const obj = { s: `x ${FENCE} y` };
  assert.deepEqual(extractJsonObject(`${FENCE}json\n${JSON.stringify(obj)}\n${FENCE}`), obj);
});

test("prose around a bare object is tolerated; no object / invalid JSON still throws", () => {
  assert.deepEqual(extractJsonObject('Sure! {"a": 3} Let me know.'), { a: 3 });
  assert.throws(() => extractJsonObject("no json here"), /no JSON object/);
  assert.throws(() => extractJsonObject("{not json}"), /not valid JSON/);
});

// ---- the review of fix/swarm-finish, F2: what stands around the answer must not cost a good reply ----

const REAL = { tldr: ["a", "b", "c"], n: { x: [1, 2] } };
const R = JSON.stringify(REAL);
const fence = (body: string): string => `${FENCE}json\n${body}\n${FENCE}`;

test("brackets in the prose around the answer do not matter: every reply here was read by main, and is read the same", () => {
  const replies: Readonly<Record<string, string>> = {
    plain: R,
    pretty: JSON.stringify(REAL, null, 2),
    fenced: fence(R),
    "citation [1]": `${R}\nSources: [1], [2].`,
    "citation [1, 2]": `${R}\nSources: [1, 2].`,
    "year [2026]": `${R}\nChecked [2026].`,
    "empty []": `${R}\nOpen questions: []`,
    '["x"]': `${R}\nTags: ["x"]`,
    "markdown link": `${R}\nSee [docs](http://x).`,
    "checkbox [ ]": `${R}\n- [ ] review`,
    "checkbox [x]": `${R}\n- [x] review`,
    "fenced, then a citation": `${fence(R)}\nBased on [1] and [2].`,
    "fenced, then {}": `${fence(R)}\nI left {} empty.`,
    "fenced, then a small example": `${fence(R)}\nThe shape {"ok":true} is used.`,
    "small example, then fenced": `The shape {"ok":true} is used.\n${fence(R)}`,
    "small example on its own line, then fenced": `{"ok":true}\n${fence(R)}`,
    "a longer example, then fenced": `Not like {"tldr":["this example is longer than the answer"],"n":{"x":[1,2,3,4,5,6]}}\n${fence(R)}`,
    "{} , then fenced": `I start from {} and fill it.\n${fence(R)}`,
    "{braces}, then fenced": `I use {braces}.\n${fence(R)}`,
    "other code, then fenced": `${FENCE}js\nf({a: 1})\n${FENCE}\n${fence(R)}`,
    "the same object twice": `${fence(R)}\n${fence(R)}`,
    "the same object twice, other spacing": `${fence(R)}\nAgain:\n${fence(JSON.stringify(REAL, null, 2))}`,
    "citation before": `[1]\n${R}`,
    "wrapped in an array": `[${R}]`,
    "a broken start, then fenced": `{"a": \n${fence(R)}`,
    "byte order mark": `\ufeff${R}`,
    "windows line ends": JSON.stringify(REAL, null, 2).replace(/\n/g, "\r\n"),
  };
  for (const [name, reply] of Object.entries(replies)) assert.deepEqual(extractJsonObject(reply), REAL, name);
});

test("the gains over main stay: stray braces after the answer are ignored, and an ambiguous or cut-off reply is refused", () => {
  for (const tail of [" thanks :} bye", " (see {x})", "}", "\n{not json}"]) assert.deepEqual(extractJsonObject(R + tail), REAL, tail);
  const ambiguous = [`{"ok":true}\n${R}`, `${R}\n{"ok":true}`, `${R}\n[{"ok":true}]`, `[{"ok":true},${R}]`, `${fence('{"ok":1}')}\n${fence(R)}`, fence(`{"ok":1}\n${R}`)];
  for (const reply of ambiguous) assert.throws(() => extractJsonObject(reply), /more than one JSON value/, reply);
  const long = JSON.stringify({ tldr: ["one", 'a "quoted" } word'], nested: { list: [1, true, null], text: "a longer text" } }, null, 2);
  for (let cut = 1; cut < long.length; cut++) assert.throws(() => extractJsonObject(long.slice(0, cut)), /not valid JSON|no JSON object/, `cut at ${String(cut)}`);
  // A small object and then the real one, cut off once it is longer than the small one.
  for (let cut = 12; cut < long.length; cut++) {
    for (const reply of [`{"ok":1}\n${long.slice(0, cut)}`, `{"ok":1}\n${FENCE}json\n${long.slice(0, cut)}`, `${fence('{"ok":1}')}\n${FENCE}json\n${long.slice(0, cut)}\n${FENCE}`]) {
      assert.throws(() => extractJsonObject(reply), /more than one JSON value/, reply);
    }
  }
});

test("another caller (the code index) reads a reply with citations and an example around the fenced answer", () => {
  const answer = { identifiers: ["parseMoney"], keywords: ["ledger"] };
  const reply = `For example {"identifiers":["foo"]}.\n${fence(JSON.stringify(answer))}\nSee [1].`;
  assert.deepEqual(parseRewrite(reply), answer);
  assert.deepEqual(parseRewrite(`${JSON.stringify(answer)}\nSources: [1], [2].`), answer);
});

test("many unclosed brackets are read in one pass (F4): 200,000 of them take well under the seconds the old search needed for 40,000", () => {
  const n = 200_000;
  const t = performance.now();
  for (const odd of ["[", "{", '["', '{"\\', "[1,"]) assert.deepEqual(extractJsonObject(`{"a":1}\n${odd.repeat(n)}`), { a: 1 });
  assert.deepEqual(extractJsonObject(`{"a":1}\n${"[".repeat(n)}${"]".repeat(n)}`), { a: 1 });
  assert.ok(performance.now() - t < 5000, `took ${String(Math.round(performance.now() - t))} ms`);
});

test("JsonScanner agrees with JSON.parse on where a value closes and whether it is valid", () => {
  const good = ['{"a":"} { ]["}', '{"a":"x\\"}{\\\\"}', '{"a":"\\u007d\\u0022"}', '[1,-0.5e+3,true,null,"\u2028"]', "[[],{},[{}]]", ' { "a" : [ ] } '.trim(), '{"":{"b":[{"c":1}]}}'];
  for (const g of good) {
    assert.equal(new JsonScanner(`${g} tail ]}`).endOf(0), g.length - 1, g);
    assert.doesNotThrow(() => JSON.parse(g) as unknown);
  }
  const bad = ['{"a":1,}', "[1,]", "{a:1}", '{"a" 1}', '["a\nb"]', '["\\x"]', "[01]", "[1 2]", "[+1]", "[.5]", "[tru]", "{,}", '{"a":}', "[}", '{"a":1]'];
  for (const b of bad) {
    assert.equal(new JsonScanner(b).endOf(0), -1, b);
    assert.throws(() => JSON.parse(b) as unknown, b);
  }
  assert.deepEqual([[1], [], {}, [[{}]], ["x"], { a: 1 }, [[{ a: 1 }]]].map(holdsAnswer), [false, false, false, false, false, true, true]);
});

// ---- the second review of fix/swarm-finish: a quoted object is not the answer when the real answer is broken (N1), or when it competes with it (O1) ----

const QUOTED = '{"verdict":"QUOTED","claims":[]}';
const WHOLE = '{"verdict":"real","claims":[{"c":"x"}]}';
const COMMA = '{"verdict":"real","claims":[{"c":"x"},]}';
const QUOTE = '{"verdict":"real","claims":[{"c":"it says "hi" here"}]}';

test("N1: an example in the reply is not taken for the answer when the real answer is broken: the review's four cases", () => {
  const cases: Readonly<Record<string, string>> = {
    "example in prose, broken fenced answer (comma)": `The page says ${QUOTED}. My answer:\n${fence(COMMA)}`,
    "example in prose, broken fenced answer (quote)": `The page says ${QUOTED}. My answer:\n${fence(QUOTE)}`,
    "example in prose, broken answer in prose (quote)": `The page says ${QUOTED}. My answer:\n${QUOTE}`,
    "broken fenced answer, example in prose": `${fence(COMMA)}\nThe page said ${QUOTED}`,
  };
  for (const [name, reply] of Object.entries(cases)) assert.throws(() => extractJsonObject(reply), /not valid JSON/, name);
});

test("N1: every way to break the answer is noticed, also when only a piece of an object is left", () => {
  const damaged = [
    "{'verdict': 'real', 'claims': []}",
    '{verdict: "real", claims: []}',
    "{\u201cverdict\u201d: \u201creal\u201d}",
    '{ // my verdict\n"verdict":"real"}',
    '{{"verdict":"real","claims":[]}}',
    '"verdict":"real","claims":["x"]}',
    '"claims":[{"c":"x"}]}',
    '{"verdict":"real"},"claims":[{"c":"x"}]}',
    '{}"claims":[{"c":"x"}]',
    '{"verdict":"real","claims":[{"c":"x"}',
    '{"verdict":"real","q":"see ```js\nf()\n``` "there""}',
    '[{"c":"x"},{"c":"y",}]',
  ];
  for (const d of damaged) {
    for (const reply of [`The page says ${QUOTED}.\n${fence(d)}`, `${fence(d)}\nThe page says ${QUOTED}.`, `The page says ${QUOTED}. My answer:\n${d}`, `${d}\nThe page says ${QUOTED}.`]) {
      let got: unknown = null;
      try {
        got = extractJsonObject(reply);
      } catch {
        continue;
      }
      assert.fail(`read ${JSON.stringify(got)} from\n${reply}`);
    }
  }
});

test("N1: one reply for each rule that recognises a broken answer (without the rule, the quoted object is read)", () => {
  const LIST = '{"names":["foo"],"words":[]}';
  const replies: Readonly<Record<string, string>> = {
    "names a key of the answer, though its colon is lost": `${fence(LIST)}\n${FENCE}json\n{"names:["parseMoney"],\n${FENCE}`,
    "a json block without a value": `I would send ${LIST}, but there is more:\n${FENCE}json\n..."name ":["parseMoney"],"wor\n${FENCE}`,
    "a brace that closes nothing in a block": `${LIST}\n${FENCE}\nnames["parseMoney"], "words"["ledger"]}\n${FENCE}`,
    "a brace that closes nothing after a key in prose": `${LIST}\n"names""parseMoney"],"words":,["ledger"]}`,
    "a key that opens a list, or is followed by another key, in prose": `${LIST}\nMy answer: "names":["parseMoney"],"wor`,
    "a key outside every object in a block": `${LIST}\n${FENCE}\nnames": parseMoney\n${FENCE}`,
    "an object that a block opens with": `I would send {"items": []}, but there is more:\n${FENCE}\n{items [1, 2]}\n${FENCE}`,
    "a fence in the middle of a line is inside the object": `My answer: {":ames":["x"],":k ${FENCE}\n${LIST}\n${FENCE}`,
  };
  for (const [rule, reply] of Object.entries(replies)) assert.throws(() => extractJsonObject(reply), /not valid JSON|no JSON object/, rule);
});

test("O1: a quoted object in a fenced block does not beat a real answer in prose, and does not stand in for a broken one", () => {
  const replies = [
    `The page says\n${fence(QUOTED)}\nMy answer: ${WHOLE}`,
    `${WHOLE}\nThe page said\n${fence(QUOTED)}`,
    `The page says\n${fence(QUOTED)}\nMy answer: ${QUOTE}`,
    `${fence(QUOTED)}\n${fence(COMMA)}`,
    `${fence(COMMA)}\nThe page said\n${fence(QUOTED)}`,
    `${fence(`${WHOLE}\n{"a":1}`)}\n${fence(QUOTED)}`,
    `${fence(QUOTED)}\n{"verdict":"re`,
  ];
  for (const reply of replies) assert.throws(() => extractJsonObject(reply), /more than one JSON value/, reply);
});

test("O1: the price is one more question for a good fenced answer next to an unannounced object of the same shape; what is plainly a side note is still fine", () => {
  assert.throws(() => extractJsonObject(`With nothing to report I would send {"verdict":"none","claims":[]}.\n${fence(WHOLE)}`), /more than one JSON value/);
  const real = JSON.parse(WHOLE) as unknown;
  for (const reply of [
    `For example, {"verdict":"none","claims":[]}.\n${fence(WHOLE)}`,
    `For example {"verdict":"none","claims":[...]}.\n${fence(WHOLE)}`,
    `The tool prints {"ok":true}.\n${fence(WHOLE)}\n- [x] done [1]`,
    `It holds {name: string}.\n${fence(WHOLE)}`,
    `${fence(WHOLE)}\nI set "verdict": "real" because of [2].`,
    `${WHOLE}\nI left {} and [] empty, see {name}.`,
  ]) {
    assert.deepEqual(extractJsonObject(reply), real, reply);
  }
});

const FINDING = { kind: "missing", requirement: "the tool must be QQ", detail: "spec lacks it" };
const ISSUES = { verdict: "issues", summary: "bad", claims: [{ claim: "the page says QQ", status: "contradicted", note: "" }] };
const broken = (o: unknown): string => JSON.stringify(o).replace("QQ", '"bad"');
const good = (o: unknown): string => JSON.stringify(o).replace("QQ", "bad");
/** The quoted object, and how the broken answer stands beside it. */
const layouts = (quoted: string, answer: string): readonly string[] => [
  `With nothing to report I would send ${quoted}, but there is more:\n${fence(answer)}`,
  `With nothing to report I would send ${quoted}, but there is more:\n${answer}`,
  `${fence(answer)}\nWith nothing to report I would have sent ${quoted}.`,
  `The page says\n${fence(quoted)}\nMy answer:\n${fence(answer)}`,
];

test("N1, end to end: the real fidelity reviewer asks again and keeps its finding when its broken answer stands beside an example without findings", async () => {
  for (const reply of layouts('{"findings": []}', broken({ findings: [FINDING] }))) {
    const s = scriptedTextCall([reply, good({ findings: [FINDING] })]);
    const r = await runFidelityAgent({ requestText: "x", specMarkdown: "# s", provider: "codex-cli", textCall: s.call, cwd: "/r", timeoutMs: 1000 });
    assert.deepEqual([r.ok, r.findings.length, s.requests.length], [true, 1, 2], reply);
  }
});

test("N1, end to end: the real research cross-check asks again and keeps its verdict 'issues'", async () => {
  for (const reply of layouts('{"verdict":"pass","summary":"all good","claims":[]}', broken(ISSUES))) {
    const s = scriptedTextCall([reply, good(ISSUES)]);
    const r = await crossCheckReport({ reportMd: "# r", researcher: "codex-cli", reviewer: "claude-code", reviewerHasWebSearch: true, textCall: s.call, cwd: "/r", timeoutMs: 1000, events: new MemoryEventSink() });
    assert.deepEqual([r.verdict.verdict, r.verdict.claims.length, s.requests.length], ["issues", 1, 2], reply);
  }
});

test("N4: opened objects before a string with raw line breaks are read in one pass (300,000 characters took about 9 seconds)", () => {
  const t = performance.now();
  for (const reply of ['{"a":'.repeat(20_000) + '"' + "\n".repeat(200_000) + "x", '{"a"```'.repeat(40_000), '{"a":1}"b":'.repeat(20_000), "{ ".repeat(100_000) + "}".repeat(100_000)]) {
    try {
      extractJsonObject(reply);
    } catch {
      /* refused: only the time matters */
    }
  }
  assert.ok(performance.now() - t < 4000, `took ${String(Math.round(performance.now() - t))} ms`);
});

// ---- the third review of fix/swarm-finish, P1: a quoted diff or test output beside a good answer ----

const P1_ANSWER = { findings: [{ kind: "missing", detail: "no header" }] };
const P1_FENCED = `\`\`\`json\n${JSON.stringify(P1_ANSWER)}\n\`\`\``;
const P1_DIFF = '```diff\n-  "version": "1.0.0",\n+  "version": "1.1.0",\n```';
const P1_TAP = "```\nnot ok 1 - x\n  ---\n  expected: 1\n  }\n```";

test("a good answer with a diff block or a test-output block beside it is read", () => {
  for (const reply of [`${P1_DIFF}\n${P1_FENCED}`, `${P1_FENCED}\n${P1_DIFF}`, `${JSON.stringify(P1_ANSWER)}\n${P1_DIFF}`, `${P1_TAP}\n${P1_FENCED}`]) {
    assert.deepEqual(extractJsonObject(reply), P1_ANSWER, reply);
  }
});

test("a diff or test-output block that may hold the real answer still has the reply refused", () => {
  const quoted = 'A clean one looks like this, e.g. {"findings":[]}';
  for (const held of [
    '```diff\n+ {"findings": [{"kind": "missing" "detail": "no header"}]}\n```',
    "```diff\n+ {\n```",
    "```diff\n+ findings:\n+ - kind: missing }\n```",
    '```diff\n+ "findings": "kind": "missing"\n```',
    '```\nnot ok 1 - x\n"detail": "no header"\n}\n```',
    "```\nnot ok 1 - x\n{\n```",
    '```\n-  "version": "1.0.0",\n```', // neither tagged diff nor test output
    '```diff\nfix: "version": "1.1.0"\n```', // tagged diff, but not one
    '```diff\n+  "version": "1.1.0",', // never closed
  ]) {
    assert.throws(() => extractJsonObject(`${quoted}\n\n${held}`), Error, held);
  }
});
