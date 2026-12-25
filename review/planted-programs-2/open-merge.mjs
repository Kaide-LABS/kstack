// Question 2: KStack is killed while the merge of the parts is open; the person does what KStack then tells them ("finish it or abort it first").
// node open-merge.mjs <checkout>. Real git, KStack's own combineParts; "killed" = the script stops using it at that moment.
import { execFileSync } from "node:child_process"; import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os"; import { join, resolve } from "node:path"; import { pathToFileURL } from "node:url";
const co = resolve(process.argv[2]); const load = (p) => import(pathToFileURL(join(co, "src", p)).href);
const { combineParts } = await load("dispatch/parts-combine.ts"); const { checkResumeSafety } = await load("osa/resume-safety.ts");
for (const moment of ["after KStack took the merge into the staging area", "between the merge and that step"]) for (const answer of ["git merge --abort", "git status, then git merge --abort", "git commit"]) {
  const base = mkdtempSync(join(tmpdir(), "ks-merge-")), top = join(base, "top"), dir = join(top, "packages", "app"); mkdirSync(dir, { recursive: true }); mkdirSync(join(top, "other"));
  const git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git(top, "init", "-q"); writeFileSync(join(dir, "r.md"), "x\n"); writeFileSync(join(top, "other", "thesis"), "committed\n"); git(top, "add", "."); git(top, "commit", "-qm", "start"); const start = git(top, "rev-parse", "HEAD");
  const parts = ["a", "b"].map((l) => { const w = join(base, l); git(top, "worktree", "add", "-q", "-b", l, w, start); writeFileSync(join(w, "packages/app", `${l}.txt`), `${l}\n`); git(w, "add", "."); git(w, "commit", "-qm", l); return { letter: l.toUpperCase(), branch: l, worktreePath: join(w, "packages/app"), declaredFiles: [`${l}.txt`] }; });
  writeFileSync(join(top, "other", "thesis"), "a day of staged work\n"); git(top, "add", "other/thesis"); writeFileSync(join(top, "other", "new"), "new, staged\n"); git(top, "add", "other/new");
  const real = readFileSync(join(top, ".git", "index"));
  const r = await combineParts({ repoDir: dir, baseSha: start, parts }); if (!r.ok) throw new Error(JSON.stringify(r));
  if (moment.startsWith("between")) writeFileSync(join(top, ".git", "index"), real);
  console.log(`\nkilled ${moment}\n  KStack says on carrying on: ${JSON.stringify((await checkResumeSafety({ repoDir: dir, requiredAncestors: [] })).reasons)}\n  the person types: ${answer}`);
  try { if (answer.startsWith("git status")) git(top, "status"); git(top, ...(answer === "git commit" ? ["commit", "-qm", "finish the merge"] : ["merge", "--abort"])); } catch (e) { console.log(`  git: ${String(e.stderr).trim().split("\n")[0]}`); }
  console.log(`  other/thesis: ${JSON.stringify(readFileSync(join(top, "other/thesis"), "utf8"))}; other/new: ${existsSync(join(top, "other/new")) ? "there" : "GONE"}`);
  if (answer === "git commit") console.log(`  the merge commit holds: ${git(top, "show", "-m", "--first-parent", "--format=", "--name-only", "HEAD").replaceAll("\n", ", ") || "nothing"}; git counts the parts as merged: ${git(top, "branch", "--merged").replace(/\s+/g, " ")}`);
  rmSync(base, { recursive: true, force: true });
}
