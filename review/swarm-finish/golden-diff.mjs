// Usage: node review/swarm-finish/golden-diff.mjs <main-checkout> <branch-checkout>
// Compares every string in the three re-recorded golden files line by line and prints the distinct removed and added lines with their counts.
import { readFileSync } from "node:fs"; import { resolve } from "node:path"; import { execFileSync } from "node:child_process"; import { mkdtempSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os";
const [a, b] = process.argv.slice(2); const t = mkdtempSync(resolve(tmpdir(), "gd-"));
for (const f of ["src/osa/parallel-off-baseline.golden.json", "src/dispatch/golden/reviewer-prompts-standard.json", "src/osa/handover-model.golden.json"]) {
  const flat = (v, p, o) => { if (v !== null && typeof v === "object") { if (Object.keys(v).length === 0) o[p] = "<empty>"; for (const k of Object.keys(v)) flat(v[k], `${p}/${k}`, o); } else o[p] = String(v); return o; };
  const A = flat(JSON.parse(readFileSync(resolve(a, f), "utf8")), "", {}), B = flat(JSON.parse(readFileSync(resolve(b, f), "utf8")), "", {});
  const ks = [...new Set([...Object.keys(A), ...Object.keys(B)])]; const ch = ks.filter((k) => A[k] !== B[k]); const seen = new Map();
  for (const k of ch) { if (!(k in A) || !(k in B)) { console.log("KEY SET CHANGED", k); continue; } writeFileSync(t + "/a", A[k]); writeFileSync(t + "/b", B[k]); let d = ""; try { execFileSync("diff", [t + "/a", t + "/b"]); } catch (e) { d = e.stdout.toString(); } for (const l of d.split("\n").filter((x) => /^[<>]/.test(x))) seen.set(l, (seen.get(l) ?? 0) + 1); }
  console.log(`\n### ${f}: ${ch.length} of ${ks.length} values differ\n    ${ch.map(k=>k.slice(0,100)).join("\n    ")}`); for (const [l, n] of seen) console.log(`${n}x ${l}`);
}
