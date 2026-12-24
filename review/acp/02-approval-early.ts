// The early-approval cases on their own, with event evidence. Run: node review/acp/02-approval-early.ts
import { built, events, repo, runIds, say, short, startAgent, row } from "./kit.ts";
import { FORCHAT_CASES } from "./cases.ts";
import { forChat } from "../../src/acp/session.ts";

for (const [scenario, plan, early] of [[{}, "yes", "yes"], [{ risky: true }, "go", "approve with risks"]] as const) {
  const h = await startAgent(scenario);
  const dir = await repo();
  const id = await h.open(dir);
  await say(h, id, "make me a word counter");
  // What a client with a message queue does: the second message goes out the moment the first turn ends.
  let shownAt = 0;
  const first = h.send(id, plan).then(() => (shownAt = Date.now()));
  const second = first.then(() => h.send(id, early));
  await second;
  const [run] = await runIds(dir);
  const ev = await events(dir, run as string);
  row(`person sends "${plan}", then queues "${early}" (risky: ${String("risky" in scenario)})`, `${built(dir) ? "BUILT" : "not built"} | build_started: ${String(ev.filter((e) => e === "build_started").length)} | ${short(h.seen(id).text().slice(h.seen(id).text().indexOf("Approved")), 60)} | gate shown ${shownAt > 0 ? "0 s before the approval" : ""}`);
  await h.stop();
}
console.log("\nWhat forChat() removes from the text a person approves:");
for (const t of FORCHAT_CASES) console.log(`  in : ${t}\n  out: ${forChat(t) || "(nothing)"}`);
process.exit(0);
