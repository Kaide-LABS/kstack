// Usage: node good.mjs <branch checkout> <main checkout> <d8f8210 checkout>
// GOOD answers only (valid JSON), in reply styles I made up, for every caller and its own shape check. R = read right, x = refused, W = accepted but wrong.
import { isDeepStrictEqual as eq } from "node:util"; import { load, shapes, good, F } from "./lib.mjs";
const [N, M, O] = await Promise.all(process.argv.slice(2, 5).map(load)); const all = [N, M, O].map(shapes);
const f = (s, t = "json") => `${F}${t}\n${s}\n${F}`;
const styles = {
  "bare": (a) => a, "fence": (a) => f(a), "fence, then a remark with [1] and {name}": (a) => `Done.\n${f(a)}\nSee [1] and {name}.`,
  "bare, then a sentence": (a) => `${a}\n\nI checked every criterion.`, "bare, then sentence with {braces}": (a) => `${a}\n\nThe {id} placeholder is as in the spec.`,
  "thinking first, with code `{ a: 1 }`": (a) => `I ran \`f({ a: 1 })\` first.\n\n${f(a)}`, "bare, code `{ a: 1 }` before": (a) => `I ran \`f({ a: 1 })\` first.\n\n${a}`,
  "ts block before a fenced answer": (a) => `The type is\n${f("interface A { name: string; tags: string[] }", "ts")}\n${f(a)}`, "js block with an object after a fenced answer": (a) => `${f(a)}\nRepro:\n${f('run({ "name": "x", "n": 1 });', "js")}`,
  "shell log block before": (a) => `Output:\n${f('$ node x.js\n{"ok":true}\nexit 0', "")}\n${f(a)}`, "command output (json) in a json block before": (a) => `The tool printed\n${f('{"ok":true}')}\nVerdict:\n${f(a)}`,
  "package.json in a block after": (a) => `${f(a)}\nTested with\n${f('{"type":"module","scripts":{"test":"node --test"}}')}`, "ndjson log in prose before a fenced answer": (a) => `Log: {"event":"start"} {"event":"stop"}\n${f(a)}`,
  "small object in prose before a bare answer": (a) => `The tool printed {"ok":true}.\n${a}`, "answer given twice (bare, fence)": (a) => `${a}\n\nFormatted:\n${f(JSON.stringify(JSON.parse(a), null, 2))}`,
  "draft, then the corrected answer (fences)": (a, e) => `Draft:\n${f(e)}\nAfter checking again:\n${f(a)}`, "draft in prose, final in fence": (a, e) => `First I had ${e} but that was wrong.\n${f(a)}`,
  "empty form mentioned after a fenced answer": (a, e) => `${f(a)}\nHad it been clean I would have sent ${e}.`, "schema repeated in prose before a fenced answer": (a) => `Schema: { "findings": [ { "kind": "...", ... } ] }\n${f(a)}`,
  "schema with | in a fence before": (a) => `Format:\n${f('{ "verdict": "pass" | "issues", "claims": [ ... ] }')}\n${f(a)}`, "yaml-like notes before a fenced answer": (a) => `status: ok\nchecked: "AC1": yes\n${f(a)}`, "quoted key in the remark": (a) => `${f(a)}\nI used "met": true only with evidence, "unmet": otherwise.`,
  "bare; quoted key in the remark": (a) => `${a}\nI set "status": "unmet" for AC2.`, "bare; two quoted keys in the remark": (a) => `${a}\nI set "status": "unmet" and left out "note", "source": none.`,
  "checkbox list + bare": (a) => `- [x] read the spec\n- [ ] open point\n${a}`, "footnotes [1]: url": (a) => `${a}\n\n[1]: http://a.example\n[2]: http://b.example`, "LaTeX braces": (a) => `Cost is \\frac{a}{b}.\n${a}`, "CSS in a block": (a) => `${f("a { color: red; }", "css")}\n${f(a)}`,
  "diff block": (a) => `${f('-  "version": "1.0.0",\n+  "version": "1.1.0",', "diff")}\n${f(a)}`, "bare answer + diff block": (a) => `${a}\n${f('-  "version": "1.0.0",\n+  "version": "1.1.0",', "diff")}`, "test output block with a brace": (a) => `${f("not ok 1 - x\n  ---\n  expected: 1\n  }", "")}\n${f(a)}`, "error text in prose": (a) => `It failed with SyntaxError: Unexpected token '}', "}" is not valid JSON.\n${f(a)}`, "bare answer + error text": (a) => `It failed with SyntaxError: Unexpected token }.\n${a}`,
  "four backticks": (a) => "`" + f(a) + "`", "tildes": (a) => `~~~json\n${a}\n~~~`, "answer tag": (a) => `<result>\n${a}\n</result>`, "BOM and CRLF": (a) => `\ufeff${JSON.stringify(JSON.parse(a), null, 2).replaceAll("\n", "\r\n")}\r\n`, "json word first": (a) => `json\n${a}`, "answer in a one-item list": (a) => `[${a}]`,
};
const rows = {}; let wrong = 0;
for (const [s, mk] of Object.entries(styles)) { const cell = ["", "", ""]; for (const c of Object.keys(all[0])) for (const p of [0, 2]) all.forEach((S, i) => {
  const a = good(JSON.stringify(S[c][0], null, p)), e = JSON.stringify(S[c][1]); const want = S[c][2](a); let g; try { g = S[c][2](mk(a, e)); } catch { cell[i] += "x"; return; } cell[i] += eq(g, want) ? "R" : "W"; });
  const n = (t, k) => [...t].filter((x) => x === k).length; const show = (t) => `${n(t, "R")}/${t.length}${n(t, "W") ? ` (${n(t, "W")} wrong)` : ""}`; rows[s] = { branch: show(cell[0]), d8f8210: show(cell[2]), main: show(cell[1]), lost: [...cell[1]].filter((x, i) => x === "R" && cell[0][i] !== "R").length, gained: [...cell[1]].filter((x, i) => x !== "R" && cell[0][i] === "R").length };
}
console.table(rows);
