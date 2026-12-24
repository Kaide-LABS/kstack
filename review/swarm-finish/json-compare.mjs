// Usage: node review/swarm-finish/json-compare.mjs <main-checkout> <branch-checkout>
// Runs the same replies through extractJsonObject on both; lists every reply that main accepted and the branch refuses or reads differently.
import { pathToFileURL } from "node:url"; import { resolve } from "node:path";
const [a, b] = process.argv.slice(2);
const load = async (d) => (await import(pathToFileURL(resolve(d, "src/osa/intake.ts")).href)).extractJsonObject;
const M = await load(a), B = await load(b), F = "```";
const real = { tldr: ["a", "b", "c"], n: { x: [1, 2] } }, R = JSON.stringify(real);
const cases = {
  "plain": R, "pretty": JSON.stringify(real, null, 2), "fenced": `${F}json\n${R}\n${F}`,
  "braces in string": '{"a":"} { ]["}', "escaped quote": '{"a":"x\\"}{\\\\"}', "unicode escape": '{"a":"\\u007d\\u0022"}', "fence in string": JSON.stringify({ a: `${F}js\n{b:1}\n${F}` }),
  "trailing prose": `${R} thanks`, "trailing prose with }": `${R} thanks :} bye`, "trailing prose {x}": `${R} (see {x})`,
  "trailing citation [1]": `${R}\nSources: [1], [2].`, "trailing []": `${R}\nOpen questions: []`, "fenced then citation [1]": `${F}json\n${R}\n${F}\nBased on [1] and [2].`,
  "fenced then {}": `${F}json\n${R}\n${F}\nI left {} empty.`, "trailing [\"x\"]": `${R}\nTags: ["x"]`, "trailing markdown link": `${R}\nSee [docs](http://x).`, "trailing checkbox [ ]": `${R}\n- [ ] review`,
  "trailing [2026]": `${R}\nChecked [2026].`,
  "small example before fenced real": `The shape {"ok":true} is used.\n${F}json\n${R}\n${F}`, "{} before fenced real": `I start from {} and fill it.\n${F}json\n${R}\n${F}`,
  "{braces} before fenced real": `I use {braces}.\n${F}json\n${R}\n${F}`, "small bare before bare real": `{"ok":true}\n${R}`,
  "two fences": `${F}json\n{"ok":1}\n${F}\n${F}json\n${R}\n${F}`, "same object twice": `${F}json\n${R}\n${F}\n${F}json\n${R}\n${F}`, "array before": `[1]\n${R}`, "wrapped in array": `[${R}]`, "array of two": `[${R},${R}]`,
  "truncated": R.slice(0, -1), "truncated in string": '{"a":"b', "truncated inner complete": '{"a":{"b":1},', "small then truncated real": `{"ok":true}\n${R.slice(0, -3)}`, "small then truncated fenced": `{"ok":true}\n${F}json\n${R.slice(0, -3)}\n${F}`,
  "truncated then fenced good": `{"a": \n${F}json\n${R}\n${F}`, "extra } at end": `${R}}`, "trailing comma": '{"a":1,}', "BOM": "\ufeff" + R, "crlf": JSON.stringify(real, null, 2).replace(/\n/g, "\r\n"),
};
const run = (f, s) => { try { return "OK " + JSON.stringify(f(s)); } catch (e) { return "REFUSED " + e.message.split("\n")[0].slice(0, 90); } };
let worse = 0;
for (const [k, s] of Object.entries(cases)) { const m = run(M, s), n = run(B, s); const bad = m.startsWith("OK") && m !== n; worse += bad; console.log(`${bad ? "WORSE " : m === n || (m[0] === "R" && n[0] === "R") ? "same  " : "newly accepted"} ${k}\n        main:   ${m}\n        branch: ${n}`); }
// random single objects, with random plain prose around them: must read the same
let seed = 7; const r = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; }; const ch = ['"', "\\", "{", "}", "[", "]", F, "\n", "a", "é", "\u2028", ",", ":"];
const str = () => Array.from({ length: r(9) }, () => ch[r(ch.length)]).join(""); const val = (d) => { const k = r(d > 3 ? 3 : 5); return k === 0 ? str() : k === 1 ? r(99) : k === 2 ? null : k === 3 ? Array.from({ length: r(4) }, () => val(d + 1)) : Object.fromEntries(Array.from({ length: r(4) }, () => [str(), val(d + 1)])); };
let diff = 0; for (let i = 0; i < 50000; i++) { const o = { k: val(0), z: val(0) }; let s = JSON.stringify(o, null, r(2) * 2); if (r(2)) s = `${F}json\n${s}\n${F}`; if (r(2)) s = "Here: " + s + "\nDone, thanks."; if (run(M, s) !== run(B, s)) diff++; }
console.log(`\nfuzz: 50000 single objects, ${diff} read differently\nWORSE cases: ${worse}`); process.exitCode = worse || diff ? 1 : 0;
