// Stop (or a typed message, which T3 Code turns into one) soon after the approval: can the approved run still be carried on?
import { atGate, built, cancel, codeOf, events, methods, plans, repo, row, runOf, say, short, sleep, startAgent } from "./kit.ts";
import { readdir } from "node:fs/promises";
const verbose = process.argv.includes("-v"); const times = process.argv.slice(2).filter((a) => a !== "-v").map(Number);
const one = async (ms: number): Promise<void> => {
  const h = await startAgent({}); const dir = await repo(); const { id } = await atGate(h, dir);
  const b = h.send(id, `approve ${codeOf(h, id)}`); await sleep(ms); await cancel(h, id); const stop = await b;
  const ev = (await events(dir)).slice(-3).join(",");
  const typed = await say(h, id, "how is it going?");
  const c1 = await say(h, id, "continue"); const ok1 = /FINISHED OK/.test(c1.text);
  let more = "";
  if (!ok1) {
    const c2 = await say(h, id, "continue"); more = ` | second continue: ${/FINISHED OK/.test(c2.text) ? "FINISHED OK" : /Ready to build/.test(c2.text) ? "asks for approval" : short(/Problems:[\s\S]*/.exec(c2.text)?.[0] ?? c2.text, 200)}`;
    if (/Ready to build/.test(c2.text)) more += ` -> ${/FINISHED OK/.test((await say(h, id, `approve ${codeOf(h, id)}`)).text) ? "FINISHED OK" : "failed"}`;
  }
  row(`stop after ${ms} ms (${stop.stopReason}; last events ${ev})`, `continue: ${ok1 ? "FINISHED OK" : /Ready to build/.test(c1.text) ? "asks for approval" : "FAILS"} built=${built(dir)} plans=${await plans(h)}${more}`);
  if (verbose) { console.log("--- typed:\n" + typed.text + "\n--- continue:\n" + c1.text); console.log(await readdir((await runOf(dir)).state)); console.log((await events(dir)).join(" ")); }
  await h.stop();
};
while (times.length > 0) await Promise.all(times.splice(0, 3).map(one));
process.exit(0);
