// Preload (node --import). Env: DIE_AT=<n> kill -9 at the n-th step on an owner or result file (odd: before, even: after; STEP_LOG lists them). HOLD_TAKE=<ms> wait before the owner file is
// made, so that two processes are both past every check. NO_TOUCH=1 the 2-second touch fails. SKEW=<ms> this process's clock is off by so much.
import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
const at = Number(process.env.DIE_AT ?? 0), hold = Number(process.env.HOLD_TAKE ?? 0), skew = Number(process.env.SKEW ?? 0); let n = 0;
const file = /(owner\.\d+|-result[^/]*|cli-run)\.json$/; const short = (p) => String(p).split("/").at(-1).replace(/claim-[0-9a-f-]+/, "claim");
const step = (what) => { n++; if (process.env.STEP_LOG) fs.appendFileSync(process.env.STEP_LOG, `${n} ${what}\n`); if (n === at) process.kill(process.pid, "SIGKILL"); };
for (const name of ["rename", "writeFile"]) { const real = fs.promises[name]; fs.promises[name] = async (...a) => {
  const on = file.test(String(a[0])); if (hold > 0 && a[2]?.flag === "wx" && /owner/.test(String(a[0]))) await new Promise((r) => setTimeout(r, hold));
  const what = `${name} ${short(a[0])}${name === "rename" ? ` -> ${short(a[1])}` : ""}`; if (on) step(`before ${what}`); const out = await real.apply(fs.promises, a); if (on) step(`after ${what}`); return out; }; }
if (process.env.NO_TOUCH) fs.promises.utimes = async () => { throw new Error("EPERM"); };
if (skew !== 0) { const real = Date.now; const D = Date; globalThis.Date = class extends D { constructor(...a) { if (a.length === 0) super(real() + skew); else super(...a); } static now() { return real() + skew; } }; }
syncBuiltinESMExports();
