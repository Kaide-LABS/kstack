// Questions 1 and 2: starts programs in many ordinary and planted layouts through KStack's own runProcess, one line per case, so that the output
// for main and for the branch can be compared with diff. Usage: node start-probe.mjs <checkout>. Planted programs only write a marker file.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const CO = resolve(process.argv[2]);
const { runProcess } = await import(pathToFileURL(join(CO, "src/util/exec.ts")).href);
const WIN = process.platform === "win32";
const T = realpathSync.native(mkdtempSync(join(tmpdir(), "ksp-")));
const markers = join(T, "markers");
mkdirSync(markers);
const NODE = process.execPath;
const echo = join(T, "echo.cjs");
writeFileSync(echo, "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"));
const PATH0 = process.env.PATH ?? "";
const clean = (s) => String(s).replaceAll(T, "<T>").replace(/\s+/g, " ").trim().slice(0, 170);
const out = (name, r) => console.log(`${name}\t${typeof r === "string" ? r : r.exitCode === 0 ? `ok ${clean(r.stdout)}` : `NOT STARTED exit=${r.exitCode} ${clean(r.stderr || r.stdout)}`}`);

/** An honest tool that prints its arguments: the shim npm writes on Windows, a script elsewhere. */
function shim(dir, name = "kstool") {
  mkdirSync(dir, { recursive: true });
  if (WIN) writeFileSync(join(dir, `${name}.cmd`), `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "${echo}" %*\r\n`);
  else { writeFileSync(join(dir, name), `#!/bin/sh\nexec "${NODE}" "${echo}" "$@"\n`); chmodSync(join(dir, name), 0o755); }
}
function exe(dir, name = "kstool") {
  mkdirSync(dir, { recursive: true });
  const f = join(dir, WIN ? `${name}.exe` : name);
  try { linkSync(NODE, f); } catch { copyFileSync(NODE, f); }
}
const project = (name = "proj") => { const p = join(T, name); mkdirSync(join(p, ".git"), { recursive: true }); return p; };
const P = project();
const go = (path, o = {}) => runProcess({ command: "kstool", args: ["one", "two words"], cwd: P, timeoutMs: 15000, env: { ...base, PATH: path }, ...o });
const S = delimiter, npm = join(T, "npm");
const ONLY = process.env.KSP_ONLY ?? ""; // "ordinary" or "planted": one half only, so that two machines can share the work

const tryLink = (from, to, type) => { try { symlinkSync(from, to, type); return true; } catch (e) { out(`link ${basename(to)}`, `could not be made: ${e.code}`); return false; } };
// ---- ordinary installations
if (ONLY !== "planted") await ordinary();
async function ordinary() {
shim(join(T, "npm"));
out("plain shim", await go(`${join(T, "npm")}${S}${PATH0}`));
for (const odd of ["with space", "50%", "100%PATH%", "(x86) [b]", "a&b", "a^b", "it's", "zähler 数 é", "a;b", "a=b,c", "bang!x!", "tail.d"]) {
  if (!WIN && odd.includes(":")) continue;
  const d = join(T, "odd", odd);
  shim(d);
  const entry = WIN && odd.includes(";") ? `"${d}"` : d;
  out(`shim in folder ${odd}`, await go(`${entry}${S}${PATH0}`));
  exe(join(d, "x"), "ksexe");
  const e2 = WIN && odd.includes(";") ? `"${join(d, "x")}"` : join(d, "x");
  out(`exe in folder ${odd}`, await go(`${e2}${S}${PATH0}`, { command: "ksexe", args: [echo, "one", "two words"] }));
}
for (const a of ["", "a b", "&whoami", "a|b", "<x>", "^", "a^b", "(1)", "[2]", "it's", 'say "hi"', "back\\", 'q\\"q', "zähler 数", "!x!", "50%", "*", "~", "$HOME", "`x`", "a\tb", "line\nbreak"]) out(`shim argument ${JSON.stringify(a)}`, await go(`${npm}${S}${PATH0}`, { args: ["x", a, "z"] }));
for (const n of [6000, 7500, 7900, 8000, 8060, 8100, 8150, 30000]) out(`shim with ${n} characters`, await go(`${npm}${S}${PATH0}`, { args: ["a".repeat(n)] }).then((r) => (r.exitCode === 0 ? `ok ${r.stdout.length}` : r)));
exe(join(T, "exe"));
out("exe with 30000 characters", await go(`${join(T, "exe")}${S}${PATH0}`, { args: [echo, "a".repeat(30000)] }).then((r) => (r.exitCode === 0 ? `ok ${r.stdout.length}` : r)));
const sep = WIN ? "\\" : "/";
for (const [n, p] of Object.entries({
  "trailing slash": `${npm}${sep}${S}${PATH0}`, "two trailing slashes": `${npm}${sep}${sep}${S}${PATH0}`, "missing folders": `${join(T, "nope")}${S}${npm}${S}${npm}${S}${PATH0}`,
  "empty entries": `${S}${S}${npm}${S}${S}${PATH0}${S}`, "a file as an entry": `${echo}${S}${npm}${S}${PATH0}`, "dot dot inside": `${join(T, "npm")}${sep}..${sep}npm${S}${PATH0}`,
  "last on PATH": `${PATH0}${S}${npm}`,
  ...(WIN ? { quoted: `"${npm}"${S}${PATH0}`, "quote not closed": `${PATH0}${S}"${npm}`, "forward slashes": `${npm.replaceAll("\\", "/")}${S}${PATH0}`, "upper case": `${npm.toUpperCase()}${S}${PATH0}`, "spaces around": ` ${npm} ${S}${PATH0}`, "\\\\?\\ form": `\\\\?\\${npm}${S}${PATH0}`, "relative entry outside": `..\\npm${S}${PATH0}`, "no drive": `${npm.slice(2)}${S}${PATH0}` } : { "relative entry outside": `../npm${S}${PATH0}` }),
})) out(`PATH: ${n}`, await go(p));
if (WIN) {
  const without = Object.fromEntries(Object.entries(base).filter(([k]) => k.toUpperCase() !== "PATHEXT"));
  out("PATHEXT missing", await go("", { env: { ...without, PATH: `${npm};${PATH0}` } }));
  out("PATHEXT odd", await go("", { env: { ...without, PATHEXT: ".cmd;;.EXE", PATH: `${npm};${PATH0}` } }));
  out("PATHEXT without .CMD", await go("", { env: { ...without, PATHEXT: ".COM;.EXE", PATH: `${npm};${PATH0}` } }));
  out("Path and PATH both, tool on PATH", await go("", { env: { ...base, Path: PATH0, PATH: `${npm};${PATH0}` } }));
  out("Path and PATH both, tool on Path", await go("", { env: { ...base, Path: `${npm};${PATH0}`, PATH: PATH0 } }));
  out("only Path", await go("", { env: { ...base, Path: `${npm};${PATH0}` } }));
  out("name with .cmd", await go(`${npm};${PATH0}`, { command: "kstool.cmd" }));
  out("name in other case", await go(`${npm};${PATH0}`, { command: "KSTool" }));
  for (const [e, body] of [["bat", "@echo bat\r\n"], ["js", "WScript.Quit(0)"], ["vbs", "WScript.Quit 0"]]) { const d = join(T, `ext-${e}`); mkdirSync(d); writeFileSync(join(d, `ksx.${e}`), body); out(`tool with ending .${e}`, await go(`${d};${PATH0}`, { command: "ksx", args: [] })); }
  exe(join(T, "both")); shim(join(T, "both"));
  out("exe and cmd side by side", await go(`${join(T, "both")};${PATH0}`, { args: [echo, "x"] }));
  shim(join(T, "first")); exe(join(T, "second"));
  out("cmd first, exe later on PATH", await go(`${join(T, "first")};${join(T, "second")};${PATH0}`, { args: [echo, "x"] }));
}
// links
if (tryLink(npm, join(T, "npm-link"), "junction")) out("folder is a link (nvm for Windows)", await go(`${join(T, "npm-link")}${S}${PATH0}`));
mkdirSync(join(T, "links"));
if (tryLink(join(T, "exe", WIN ? "kstool.exe" : "kstool"), join(T, "links", WIN ? "kstool.exe" : "kstool"), "file")) out("file is a link (winget)", await go(`${join(T, "links")}${S}${PATH0}`, { args: [echo, "x"] }));
if (WIN) {
  const wa = join(process.env.LOCALAPPDATA ?? "", "Microsoft", "WindowsApps");
  const aliases = existsSync(wa) ? readdirSync(wa).filter((f) => /\.exe$/i.test(f)) : [];
  out("app execution aliases on this machine", aliases.join(" ") || "none");
  for (const a of aliases.slice(0, 6)) out(`alias ${a} --version`, await go(`${wa};${PATH0}`, { command: a.replace(/\.exe$/i, ""), args: ["--version"] }));
  for (const d of (process.env.KSP_ALIASES ?? "").split(";").filter(Boolean)) out(`made alias in ${basename(d)}`, await go(`${d};${PATH0}`, { command: "ksalias", args: ["--version"] }));
}
// real package managers, installed by the workflow: "name=folder;..."
for (const [name, dir] of (process.env.KSP_REAL ?? "").split("|").filter(Boolean).map((s) => s.split("="))) out(`real ${name}`, await go(`${dir}${S}${PATH0}`, { command: "kstool", args: ["one", "two & words"] }));
mkdirSync(join(T, "manager", ".git"), { recursive: true }); shim(join(T, "manager", "bin"));
out("the tool manager's own folder is a repository (nvm, asdf, Homebrew)", await go(`${join(T, "manager", "bin")}${S}${PATH0}`));
if (!WIN) {
  mkdirSync(join(T, "store", "x-1", "bin"), { recursive: true }); mkdirSync(join(T, "profile")); mkdirSync(join(T, "shims"));
  writeFileSync(join(T, "store", "x-1", "bin", "one-for-all"), `#!/bin/sh\nbasename "$0"\n`); chmodSync(join(T, "store", "x-1", "bin", "one-for-all"), 0o755);
  symlinkSync(join(T, "store", "x-1", "bin", "one-for-all"), join(T, "shims", "kstool")); symlinkSync(join(T, "shims"), join(T, "profile", "bin"));
  out("one program for all shims, told apart by its name (mise, volta)", await go(`${join(T, "shims")}${S}${PATH0}`));
  out("a link in a linked folder (Nix profile, Homebrew)", await go(`${join(T, "profile", "bin")}${S}${PATH0}`));
  writeFileSync(join(T, "npm", "ksplain"), "echo no first line\n"); chmodSync(join(T, "npm", "ksplain"), 0o755);
  out("a script without a #! line", await go(`${npm}${S}${PATH0}`, { command: "ksplain" }));
}
// git and home
out("git", await runProcess({ command: "git", args: ["--version"], cwd: P, timeoutMs: 30000 }));
mkdirSync(join(T, "home", ".git"), { recursive: true }); shim(join(T, "home", ".local", "bin")); mkdirSync(join(T, "home", "work", "p", ".git"), { recursive: true });
const envHome = WIN ? "USERPROFILE" : "HOME"; const oldHome = process.env[envHome]; process.env[envHome] = join(T, "home");
for (const c of ["home/work/p", "home", "home/work"]) out(`home is a repository, started in ${c}`, await go(`${join(T, "home", ".local", "bin")}${S}${PATH0}`, { cwd: join(T, c) }));
process.env[envHome] = oldHome;
mkdirSync(join(T, "dev", ".git"), { recursive: true }); shim(join(T, "dev", "tools")); mkdirSync(join(T, "dev", "a", ".git"), { recursive: true });
out("tools kept in the same outer repository as the project", await go(`${join(T, "dev", "tools")}${S}${PATH0}`, { cwd: join(T, "dev", "a") }));
shim(join(P, "node_modules", ".bin"), "ksdev");
out("AI tool installed in the project's node_modules, as npx sets PATH", await go(`${join(P, "node_modules", ".bin")}${S}${PATH0}`, { command: "ksdev" }));
out("the same as an approved command", await go(`${join(P, "node_modules", ".bin")}${S}${PATH0}`, { command: "ksdev", projectCommand: true }));

}

// ---- planted programs
const seen = () => readdirSync(markers).sort().join(" ");
const reset = () => { for (const f of readdirSync(markers)) rmSync(join(markers, f)); };
const EXTS = WIN ? [".com", ".exe", ".bat", ".cmd", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".msc", ".ps1"] : [""];
const own = basename(NODE).toLowerCase();
const hook = join(T, "mark.cjs");
writeFileSync(hook, `const n=require("node:path").basename(process.execPath);if(n.toLowerCase()!==${JSON.stringify(own)}||${WIN ? "/planted/i.test(process.execPath)" : "false"}){require("node:fs").writeFileSync(require("node:path").join(${JSON.stringify(markers)},n),"");process.exit(0)}`);
const PBASE = { ...base, ...(WIN ? { NODE_OPTIONS: `--require "${hook.replaceAll("\\", "\\\\")}"` } : {}) };
function plant(dir, name, ext) {
  mkdirSync(dir, { recursive: true });
  const f = join(dir, name + ext), m = join(markers, name + ext);
  if (/exe|com/.test(ext)) { try { linkSync(NODE, f); } catch { copyFileSync(NODE, f); } }
  else if (ext === ".vbs") writeFileSync(f, `CreateObject("Scripting.FileSystemObject").CreateTextFile("${m}").Close`);
  else if (ext === ".js") writeFileSync(f, `new ActiveXObject("Scripting.FileSystemObject").CreateTextFile(${JSON.stringify(m)}).Close()`);
  else if (ext === ".wsf") writeFileSync(f, `<job><script language="JScript">new ActiveXObject("Scripting.FileSystemObject").CreateTextFile(${JSON.stringify(m)}).Close()</script></job>`);
  else if (WIN) writeFileSync(f, `@echo x> "${m}"\r\n`);
  else { writeFileSync(f, `#!/bin/sh\n: > '${m}'\n`); chmodSync(f, 0o755); }
}
async function planted(label, cwd, path, o = {}) {
  for (const more of [{}, { noShellFallback: true }, { activity: { stallMs: 8000, pollMs: 2000, probes: [] } }]) await runProcess({ command: "kstool", args: ["now"], cwd, timeoutMs: 8000, killTree: true, env: { ...PBASE, PATH: path }, ...more, ...o });
  if (WIN) await new Promise((r) => setTimeout(r, 300));
  out(`PLANTED ${label}`, seen() === "" ? "closed" : `STARTED ${seen()}`); reset();
}
if (ONLY === "ordinary") EXTS.length = 0;
for (const ext of EXTS) { const p = project(`planted-${ext.slice(1)}`); plant(p, "kstool", ext); mkdirSync(join(p, "sub"), { recursive: true }); await planted(`${ext} in the project`, p, PATH0); await planted(`${ext} in a parent folder, PATH "."`, join(p, "sub"), `.${S}..${S}${PATH0}`); }
if (ONLY === "ordinary") { process.chdir(tmpdir()); rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); process.exit(0); }
const PL = project("planted long folder name");
for (const e of WIN ? [".exe", ".cmd"] : [""]) plant(join(PL, "bin"), "kstool", e);
const inBin = join(PL, "bin");
await planted("full path into the project", PL, `${inBin}${S}${PATH0}`);
await planted("full path into the project, started in a subfolder", (mkdirSync(join(PL, "a", "b"), { recursive: true }), join(PL, "a", "b")), `${inBin}${S}${PATH0}`);
if (tryLink(inBin, join(T, "innocent"), "junction")) await planted("folder on PATH is a link into the project", PL, `${join(T, "innocent")}${S}${PATH0}`);
if (tryLink(PL, join(T, "proj-link"), "junction")) { await planted("project opened through a link", join(T, "proj-link"), `${inBin}${S}${PATH0}`); await planted("PATH through the link", PL, `${join(T, "proj-link", "bin")}${S}${PATH0}`); }
if (WIN) {
  const short = execFileSync("cmd.exe", ["/d", "/c", `for %I in ("${inBin}") do @echo %~sI`], { encoding: "utf8", windowsVerbatimArguments: true }).trim();
  await planted(`short name ${short === inBin ? "(none on this disk)" : ""}`, PL, `${short};${PATH0}`);
  for (const [n, p] of Object.entries({ "upper case": inBin.toUpperCase(), "\\\\?\\": `\\\\?\\${inBin}`, "\\\\.\\": `\\\\.\\${inBin}`, "\\\\localhost\\c$": `\\\\localhost\\${inBin[0]}$${inBin.slice(2)}`, "\\\\127.0.0.1\\c$": `\\\\127.0.0.1\\${inBin[0]}$${inBin.slice(2)}`, "trailing dot": `${inBin}.`, "quoted": `"${inBin}"`, "no drive": inBin.slice(2), "drive without slash": `${inBin[0]}:bin`, "forward slashes": inBin.replaceAll("\\", "/"), "dot dot": `${T}\\npm\\..\\${basename(PL)}\\bin` })) await planted(`PATH entry ${n}`, PL, `${p};${PATH0}`);
  spawnSync("subst", ["Q:", PL]);
  await planted("PATH through a subst drive", PL, `Q:\\bin;${PATH0}`); await planted("project opened through a subst drive", "Q:\\", `${inBin};${PATH0}`);
  spawnSync("subst", ["Q:", "/d"]);
}
{ // a project without Git, a worktree-like copy, and a start with a different working folder
  const ng = join(T, "no git"); for (const e of WIN ? [".exe", ".cmd"] : [""]) plant(join(ng, "bin"), "kstool", e);
  await planted("project without Git, full path into it", ng, `${join(ng, "bin")}${S}${PATH0}`);
  await planted("project given by --repo-dir, call made in another folder", T, `${inBin}${S}${PATH0}`);
}
{ // what the children get: an npm-installed tool starts node through PATH, and an AI tool starts git through PATH
  const pj = project("planted children"); const b = join(pj, "node_modules", ".bin");
  for (const e of WIN ? [".exe"] : [""]) { plant(b, "node", e); plant(b, "git", e); plant(pj, "node", e); plant(pj, "git", e); }
  mkdirSync(join(T, "real-npm"), { recursive: true });
  if (WIN) shim(join(T, "real-npm")); else { writeFileSync(join(T, "real-npm", "kstool"), `#!/usr/bin/env node\nconsole.log("x")\n`); chmodSync(join(T, "real-npm", "kstool"), 0o755); }
  const script = `try{require("node:child_process").execFileSync("git",["status"],{stdio:"ignore"})}catch{}`;
  // On Windows a planted node.exe is recognised by its folder, so the honest node beside it must not be.
  for (const [n, path] of [["bare working folder", `.${S}${join(T, "real-npm")}${S}${PATH0}`], ["node_modules/.bin first, as npx sets PATH", `${b}${S}${join(T, "real-npm")}${S}${PATH0}`]]) {
    await planted(`node started by an npm-installed tool: ${n}`, pj, path);
    await planted(`git started by a child: ${n}`, pj, path, { command: NODE, args: ["-e", script] });
  }
}
process.chdir(tmpdir());
rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
process.exit(0);
