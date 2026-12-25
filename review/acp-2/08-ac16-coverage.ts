// Which lines that this branch changed does one test really execute? Usage: node --test with NODE_V8_COVERAGE=<dir>, then: 08-ac16-coverage.ts <dir> <repo> <from> <to>
import { execFileSync } from "node:child_process"; import { readFileSync, readdirSync } from "node:fs"; import { join } from "node:path"; import { stripTypeScriptTypes } from "node:module";
const [dir, repo, from, to] = process.argv.slice(2) as [string, string, string, string];
const git = (...a: string[]): string => execFileSync("git", a, { cwd: repo, encoding: "utf8", maxBuffer: 1e9 });
const cov = readdirSync(dir).flatMap((f) => (JSON.parse(readFileSync(join(dir, f), "utf8")) as { result: { url: string; functions: { functionName: string; ranges: { startOffset: number; endOffset: number; count: number }[] }[] }[] }).result);
for (const file of git("diff", "--name-only", from, to, "--", "src").split("\n").filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
  const seen = cov.filter((r) => r.url.endsWith(`/${file}`) );
  if (seen.length === 0) { console.log(`${file}: not loaded`); continue; }
  const src = stripTypeScriptTypes(readFileSync(join(repo, file), "utf8")); const starts = [0]; for (let i = 0; i < src.length; i++) if (src[i] === "\n") starts.push(i + 1);
  const added: number[] = []; for (const m of git("diff", "-U0", from, to, "--", file).matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) for (let i = 0; i < Number(m[2] ?? 1); i++) added.push(Number(m[1]) + i);
  const run = added.filter((l) => { const s = starts[l - 1] as number, e = (starts[l] ?? src.length) - 1; const text = src.slice(s, e); if (text.trim() === "" || /^\s*(\/\/|\/?\*)/.test(text)) return false; const at = s + text.search(/\S/);
    return seen.some((r) => { let best = { size: Infinity, count: 0 }; for (const f of r.functions) for (const g of f.ranges) if (g.startOffset <= at && at < g.endOffset && g.endOffset - g.startOffset <= best.size) best = { size: g.endOffset - g.startOffset, count: g.count }; return best.count > 0; }); });
  console.log(`${file}: ${added.length} lines changed, executed: ${run.length}`); for (const l of run) console.log(`   ${l}: ${src.slice(starts[l - 1] as number, (starts[l] ?? src.length) - 1).trim().slice(0, 150)}`);
}
