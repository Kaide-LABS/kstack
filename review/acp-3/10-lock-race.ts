// Two processes find the same leftover folder lock (its process is gone) at the same moment. Can both get the folder? The lock is src/util/lock.ts, as on `main`.
import { fork } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLockAt } from "../../src/util/lock.ts";
if (process.argv[2] === "child") {
  process.on("message", (m: { path: string; at: number }) => {
    while (Date.now() < m.at); // the same millisecond
    acquireLockAt(m.path, "x").then(() => process.send?.("got"), () => process.send?.("refused"));
  });
} else {
  const dir = await mkdtemp(join(tmpdir(), "kstack-lock-")), kids = [0, 1].map(() => fork(new URL(import.meta.url).pathname, ["child"], { silent: true }));
  let both = 0, none = 0; const n = 1500;
  for (let i = 0; i < n; i++) {
    const path = join(dir, "folder.lock");
    await writeFile(path, JSON.stringify({ pid: 4_194_000, runId: "old", host: hostname(), acquiredAt: "2026-12-01T00:00:00Z" }));
    const answers = kids.map((k) => new Promise((r) => k.once("message", r)));
    for (const k of kids) k.send({ path, at: Date.now() + 4 });
    const got = (await Promise.all(answers)).filter((a) => a === "got").length;
    if (got === 2) both += 1; if (got === 0) none += 1;
    await rm(path, { force: true });
  }
  console.log(`${n} meetings at a leftover lock: both got it ${both} times, neither ${none} times`);
  for (const k of kids) k.kill();
}
