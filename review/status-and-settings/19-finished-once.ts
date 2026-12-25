// Is a finished build announced exactly once, whenever KStack is killed around its end? Then polite words and a mixed message. Usage: node 11-finished-once.ts <seed> <runs>
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atGate, codeOf, each, paid, random, repo, resume, runsOf, say, sleep, startAgent } from "./chat-kit.ts";
const [seed = 1, runs = 9] = process.argv.slice(2).map(Number), tally: Record<string, number> = {};
await each(Array.from({ length: runs }, (_, i) => seed + i), 3, async (n) => {
  const r = random(n); let h = await startAgent(); const dir = await repo(), id = await atGate(h, dir), run = (await runsOf(dir))[0] as string;
  void h.send(id, `approve ${codeOf(h, id)}`).catch(() => undefined);
  const result = join(dir, ".osa", "runs", run, "mcp-result.json");
  while (!existsSync(result) || (await readFile(result, "utf8")) === "") await sleep(1);
  await sleep(r(30)); h.child.kill("SIGKILL"); await h.exited; let told = (h.seen(id).text().match(/FINISHED OK/g) ?? []).length; const before = told;
  h = await startAgent({}, { dir: h.dir }); await resume(h, id, dir); const plans = (await paid(h))["intake"];
  for (const m of [["continue", "danke", "ok", "ok but use blue"][r(4)] as string, "thanks", "continue", "yes", "ok but use blue"]) told += ((await say(h, id, m)).text.match(/FINISHED OK/g) ?? []).length;
  const k = `told ${before} before the kill, ${told} in all; new plans paid ${((await paid(h))["intake"] ?? 0) - (plans ?? 0)}`; tally[k] = (tally[k] ?? 0) + 1; await h.stop();
});
console.log(tally); process.exit(0);
