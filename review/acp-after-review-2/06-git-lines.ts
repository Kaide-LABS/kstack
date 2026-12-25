// Runs the shown git lines exactly as they are: in order, twice, half, in every wrong order, with a commit in between, and pasted all at once, in many states
// of a person's folder. Every text of the person must afterwards still be in the folder, the index, a branch or the stash. Works on Linux, Mac and Windows.
// Usage: 06-git-lines.ts [sh|cmd|powershell|pwsh] [part of parts, like 1/4]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { wayOutOf } from "../../src/acp/chat-text.ts";
const [shell = "sh", part = "1/1"] = process.argv.slice(2), [me = 1, all = 1] = part.split("/").map(Number);
const top = mkdtempSync(join(tmpdir(), "ks lines-"));
const g = (d: string, ...a: string[]): string => execFileSync("git", ["-c", "protocol.file.allow=always", ...a], { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const q = (d: string, ...a: string[]): string => spawnSync("git", a, { cwd: d, encoding: "utf8" }).stdout ?? "";
const put = (d: string, f: string, t: string): void => { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), `${t}\n`); };
const commit = (d: string, m: string): void => { g(d, "add", "-A"); g(d, "commit", "-qm", m); };
/** One line, or several pasted at once, as a person types them into this shell. */
function type(text: string): string {
  const file = join(top, `line.${shell === "cmd" ? "bat" : shell === "sh" ? "sh" : "ps1"}`);
  writeFileSync(file, shell === "cmd" ? `@echo off\r\n${text.replace(/\n/g, "\r\n")}\r\n` : text);
  const r = shell === "sh" ? spawnSync("sh", [file], { encoding: "utf8", cwd: tmpdir() }) : shell === "cmd" ? spawnSync("cmd.exe", ["/d", "/c", file], { encoding: "utf8", cwd: tmpdir() })
    : spawnSync(shell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file], { encoding: "utf8", cwd: tmpdir() });
  return r.status === 0 && !/^(?:error|fatal)/m.test(r.stderr) ? "ok" : `refused: ${(/^(?:error|fatal).*$/m.exec(r.stderr)?.[0] ?? r.stderr).slice(0, 110)}`;
}
/** Where a text still is. */
function where(d: string, text: string): string[] {
  const out: string[] = [];
  const walk = q(d, "ls-files", "-co", "-z").split("\0").concat(q(d, "ls-files", "-oi", "--exclude-standard", "-z").split("\0"));
  for (const f of new Set(walk)) if (f !== "" && existsSync(join(d, f))) try { if (readFileSync(join(d, f), "utf8").includes(text)) { out.push("folder"); break; } } catch { /* a folder */ }
  if (q(d, "grep", "--cached", "-l", "-F", text) !== "") out.push("index");
  for (const r of q(d, "for-each-ref", "--format=%(refname)").split("\n").filter((x) => x !== "")) if (q(d, "log", "-1", "--format=%H", "-m", `-S${text}`, r) !== "") { out.push("branch or stash"); break; }
  return out;
}
interface Case { name: string; ai?: (d: string) => void; mine: (d: string) => Record<string, string>; before?: (d: string) => void; between?: (d: string) => Record<string, string>; look?: string }
const one = (f: string, t: string) => (d: string): Record<string, string> => { put(d, f, t); return { [t]: "folder" }; };
const CASES: Case[] = [
  { name: "unstaged, staged, untracked, ignored", mine: (d) => { put(d, "b.txt", "mine-unstaged"); put(d, "sub/c.txt", "mine-staged"); g(d, "add", "sub/c.txt"); put(d, "sub/new.txt", "mine-new"); put(d, "ignored.txt", "mine-ignored"); return { "mine-unstaged": "folder", "mine-staged": "index", "mine-new": "folder", "mine-ignored": "folder" }; } },
  { name: "one version staged, another in the folder", mine: (d) => { put(d, "b.txt", "mine-one"); g(d, "add", "b.txt"); put(d, "b.txt", "mine-two"); return { "mine-one": "index", "mine-two": "folder" }; } },
  { name: "a change in a file of the commit", mine: one("a.txt", "mine-a") },
  { name: "staged and edited again in a file of the commit", mine: (d) => { put(d, "a.txt", "mine-one"); g(d, "add", "a.txt"); put(d, "a.txt", "mine-two"); return { "mine-one": "index", "mine-two": "folder" }; } },
  { name: "ignored now, tracked before, edited", ai: (d) => { g(d, "rm", "-q", "--cached", "local.cfg"); writeFileSync(join(d, ".gitignore"), ".osa/\nignored.txt\nlocal.cfg\n"); commit(d, "ai"); }, mine: one("local.cfg", "mine-cfg") },
  { name: "an ignored FOLDER where the old commit has a file", ai: (d) => { g(d, "rm", "-q", "local.cfg"); writeFileSync(join(d, ".gitignore"), ".osa/\nignored.txt\nlocal.cfg/\n"); commit(d, "ai"); }, mine: one("local.cfg/deep/mine.txt", "mine-deep") },
  { name: "an ignored file where the old commit has a folder", ai: (d) => { g(d, "rm", "-q", "-r", "sub"); writeFileSync(join(d, ".gitignore"), ".osa/\nignored.txt\nsub\n"); commit(d, "ai"); }, mine: (d) => { rmSync(join(d, "sub"), { recursive: true, force: true }); return one("sub", "mine-sub")(d); } },
  { name: "an untracked file where the commit deleted one", ai: (d) => { g(d, "rm", "-q", "b.txt"); commit(d, "ai"); }, mine: one("b.txt", "mine-b") },
  { name: "the person's file in a folder the commit made", ai: (d) => { put(d, "made/x.txt", "ai"); commit(d, "ai"); }, mine: one("made/mine.txt", "mine-in-made") },
  { name: "a commit of the person before the lines were shown", mine: (d) => { put(d, "own.txt", "mine-commit"); commit(d, "own"); return { "mine-commit": "branch or stash" }; } },
  { name: "a commit of the person after the lines were shown", mine: one("b.txt", "mine-b"), before: (d) => { put(d, "late.txt", "mine-late"); g(d, "add", "late.txt"); g(d, "commit", "-qm", "late"); } },
  { name: "a file git was told not to look at (assume-unchanged)", ai: (d) => { put(d, "local.cfg", "ai-cfg"); commit(d, "ai"); }, mine: (d) => { g(d, "update-index", "--assume-unchanged", "local.cfg"); return one("local.cfg", "mine-assumed")(d); } },
  { name: "a file git was told not to look at (skip-worktree)", ai: (d) => { put(d, "local.cfg", "ai-cfg"); commit(d, "ai"); }, mine: (d) => { g(d, "update-index", "--skip-worktree", "local.cfg"); return one("local.cfg", "mine-skipped")(d); } },
  { name: "sparse checkout, a file of the person outside of it", mine: (d) => { g(d, "sparse-checkout", "set", "other"); put(d, "sub/mine.txt", "mine-sparse"); put(d, "sub/c.txt", "mine-sparse-tracked"); return { "mine-sparse": "folder", "mine-sparse-tracked": "folder" }; } },
  { name: "a submodule the commit added, with work in it", ai: (d) => { const m = join(top, "module"); if (!existsSync(m)) { mkdirSync(m); g(m, "init", "-q", "-b", "main"); put(m, "m.txt", "m"); commit(m, "m"); } g(d, "submodule", "--quiet", "add", m, "mod"); commit(d, "ai"); }, mine: (d) => { put(d, "mod/m.txt", "mine-in-module"); return {}; }, look: "mod/m.txt" },
  { name: "detached head with a commit", mine: (d) => { g(d, "checkout", "-q", "--detach"); put(d, "own.txt", "mine-commit"); commit(d, "own"); put(d, "b.txt", "mine-b"); return { "mine-commit": "branch or stash", "mine-b": "folder" }; } },
  { name: "the name for the kept commits exists", mine: (d) => { put(d, "own.txt", "mine-commit"); commit(d, "own"); g(d, "branch", `kept-${short(d)}-main`, "HEAD~2"); return { "mine-commit": "branch or stash" }; } },
  { name: "that name exists in other letters (case)", mine: (d) => { put(d, "own.txt", "mine-commit"); commit(d, "own"); g(d, "branch", `KEPT-${short(d)}-main`, "HEAD~2"); return { "mine-commit": "branch or stash" }; } },
  { name: "a branch with a slash, and a branch in the way of the new name", mine: (d) => { g(d, "checkout", "-q", "-b", "feat/x"); put(d, "own.txt", "mine-commit"); commit(d, "own"); g(d, "branch", `kept-${short(d)}-feat`, "HEAD~2"); return { "mine-commit": "branch or stash" }; } },
  { name: "a left-over .git/index.lock, and a commit of the person", mine: (d) => { put(d, "own.txt", "mine-commit"); commit(d, "own"); writeFileSync(join(d, ".git", "index.lock"), ""); return { "mine-commit": "branch or stash" }; } },
  { name: "a file renamed only in capitals by the commit, and edited", ai: (d) => { g(d, "mv", "b.txt", "tmp.txt"); g(d, "mv", "tmp.txt", "B.txt"); commit(d, "ai"); }, mine: one("B.txt", "mine-B") },
  { name: "the same, not edited, with an untracked file beside it", ai: (d) => { g(d, "mv", "b.txt", "tmp.txt"); g(d, "mv", "tmp.txt", "B.txt"); commit(d, "ai"); }, mine: one("beside.txt", "mine-beside") },
  { name: "the project is a work tree of another folder", mine: (d) => { put(d, "b.txt", "mine-b"); return { "mine-b": "folder" }; }, look: "worktree" },
  { name: "a hook that always fails", mine: (d) => { put(d, ".git/hooks/post-checkout", "#!/bin/sh\nexit 1"); try { execFileSync("chmod", ["+x", join(d, ".git/hooks/post-checkout")]); } catch { /* Windows */ } return one("b.txt", "mine-b")(d); } },
  { name: "a file marked to be added later (add -N)", mine: (d) => { put(d, "soon.txt", "mine-soon"); g(d, "add", "-N", "soon.txt"); return { "mine-soon": "folder" }; } },
];
const first = new Map<string, string>(); const short = (d: string): string => (first.get(d) as string).slice(0, 8);
const unlock = (d: string): void => { if (existsSync(join(d, ".git", "index.lock"))) rmSync(join(d, ".git", "index.lock")); };
let n = 0;
function make(c: Case): string {
  let d = join(top, String(++n), "pro ject"); mkdirSync(d, { recursive: true });
  g(d, "init", "-q", "-b", "main"); for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"], ["core.autocrlf", "false"], ["gc.auto", "0"]]) g(d, "config", k as string, v as string);
  writeFileSync(join(d, ".gitignore"), ".osa/\nignored.txt\n"); for (const f of ["a.txt", "b.txt", "sub/c.txt", "local.cfg", "other/o.txt"]) put(d, f, "base"); commit(d, "base"); put(d, "a.txt", "base two"); commit(d, "base two");
  if (c.look === "worktree") { const w = join(top, String(n), "tree"); g(d, "worktree", "add", "-q", "-b", "side", w); d = w; }
  mkdirSync(join(d, ".osa"), { recursive: true }); writeFileSync(join(d, ".osa", "state"), "kstack");
  if (c.ai !== undefined) c.ai(d); else { put(d, "ai.txt", "ai"); put(d, "a.txt", "ai-a"); commit(d, "ai"); }
  first.set(d, g(d, "rev-parse", "--short=10", "HEAD").trim()); return d;
}
async function shown(d: string): Promise<{ lines: string[]; text: string }> {
  const text = (await wayOutOf(d, "00000000-0000-4000-8000-000000000000", `1 commit(s) on the branch since it started cannot be shown to be its own work (x):\n- ${first.get(d) as string} ai\n`)) ?? "";
  return { text, lines: ([...text.matchAll(/```\n([\s\S]*?)\n```/g)].map((m) => m[1] as string)[1] ?? "").split("\n").filter((l) => l !== "") };
}
const ORDERS: Record<string, readonly (number | "all" | "again" | "unlock")[]> = {
  "in order": [0, 1, 2, 3], twice: [0, 1, 2, 3, 0, 1, 2, 3], "half, then asked again": [0, 1, "again", 0, 1, 2, 3], "two thirds, then asked again": [0, 1, 2, "again", 0, 1, 2, 3], "pasted at once": ["all"], "pasted at once, twice": ["all", "all"],
  "1 3 2 4": [0, 2, 1, 3], "1 3 4 2": [0, 2, 3, 1], "1 4 3 2": [0, 3, 2, 1], "1 4 2 3": [0, 3, 1, 2], "1 2 4 3": [0, 1, 3, 2], "only the third": [2], "pasted, then the lock deleted and asked again": ["all", "unlock", "again", "all"],
};
let lost = 0, runs = 0;
for (const [i, c] of CASES.entries()) {
  if (i % all !== me - 1) continue;
  const said: string[] = [];
  for (const [order, steps] of Object.entries(ORDERS)) {
    if (order.includes("lock") !== c.name.includes("lock") && order.includes("lock")) continue;
    let d: string, texts: Record<string, string>;
    try { d = make(c); texts = c.mine(d); } catch (e) { said.push(`cannot be made here: ${String((e as Error).message).split("\n")[0]}`); break; }
    let s = await shown(d); if (s.lines.length === 0) { said.push(`no lines shown: ${s.text.slice(0, 200).replace(/\s+/g, " ")}`); break; }
    if (c.before !== undefined) { c.before(d); texts["mine-late"] = "branch or stash"; }
    const results: string[] = []; runs += 1;
    for (const x of steps) {
      if (x === "again") { s = await shown(d); results.push("|"); continue; }
      if (x === "unlock") { unlock(d); continue; }
      const l = x === "all" ? s.lines.join("\n") : s.lines[x]; if (l !== undefined) results.push(type(l));
    }
    unlock(d);
    const problems: string[] = [];
    for (const [t, was] of Object.entries(texts)) { const now = where(d, t); if (now.length === 0) problems.push(`"${t}" is LOST`); else if (was === "branch or stash" && !now.includes(was)) problems.push(`the commit with "${t}" is on NO BRANCH (its text is in: ${now.join(", ")})`); else if (was === "index" && !now.includes("index") && !now.includes("branch or stash")) problems.push(`staged version "${t}" is LOST`); }
    if (c.look?.startsWith("mod/") === true && !(existsSync(join(d, c.look)) && readFileSync(join(d, c.look), "utf8").includes("mine-in-module"))) problems.push("work in the submodule is LOST");
    if (problems.length > 0) { lost += 1; said.push(`${order}: ${problems.join("; ")}  [${results.join(" / ")}]`); }
    else if (order === "in order") { const at = q(d, "status", "-sb").split("\n")[0]; said.push(`in order: nothing lost, now ${at ?? ""}  [${results.join(" / ")}]`); }
  }
  console.log(`${c.name}\n${said.map((x) => `    ${x}`).join("\n")}`);
}
console.log(`${shell} ${part}: ${runs} runs, ${lost} with a loss`);
rmSync(top, { recursive: true, force: true, maxRetries: 5 });
