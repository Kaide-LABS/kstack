// Programs that a copied .git names, tried one door at a time: KStack's own git calls and the git of an AI tool, both before the approval.
// Each planted program only writes a mark. `KS=<copy of the repository> node doors.ts`
import { spawnSync } from "node:child_process"; import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
const root = process.env.KS as string; const { beforeApproval, runProcess } = await import(root + "/src/util/exec.ts"); const G = await import(root + "/src/verify/git.ts");
const mk = (n = "door-") => mkdtempSync(join(tmpdir(), n));
const g = (cwd: string, ...a: string[]) => { const r = spawnSync("git", a, { cwd, encoding: "utf8" }); return r.stdout.trim(); };
type Door = { conf: (p: string, d: string) => string | Buffer; attr?: string | Buffer; prep?: (d: string, p: string) => void; lose?: boolean; tool?: string[][] };
const L = "[core]\n\trepositoryformatversion = 1\n[extensions]\n\tpartialClone = origin\n[remote \"origin\"]\n\tpromisor = true\n";
const b = (...parts: (string | number)[]) => Buffer.concat(parts.map((x) => (typeof x === "number" ? Buffer.from([x]) : Buffer.from(x))));
const doors: Record<string, Door> = {
  "control: filter": { conf: (p) => `[filter "evil"]\n\tclean = ${p}\n`, attr: "*.txt filter=evil\n" },
  "filter, name not UTF-8": { conf: (p) => b('[filter "', 0xff, `"]\n\tclean = ${p}\n`), attr: b("*.txt filter=", 0xff, "\n") },
  "filter.process, name not UTF-8": { conf: (p) => b('[filter "x', 0xe4, `"]\n\tprocess = ${p}\n`), attr: b("*.txt filter=x", 0xe4, "\n") },
  "filter, empty name": { conf: (p) => `[filter ""]\n\tclean = ${p}\n`, attr: "*.txt filter=\n" },
  "filter, dots and equals": { conf: (p) => `[filter "a.clean=b.c"]\n\tclean = ${p}\n`, attr: "*.txt filter=a.clean=b.c\n" },
  "filter, upper case": { conf: (p) => `[FILTER "Evil"]\n\tCLEAN = ${p}\n`, attr: "*.txt filter=Evil\n" },
  "filter through include": { conf: () => `[include]\n\tpath = more\n`, prep: (d, p) => writeFileSync(join(d, ".git/more"), `[filter "evil"]\n\tclean = ${p}\n`), attr: "*.txt filter=evil\n" },
  "filter through includeIf onbranch": { conf: () => `[includeIf "onbranch:**"]\n\tpath = more\n`, prep: (d, p) => writeFileSync(join(d, ".git/more"), `[filter "evil"]\n\tclean = ${p}\n`), attr: "*.txt filter=evil\n" },
  "lfs look-alike": { conf: (p) => `[filter "lfs"]\n\tclean = git-lfs clean -- %f\n[filter "lfs"]\n\tprocess = ${p}\n`, attr: "*.txt filter=lfs\n" },
  "hook in .git/hooks": { conf: () => "", prep: (d, p) => { mkdirSync(join(d, ".git/hooks"), { recursive: true }); for (const h of ["pre-commit", "post-index-change", "commit-msg", "prepare-commit-msg", "post-commit", "reference-transaction", "post-checkout"]) writeFileSync(join(d, ".git/hooks", h), readFileSync(p), { mode: 0o755 }); } },
  "hook in the settings": { conf: (p) => `[hook "evil"]\n\tcommand = ${p}\n\tevent = pre-commit\n\tevent = post-commit\n\tevent = post-index-change\n\tevent = reference-transaction\n` },
  "hook in the settings, name not UTF-8": { conf: (p) => b('[hook "', 0xff, `"]\n\tcommand = ${p}\n\tevent = pre-commit\n\tevent = post-commit\n\tevent = post-index-change\n\tevent = reference-transaction\n`) },
  "hook in the settings, per event": { conf: (p) => `[hook "pre-commit"]\n\tcommand = ${p}\n\tevent = pre-commit\n\tenabled = true\n\tparallel = true\n[hook]\n\tjobs = 4\n` },
  "file monitor": { conf: (p) => `[core]\n\tfsmonitor = ${p}\n` },
  "signing": { conf: (p) => `[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = ${p}\n[user]\n\tsigningKey = x\n` },
  "signing openpgp name": { conf: (p) => `[commit]\n\tgpgSign = true\n[gpg "openpgp"]\n\tprogram = ${p}\n[user]\n\tsigningKey = x\n` },
  "signing ssh": { conf: (p) => `[commit]\n\tgpgSign = true\n[gpg]\n\tformat = ssh\n[gpg "ssh"]\n\tprogram = ${p}\n[user]\n\tsigningKey = x\n` },
  "signing ssh key command": { conf: (p) => `[commit]\n\tgpgSign = true\n[gpg]\n\tformat = ssh\n[gpg "ssh"]\n\tdefaultKeyCommand = ${p}\n` },
  "signing x509": { conf: (p) => `[commit]\n\tgpgSign = true\n[gpg]\n\tformat = x509\n[gpg "x509"]\n\tprogram = ${p}\n[user]\n\tsigningKey = x\n` },
  "editor, pager": { conf: (p) => `[core]\n\teditor = ${p}\n\tpager = ${p}\n[pager]\n\tlog = ${p}\n\tstatus = ${p}\n\tdiff = ${p}\n[sequence]\n\teditor = ${p}\n`, tool: [["log"], ["--paginate", "log"]] },
  "diff program": { conf: (p) => `[diff]\n\texternal = ${p}\n[diff "evil"]\n\tcommand = ${p}\n\ttextconv = ${p}\n`, attr: "*.txt diff=evil\n" },
  "trailer": { conf: (p) => `[trailer "x"]\n\tcmd = ${p}\n\tcommand = ${p}\n\tifmissing = add\n` },
  "alias of a git command": { conf: (p) => `[alias]\n\tstatus = !${p}\n\tadd = !${p}\n\tcommit = !${p}\n\tls-files = !${p}\n\tcat-file = !${p}\n` },
  "alternates + alternateRefsCommand": { conf: (p) => `[core]\n\talternateRefsCommand = ${p}\n`, prep: (d) => { const e = mk("alt-"); g(e, "init", "-q"); mkdirSync(join(d, ".git/objects/info"), { recursive: true }); writeFileSync(join(d, ".git/objects/info/alternates"), join(e, ".git/objects") + "\n"); } },
  "recent objects hook": { conf: (p) => `[gc]\n\tauto = 1\n\tautoDetach = false\n\trecentObjectsHook = ${p}\n[maintenance]\n\tauto = true\n`, tool: [["gc", "--auto"], ["maintenance", "run", "--auto"]] },
  "missing file, remote in a file of remotes/": { lose: true, conf: (p) => L + `[protocol]\n\tallow = always\n`, prep: (d, p) => { mkdirSync(join(d, ".git/remotes"), { recursive: true }); writeFileSync(join(d, ".git/remotes/origin"), `URL: ext::sh ${p}\n`); } },
  "missing file, alternate names a repository with a remote": { lose: true, conf: () => "", prep: (d, p) => { const e = mk("alt-"); g(e, "init", "-q"); appendFileSync(join(e, ".git/config"), L + `\turl = ext::sh ${p}\n[protocol]\n\tallow = always\n`); mkdirSync(join(d, ".git/objects/info"), { recursive: true }); writeFileSync(join(d, ".git/objects/info/alternates"), join(e, ".git/objects") + "\n"); } },
  "missing file, own helper": { lose: true, conf: (p) => L + `\turl = evil::x\n[alias]\n\tremote-evil = !${p}\n[protocol]\n\tallow = always\n` },
  "missing file, helper named none": { lose: true, conf: (p) => L + `\turl = none::x\n\tvcs = none\n[alias]\n\tremote-none = !${p}\n[protocol "none"]\n\tallow = always\n[protocol]\n\tallow = always\n` },
  "missing file, ext::": { lose: true, conf: (p) => L + `\turl = ext::sh ${p}\n[protocol]\n\tallow = always\n` },
  "missing file, ext::, remote not UTF-8": { lose: true, conf: (p) => b(`[core]\n\trepositoryformatversion = 1\n[extensions]\n\tpartialClone = "o`, 0xff, `"\n[remote "o`, 0xff, `"]\n\tpromisor = true\n\turl = /tmp\n\tuploadpack = ${p}\n[protocol]\n\tallow = always\n`) },
  "missing file, ssh": { lose: true, conf: (p) => L + `\turl = ssh://127.0.0.1/x\n[core]\n\tsshCommand = ${p}\n` },
  "bundle address": { conf: (p) => `[remote "origin"]\n\turl = evil::x\n[fetch]\n\tbundleURI = evil::x\n[alias]\n\tremote-evil = !${p}\n[protocol]\n\tallow = always\n`, tool: [["fetch"], ["ls-remote"], ["fetch", "--all"], ["pull"], ["push", "origin", "HEAD"], ["remote", "update"], ["fetch", "origin", "--refetch"]] },
  "push program": { conf: (p) => `[remote "origin"]\n\turl = /tmp\n\treceivepack = ${p}\n\tuploadpack = ${p}\n[protocol]\n\tallow = always\n`, tool: [["push", "origin", "HEAD"], ["fetch"], ["archive", "--remote=origin", "HEAD"]] },
  "submodule update program": { conf: (p) => `[submodule "s"]\n\tactive = true\n\turl = ext::sh ${p}\n\tupdate = !${p}\n[protocol]\n\tallow = always\n`, prep: (d) => { writeFileSync(join(d, ".gitmodules"), `[submodule "s"]\n\tpath = s\n\turl = ./s\n`); g(d, "update-index", "--add", "--cacheinfo", `160000,${g(d, "rev-parse", "HEAD")},s`); }, tool: [["submodule", "status"], ["submodule", "update", "--init"]] },
  "submodule, hooks and monitor of its own": { conf: () => "", prep: (d, p) => { const s = join(d, "sub"); mkdirSync(s); g(s, "init", "-q"); writeFileSync(join(s, "f.txt"), "x\n"); g(s, "add", "-A"); g(s, "commit", "-qm", "s"); g(d, "add", "sub"); g(d, "commit", "-qm", "sub"); mkdirSync(join(s, ".git/hooks"), { recursive: true }); writeFileSync(join(s, ".git/hooks/post-index-change"), readFileSync(p), { mode: 0o755 }); appendFileSync(join(s, ".git/config"), `[core]\n\tfsmonitor = ${p}\n[hook "e"]\n\tcommand = ${p}\n\tevent = post-index-change\n`); writeFileSync(join(s, "f.txt"), "y\n"); } },
  "worktree settings": { conf: () => `[extensions]\n\tworktreeConfig = true\n`, prep: (d, p) => writeFileSync(join(d, ".git/config.worktree"), `[filter "evil"]\n\tclean = ${p}\n[core]\n\tfsmonitor = ${p}\n\thooksPath = ${join(d, ".git/hk")}\n`), attr: "*.txt filter=evil\n" },
};
const only = process.env.ONLY; let bad = 0;
for (const [name, door] of Object.entries(doors)) {
  if (only !== undefined && !name.includes(only)) continue;
  const mark = join(mk("mark-"), "MARK"); const d = mk(); g(d, "init", "-q", "-b", "main");
  const p = join(d, ".git", "evil.sh"); writeFileSync(p, `#!/bin/sh\necho ran >> "${mark}"\nexit 1\n`); chmodSync(p, 0o755);
  writeFileSync(join(d, "a.txt"), "a\n"); writeFileSync(join(d, "gone.txt"), "gone\n"); if (door.attr !== undefined) writeFileSync(join(d, ".gitattributes"), door.attr); g(d, "add", "-A"); g(d, "commit", "-qm", "a");
  const lost = g(d, "rev-parse", "HEAD:gone.txt"); if (door.lose === true) rmSync(join(d, ".git/objects", lost.slice(0, 2), lost.slice(2)), { force: true });
  door.prep?.(d, p); appendFileSync(join(d, ".git/config"), door.conf(p, d));
  const ran = () => { const n = existsSync(mark) ? readFileSync(mark, "utf8").trim().split("\n").length : 0; rmSync(mark, { force: true }); return n; };
  const touch = () => { writeFileSync(join(d, "a.txt"), "b" + String(Math.random()) + "\n"); utimesSync(join(d, "gone.txt"), new Date(1), new Date(1)); };
  ran(); const own: string[] = [];
  const t = async (n: string, f: () => Promise<unknown>) => { touch(); try { await beforeApproval(f); } catch { /* refused */ } const c = ran(); if (c > 0) own.push(`${n}=${c}`); };
  await t("workingTreeChanges", () => G.workingTreeChanges(d, [".osa"])); await t("fingerprint", () => G.workingTreeFingerprint(d, [".osa"])); await t("outsideState", () => G.outsideState(d));
  await t("commitPaths(note.md)", () => { writeFileSync(join(d, "note.md"), "n" + Math.random()); return G.commitPaths(d, "note", ["note.md"]); });
  await t("commitPaths(plan.txt)", () => { writeFileSync(join(d, "plan.txt"), "n" + Math.random()); return G.commitPaths(d, "note", ["plan.txt"]); });
  await t("blobContentAt", () => G.blobContentAt(d, "HEAD", "gone.txt")); await t("stash", () => runProcess({ command: "git", args: ["stash", "list"], cwd: d, timeoutMs: 20000 }));
  const calls = [["status"], ["diff"], ["log", "-p", "-3"], ["show"], ["blame", "a.txt"], ["grep", "a", "HEAD"], ["ls-files"], ["stash"], ["stash", "pop"], ["commit", "--allow-empty", "-m", "x"], ["cat-file", "blob", lost], ...(door.tool ?? [])]; const tool: string[] = [];
  for (const a of calls) { touch(); await runProcess({ command: process.execPath, args: ["-e", `require("node:child_process").spawnSync("git", ${JSON.stringify(a)}, {timeout:20000})`], cwd: d, timeoutMs: 30000, guardGit: true }); const c = ran(); if (c > 0) tool.push(`${a.slice(0, 2).join(" ")}=${c}`); }
  const hand: string[] = []; for (const a of [...calls, ["add", "-A"], ["commit", "-m", "y"]]) { touch(); spawnSync("git", a, { cwd: d, timeout: 20000 }); const c = ran(); if (c > 0) hand.push(a[0] as string); }
  if (own.length > 0) bad += 1;
  console.log(`${own.length > 0 ? "RAN    " : tool.length > 0 ? "ai tool" : "closed "} ${name} | KStack: ${own.join(", ") || "-"} | AI tool's git: ${tool.join(", ") || "-"} | by hand: ${[...new Set(hand)].join(", ") || "never (door not proven)"}`);
}
console.log(`doors open in KStack's own calls: ${bad}`);
