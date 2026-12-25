// Runs the lines the chat shows (git reset --keep, git stash) exactly as they are, in many states of a person's folder, and reports what became of every
// version of every file of theirs. The texts come from wayOutOf() with the refusal KStack gives. Usage: node 02-git-lines.ts
import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wayOutOf } from "../../src/acp/chat-text.ts";

const top = mkdtempSync(join(tmpdir(), "kstack-lines-"));
const sh = (dir: string, c: string): string => execSync(c, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const run = (c: string): string => { const r = spawnSync("sh", ["-c", c], { cwd: tmpdir(), encoding: "utf8" }); return r.status === 0 ? "ok" : `exit ${String(r.status)}: ${r.stderr.trim().split("\n")[0] ?? ""}`; };
const blocks = (t: string): string[] => [...t.matchAll(/```\n([\s\S]*?)\n```/g)].map((m) => m[1] as string);
let n = 0;
function repo(name = "repo"): string {
  const d = join(top, String(++n), name);
  mkdirSync(d, { recursive: true });
  sh(d, "git init -q -b main && git config user.name t && git config user.email t@example.com && printf '.osa/\\nignored.txt\\n' > .gitignore && mkdir sub && echo base > a.txt && echo base > b.txt && echo base > sub/c.txt && echo secretbase > local.cfg && git add -A && git commit -qm base");
  mkdirSync(join(d, ".osa")); writeFileSync(join(d, ".osa", "state"), "kstack");
  return d;
}
const put = (d: string, f: string, t: string): void => writeFileSync(join(d, f), t);
const get = (d: string, f: string): string => (existsSync(join(d, f)) ? JSON.stringify(readFileSync(join(d, f), "utf8")) : "GONE");
/** Is this text anywhere git or the folder still has it by a name (files, index, branches, stash)? */
function where(d: string, text: string): string {
  const has: string[] = [];
  const g = (a: string[]): string => spawnSync("git", a, { cwd: d, encoding: "utf8" }).stdout;
  if (spawnSync("grep", ["-rqF", "--exclude-dir=.git", text, "."], { cwd: d }).status === 0) has.push("folder");
  if (g(["grep", "--cached", "-F", text]) !== "") has.push("index");
  for (const r of g(["for-each-ref", "--format=%(refname)"]).split("\n").filter((x) => x !== "")) if (g(["log", "-1", "--format=%H", `-S${text}`, r]) !== "" || g(["grep", "-F", text, r]) !== "") has.push(r.replace("refs/", ""));
  for (const p of ["^2", "^3"]) if (g(["stash", "list"]) !== "" && g(["grep", "-F", text, `stash@{0}${p}`]) !== "") has.push(`stash${p}`);
  return has.length === 0 ? "NOWHERE (only a loose object, if at all)" : has.join(", ");
}
const aiCommit = (d: string, work = "echo ai > ai.txt && echo ai >> a.txt"): string => { sh(d, `${work} && git add -A && git commit -qm "ai work"`); return sh(d, "git rev-parse --short=10 HEAD").trim(); };
const refusal = (sha: string): string => `1 commit(s) on the branch since it started cannot be shown to be its own work (x):\n- ${sha} ai work\n`;
async function reset(d: string, sha: string): Promise<string[]> {
  const t = (await wayOutOf(d, "00000000-0000-4000-8000-000000000000", refusal(sha))) as string;
  const [, off] = blocks(t); return (off as string).split("\n");
}
async function stash(d: string): Promise<string[]> { return blocks((await wayOutOf(d, "x", "The main repository has 1 change(s) outside .osa. Nothing was merged.")) as string); }
const say = (what: string, ...r: string[]): void => console.log(`${what}\n   ${r.join("\n   ")}`);

async function resetCase(name: string, mine: (d: string) => void, look: (d: string) => string[], work?: string, folder?: string): Promise<void> {
  const d = repo(folder); const sha = aiCommit(d, work); mine(d);
  const l = await reset(d, sha); const got = l.map((c) => `${c.replace(d, "D")} -> ${run(c)}`);
  say(`RESET ${name}`, ...got.slice(1), ...look(d));
}
await resetCase("unstaged, staged, untracked, ignored, subfolder", (d) => { put(d, "b.txt", "mine-unstaged"); put(d, "sub/c.txt", "mine-staged"); sh(d, "git add sub/c.txt"); put(d, "sub/new.txt", "mine-untracked"); put(d, "ignored.txt", "mine-ignored"); put(d, "newstaged.txt", "mine-newstaged"); sh(d, "git add newstaged.txt"); }, (d) => ["b.txt", "sub/c.txt", "sub/new.txt", "ignored.txt", "newstaged.txt"].map((f) => `${f}: ${get(d, f)}`));
await resetCase("staged one version, then edited again (two versions of the person's)", (d) => { put(d, "b.txt", "mine-version-one"); sh(d, "git add b.txt"); put(d, "b.txt", "mine-version-two"); }, (d) => [`version one: ${where(d, "mine-version-one")}`, `version two: ${where(d, "mine-version-two")}`]);
await resetCase("same file as the commit", (d) => put(d, "a.txt", "mine-own"), (d) => [`a.txt ${get(d, "a.txt")}; HEAD ${sh(d, "git log -1 --format=%s").trim()}`]);
await resetCase("same file as the commit, staged", (d) => { put(d, "a.txt", "mine-own"); sh(d, "git add a.txt"); }, (d) => [`a.txt ${get(d, "a.txt")}`]);
await resetCase("the commit deleted a tracked file; the person made an untracked one of that name", (d) => put(d, "b.txt", "mine-untracked-same"), (d) => [`b.txt ${get(d, "b.txt")}: ${where(d, "mine-untracked-same")}`], "git rm -q b.txt");
await resetCase("the commit stopped tracking a file and ignored it; the person then edited it", (d) => put(d, "local.cfg", "mine-ignored-edit"), (d) => [`local.cfg ${get(d, "local.cfg")}: ${where(d, "mine-ignored-edit")}`], "git rm -q --cached local.cfg && echo local.cfg >> .gitignore");
await resetCase("the commit added a file; the person's file is in its folder", (d) => put(d, "newdir/mine.txt", "mine-in-newdir"), (d) => [`newdir/mine.txt ${get(d, "newdir/mine.txt")}`], "mkdir newdir && echo x > newdir/x.txt");
await resetCase("the person's own commit on top", (d) => { put(d, "own.txt", "mine-commit"); sh(d, "git add own.txt && git commit -qm own"); }, (d) => [where(d, "mine-commit")]);
await resetCase("detached head", (d) => { sh(d, "git checkout -q --detach"); put(d, "own.txt", "mine-commit"); sh(d, "git add own.txt && git commit -qm own"); put(d, "b.txt", "mine-unstaged"); }, (d) => [where(d, "mine-commit"), get(d, "b.txt")]);
await resetCase("during a merge", (d) => { sh(d, "git branch o HEAD~1 && git checkout -q o && echo other > b.txt && git commit -qam o && git checkout -q main && echo mainb > b.txt && git commit -qam m"); spawnSync("git", ["merge", "o"], { cwd: d }); put(d, "b.txt", "mine-resolved"); }, (d) => [get(d, "b.txt"), `merge still open: ${existsSync(join(d, ".git/MERGE_HEAD"))}`]);
await resetCase("during a rebase", (d) => { sh(d, "git branch o HEAD~1 && git checkout -q o && echo other > b.txt && git commit -qam o && git checkout -q main && echo mainb > b.txt && git commit -qam m"); spawnSync("git", ["rebase", "o"], { cwd: d }); put(d, "b.txt", "mine-resolved"); }, (d) => [get(d, "b.txt"), `rebase still open: ${existsSync(join(d, ".git/rebase-merge"))}`, `main has m: ${sh(d, "git log --format=%s main").replace(/\n/g, " ")}`]);
for (const f of ["with spaces (x86) & more", "dollar $HOME x", "back`id`tick", "per%cent%"]) await resetCase(`folder name ${f}`, (d) => put(d, "b.txt", "mine"), (d) => [get(d, "b.txt"), `HEAD ${sh(d, "git log -1 --format=%s").trim()}`], undefined, f);
{ // Refused once because of a change in the same file; the person commits it instead of undoing it, and runs the lines again.
  const d = repo(), sha = aiCommit(d); put(d, "a.txt", "mine-then-committed"); const l = await reset(d, sha);
  const one = l.map(run); sh(d, "git add a.txt && git commit -qm own"); const two = l.map(run);
  say("RESET refused, then the person commits their change and runs the lines again", one.join(" | "), two.join(" | "), `their commit: ${where(d, "mine-then-committed")}; HEAD ${sh(d, "git log -1 --format=%s").trim()}`);
}
async function stashCase(name: string, mine: (d: string) => string | void, look: (d: string) => string[], between = "echo built > built.txt && git add built.txt && git commit -qm built"): Promise<void> {
  const d = repo(); const dir = mine(d) ?? d; const [aside, back] = await stash(dir) as [string, string];
  const a = run(aside), clean = sh(d, "git status --porcelain").trim().replace(/\n/g, ";"); let b = "";
  try { sh(d, between); } catch (e) { b = `between failed: ${String(e).slice(0, 80)} `; }
  b += run(back);
  say(`STASH ${name}`, `aside ${a}; left: ${clean || "nothing"}`, `back ${b}; status ${sh(d, "git status --porcelain").trim().replace(/\n/g, ";")}; stashes left ${sh(d, "git stash list").split("\n").length - 1}`, ...look(d));
}
await stashCase("unstaged, staged, untracked, ignored, subfolder", (d) => { put(d, "b.txt", "mine-unstaged"); put(d, "sub/c.txt", "mine-staged"); sh(d, "git add sub/c.txt"); put(d, "sub/new.txt", "mine-untracked"); put(d, "ignored.txt", "mine-ignored"); put(d, "newstaged.txt", "mine-newstaged"); sh(d, "git add newstaged.txt"); }, (d) => ["b.txt", "sub/c.txt", "sub/new.txt", "ignored.txt", "newstaged.txt", ".osa/state"].map((f) => `${f}: ${get(d, f)}`));
await stashCase("staged one version, then edited again", (d) => { put(d, "b.txt", "mine-version-one"); sh(d, "git add b.txt"); put(d, "b.txt", "mine-version-two"); }, (d) => [`version one: ${where(d, "mine-version-one")}`, `version two: ${where(d, "mine-version-two")}`]);
await stashCase("the build changed the same file", (d) => put(d, "b.txt", "mine-b"), (d) => [where(d, "mine-b"), get(d, "b.txt")], "echo built > b.txt && git commit -qam built");
await stashCase("the build made a file of the same name", (d) => { put(d, "x.txt", "mine-x"); put(d, "b.txt", "mine-b"); }, (d) => [where(d, "mine-x"), where(d, "mine-b"), get(d, "x.txt")], "echo built > x.txt && git add x.txt && git commit -qm built");
await stashCase("the build commits an ignore rule for the person's untracked file", (d) => put(d, "x.txt", "mine-x"), (d) => [where(d, "mine-x")], "echo x.txt >> .gitignore && git commit -qam built");
await stashCase("the project is a subfolder, with changes beside it", (d) => { put(d, "b.txt", "mine-outside"); put(d, "sub/c.txt", "mine-inside"); return join(d, "sub"); }, (d) => [get(d, "b.txt"), get(d, "sub/c.txt")]);
await stashCase("detached head", (d) => { sh(d, "git checkout -q --detach"); put(d, "b.txt", "mine-b"); }, (d) => [get(d, "b.txt")]);
await stashCase("during a merge with a conflict", (d) => { sh(d, "git checkout -qb o && echo other > b.txt && git commit -qam o && git checkout -q main && echo mainb > b.txt && git commit -qam m"); spawnSync("git", ["merge", "o"], { cwd: d }); put(d, "b.txt", "mine-resolved"); }, (d) => [get(d, "b.txt"), `merge still open: ${existsSync(join(d, ".git/MERGE_HEAD"))}`]);
await stashCase("during a merge, resolved and staged", (d) => { sh(d, "git checkout -qb o && echo other > b.txt && git commit -qam o && git checkout -q main && echo mainb > b.txt && git commit -qam m"); spawnSync("git", ["merge", "o"], { cwd: d }); put(d, "b.txt", "mine-resolved"); sh(d, "git add b.txt"); }, (d) => [get(d, "b.txt"), `merge still open: ${existsSync(join(d, ".git/MERGE_HEAD"))}`]);
await stashCase("during a rebase with a conflict", (d) => { sh(d, "git checkout -qb o && echo other > b.txt && git commit -qam o && git checkout -q main && echo mainb > b.txt && git commit -qam m"); spawnSync("git", ["rebase", "o"], { cwd: d }); put(d, "b.txt", "mine-resolved"); }, (d) => [get(d, "b.txt"), `rebase still open: ${existsSync(join(d, ".git/rebase-merge"))}`]);
await stashCase("the person stashed something else during the build", (d) => put(d, "b.txt", "mine-first"), (d) => [where(d, "mine-first"), where(d, "mine-second")], "echo mine-second > a.txt && git stash -q");
rmSync(top, { recursive: true, force: true });
