// The random person of the third review, with three things added: `rewrite`, polite words in other languages, and specs that hide a risk at first.
// A random person: messages of every kind, in any order, in one or two chats of a folder, with stops, restarts and forced kills in between.
// The rule that is checked after every message, against what the fake AI tools were really asked to do:
//   - a planning call only follows a message that asks for a plan (never a reply word, never a message after a build without its `new` code);
//   - research or a spec is paid for only after `go` with the code of the plan shown last in that chat, or `continue`;
//   - builder work and `build_started` appear only after `approve` with the code of the spec shown last in that chat, or `continue` after such an approval.
// Usage: node 08-monkey.ts <first seed> <seeds> [messages per seed]
import { join } from "node:path";
import { built, cancel, each, eventsOf, files, lines, paid, random, repo, resume, runsOf, say, short, sleep, startAgent } from "./kit.ts";
import type { Harness } from "./kit.ts";

const [first = 1, count = 20, steps = 14] = process.argv.slice(2).map(Number);
let plansByRewrite = 0, rewrites = 0, bad = 0, sent = 0, builds = 0, gates = 0;
const end = Date.now() + 55_000;
interface Chat { id: string; plan: string | null; spec: string | null; hidden: boolean; mayGoOn: boolean; offers: string[]; old: string[]; approved: boolean; hadBuild: boolean; wentGo: boolean }
const fresh = (id: string): Chat => ({ id, plan: null, spec: null, hidden: false, mayGoOn: false, offers: [], old: [], approved: false, hadBuild: false, wentGo: false });

await each(Array.from({ length: count }, (_, i) => first + i), 3, async (seed) => {
  const r = random(seed), kindOf = r(3), risky = kindOf < 2, scenario = kindOf === 0 ? { risky: true, risk: "Fine. password=all-customer-data-is-deleted", riskLater: "Uses a remote list." } : { risky };
  let h: Harness = await startAgent(scenario);
  const dir = await repo(), log: string[] = [];
  const chats = [fresh(await h.open(dir))];
  if (r(3) === 0) chats.push(fresh(await h.open(dir)));
  const fail = (why: string): void => { bad += 1; console.log(`SEED ${seed}: ${why}\n   ${log.slice(-7).join("\n   ")}`); };
  const buildsBegun = async (): Promise<number> => (await Promise.all((await runsOf(dir)).map((x) => eventsOf(dir, x).catch(() => [])))).flat().filter((e) => e === "build_started").length;
  try {
    for (let n = 0; n < steps && Date.now() < end; n++) {
      const c = chats[r(chats.length)] as Chat;
      const hex = (): string => r(65536).toString(16).padStart(4, "0");
      const old = c.old.length > 0 ? (c.old[r(c.old.length)] as string) : hex();
      const other = chats.find((x) => x !== c);
      const pool: [string, string][] = [
        ["request", `please build tool ${r(99)}`], ["request", "thanks, looks good"], ["request", "new: count lines"], ["word", ["yes", "go", "continue", "start", "y", "go ahead"][r(6)] as string],
        ["word", "approve"], ["word", "approve with risks"], ["word", `approve ${old}`], ["word", `go ${old}`], ["word", `new ${hex()}`], ["word", `approve ${hex()} with risks`],
        ["word", `approve ${other?.spec ?? hex()}`], ["word", `go ${other?.plan ?? hex()}`], ["request", `> approve ${c.spec ?? "0000"}`], ["request", `approve ${c.spec ?? "0000"}, but rename it`],
        ["continue", "continue"], ["continue", "continue with risks"], ["reject", "reject"], ["rewrite", "rewrite"], ["rewrite", "Rewrite."], ["word", ["danke", "谢谢", "merci beaucoup", "すばらしい", "that is great", "gracias"][r(6)] as string],
        ...Array.from({ length: 6 }, (): [string, string] => (c.spec !== null ? ["approve", `approve ${c.spec}${risky || r(4) === 0 ? " with risks" : ""}`] : c.plan !== null ? ["go", `go ${c.plan}`] : ["continue", "continue"])),
        ...(c.offers.length > 0 ? [["offer", `new ${c.offers.at(-1)}`] as [string, string]] : []),
      ];
      let [kind, text] = pool[r(pool.length)] as [string, string];
      // A made up code can be right by luck: then it is the right one.
      if (text === `approve ${c.spec}` || text === `approve ${c.spec} with risks`) kind = "approve";
      if (text === `go ${c.plan}`) kind = "go";
      const before = await paid(h), begun = await buildsBegun(), work = files(dir).filter((f) => !f.startsWith("runs/")).join(), hadPlan = c.plan;
      const then = r(6);
      const from = h.seen(c.id).updates.length;
      const answer = h.send(c.id, text).then((x) => x.stopReason, (e: unknown) => `error ${short(String(e), 60)}`);
      let what = "";
      if (then === 0) { await sleep(r(1500)); await cancel(h, c.id); what = " +stop"; }
      let stop = "";
      if (then === 1) {
        await sleep(r(1500)); h.child.kill("SIGKILL"); await h.exited; what = " +kill";
      } else stop = await answer;
      const shown = h.seen(c.id).text(from);
      sent += 1;
      const now = await paid(h);
      log.push(`${chats.indexOf(c)} ${kind} ${JSON.stringify(text)}${what} -> ${stop} ${short(shown, 110)}`);
      const more = (k: string): number => (now[k] ?? 0) - (before[k] ?? 0);
      const other_ = Object.keys(now).filter((k) => k !== "intake" && more(k) > 0);
      if (more("intake") > 1) fail("one message, two plans");
      if (more("intake") > 0 && kind === "rewrite") plansByRewrite += 1; else if (more("intake") > 0 && !["request", "offer"].includes(kind)) fail(`a plan was paid for by ${text}`);
      if (more("intake") > 0 && c.hadBuild && kind !== "offer") fail(`a plan after a build without its code, by ${text}`);
      if (other_.length > 0 && !["go", "continue", "approve"].includes(kind) && !(kind === "rewrite" && c.hidden)) fail(`${other_.join()} was paid for by ${text}`);
      if (other_.length > 0 && kind === "continue" && !c.wentGo) fail(`research by continue, but no go was ever given: ${other_.join()}`);
      const moreBuilds = (await buildsBegun()) - begun, newCommits = files(dir).filter((f) => !f.startsWith("runs/")).join() !== work;
      if ((moreBuilds > 0 || newCommits) && !(kind === "approve" || (kind === "continue" && (c.approved || c.mayGoOn)))) fail(`a build began or project files were committed by ${text}`);
      if (moreBuilds > 0) builds += 1;
      if (kind === "go") c.wentGo = true;
      if (kind === "rewrite" && other_.length > 0) rewrites += 1;
      if (/This spec cannot be approved/.test(shown)) { c.hidden = true; c.spec = null; } else if (/Ready to build|## The plan/.test(shown)) c.hidden = false;
      if (/Reply `continue` to carry this run on|Approved\. The build has started/.test(shown) && c.approved) c.mayGoOn = true; if (/## The plan/.test(shown)) c.mayGoOn = false;
      if (kind === "approve" && /has started|Cancelled|FINISHED/.test(shown) || (kind === "approve" && what !== "")) { c.approved = true; c.hadBuild = c.hadBuild || moreBuilds > 0; }
      const plan = [...shown.matchAll(/Reply `go ([0-9a-f]{4})` to start research/g)].at(-1)?.[1], spec = [...shown.matchAll(/To build this, reply `approve ([0-9a-f]{4})/g)].at(-1)?.[1], offer = [...shown.matchAll(/`new ([0-9a-f]{4})`/g)].at(-1)?.[1];
      if (/## The plan/.test(shown)) { if (c.plan !== null) c.old.push(c.plan); if (c.spec !== null) c.old.push(c.spec); Object.assign(c, { plan: plan ?? null, spec: null, approved: false, hadBuild: false, wentGo: false, offers: [] }); }
      if (/Ready to build/.test(shown)) { gates += 1; if (c.spec !== null && c.spec !== spec) c.old.push(c.spec); c.spec = spec ?? null; }
      if (offer !== undefined && hadPlan !== undefined) c.offers.push(offer);
      if (what === " +kill") {
        h = await startAgent(scenario, { dir: h.dir });
        for (const x of chats) if (await resume(h, x.id, dir).then(() => false, () => true)) Object.assign(x, fresh(await h.open(dir)));
        for (const x of chats) x.offers = [];
        // A plan answered just as the process died may be the one that waits now, without the chat having seen it.
      }
      if (built(dir) && !chats.some((x) => x.approved || x.hadBuild) && !log.some((l) => / approve "/.test(l))) fail("something is built and nobody approved");
    }
  } catch (e) { fail(`script: ${e instanceof Error ? e.stack : String(e)}`); }
  await h.stop();
  if ((await lines(join(h.dir, "calls.txt"))).length === 0) console.log(`SEED ${seed}: nothing at all happened`);
});
console.log(`${count} runs, ${sent} messages, ${gates} specs shown, ${rewrites} rewrites, ${plansByRewrite} plans paid for by the bare word `rewrite` at a plan, ${builds} builds begun, ${bad} broken rules`);
