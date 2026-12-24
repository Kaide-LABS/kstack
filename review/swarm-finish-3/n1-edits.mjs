// Usage: node n1-edits.mjs <checkout> <main checkout> <old checkout>
// A: EVERY single edit (delete 1 or 2 characters, insert or replace one mark) and every cut-off at EVERY position. B: 2, 3 and 4 slips at once, random, half of them from my list of realistic damage.
// Each through the caller's own shape check. "wrong" = accepted, and neither the real answer nor what the damaged text itself says.
import { isDeepStrictEqual as eq } from "node:util"; import { load, shapes, DAMAGE, ANSWER_AS, QUOTE_AS, JOIN, good } from "./lib.mjs";
const [N, M, O] = await Promise.all(process.argv.slice(2, 5).map(load)); const SN = shapes(N), SM = shapes(M), SO = shapes(O);
const attempt = (f, t) => { try { return { v: f(t) }; } catch { return null; } };
let seed = 20261224; const r = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n); }; const pick = (x) => x[r(x.length)];
const AK = Object.keys(ANSWER_AS), QK = Object.keys(QUOTE_AS), JK = Object.keys(JOIN);
const MARKS = ['"', "'", "{", "}", "[", "]", ",", ":", "\\", "\n", "`", "/", ")", "\u201d", "a", "```"];
const plain = process.argv[5] === "plain"; // leave out the four damages that replace every quote mark or the whole notation; only part B then
const T = {}; const samples = [];
function run(group, c, dam) {
  const [real, ex] = SN[c]; const e = JSON.stringify(ex); const t = JOIN[pick(JK)](QUOTE_AS[pick(QK)](e), ANSWER_AS[pick(AK)](dam));
  const s = (T[group] ??= { n: 0, newWrong: 0, mainWrong: 0, oldWrong: 0, newWrongMainRefused: 0 }); s.n++;
  const says = attempt(SN[c][2], dam.slice(Math.max(0, dam.indexOf("{")), dam.lastIndexOf("}") + 1)); const whole = attempt(JSON.parse, dam.slice(Math.max(0, dam.indexOf("{")), dam.lastIndexOf("}") + 1));
  const wrong = (S) => { const g = attempt(S[c][2], t); return g === null ? null : !(whole && says && eq(g.v, says.v)) && !eq(g.v, attempt(S[c][2], good(JSON.stringify(real))).v) ? g : false; };
  const n = wrong(SN), m = wrong(SM), o = wrong(SO); if (m) s.mainWrong++; if (o) s.oldWrong++;
  if (n) { s.newWrong++; if (m === null) { s.newWrongMainRefused++; if (samples.filter((x) => x.startsWith(group)).length < 12) samples.push(`${group} [${c}] got ${JSON.stringify(n.v).slice(0, 90)}\n${t}\n`); } }
}
for (const [c, [real]] of Object.entries(SN)) for (const p of [0, 2]) {
  const g = good(JSON.stringify(real, null, p));
  for (let i = 0; !plain && i <= g.length; i++) for (let k = 0; k < 3; k++) {
    run("cut off anywhere", c, g.slice(0, i)); run("1 edit: delete", c, g.slice(0, i) + g.slice(i + 1)); run("1 edit: delete two", c, g.slice(0, i) + g.slice(i + 2));
    const x = pick(MARKS); run("1 edit: insert", c, g.slice(0, i) + x + g.slice(i)); run("1 edit: replace", c, g.slice(0, i) + x + g.slice(i + 1));
  }
  for (let k = 0; k < (plain ? 1500 : 3000); k++) for (const n of [2, 3, 4]) {
    let d = JSON.stringify(real, null, p); const list = Object.entries(DAMAGE).filter(([k]) => !plain || !/full-width|guillemets|HTML-escaped|YAML/.test(k)).map((x) => x[1]);
    for (let j = 0; j < n; j++) { if (r(2)) { try { d = pick(list)(d); } catch { /* not JSON any more: YAML cannot be made */ } } else { const i = r(d.length + 1); d = d.slice(0, i) + (r(2) ? pick(MARKS) : "") + d.slice(i + r(3)); } }
    run(`${n} slips`, c, good(d));
  }
}
console.table(T); console.log(samples.join("\n----\n"));
