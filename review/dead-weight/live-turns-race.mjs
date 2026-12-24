// The Windows CI failure ("short read while indexing ... live-turns.json"), reproduced with the live-turn writer of a given checkout.
//   node live-turns-race.mjs <checkout> [seconds]
// On Windows, rename onto a file that git has open fails, and the writer then rewrites the file in place (src/dispatch/live-turn.ts). Here that is
// simulated on any system: rename onto live-turns.json is made to fail. The writer is the checkout's own. `git add -A` is the command stageAllAndCommit runs.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { spawn, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2]);
const seconds = Number(process.argv[3] ?? 20);
const real = fs.promises.rename;
fs.promises.rename = async (a, b) => {
  if (String(b).endsWith("live-turns.json")) throw Object.assign(new Error("EPERM (simulated: file is open)"), { code: "EPERM" });
  return real(a, b);
};
syncBuiltinESMExports();
const L = await import(pathToFileURL(join(root, "src/dispatch/live-turn.ts")).href);

const repo = fs.mkdtempSync(join(tmpdir(), "live-race-"));
execFileSync("git", ["init", "-q", repo]);
const ctx = { repoDir: repo, osaRunId: "efefefef-efef-4fef-8fef-efefefefefef", stallSeconds: 120, noTimers: true, events: { emit: async () => undefined } };
fs.mkdirSync(dirname(L.liveTurnsPath(repo, ctx.osaRunId)), { recursive: true });
const seen = new Map();
let adds = 0, stop = false;
const add = () => new Promise((ok) => {
  const p = spawn("git", ["add", "-A", "--", ":(top)"], { cwd: repo });
  let e = "";
  p.stderr.on("data", (d) => (e += d));
  p.on("close", (code) => {
    adds += 1;
    if (code !== 0) for (const l of e.split("\n").filter((x) => /^(error|fatal):/.test(x))) { const k = l.replaceAll(repo, ""); seen.set(k, (seen.get(k) ?? 0) + 1); }
    ok();
  });
});
const end = Date.now() + seconds * 1000;
// Turns start and end all the time; each start and each end writes the file at once, as in a run.
const turns = (async () => {
  for (let i = 0; !stop; i++) {
    const hs = Array.from({ length: 6 }, (_, k) => L.startLiveTurn(ctx, { turnId: `${i}-${k}`, role: "executor", part: null, provider: "codex-cli", repoDir: repo }));
    for (const h of hs) h.finish();
    await L.flushLiveTurns();
  }
})();
while (Date.now() < end) await add();
stop = true;
await turns;
console.log(`${root}: ${adds} "git add -A" runs beside the live writer; failures:`, Object.fromEntries(seen));
fs.rmSync(repo, { recursive: true, force: true });
