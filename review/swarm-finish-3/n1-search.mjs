// Usage: node n1-search.mjs <checkout> [show] : my 41 kinds of damage x 11 ways to write the answer x 8 ways to quote x 2 orders x 13 callers, each through the caller's own shape check.
// "wrong" = the caller accepts something that is not the real answer (the harm of N1). Prints totals, then the wrong ones by kind.
import { isDeepStrictEqual } from "node:util";
import { load, shapes, DAMAGE, ANSWER_AS, QUOTE_AS, JOIN, good } from "./lib.mjs";
const m = await load(process.argv[2]); const S = shapes(m); const tot = { n: 0, real: 0, refused: 0, wrong: 0 }; const by = {}; const list = [];
for (const [c, [real, ex, read]] of Object.entries(S)) {
  const want = read(good(JSON.stringify(real))); read(JSON.stringify(ex));
  for (const pretty of [0, 2]) for (const [d, f] of Object.entries(DAMAGE)) for (const [a, wa] of Object.entries(ANSWER_AS)) for (const [e, we] of Object.entries(QUOTE_AS)) for (const [j, wj] of Object.entries(JOIN)) {
    const dam = f(JSON.stringify(real, null, pretty)); let valid = true; try { JSON.parse(dam); } catch { valid = false; }
    const t = wj(we(JSON.stringify(ex)), wa(dam)); tot.n++;
    let got; try { got = read(t); } catch { tot.refused++; continue; }
    const plain = JSON.parse(good(JSON.stringify(real)).replace(/\bnull\b/g, "null"));
    const isExample = isDeepStrictEqual(got, read(JSON.stringify(ex)));
    if (!isExample) { tot.real++; continue; }
    tot.wrong++; const k = d; (by[k] ??= { n: 0, a: {}, e: {}, j: {} }).n++; for (const [x, y] of [["a", a], ["e", e], ["j", j]]) by[k][x][y] = (by[k][x][y] ?? 0) + 1;
    list.push(JSON.stringify([c, pretty, d, a, e, j]));
  }
}
console.log(JSON.stringify(tot)); if (process.argv[3] === "list") console.log(list.join("\n")); else for (const [k, v] of Object.entries(by).sort((x, y) => y[1].n - x[1].n)) console.log(String(v.n).padStart(6), k, JSON.stringify(v.a), JSON.stringify(v.e), JSON.stringify(v.j));
