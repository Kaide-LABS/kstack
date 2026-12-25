// The whole chat: Stop while the spec is written (an AI text call), on a machine where `ps` takes 3 seconds. Is every process of the AI tool gone afterwards?
// Usage: node 08-stop-slow-ps.ts   (to try another checkout, copy review/ into it and run it there)
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alive, cancel, goOf, hangingPids, repo, say, short, sleep, startAgent } from "./kit.ts";
const real = execFileSync("sh", ["-c", "command -v ps"], { encoding: "utf8" }).trim(), bin = await mkdtemp(join(tmpdir(), "kstack-ps-")), path = process.env["PATH"] as string;
await writeFile(join(bin, "ps"), `#!/bin/sh\nsleep 3\nexec ${real} "$@"\n`); await chmod(join(bin, "ps"), 0o755);
for (const [name, p] of [["ps as usual", path], ["ps takes 3 s", `${bin}:${path}`]] as const) {
  process.env["PATH"] = p;
  const h = await startAgent({ hang: "spec" }), dir = await repo(), id = await h.open(dir);
  await say(h, id, "make me a word counter");
  const build = h.send(id, goOf(h, id)), pids = await hangingPids(h.dir), from = h.seen(id).updates.length;
  await cancel(h, id); const t = Date.now(); await build; const ms = Date.now() - t; await sleep(12_000);
  console.log(`${name}: the Stop took ${ms} ms and said "${short(h.seen(id).text(from), 60)}"; AI processes still running 12 s later: ${pids.filter(alive).length} of ${pids.length}`);
  for (const x of pids) try { process.kill(x, "SIGKILL"); } catch { /* gone */ } await h.stop();
}
process.exit(0);
