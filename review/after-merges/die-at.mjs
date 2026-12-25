// Preload (node --import): kill -9 this process at the DIE_AT-th step on a run record: just before (odd) or just after (even) a rename or write of *-result*.json.
import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
const at = Number(process.env.DIE_AT ?? 0); let n = 0;
const step = (what) => { n++; if (process.env.STEP_LOG) fs.appendFileSync(process.env.STEP_LOG, `${n} ${what}\n`); if (n === at) process.kill(process.pid, "SIGKILL"); };
const short = (p) => String(p).split("/").at(-1).replace(/claim-[0-9a-f-]+/, "claim");
for (const name of ["rename", "writeFile"]) { const real = fs.promises[name]; fs.promises[name] = async (...a) => { const on = /-result[^/]*\.json$/.test(String(a[0])); const what = `${name} ${short(a[0])}${name === "rename" ? ` -> ${short(a[1])}` : ""}`; if (on) step(`before ${what}`); const out = await real.apply(fs.promises, a); if (on) step(`after ${what}`); return out; }; }
syncBuiltinESMExports();
