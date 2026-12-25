// Which file operation proves who came first? K processes try the same operation on the same file at the same moment, ROUNDS times.
// "rename": each moves one file to a name of its own (what archiveResult does). "create": each makes the same new file with flag wx (what run-owner.ts does).
// node win-claim-probe.mjs [rounds] [processes]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const [a = "2000", b = "4", child] = process.argv.slice(2);
const rounds = Number(a), K = Number(b);
if (child !== undefined) {
  const dir = process.env.PROBE_DIR;
  process.on("message", async ({ kind, i, at }) => {
    while (Date.now() < at);
    let won = false;
    try {
      if (kind === "rename") await fs.promises.rename(path.join(dir, `r${i}`), path.join(dir, `r${i}.${child}`));
      else await fs.promises.writeFile(path.join(dir, `c${i}`), child, { flag: "wx" });
      won = true;
    } catch { /* lost */ }
    process.send(won);
  });
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-"));
  const kids = Array.from({ length: K }, (_, k) => spawn(process.execPath, [process.argv[1], a, b, String(k)], { env: { ...process.env, PROBE_DIR: dir }, stdio: ["ignore", "inherit", "inherit", "ipc"] }));
  await new Promise((r) => setTimeout(r, 1000));
  for (const kind of ["rename", "create"]) {
    const winners = {};
    for (let i = 0; i < rounds; i++) {
      if (kind === "rename") fs.writeFileSync(path.join(dir, `r${i}`), "x");
      const at = Date.now() + 6;
      const res = await Promise.all(kids.map((c) => new Promise((ok) => { c.once("message", ok); c.send({ kind, i, at }); })));
      const n = res.filter(Boolean).length;
      winners[n] = (winners[n] ?? 0) + 1;
    }
    console.log(`PROBE ${process.platform} node ${process.version} ${kind}: rounds by number of processes told "you did it": ${JSON.stringify(winners)}`);
  }
  for (const c of kids) c.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
