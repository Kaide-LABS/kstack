// Real texts of public projects about sign-in, keys and tokens (OWASP, Kubernetes, Rust, Supabase, spec-kit ...). Usage: 13-public-texts.ts <main checkout> <folder with downloaded .md files>
// How many lines lose something to the redactor, and which of them would take the approval code away? The files are only read as text.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { hidesText } from "../../src/acp/quote.ts";
import { takenOut } from "../../src/util/redact.ts";
const [main = ".", dir = "."] = process.argv.slice(2);
const there = (await import(pathToFileURL(join(main, "src/acp/quote.ts")).href)) as { hidesText: (t: readonly string[]) => boolean };
let all = 0, marked = 0, no = 0, noMain = 0;
for (const f of readdirSync(dir)) {
  const lines = readFileSync(join(dir, f), "utf8").split(/\r?\n/).filter((l) => l.trim() !== ""); let m = 0; const bad: string[] = [];
  for (const l of lines) { all += 1; const out = takenOut(l); if (out.length === 0) continue; m += 1; if (hidesText([l])) bad.push(out.join(" | ").slice(0, 90)); if (there.hidesText([l])) noMain += 1; }
  marked += m; no += bad.length; console.log(`${f}: ${lines.length} lines, ${m} lose something, ${bad.length} would take the code away`); for (const b of bad.slice(0, 8)) console.log(`     ${b}`);
}
console.log(`in all: ${all} lines, ${marked} lose something, ${no} take the code away here, ${noMain} on main`);
