// A spec file changes after it was shown: can the person get out? Run: node review/acp/09-changed-spec-exit.ts
import { appendFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { built, repo, row, runIds, say, short, startAgent } from "./kit.ts";

const h = await startAgent({});
const dir = await repo();
const id = await h.open(dir);
await say(h, id, "make me a word counter");
await say(h, id, "go");
const [run] = await runIds(dir);
const folder = join(dir, "runs", run as string, "spec");
await appendFile(join(folder, (await readdir(folder))[0] as string), "\nOne more line.\n");
for (const t of ["approve", "reject", "continue", "cancel", "new: count lines instead"]) row(JSON.stringify(t), `${built(dir) ? "BUILT" : "not built"} | ${short(await say(h, id, t), 170)}`);
const next = await h.open(dir);
await say(h, next, "make me a line counter");
row("a new chat in the same folder, 'go'", short(await say(h, next, "go"), 150));
await h.stop();
const again = await startAgent({});
const fresh = await again.open(dir);
await say(again, fresh, "make me a line counter");
row("after restarting KStack, a new chat, 'go'", short(await say(again, fresh, "go"), 150));
await again.stop();
process.exit(0);
