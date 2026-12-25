// Question 2: a commit hook that formats what is committed and stages it again, as lint-staged with prettier does. node formatting-hook.mjs <checkout>
import { execFileSync } from "node:child_process"; import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join, resolve } from "node:path"; import { pathToFileURL } from "node:url";
const G = await import(pathToFileURL(join(resolve(process.argv[2]), "src/verify/git.ts")).href);
for (const rel of [".", "packages/app"]) {
  const top = mkdtempSync(join(tmpdir(), "ks-fmt-")), dir = join(top, rel); mkdirSync(dir, { recursive: true });
  const git = (...a) => execFileSync("git", a, { cwd: top, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q"); git("config", "user.name", "t"); git("config", "user.email", "t@example.invalid"); writeFileSync(join(dir, "r.md"), "x\n"); git("add", "."); git("commit", "-qm", "start");
  const h = join(top, ".git/hooks/pre-commit"); writeFileSync(h, '#!/bin/sh\ncd "$(git rev-parse --show-toplevel)"\ngit diff --cached --name-only --diff-filter=AM | while read -r f; do grep -q formatted "$f" || echo formatted >> "$f"; git add -- "$f"; done\n'); chmodSync(h, 0o755);
  const say = async (what, f) => { let r; try { r = await f(); r = "ok"; } catch (e) { r = `FAILS: ${String(e.message).replaceAll(top, "<t>").replace(/\s+/g, " ").slice(0, 170)}`; } console.log(`  ${what}: ${r}; git status: ${git("status", "--short").replaceAll("\n", ", ") || "clean"}; KStack sees changes: ${(await G.workingTreeChanges(dir, [".osa"])).hasAny}`); };
  console.log(rel === "." ? "at the top of the repository" : "in a subfolder");
  writeFileSync(join(dir, "code.txt"), "by the builder\n"); await say("KStack commits what a turn left", () => G.stageAllAndCommit(dir, "turn 1", [".osa"]));
  if ((await G.workingTreeChanges(dir, [".osa"])).hasAny) await say("the next turn changes nothing, KStack commits again", () => G.stageAllAndCommit(dir, "turn 2", [".osa"]));
  rmSync(top, { recursive: true, force: true });
}
