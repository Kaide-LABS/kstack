// usage: node 01-compare-commits.mjs <main checkout> <branch checkout> [fuzz rounds]
// Builds the same repository twice, runs stageAllAndCommit / uncommittedPaths of both checkouts, and compares: thrown or not, committed files
// (mode, content id), what is left in the index, what git status says after, and the list of uncommitted paths.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const [mainDir, branchDir, rounds = "60"] = process.argv.slice(2);
const load = (d) => import(pathToFileURL(resolve(d, "src/verify/git.ts")).href);
const M = await load(mainDir), B = await load(branchDir);
process.env.GIT_AUTHOR_DATE = process.env.GIT_COMMITTER_DATE = "2026-01-01T00:00:00Z";
const g = (r, ...a) => execFileSync("git", a, { cwd: r, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const tryg = (r, ...a) => { try { return g(r, ...a); } catch (e) { return `ERR ${String(e.stderr).split("\n")[0]}`; } };
const w = (r, p, c = p + "\n") => { mkdirSync(dirname(join(r, p)), { recursive: true }); writeFileSync(join(r, p), c); };
const init = (r) => { mkdirSync(r, { recursive: true }); g(r, "init", "-q", "-b", "main"); g(r, "config", "user.name", "t"); g(r, "config", "user.email", "t@example.com"); };
const commit = (r, m = "start") => { g(r, "add", "-A", "-f"); g(r, "commit", "-q", "--allow-empty", "-m", m); };

const S = {
  ".osa not ignored": (r) => { w(r, "a"); commit(r); w(r, ".osa/runs/x.json"); w(r, "b"); },
  ...Object.fromEntries([".osa/", ".osa", ".osa/*", "/.osa/", "**/.osa/", ".osa/*\n!.osa/keep"].map((ig) => [`.osa ignored as ${JSON.stringify(ig)}`, (r) => { w(r, "a"); w(r, ".gitignore", ig + "\n"); commit(r); w(r, ".osa/runs/x.json"); w(r, ".osa/keep"); w(r, "b"); }])),
  ".osa with its own .gitignore": (r) => { w(r, "a"); commit(r); w(r, ".osa/.gitignore", "*\n"); w(r, ".osa/x"); w(r, "b"); },
  ".osa tracked, edited": (r) => { w(r, "a"); w(r, ".osa/x"); w(r, ".osa/d/y"); commit(r); w(r, ".osa/x", "new\n"); w(r, "b"); },
  ".osa partly tracked": (r) => { w(r, "a"); w(r, ".osa/x"); commit(r); w(r, ".osa/x", "n\n"); w(r, ".osa/new"); w(r, "b"); },
  ".osa tracked and ignored": (r) => { w(r, "a"); w(r, ".gitignore", ".osa/\n"); w(r, ".osa/x"); commit(r); w(r, ".osa/x", "n\n"); w(r, ".osa/new"); w(r, "b"); },
  ".osa tracked file deleted": (r) => { w(r, "a"); w(r, ".osa/x"); commit(r); rmSync(join(r, ".osa/x")); w(r, "b"); },
  ".osa tracked, whole folder deleted": (r) => { w(r, "a"); w(r, ".osa/x"); w(r, ".osa/d/y"); commit(r); rmSync(join(r, ".osa"), { recursive: true }); w(r, "b"); },
  ".osa tracked file renamed inside": (r) => { w(r, "a"); w(r, ".osa/x"); commit(r); renameSync(join(r, ".osa/x"), join(r, ".osa/z")); w(r, "b"); },
  "tracked file moved OUT of .osa": (r) => { w(r, "a"); w(r, ".osa/x"); commit(r); renameSync(join(r, ".osa/x"), join(r, "x")); },
  "tracked file moved INTO .osa": (r) => { w(r, "a"); w(r, "x"); commit(r); mkdirSync(join(r, ".osa")); renameSync(join(r, "x"), join(r, ".osa/x")); },
  ".osa staged by the agent (new)": (r) => { w(r, "a"); commit(r); w(r, ".osa/x"); w(r, "b"); g(r, "add", "-A"); w(r, ".osa/x", "later\n"); },
  ".osa staged edit of tracked": (r) => { w(r, "a"); w(r, ".osa/x"); commit(r); w(r, ".osa/x", "n\n"); g(r, "add", "-A"); w(r, "b"); },
  ".osa staged by the agent although ignored": (r) => { w(r, "a"); w(r, ".gitignore", ".osa/\n"); commit(r); w(r, ".osa/x"); g(r, "add", "-f", ".osa/x"); w(r, "b"); },
  ".osa git rm --cached": (r) => { w(r, "a"); w(r, ".osa/x"); commit(r); g(r, "rm", "-q", "--cached", ".osa/x"); w(r, "b"); },
  "only .osa changed": (r) => { w(r, "a"); commit(r); w(r, ".osa/x"); },
  "no .osa at all": (r) => { w(r, "a"); w(r, "c"); commit(r); w(r, "a", "2\n"); rmSync(join(r, "c")); w(r, "b"); },
  "nothing changed": (r) => { w(r, "a"); commit(r); },
  ".osa is a file": (r) => { w(r, "a"); commit(r); w(r, ".osa"); w(r, "b"); },
  ".osa was a tracked file, now a folder": (r) => { w(r, "a"); w(r, ".osa"); commit(r); rmSync(join(r, ".osa")); w(r, ".osa/x"); w(r, "b"); },
  ".osa was a tracked folder, now a file": (r) => { w(r, "a"); w(r, ".osa/x"); commit(r); rmSync(join(r, ".osa"), { recursive: true }); w(r, ".osa"); w(r, "b"); },
  ".osa is a symlink": (r) => { w(r, "a"); w(r, "real/x"); commit(r); symlinkSync("real", join(r, ".osa")); w(r, "real/new"); },
  ".osa tracked folder replaced by a symlink": (r) => { w(r, "a"); w(r, "real/x"); w(r, ".osa/x"); commit(r); rmSync(join(r, ".osa"), { recursive: true }); symlinkSync("real", join(r, ".osa")); w(r, "real/new"); },
  "look-alike names": (r) => { w(r, "a"); w(r, ".osa-notes/t"); w(r, ".osb/t"); commit(r); for (const p of [".osa-notes/t", ".osa-notes/n", ".osa.md", ".osab", ".osa.d/x", ".osb/t", ".osb/n", ".os/a/b", ".os[a]/z", ".OSA/x", "osa/x", "src/.osa.ts", "src/.osa-x/y", ".osa/x", ".osquery/deep/er/f", ".osa /x"]) w(r, p, "v2\n"); },
  "look-alike names, .osa ignored": (r) => { w(r, ".gitignore", ".osa/\n"); commit(r); for (const p of [".osa-notes/t", ".osa.md", ".osa.d/x", ".os/a", ".os[a]/z", "src/.osa.ts", ".osa/x"]) w(r, p); },
  "look-alike deleted and renamed": (r) => { w(r, ".osa-notes/t"); w(r, ".osa.md"); w(r, "src/.osa.ts"); commit(r); rmSync(join(r, ".osa-notes/t")); renameSync(join(r, ".osa.md"), join(r, ".osa2.md")); rmSync(join(r, "src/.osa.ts")); w(r, ".osa/x"); },
  "nested project with its own .osa": (r) => { w(r, "a"); w(r, "pkg/a"); w(r, "pkg/.osa/old"); commit(r); w(r, "pkg/.osa/new"); w(r, "pkg/.osa/old", "2\n"); w(r, ".osa/x"); w(r, "pkg/b"); },
  "work in a subfolder, called from the subfolder": (r) => { w(r, "a"); w(r, "pkg/a"); commit(r); w(r, "b"); w(r, ".osa/x"); w(r, "pkg/b"); w(r, "pkg/.osa/x"); return "pkg"; },
  "nested repo with commits": (r) => { w(r, "a"); commit(r); init(join(r, "sub")); w(r, "sub/f"); commit(join(r, "sub")); w(r, "sub/.osa/x"); w(r, ".osa/x"); w(r, "b"); },
  "nested repo without commits": (r) => { w(r, "a"); commit(r); init(join(r, "sub")); w(r, "sub/f"); w(r, "b"); },
  "nested repo in a folder starting .os": (r) => { w(r, "a"); commit(r); init(join(r, ".osx")); w(r, ".osx/f"); commit(join(r, ".osx")); init(join(r, ".osa-notes")); w(r, ".osa-notes/f"); commit(join(r, ".osa-notes")); w(r, ".osa/x"); w(r, "b"); },
  "tracked nested repo starting .os, moved on": (r) => { init(join(r)); w(r, "a"); init(join(r, ".osx")); w(r, ".osx/f"); commit(join(r, ".osx")); commit(r); w(r, ".osx/g"); commit(join(r, ".osx")); w(r, ".osa/x"); },
  "nested repo inside .osa": (r) => { w(r, "a"); commit(r); init(join(r, ".osa/wt")); w(r, ".osa/wt/f"); commit(join(r, ".osa/wt")); w(r, "b"); },
  "nested repo without commits inside .osa": (r) => { w(r, "a"); commit(r); init(join(r, ".osa/wt")); w(r, ".osa/wt/f"); w(r, "b"); },
  "linked worktree inside .osa": (r) => { w(r, "a"); commit(r); g(r, "worktree", "add", "-q", "-b", "p1", ".osa/worktrees/p1"); w(r, ".osa/worktrees/p1/n"); w(r, "b"); },
  "called inside a linked worktree with its own .osa": (r) => { w(r, "a"); commit(r); g(r, "worktree", "add", "-q", "-b", "p1", ".osa/worktrees/p1"); w(r, ".osa/worktrees/p1/n"); w(r, ".osa/worktrees/p1/.osa/s"); w(r, "b"); return ".osa/worktrees/p1"; },
  "spaces, quotes, non-ASCII, star": (r) => { w(r, "a b/c d"); commit(r); for (const p of ["a b/c d", "a b/new one", "x y/.osa/q", "é/ü", "s*r", "q\"t", "-dash", ":(top)odd", ".osa/with space/f"]) w(r, p, "2\n"); },
  "no commits yet": (r) => { w(r, "a"); w(r, ".osa/x"); },
  "no commits yet, .osa staged": (r) => { w(r, "a"); w(r, ".osa/x"); g(r, "add", "-A"); },
  "no commits yet, only .osa": (r) => { w(r, ".osa/x"); },
  "executable bit and symlinks": (r) => { w(r, "a"); w(r, "t"); commit(r); chmodSync(join(r, "a"), 0o755); symlinkSync("a", join(r, "l")); w(r, ".osa/x"); },
  "sparse checkout": (r) => { w(r, "in/a"); w(r, "out/a"); w(r, ".osa/x"); commit(r); g(r, "sparse-checkout", "set", "in"); w(r, "in/b"); w(r, ".osa/y"); },
  "unreadable file in .osa (root sees no fault)": (r) => { w(r, "a"); commit(r); w(r, ".osa/x"); chmodSync(join(r, ".osa/x"), 0); w(r, "b"); },
  "core.ignorecase, .OSA folder": (r) => { w(r, "a"); commit(r); g(r, "config", "core.ignorecase", "true"); w(r, ".OSA/x"); w(r, "b"); },
  "merge in progress, resolved, .osa changed": (r) => { w(r, "a", "0\n"); commit(r); g(r, "checkout", "-q", "-b", "o"); w(r, "a", "1\n"); commit(r, "o"); g(r, "checkout", "-q", "main"); w(r, "a", "2\n"); commit(r, "m"); tryg(r, "merge", "o"); w(r, "a", "3\n"); w(r, ".osa/x"); },
};
const rnd = (seed) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const DIRS = ["", ".osa/", ".osa/runs/r 1/", ".osa-notes/", "src/", "src/.osa/", ".os/", "p k g/", ".osa.d/"], NAMES = ["a", "b.ts", ".osa.ts", "c d", ".osa-x", "e.tmp"];
for (let i = 0; i < Number(rounds); i++) S[`fuzz ${i}`] = (r) => {
  const R = rnd(i * 7919 + 17), pick = (a) => a[Math.floor(R() * a.length)], all = DIRS.flatMap((d) => NAMES.map((n) => d + n));
  const ig = pick([null, ".osa/", ".osa", ".osa/*", "*.tmp", ".osa/runs/"]); if (ig) w(r, ".gitignore", ig + "\n");
  const tracked = all.filter(() => R() < 0.3); for (const p of tracked) w(r, p); w(r, "base"); commit(r);
  const change = () => { for (const p of tracked) { const x = R(); if (x < 0.2) rmSync(join(r, p), { force: true }); else if (x < 0.4) w(r, p, `e${R()}\n`); else if (x < 0.5) { const q = pick(all); w(r, q, p + "\n"); rmSync(join(r, p), { force: true }); } } for (const p of all) if (R() < 0.15) w(r, p, `n${R()}\n`); };
  change(); if (R() < 0.4) { g(r, "add", "-A"); change(); }
};
let bad = 0, n = 0; const root = mkdtempSync(join(tmpdir(), "rv cmp "));
async function run(mod, setup, tag) {
  const r = join(root, tag, "re po"); init(r); const cwd = join(r, setup(r) ?? "");
  const out = {}; const err = (e) => "THROWS " + String(e.message).replaceAll(root, "").replaceAll(`/${tag}/`, "/").replaceAll(/git add -A.*? \(working/g, "git add (working").split("\n")[0];
  const pre = tryg(r, "ls-files", "-s") + tryg(r, "status", "--porcelain", "-uall");
  for (const [k, ex] of [["list[.osa]", [".osa"]], ["list[]", []]]) out[k] = await mod.uncommittedPaths(cwd, ex).catch(err);
  out.untouchedByList = pre === tryg(r, "ls-files", "-s") + tryg(r, "status", "--porcelain", "-uall");
  out.commit = await mod.stageAllAndCommit(cwd, "work", [".osa"]).then((x) => /^[0-9a-f]{40}$/.test(x) ? "ok" : x, err);
  out.tree = tryg(cwd, "ls-tree", "-r", "--full-tree", "HEAD"); out.changed = tryg(cwd, "show", "--name-status", "--format=", "HEAD"); out.index = tryg(cwd, "ls-files", "-s"); out.status = tryg(cwd, "status", "--porcelain", "-uall");
  return out;
}
for (const [name, setup] of Object.entries(S)) {
  n++; const m = await run(M, setup, `m${n}`), b = await run(B, setup, `b${n}`);
  const diff = Object.keys(m).filter((k) => JSON.stringify(m[k]) !== JSON.stringify(b[k]));
  if (diff.length) bad++;
  if (diff.length || !name.startsWith("fuzz")) console.log(`${diff.length ? "DIFFERENT" : "same     "} ${name}: ${b.commit}; ${b.changed.trim().split("\n").join(", ").replaceAll("\t", " ").slice(0, 330)}`);
  for (const k of diff) console.log(`   ${k}\n     main:   ${JSON.stringify(m[k]).slice(0, 600)}\n     branch: ${JSON.stringify(b[k]).slice(0, 600)}`);
  if (/^THROWS/.test(m.commit)) console.log("   main error:", m.commit.slice(0, 200));
  rmSync(join(root, `m${n}`), { recursive: true }); rmSync(join(root, `b${n}`), { recursive: true });
}
rmSync(root, { recursive: true }); console.log(`${n} cases, ${bad} different`);
