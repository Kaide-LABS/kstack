// Usage: node review/swarm-finish/compare-old-tasks.mjs <main-checkout> <branch-checkout>
// 20000 random result sets WITHOUT expect_max_parts: the printed comparison must be the same text on main and branch.
// Then: old tasks plus tightlycoupled rows must give the old tasks' own ratios.
import { pathToFileURL } from "node:url"; import { resolve } from "node:path";
const [a, b] = process.argv.slice(2); const load = (d) => import(pathToFileURL(resolve(d, "bench/lib/compare.ts")).href); const M = await load(a), B = await load(b);
let seed = 11; const r = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const row = (task, variant, repeat, mp, extra = {}) => { const bad = r(8) === 0, dead = bad && r(2) === 0; return { task, variant, repeat, source: "fake", build_wall_ms: dead || r(15) === 0 ? null : 1000 + r(100000), total_wall_ms: dead ? null : 200000, tokens: dead || r(15) === 0 ? null : 1000 + r(90000), token_source: "reported", turns: r(9), parallel_engaged: variant === "swarm" && r(4) > 0, tests_pass: 3, tests_fail: r(2), checks: [{ name: "c1", pass: !dead && r(9) > 0 }, { name: "c2", pass: !dead && r(9) > 0 }], osa_run_id: dead ? null : "x", build_started: !dead, error: bad ? "died" : null, ...(mp ? { max_parts: mp, ...(dead ? {} : { parts_made: variant === "swarm" ? r(6) : 0, builders_overlapped: r(5) }) } : {}), ...extra }; };
const set = (names, mp, extra) => names.flatMap((t) => [0, 1, 2].slice(0, 1 + r(3)).flatMap((i) => [row(t, "sequential", i, mp, extra), row(t, "swarm", i, mp, extra)]));
let diff = 0, ratio = 0, thrown = 0; const seen = {};
for (let i = 0; i < 20000; i++) {
  const rows = set(["t1", "t2", "t3"].slice(0, 1 + r(3)), r(2) ? 1 + r(5) : 0);
  let m, n; try { m = M.compareRuns(rows); n = B.compareRuns(rows); } catch (e) { thrown++; if (thrown === 1) console.log(e); continue; }
  seen[m.overall] = (seen[m.overall] ?? 0) + 1;
  if (M.renderComparison(m) !== B.renderComparison(n)) diff++;
  const mixed = B.compareRuns([...rows, ...set(["tightlycoupled"], 4, { expect_max_parts: 2 })]);
  if (mixed.wallRatio !== m.wallRatio || mixed.tokenRatio !== m.tokenRatio) ratio++;
}
console.log({ sets: 20000, thrown, overallOnMain: seen, textDiffers: diff, ratioChangedByAddingTightlycoupled: ratio }); process.exitCode = diff || ratio || thrown ? 1 : 0;
