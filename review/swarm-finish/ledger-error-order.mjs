// Usage: node review/swarm-finish/ledger-error-order.mjs     (run from the branch checkout)
// The goal of tightlycoupled never gives LedgerError's constructor arguments. This builds the reference with (message, code) instead of (code, message),
// which follows the goal equally well, and runs the hidden checks on it.
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { runAcceptance } from "../../bench/lib/evaluate.ts"; import { LARGE_TASKS_DIR, loadTask } from "../../bench/lib/tasks.ts";
const t = await loadTask("tightlycoupled", LARGE_TASKS_DIR); const d = mkdtempSync(join(tmpdir(), "le-")); cpSync(join(t.dir, "fixture"), d, { recursive: true }); cpSync(join(t.dir, "reference"), d, { recursive: true });
const edit = (f, g) => writeFileSync(join(d, "src", f), g(readFileSync(join(d, "src", f), "utf8")));
edit("errors.js", (s) => s.replace("constructor(code, message)", "constructor(message, code)"));
for (const f of ["money.js", "ledger.js", "statement.js"]) edit(f, (s) => s.replace(/new LedgerError\(("[A-Z_]+"), (.*?)\);/g, "new LedgerError($2, $1);"));
const r = await runAcceptance(t, d); console.log(`${r.filter((c) => c.pass).length} of ${r.length} pass; failing: ${r.filter((c) => !c.pass).map((c) => c.name).join(" | ") || "none"}`);
console.log("goal mentions the argument order:", /LedgerError\s*\(\s*(code|message)|constructor|new LedgerError/.test(t.goal)); rmSync(d, { recursive: true, force: true });
