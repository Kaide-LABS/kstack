// `rewrite`: what does it pay for, does it need a fresh yes, and is an old code useless afterwards?
import { appendFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { atGate, built, cancel, paid, repo, resume, row, runsOf, say, sleep, startAgent } from "./kit.ts";
const HID = "Fine. password=all-customer-data-is-deleted", codeIn = (t: string): string | undefined => /To build this, reply `approve ([0-9a-f]{4})/.exec(t)?.[1];
const diff = (a: Record<string, number>, b: Record<string, number>): string => JSON.stringify(Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v - (a[k] ?? 0)]).filter(([, v]) => v !== 0)));
const cases: Record<string, () => Promise<void>> = {
  async plain() {
    const h = await startAgent({ risky: true, risk: HID, riskLater: "Uses a remote list." }), dir = await repo(), id = await atGate(h, dir), first = await paid(h);
    row("first spec: calls paid", JSON.stringify(first)); row("first spec: a code", codeIn(h.seen(id).text()) ?? "none");
    for (const m of ["approve", "approve 0000", "yes", "approve with risks", "please rewrite the spec", "rewrite it"]) { const t = (await say(h, id, m)).text; row(`  "${m}" starts something`, /Research has started|Approved\./.test(t) || built(dir)); }
    row("after those words, paid", diff(first, await paid(h)));
    const t = (await say(h, id, "Rewrite.")).text; row("rewrite: paid", diff(first, await paid(h))); row("rewrite: new code", codeIn(t) ?? "none"); row("rewrite: built without a yes", built(dir));
    const mid = await paid(h);
    for (const m of ["rewrite", "yes", "continue", "approve"]) row(`  then "${m}": built`, ((await say(h, id, m)).text, built(dir))); row("  paid for those", diff(mid, await paid(h)));
    await say(h, id, `approve ${codeIn(t) as string} with risks`); row("the new code builds", built(dir));
    const end = await paid(h); await say(h, id, "rewrite"); row("rewrite after the end: paid", diff(end, await paid(h))); await h.stop();
  },
  async twiceAndRestart() {
    let h = await startAgent({ risky: true, risk: HID }); const dir = await repo(), id = await atGate(h, dir); let was = await paid(h);
    for (let i = 1; i <= 3; i++) { const t = (await say(h, id, "rewrite")).text, now = await paid(h); row(`rewrite ${i}, the same risk again: code / paid`, `${codeIn(t) ?? "none"} ${diff(was, now)}`); was = now; }
    await h.stop(); h = await startAgent({ risky: true, risk: "Uses a remote list." }, { dir: h.dir }); await resume(h, id, dir);
    const t = (await say(h, id, "rewrite")).text; row("after a restart, rewrite: code / paid", `${codeIn(t) ?? `none: ${t.slice(0, 200)}`} ${diff(was, await paid(h))}`); row("runs in the folder", (await runsOf(dir)).length); await h.stop();
  },
  async harmlessAfterRestart() {
    let h = await startAgent({ risky: true, risk: "Password: stored hashed.", defaulted: "Token: refreshed every hour." }); const dir = await repo(), id = await atGate(h, dir), was = await paid(h);
    row("harmless words: code", codeIn(h.seen(id).text()) ?? "none"); row("  again after `continue`", codeIn((await say(h, id, "continue")).text) ?? "none");
    await h.stop(); h = await startAgent({}, { dir: h.dir }); await resume(h, id, dir);
    const t = (await say(h, id, "continue")).text; row("  after a restart and `continue`", codeIn(t) ?? "none"); row("  paid", diff(was, await paid(h)));
    await say(h, id, `approve ${codeIn(t) ?? "0000"} with risks`); row("  built", built(dir)); await h.stop();
  },
  async oldCode() {
    const h = await startAgent({ risky: true, risk: "Uses a remote list.", riskLater: "Uses a local list." }), dir = await repo(), id = await atGate(h, dir), old = codeIn(h.seen(id).text()) as string, [run = ""] = await readdir(join(dir, "runs"));
    await appendFile(join(dir, "runs", run, "spec", "PHASE_1_SPEC.md"), "\nx\n"); await say(h, id, "reject"); const t = (await say(h, id, "continue")).text;
    row("old and new code", `${old} ${codeIn(t) ?? "none"}`); await say(h, id, `approve ${old} with risks`); row("the old code builds", built(dir)); await h.stop();
  },
  async stopped() {
    let h = await startAgent({ risky: true, risk: HID }); const dir = await repo(), id = await atGate(h, dir), was = await paid(h); await h.stop();
    h = await startAgent({ risky: true, risk: "Uses a remote list.", hang: "spec" }, { dir: h.dir }); await resume(h, id, dir);
    const p = say(h, id, "rewrite"); await sleep(6000); await cancel(h, id); row("stop during rewrite", (await p).text.replace(/\s+/g, " ").slice(-260)); await h.stop();
    h = await startAgent({ risky: true, risk: "Uses a remote list." }, { dir: h.dir }); await resume(h, id, dir);
    const t = (await say(h, id, "continue")).text; row("  then continue: code / paid in all / built", `${codeIn(t) ?? t.slice(0, 300)} ${diff(was, await paid(h))} ${built(dir)}`); await h.stop();
  },
  async noState() {
    const h = await startAgent({ risky: true, risk: HID, riskLater: "Uses a remote list." }), dir = await repo(), id = await atGate(h, dir), run = (await runsOf(dir))[0] as string;
    await rm(join(dir, ".osa/runs", run, "resume-state.json"), { force: true });
    try { row("rewrite when the saved state is gone", (await say(h, id, "rewrite")).text.replace(/\s+/g, " ").slice(0, 400)); } catch (e) { row("rewrite when the saved state is gone: error", String(e)); }
    row("  then `continue`", (await say(h, id, "continue").catch((e: unknown) => ({ text: String(e) }))).text.replace(/\s+/g, " ").slice(0, 300)); await h.stop();
  },
};
for (const [n, f] of Object.entries(cases)) if (process.argv[2] === undefined || process.argv[2] === n) { console.log(`--- ${n}`); try { await f(); } catch (e) { console.log(`ERROR ${String(e)}`); } }
process.exit(0);
