// A submodule that names a filter of its own: does it start in KStack's own git calls before the approval? `KS=<copy> node submodule.ts`
import { spawnSync } from "node:child_process"; import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
const root = process.env.KS as string; const { beforeApproval, runProcess } = await import(root + "/src/util/exec.ts"); const G = await import(root + "/src/verify/git.ts");
const g = (cwd: string, ...a: string[]) => spawnSync("git", ["-c", "protocol.file.allow=always", ...a], { cwd, encoding: "utf8" });
const d = mkdtempSync(join(tmpdir(), "sub-")); g(d, "init", "-q", "-b", "main"); const s = join(d, "sub"); mkdirSync(s); g(s, "init", "-q"); writeFileSync(join(s, "f.txt"), "x\n"); g(s, "add", "-A"); g(s, "commit", "-qm", "s");
writeFileSync(join(d, "a.txt"), "a\n"); g(d, "add", "-A"); g(d, "commit", "-qm", "a");
const mark = join(mkdtempSync(join(tmpdir(), "mark-")), "MARK"), p = join(d, ".git/evil.sh"); writeFileSync(p, `#!/bin/sh\necho ran >> "${mark}"\ncat\n`, { mode: 0o755 });
appendFileSync(join(s, ".git/config"), `[filter "evil"]\n\tclean = ${p}\n`); writeFileSync(join(s, ".git/info/attributes"), "* filter=evil\n");
const ran = () => { const n = existsSync(mark) ? readFileSync(mark, "utf8").trim().split("\n").length : 0; rmSync(mark, { force: true }); return n; };
let i = 0; const touch = () => utimesSync(join(s, "f.txt"), new Date(++i * 1000), new Date(i * 1000));
const t = async (n: string, f: () => Promise<unknown>) => { touch(); ran(); try { await beforeApproval(f); } catch { /* refused */ } console.log(`${n}: ${ran()}`); };
touch(); g(d, "status"); console.log(`control, status by hand: ${ran()}`);
await t("workingTreeChanges", () => G.workingTreeChanges(d, [".osa"])); await t("fingerprint", () => G.workingTreeFingerprint(d, [".osa"])); await t("outsideState", () => G.outsideState(d));
await t("commitPaths(note.md)", () => { writeFileSync(join(d, "note.md"), "n"); return G.commitPaths(d, "note", ["note.md"]); });
for (const a of [["status", "--porcelain"], ["diff", "HEAD"], ["diff", "--cached"], ["add", "--", "a.txt"], ["stash", "create"]]) await t(a.join(" "), () => runProcess({ command: "git", args: a, cwd: d, timeoutMs: 20000 }));
