// The `git stash` lines, exactly as shown, around a build that commits. Usage: 07-stash-lines.ts [sh|cmd|powershell|pwsh]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { wayOutOf } from "../../src/acp/chat-text.ts";
const shell = process.argv[2] ?? "sh", top = mkdtempSync(join(tmpdir(), "ks stash-"));
const g = (d: string, ...a: string[]): string => execFileSync("git", a, { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const put = (d: string, f: string, t: string): void => { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), `${t}\n`); };
const read = (d: string, f: string): string => (existsSync(join(d, f)) ? readFileSync(join(d, f), "utf8").trim().replace(/\n/g, "|") : "-");
function type(text: string): string {
  const file = join(top, `line.${shell === "cmd" ? "bat" : shell === "sh" ? "sh" : "ps1"}`); writeFileSync(file, shell === "cmd" ? `@echo off\r\n${text}\r\n` : text);
  const r = shell === "sh" ? spawnSync("sh", [file], { encoding: "utf8", cwd: tmpdir() }) : shell === "cmd" ? spawnSync("cmd.exe", ["/d", "/c", file], { encoding: "utf8", cwd: tmpdir() }) : spawnSync(shell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file], { encoding: "utf8", cwd: tmpdir() });
  return r.status === 0 && !/^(?:error|fatal)/m.test(r.stderr) ? "ok" : `refused (${(/^(?:error|fatal|CONFLICT|Conflicts).*$/m.exec(`${r.stderr}\n${r.stdout}`)?.[0] ?? `${r.stderr}${r.stdout}`.trim().split("\n")[0] ?? "").slice(0, 100)})`;
}
interface Case { name: string; mine: (d: string) => void; build?: (d: string) => void; files: string[]; sub?: boolean; ignored?: boolean; name2?: string }
const C: Case[] = [];
for (const ignored of [true, false]) for (const sub of [false, true]) C.push({ name: `all kinds of changes, .osa ${ignored ? "ignored" : "not ignored"}${sub ? ", project in a subfolder" : ""}`, ignored, sub, mine: (d) => { put(d, "b.txt", "mine-unstaged"); put(d, "s/c.txt", "mine-staged"); g(d, "add", "s/c.txt"); put(d, "s/new.txt", "mine-new"); put(d, "ignored.txt", "mine-ignored"); if (sub) put(d, "../above.txt", "mine-above"); }, files: ["b.txt", "s/c.txt", "s/new.txt", "ignored.txt", ...(sub ? ["../above.txt"] : [])] });
C.push(
  { name: "one version staged, another in the folder", mine: (d) => { put(d, "b.txt", "mine-one"); g(d, "add", "b.txt"); put(d, "b.txt", "mine-two"); }, files: ["b.txt"] },
  { name: "the build changed the same file", mine: (d) => put(d, "a.txt", "mine-a"), build: (d) => put(d, "a.txt", "build-a"), files: ["a.txt"] },
  { name: "the build changed the same file, which was staged", mine: (d) => { put(d, "a.txt", "mine-a"); g(d, "add", "a.txt"); put(d, "b.txt", "mine-b"); }, build: (d) => put(d, "a.txt", "build-a"), files: ["a.txt", "b.txt"] },
  { name: "the build made a file the person had too (untracked)", mine: (d) => { put(d, "made.txt", "mine-made"); put(d, "b.txt", "mine-b"); }, build: (d) => put(d, "made.txt", "build-made"), files: ["made.txt", "b.txt"] },
  { name: "deleted, renamed and new staged files", mine: (d) => { g(d, "rm", "-q", "b.txt"); g(d, "mv", "a.txt", "a2.txt"); put(d, "n.txt", "mine-n"); g(d, "add", "n.txt"); }, files: ["b.txt", "a2.txt", "n.txt"] },
  { name: "marked to be added later (add -N)", mine: (d) => { put(d, "n.txt", "mine-n"); g(d, "add", "-N", "n.txt"); }, files: ["n.txt"] },
  { name: "an older stash of the person", mine: (d) => { put(d, "b.txt", "mine-older"); g(d, "stash"); put(d, "b.txt", "mine-b"); }, files: ["b.txt"] },
  { name: "a folder name with $ and quotes", mine: (d) => put(d, "b.txt", "mine-b"), files: ["b.txt"], name2: "pay $HOME it's" },
);
if (process.platform !== "win32") C.push({ name: "a folder name with a command in it", mine: (d) => put(d, "b.txt", "mine-b"), files: ["b.txt"], name2: "a`touch HACKED`$(touch HACKED2)\"b" });
let n = 0;
for (const c of C) {
  const root = join(top, String(++n), c.name2 ?? "pro ject"), d = c.sub === true ? join(root, "app") : root; mkdirSync(d, { recursive: true }); g(root, "init", "-q", "-b", "main"); for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"], ["core.autocrlf", "false"]]) g(root, "config", k as string, v as string);
  for (const f of ["a.txt", "b.txt", "s/c.txt"]) put(d, f, "base"); if (c.sub === true) put(root, "above.txt", "base"); put(root, ".gitignore", `ignored.txt${c.ignored === false ? "" : "\n.osa/"}`); g(root, "add", "-A"); g(root, "commit", "-qm", "base"); put(d, ".osa/state", "kstack"); if (c.sub === true) put(root, ".osa/x", "kstack");
  try { c.mine(d); } catch (e) { console.log(`${c.name}: cannot be made here ${String(e).slice(0, 90)}`); continue; }
  const before = c.files.map((f) => read(d, f)), state = g(root, "status", "--porcelain").split("\n").filter((l) => !l.includes(".osa")).join(" ; ");
  const [push = "", pop = ""] = [...((await wayOutOf(d, "x", "The main repository has 1 change(s) outside .osa. Nothing was merged.")) as string).matchAll(/```\n([\s\S]*?)\n```/g)].map((m) => m[1] as string);
  const r1 = type(push), left = g(root, "status", "--porcelain").split("\n").filter((l) => l !== "" && !/\.osa\//.test(l)); const osa = read(d, ".osa/state");
  if (c.build !== undefined) c.build(d); put(d, "built.txt", "build"); g(d, "add", "--", "built.txt", ...(c.build !== undefined ? c.files.filter((f) => existsSync(join(d, f)) && read(d, f).startsWith("build")) : [])); g(root, "commit", "-qm", "build");
  let r2 = type(pop); if (r2 !== "ok") r2 += ` ; without --index: ${type(pop.replace(" --index", ""))}`;
  const after = c.files.map((f) => read(d, f)), state2 = g(root, "status", "--porcelain").split("\n").filter((l) => !l.includes(".osa")).join(" ; "), stashes = g(root, "stash", "list").split("\n").filter((l) => l !== "").length;
  console.log(`${c.name}\n    aside: ${r1}, ${left.length === 0 ? "folder clean" : `STILL CHANGED: ${left.join(" ; ")}`}, .osa ${osa === "kstack" ? "kept" : "GONE"}\n    back: ${r2}\n    files ${JSON.stringify(after) === JSON.stringify(before) ? "exactly as before" : `now ${JSON.stringify(after)}, before ${JSON.stringify(before)}`}; ${state === state2 ? "staged as before" : `status "${state2}", before "${state}"`}; stashes left ${stashes}${existsSync(join(tmpdir(), "HACKED")) || existsSync(join(tmpdir(), "HACKED2")) ? "  A COMMAND IN THE NAME WAS RUN" : ""}`);
}
rmSync(top, { recursive: true, force: true, maxRetries: 5 });
