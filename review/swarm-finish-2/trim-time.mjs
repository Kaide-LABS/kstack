// Usage: node trim-time.mjs <branch-checkout>   Shows where the hostile-input time goes: the same reply with and without the long whitespace run.
import { pathToFileURL } from "node:url"; import { resolve } from "node:path";
const { extractJsonObject: X } = await import(pathToFileURL(resolve(process.argv[2], "src/osa/intake.ts")).href);
for (const n of [2500, 5000, 10000]) for (const ws of [0, 10 * n]) { const s = '{"a":'.repeat(n) + '"' + "\n".repeat(ws) + "x"; const q = performance.now(); try { X(s); } catch {} console.log(`${n} open objects, ${ws} newlines, ${s.length} chars: ${Math.round(performance.now() - q)} ms`); }
