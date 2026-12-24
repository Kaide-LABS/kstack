// Usage: node cmp.mjs n1-new.txt n1-main.txt : wrong in the first and not in the second, grouped by damage / answer form / quote form / order / caller.
import { readFileSync as r } from "node:fs"; const L = (f) => new Set(r(f, "utf8").trim().split("\n").slice(1));
const [a, b] = [L(process.argv[2]), L(process.argv[3])]; const only = [...a].filter((x) => !b.has(x)).map((x) => JSON.parse(x)); console.log("only first:", only.length, " only second:", [...b].filter((x) => !a.has(x)).length);
for (const i of [2, 3, 4, 5, 0]) { const g = {}; for (const x of only) g[x[i]] = (g[x[i]] ?? 0) + 1; console.log(JSON.stringify(Object.fromEntries(Object.entries(g).sort((p, q) => q[1] - p[1])))); }
