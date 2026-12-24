// Usage: node review/swarm-finish/intake-notes.mjs <checkout>
// (a) time of extractJsonObject on a good reply followed by many unclosed brackets; (b) prompt text about cutting vs. what the clamp does; (c) mapping example parsed.
import { pathToFileURL } from "node:url"; import { resolve } from "node:path"; const d = process.argv[2]; const I = await import(pathToFileURL(resolve(d, "src/osa/intake.ts")).href);
const D = await import(pathToFileURL(resolve(d, "src/domain/intake.ts")).href);
for (const n of [5000, 20000, 40000]) for (const ch of ["[", "{"]) { const t = performance.now(); try { I.extractJsonObject('{"a":1}\n' + ch.repeat(n)); } catch {} console.log(`(a) ${n} x "${ch}" after the object: ${Math.round(performance.now() - t)} ms`); }
const c = D.clampOversizePlanStrings({ tldr: ["a".repeat(900), "b", "c"], problem: "p".repeat(5000), acceptanceCriteria: ["x".repeat(900)], inScope: ["y".repeat(900)] });
console.log("(b) fields cut silently for the model:", c.clamps.map((x) => x.field).join(", ") || "none", "| prompt says nothing is cut:", /nothing is silently cut/.test(I.buildIntakePrompt({ prompt: "x", files: [], memory: null, maxItems: 8 })));
