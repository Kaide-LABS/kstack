// usage: node 02-race.mjs <checkout> [commits] [noignore|ignore|tracked|subfolder|worktree] [rename|truncate]
// A second process rewrites files under .osa/ (atomic rename and in-place growth); this one commits work. Prints the number of failed commits.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const [dir, count = "150", ig = "noignore", how = "rename"] = process.argv.slice(2);
const { stageAllAndCommit, uncommittedPaths } = await import(pathToFileURL(resolve(dir, "src/verify/git.ts")).href);
const r = mkdtempSync(join(tmpdir(), "rv-race-")); const g = (...a) => execFileSync("git", a, { cwd: r, encoding: "utf8" });
g("init", "-q"); g("config", "user.name", "t"); g("config", "user.email", "t@example.com"); g("config", "gc.auto", "0");
if (ig === "ignore") writeFileSync(join(r, ".gitignore"), ".osa/\n");
const proj = ig === "subfolder" ? join(r, "pkg") : ig === "worktree" ? join(r, ".osa/worktrees/p1") : r; // subfolder: the project (and its .osa/) is a folder inside a larger git repository
if (ig === "worktree") { writeFileSync(join(r, "seed"), "s"); g("add", "-A"); g("commit", "-qm", "0"); g("worktree", "add", "-q", "-b", "p1", proj); } // a part's own worktree, with its own .osa/
const osa = join(proj, ".osa/runs/r"); mkdirSync(osa, { recursive: true }); writeFileSync(join(proj, "a"), "a");
if (ig === "tracked") for (const f of ["live-turns.json", "log"]) writeFileSync(join(osa, f), "old");
if (ig !== "worktree") { g("add", "-A"); g("commit", "-qm", "s"); }
if (ig === "worktree") await stageAllAndCommit(proj, "first", [".osa"]);
const w = spawn(process.execPath, ["-e", `const fs=require('fs');const d=${JSON.stringify(osa)};let i=0;
for(;;){i++;const t=d+'/live-turns.json.'+(i%7)+'.tmp';fs.writeFileSync(t,'x'.repeat(2000+i%5000));fs.renameSync(t,d+'/live-turns.json');${how === "truncate" ? "fs.writeFileSync(d+'/log',i%2?'y'.repeat(60000):'')" : "i%500?fs.appendFileSync(d+'/log','y'.repeat(200)):fs.rmSync(d+'/log')"}}`], { stdio: "ignore" });
await new Promise((s) => setTimeout(s, 300));
let commitFail = 0, listFail = 0, wrongList = 0, wrongCommit = 0; const got = {}; const why = {};
const want = ig === "subfolder" ? "pkg/work" : "work";
for (let i = 0; i < Number(count); i++) {
  writeFileSync(join(proj, "work"), String(i));
  try { const l = (await uncommittedPaths(proj, [".osa"])).map((p) => p.path).join(); if (l !== want) { wrongList++; got[`list:${l}`] = (got[`list:${l}`] ?? 0) + 1; } } catch { listFail++; }
  try { await stageAllAndCommit(proj, `c${i}`, [".osa"]); if (execFileSync("git", ["show", "--name-only", "--format=", "HEAD"], { cwd: proj, encoding: "utf8" }).trim() !== want || execFileSync("git", ["show", `HEAD:${want}`], { cwd: proj, encoding: "utf8" }) !== String(i)) wrongCommit++; } catch (e) { commitFail++; const m = /short read|unable to stat|No such file|unable to index|file changed|open\(/.exec(e.message)?.[0] ?? e.message.slice(-120); why[m] = (why[m] ?? 0) + 1; }
}
w.kill("SIGKILL"); await new Promise((s) => w.once("exit", s)); rmSync(r, { recursive: true, force: true });
console.log(`${dir.split("/").pop()} ${ig} ${how}: ${count} rounds, commit failed ${commitFail}, list failed ${listFail}, wrong list ${wrongList}, wrong commit ${wrongCommit}`, why, got);
