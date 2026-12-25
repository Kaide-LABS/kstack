// Question 2, two git commands at once: while KStack merges the parts of a subfolder project, a person's own `git commit -a` waits in its editor
// (that really holds .git/index.lock). Then the person does what KStack says. node busy-index.mjs <checkout> [sub|top]. Real git, KStack's own functions.
import { execFileSync, spawn } from "node:child_process"; import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os"; import { join, resolve } from "node:path"; import { pathToFileURL } from "node:url";
const co = resolve(process.argv[2]), sub = process.argv[3] !== "top"; const load = (p) => import(pathToFileURL(join(co, "src", p)).href);
const { combineParts } = await load("dispatch/parts-combine.ts"); const { checkResumeSafety } = await load("osa/resume-safety.ts");
const base = mkdtempSync(join(tmpdir(), "ks-busy-")), top = join(base, "top"), rel = sub ? "packages/app" : ".", dir = join(top, rel); mkdirSync(dir, { recursive: true });
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
git(base, "init", "-q", "top"); git(top, "config", "user.name", "t"); git(top, "config", "user.email", "t@example.invalid"); git(top, "config", "core.autocrlf", "false");
mkdirSync(join(top, "other")); writeFileSync(join(dir, "r.md"), "x\n"); for (const f of ["thesis", "notes"]) writeFileSync(join(top, "other", f), "committed\n"); git(top, "add", "."); git(top, "commit", "-qm", "start"); const start = git(top, "rev-parse", "HEAD");
const parts = ["a", "b"].map((l) => { const w = join(base, l); git(top, "worktree", "add", "-q", "-b", l, w, start); writeFileSync(join(w, rel, `${l}.txt`), `${l}\n`); git(w, "add", "."); git(w, "commit", "-qm", l); return { letter: l.toUpperCase(), branch: l, worktreePath: join(w, rel), declaredFiles: [`${l}.txt`] }; });
if (sub) { writeFileSync(join(top, "other", "thesis"), "a day of staged work\n"); writeFileSync(join(top, "other", "new"), "new, staged\n"); git(top, "add", "other/thesis", "other/new"); }
const flag = join(base, "go"), editor = join(base, "editor.cjs"); writeFileSync(editor, `const fs=require("fs");fs.writeFileSync(${JSON.stringify(flag)}+".open","");const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(flag)})){clearInterval(t);process.exit(1)}},20)`);
const p = spawn("git", ["commit", "-a", ...(sub ? [] : ["--allow-empty"])], { cwd: top, stdio: "ignore", env: { ...process.env, GIT_EDITOR: `"${process.execPath.replaceAll("\\", "/")}" "${editor.replaceAll("\\", "/")}"` } });
while (!existsSync(flag + ".open")) await new Promise((r) => setTimeout(r, 20));
console.log(`the person's commit window is open, .git/index.lock ${existsSync(join(top, ".git/index.lock")) ? "exists" : "does not exist"}`);
const oneLine = (s) => String(s).replaceAll(base, "<t>").replace(/\s+/g, " ").slice(0, 330);
try { console.log(`KStack merges the parts: ${oneLine(JSON.stringify(await combineParts({ repoDir: dir, baseSha: start, parts })))}`); } catch (e) { console.log(`KStack merges the parts: THREW ${oneLine(e.message)}`); }
writeFileSync(flag, ""); await new Promise((r) => p.on("close", r)); // the person closes the window without a commit
const open = existsSync(join(top, ".git/MERGE_HEAD")); console.log(`a merge is left open: ${open}`);
console.log(`KStack on carrying on: ${JSON.stringify(await checkResumeSafety({ repoDir: dir, requiredAncestors: [] }))}`);
if (open) { try { git(top, "merge", "--abort"); console.log("the person types git merge --abort: done"); } catch (e) { console.log(`the person types git merge --abort: ${oneLine(e.stderr)}`); } }
if (sub) { const now = readFileSync(join(top, "other/thesis"), "utf8"); console.log(`${now === "a day of staged work\n" && existsSync(join(top, "other/new")) ? "HOLDS " : "BREAKS"} the person's staged work: thesis ${JSON.stringify(now)}, new ${existsSync(join(top, "other/new")) ? "there" : "GONE"}`); }
rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
