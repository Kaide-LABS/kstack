// The finding of busy-index.mjs in a whole run: while the parts are built, a person opens the editor of `git commit -a` in another folder, KStack merges meanwhile.
// ROOT=<throwaway checkout> node busy-index-run.mjs
import { execFileSync, spawn } from "node:child_process"; import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const base = mkdtempSync(join(tmpdir(), "ks-busyrun-")), top = join(base, "top"), dir = join(top, "packages", "app"), home = join(base, "home"); for (const d of [dir, home, join(top, "other")]) mkdirSync(d, { recursive: true });
const git = (...a) => execFileSync("git", a, { cwd: top, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
git("init", "-q"); git("config", "user.name", "t"); git("config", "user.email", "t@example.invalid"); writeFileSync(join(top, ".gitignore"), ".osa\n"); writeFileSync(join(dir, "r.md"), "x\n"); writeFileSync(join(top, "other/thesis"), "committed\n"); git("add", "."); git("commit", "-qm", "start");
writeFileSync(join(top, "other/thesis"), "a day of staged work\n"); writeFileSync(join(top, "other/new"), "new, staged\n"); git("add", "other");
const run = (...steps) => { let end = null; const c = spawn(process.execPath, [join(import.meta.dirname, "kill-child.ts"), dir, home, "parts", ...steps], { cwd: dir, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, HOME: home, OSA_MEMORY_DB: join(home, "m.db") } }); c.stdout.on("data", (d) => { for (const l of String(d).split("\n")) if (l.startsWith("END ")) end = l; }); return new Promise((r) => c.on("close", () => r(end))); };
const say = (s) => String(s).replaceAll(base, "<t>").replace(/\\n|\s+/g, " ").slice(0, 700);
console.log(say(await run("plan", "spec")));
const flag = join(base, "closed"), ed = join(base, "ed.cjs"); writeFileSync(ed, `const fs=require("fs");const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(flag)})){clearInterval(t);process.exit(1)}},20)`);
const building = run("build"); while (!git("log", "-3", "--format=%s").includes("initial phase context")) await sleep(5);
const person = spawn("git", ["commit", "-a"], { cwd: top, stdio: "ignore", env: { ...process.env, GIT_EDITOR: `"${process.execPath}" "${ed}"` } });
console.log("the person opens the editor of `git commit -a` while the parts are being built"); console.log(`build: ${say(await building)}`); writeFileSync(flag, ""); await new Promise((r) => person.on("close", r)); console.log("the person closes the editor without committing");
console.log(`a merge is left open: ${existsSync(join(top, ".git/MERGE_HEAD"))}; git status: ${git("status", "--short").replaceAll("\n", ", ")}`); console.log(`carry on: ${say(await run("resume"))}`);
if (existsSync(join(top, ".git/MERGE_HEAD"))) { try { git("merge", "--abort"); console.log("the person does what KStack says: git merge --abort"); } catch (e) { console.log(say(e.stderr)); } }
console.log(`other/thesis: ${JSON.stringify(readFileSync(join(top, "other/thesis"), "utf8"))}; other/new: ${existsSync(join(top, "other/new")) ? "there" : "GONE"}`); rmSync(base, { recursive: true, force: true });
