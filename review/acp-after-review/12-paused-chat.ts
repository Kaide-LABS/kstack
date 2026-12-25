// A chat's process is paused (not closed) during a build; a second chat then takes the folder; the first goes on. Do both ever build? Usage: node 12-paused-chat.ts
import { alive, codeOf, go, hangingPids, atGate, repo, say, short, sleep, startAgent } from "./kit.ts";
const a = await startAgent({ hang: "turn" }), dir = await repo(), id = await atGate(a, dir), at = Date.now(), log = (s: string): void => console.log(`${String(Math.round((Date.now() - at) / 1000)).padStart(3)} s  ${s}`);
void a.send(id, `approve ${codeOf(a, id)}`).catch(() => undefined); const pids = await hangingPids(a.dir); log("A builds");
const b = await startAgent(), id2 = await b.open(dir); await say(b, id2, "make another tool");
log(`B asks while A works: ${short((await go(b, id2)).text, 90)}`);
a.child.kill("SIGSTOP"); const from = a.seen(id).updates.length;
log("A is paused"); const t = (await go(b, id2)).text; log(`B asks again: ${short(t, 160)}`); log(`A's AI processes while paused: ${pids.filter(alive).length}`);
a.child.kill("SIGCONT"); await sleep(5_000); log(`A goes on: AI processes left ${pids.filter(alive).length}; A says: ${short(a.seen(id).text(from), 260)}`);
log(`A "continue": ${short((await say(a, id, "continue")).text, 120)}`);
log(`B approves: ${/FINISHED OK/.test((await say(b, id2, `approve ${codeOf(b, id2)}`)).text)}`);
await a.stop(); await b.stop(); process.exit(0);
