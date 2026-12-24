// Usage: node two-fences.mjs <checkout>...   A good fenced answer followed by a second fenced block that is only an example.
import { pathToFileURL } from "node:url"; import { resolve } from "node:path"; const F = "```";
for (const v of process.argv.slice(2)) { const { extractJsonObject: X } = await import(pathToFileURL(resolve(v, "src/osa/intake.ts")).href);
  const s = `${F}json\n{"answer":1}\n${F}\nIt needs this package.json:\n${F}json\n{"type":"module"}\n${F}`; try { console.log(v, "reads", JSON.stringify(X(s))); } catch (e) { console.log(v, "refuses:", e.message.slice(0, 80)); } }
