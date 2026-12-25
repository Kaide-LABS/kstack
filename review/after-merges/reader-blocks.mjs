// Usage: node reader-blocks.mjs <branch checkout> <main checkout> [seed]   (P1) No model. Every reply goes through the caller's own shape check, for 13 reply formats.
// BESIDE: a harmless diff or test-output block stands before, between or after a quoted example and the damaged real answer.
// INSIDE: the real answer itself is written in the diff or test-output block, whole or damaged, beside a quoted example (whole, or with other keys / fewer keys).
// "wrong" = the caller accepts something that is neither the real answer nor what the damaged text itself says. "new" = wrong on the branch where main refuses.
// "newWithNormalKey" = of those, the damaged answer still holds at least one normally quoted key (so it is not just cut off at once or written in other quote marks).
// "notWithoutBlock" (BESIDE only) = of those, the ones main does NOT misread when the harmless block is taken out: harm that would really come from the new rule.
import { isDeepStrictEqual as eq } from "node:util"; import { load, shapes, DAMAGE, ANSWER_AS, QUOTE_AS, good, F } from "./reader-lib.mjs";
const [N, M] = await Promise.all(process.argv.slice(2, 4).map(load)); const SN = shapes(N), SM = shapes(M);
let seed = Number(process.argv[4] ?? 7); const r = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n); }; const pick = (x) => x[r(x.length)];
const attempt = (f, t) => { try { return { v: f(t) }; } catch { return null; } };
const block = (tag, body) => `${F}${tag}\n${body}\n${F}`;
const SIDE = {
  diff: block("diff", '-  "version": "1.0.0",\n+  "version": "1.1.0",'), "diff, lone brace": block("diff", '@@ -1,3 +1,3 @@\n-  "a": 1\n+  "b": 2\n }'), patch: block("patch", "--- a/x\n+++ b/x\n+}\n"),
  tap: block("", "not ok 1 - x\n  ---\n  expected: 1\n  }"), "node test": block("text", "\u2139 tests 3\n\u2139 fail 1\n}"), "diff not closed": `${F}diff\n+  "version": "1.1.0",\n`, "diff that adds a fence": block("diff", `+${F}json\n+  "a": 1,\n+${F}`),
};
const INSIDE = {
  "diff, +": (a) => block("diff", a.split("\n").map((l) => `+${l}`).join("\n")), "diff, + and header": (a) => block("diff", `--- a/x\n+++ b/x\n@@ -1 +1 @@\n${a.split("\n").map((l) => `+ ${l}`).join("\n")}`), "diff, context": (a) => block("patch", `-old\n${a.split("\n").map((l) => ` ${l}`).join("\n")}`),
  "diff, no marks": (a) => block("diff", `+x\n${a}`), tap: (a) => block("", `not ok 1 - x\n${a}`), "tap, indented": (a) => block("console", `ok 1 - x\n${a.split("\n").map((l) => `    ${l}`).join("\n")}\n# fail 1`), "tap, open": (a) => `${F}log\nok 1 - x\n${a}`,
  "tap, after": (a) => block("text", `${a}\n# pass 3`), "answer then diff in one": (a) => `${F}diff\n+x\n${F}\n${a}`,
};
const MARKS = ['"', "'", "{", "}", "[", "]", ",", ":", "\\", "\n", "`", "a", F]; const kinds = Object.values(DAMAGE);
const slip = (d) => { if (r(2)) { try { return pick(kinds)(d); } catch { return d; } } const i = r(d.length + 1); return d.slice(0, i) + (r(3) ? pick(MARKS) : "") + d.slice(i + r(4)); };
const T = {}, samples = {};
function run(group, c, text, dam, realValue, without = null) {
  const s = (T[group] ??= { replies: 0, readRight: 0, wrongMain: 0, wrongBranch: 0, new: 0, newWithNormalKey: 0, notWithoutBlock: 0, gained: 0 }); s.replies++;
  const inner = dam.slice(Math.max(0, dam.indexOf("{")), dam.lastIndexOf("}") + 1); const says = attempt(JSON.parse, inner) ? attempt(SN[c][2], inner) : null;
  const judge = (S) => { const g = attempt(S[c][2], text); if (g === null) return "refused"; return eq(g.v, realValue) || (says !== null && eq(g.v, says.v)) ? "right" : "WRONG"; };
  const n = judge(SN), m = judge(SM); if (n === "right") s.readRight++; if (n === "WRONG") s.wrongBranch++; if (m === "WRONG") s.wrongMain++; if (n === "right" && m === "refused") s.gained++;
  if (n === "WRONG" && m === "refused") { s.new++; if (/["\u201c][\w$-]+["\u201d]\s*:/.test(dam)) { s.newWithNormalKey++; (samples[`${group}, damaged answer still has a normal quoted key`] ??= []).push(`[${c}] ${text}`); } if (without !== null) { const w = attempt(SM[c][2], without); if (w !== null && !eq(w.v, realValue)) return; s.notWithoutBlock++; } (samples[group] ??= []).push(`[${c}] ${text}`); }
}
const N_BESIDE = Number(process.env.BESIDE ?? 4000), N_INSIDE = Number(process.env.INSIDE_N ?? 9000);
for (const [c, [real, ex]] of Object.entries(SN)) {
  const realValue = SN[c][2](good(JSON.stringify(real))); const e = JSON.stringify(ex);
  for (let k = 0; k < N_BESIDE; k++) {
    let d = JSON.stringify(real, null, pick([0, 2])); const n = pick([0, 1, 1, 1, 2, 3]); for (let j = 0; j < n; j++) d = slip(d); d = good(d);
    const name = pick(Object.keys(SIDE)); const parts = [pick(Object.values(QUOTE_AS))(e), pick(Object.values(ANSWER_AS))(d), SIDE[name]]; for (let i = 2; i > 0; i--) { const j = r(i + 1); [parts[i], parts[j]] = [parts[j], parts[i]]; }
    const glue = pick(["\n", "\n\n", "\n\nThen:\n"]); run(`beside, ${n} slips`, c, parts.join(glue), d, realValue, parts.filter((p) => p !== SIDE[name]).join(glue));
  }
  // examples: the caller's own, or one with only its first key (the caller's shape check may refuse it)
  const first = Object.keys(ex)[0]; const examples = [e, e, JSON.stringify({ [first]: ex[first] })];
  for (let k = 0; k < N_INSIDE; k++) {
    let d = JSON.stringify(real, null, pick([0, 2])); const n = pick([0, 1, 1, 2, 3, 4]); for (let j = 0; j < n; j++) d = slip(d); d = good(d);
    const q = pick(Object.values(QUOTE_AS))(pick(examples)), a = pick(Object.values(INSIDE))(d); run(`inside, ${n} slips`, c, r(2) ? `${q}\n\n${a}` : `${a}\n\n${q}`, d, realValue);
  }
}
console.table(T); for (const [g, l] of Object.entries(samples)) console.log(`== ${g}: ${l.length}\n${l.slice(0, 4).join("\n----\n")}`);
