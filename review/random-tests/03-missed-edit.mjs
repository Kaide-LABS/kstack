// usage: node 03-missed-edit.mjs <checkout> [rounds]: a tracked file is rewritten with the same length straight after a commit. Does uncommittedPaths list it?
import { execFileSync } from "node:child_process"; import { mkdtempSync, rmSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join, resolve } from "node:path"; import { pathToFileURL } from "node:url";
const [dir, rounds = "60"] = process.argv.slice(2); const { uncommittedPaths, stageAllAndCommit } = await import(pathToFileURL(resolve(dir, "src/verify/git.ts")).href);
const r = mkdtempSync(join(tmpdir(), "rv-miss-")); const g = (...a) => execFileSync("git", a, { cwd: r, encoding: "utf8" });
g("init", "-q"); g("config", "user.name", "t"); g("config", "user.email", "t@example.com");
let missed = 0, commitMissed = 0;
for (let i = 0; i < Number(rounds); i++) { writeFileSync(join(r, "f"), String(1000 + 2 * i)); g("add", "f"); g("commit", "-qm", "x"); writeFileSync(join(r, "f"), String(1001 + 2 * i));
  if ((await uncommittedPaths(r, [".osa"])).length === 0) missed++;
  await stageAllAndCommit(r, "w", [".osa"]).catch(() => commitMissed++); }
rmSync(r, { recursive: true }); console.log(`${dir.split("/").pop()}: edit missing from the list ${missed}/${rounds}, missing from the commit ${commitMissed}/${rounds}`);
