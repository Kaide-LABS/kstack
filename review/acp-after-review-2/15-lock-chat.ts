// A left-over .git/index.lock (or HEAD.lock): what does the chat say, and does deleting the file and `continue` finish the build? Works in a checkout of main too.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atGate, codeOf, repo, row, say, startAgent } from "./kit.ts";
await Promise.all(["index.lock", "HEAD.lock"].map(async (name) => {
  const h = await startAgent(), dir = await repo(), id = await atGate(h, dir), lock = join(dir, ".git", name);
  writeFileSync(lock, ""); let t = (await say(h, id, `approve ${codeOf(h, id)}`)).text;
  row(`${name}: finished with the file there`, /FINISHED OK/.test(t)); console.log(`   ${t.split("\n").filter((l) => /\.lock|Reply|remove|delete/i.test(l)).map((l) => l.slice(0, 330)).join("\n   ")}`);
  rmSync(lock); t = (await say(h, id, "continue")).text; row(`${name}: finished after deleting it and \`continue\``, /FINISHED OK/.test(t)); if (!/FINISHED OK/.test(t)) console.log(t.slice(0, 500)); await h.stop();
}));
process.exit(0);
