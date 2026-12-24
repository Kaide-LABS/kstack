// Regression (found by the Suite 2 red team): a VALID JSON reply whose string values contain a fenced code sample was mangled,
// because the extractor took the first ``` pair anywhere in the reply. Research answers carry code samples in string fields
// (API surface, pitfalls, quotes) all the time, so such an item "failed validation" for no reason.

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRewrite } from "../code-index/rewrite.ts";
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
