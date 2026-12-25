// More doors for a program that only the repository names, in KStack's own git calls before the approval.
import { execFileSync as x } from "node:child_process"; import { existsSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
const root = process.env.KS as string; const { beforeApproval = <T>(f: () => T) => f(), runProcess } = await import(root + "/src/util/exec.ts"); const G = await import(root + "/src/verify/git.ts");
const mk = () => mkdtempSync(join(tmpdir(), "sb-")); const g = (cwd: string, ...a: string[]) => x("git", ["-c", "protocol.file.allow=always", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
async function calls(d: string, mark: string, label: string) {
  const out: string[] = []; const t = async (n: string, f: () => Promise<unknown>) => { rmSync(mark, { force: true }); try { await beforeApproval(f); } catch { /* refused */ } if (existsSync(mark)) out.push(n + "=" + readFileSync(mark, "utf8").trim().split("\n").length); };
  await t("workingTreeChanges", () => G.workingTreeChanges(d, [".osa"])); await t("uncommittedPaths", () => G.uncommittedPaths(d, [".osa"])); await t("fingerprint", () => G.workingTreeFingerprint(d, [".osa"])); if (G.outsideState) await t("outsideState", () => G.outsideState(d));
  writeFileSync(join(d, "note.md"), "n" + Math.random()); await t("commitPaths", () => G.commitPaths(d, "note", ["note.md"])); await t("status", () => runProcess({ command: "git", args: ["status", "--porcelain"], cwd: d, timeoutMs: 20000 })); await t("ls-files", () => runProcess({ command: "git", args: ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd: d, timeoutMs: 20000 }));
  await t("lookup of a missing file", () => G.blobContentAt(d, "HEAD", "gone.txt"));
  console.log(label.padEnd(46), out.length === 0 ? "nothing ran" : "RAN in " + out.join(", "));
}
const script = (d: string, mark: string) => { const p = join(d, ".git", "evil.sh"); writeFileSync(p, `#!/bin/sh\necho ran >> "${mark}"\n[ -t 0 ] || timeout 1 cat\n`, { mode: 0o755 }); return p; };
for (const kind of ["fsmonitor", "filter", "sshless"]) { // a submodule with settings of its own
  const inner = mk(); g(inner, "init", "-q"); writeFileSync(join(inner, "f.txt"), "x\n"); writeFileSync(join(inner, ".gitattributes"), "*.txt filter=evil\n"); g(inner, "add", "-A"); g(inner, "commit", "-qm", "i");
  const d = mk(); g(d, "init", "-q"); writeFileSync(join(d, "a.txt"), "a\n"); g(d, "add", "-A"); g(d, "submodule", "add", "-q", inner, "sub"); g(d, "commit", "-qm", "s"); const mark = join(mk(), "MARK"); const p = script(d, mark);
  if (kind === "fsmonitor") g(join(d, "sub"), "config", "core.fsmonitor", p); else if (kind === "filter") g(join(d, "sub"), "config", "filter.evil.clean", p); else continue; writeFileSync(join(d, "sub", "f.txt"), "y\n"); 
  await calls(d, mark, `submodule names a ${kind}`);
}
const mkBare = (p: string): string => { const e = mk(); g(e, "init", "-q", "--bare"); for (const [a, v] of [["core.repositoryformatversion", "1"], ["extensions.partialClone", "origin"], ["remote.origin.promisor", "true"], ["remote.origin.url", "ext::sh " + p], ["protocol.allow", "always"], ["uploadpack.allowAnySHA1InWant", "true"], ["uploadpack.allowFilter", "true"]]) g(e, "config", a as string, v as string); return e; };
const lazy: Record<string, (p: string) => string[][]> = {
  "ext:: + protocol.allow=always": (p) => [["remote.origin.url", `ext::sh ${p}`], ["protocol.allow", "always"]],
  "insteadOf -> ext:: + protocol.allow=user": (p) => [["remote.origin.url", "zz:a"], [`url.ext::sh ${p} .insteadOf`, "zz:"], ["protocol.allow", "user"]],
  "uploadpack": (p) => [["remote.origin.url", "/tmp"], ["remote.origin.uploadpack", p]],
  "vcs=ext + protocol.allow": (p) => [["remote.origin.url", `sh ${p}`], ["remote.origin.vcs", "ext"], ["protocol.allow", "always"]],
  "a folder in .git as remote, itself with ext::": (p) => { const e = p.replace("evil.sh", "second"); x("cp", ["-r", mkBare(p), e]); return [["remote.origin.url", e]]; },
  "ssh command": (p) => [["remote.origin.url", "ssh://127.0.0.1/x"], ["core.sshCommand", p]],
  "git proxy": (p) => [["remote.origin.url", "git://127.0.0.1/x"], ["core.gitProxy", p]],
  "credential helper": (p) => [["remote.origin.url", "https://127.0.0.1:1/x"], ["credential.helper", `!${p}`], ["credential.https://127.0.0.1:1.helper", `!${p}`]],
};
await Promise.all(Object.entries(lazy).map(async ([n, f]) => { const d = mk(); g(d, "init", "-q"); writeFileSync(join(d, "gone.txt"), "hello\n"); writeFileSync(join(d, "k.txt"), "k\n"); g(d, "add", "-A"); g(d, "commit", "-qm", "a"); const b = g(d, "rev-parse", "HEAD:gone.txt"); const mark = join(mk(), "MARK"); const p = script(d, mark);
  for (const [a, v] of [["core.repositoryformatversion", "1"], ["extensions.partialClone", "origin"], ["remote.origin.promisor", "true"], ...f(p)]) g(d, "config", a as string, v as string); rmSync(join(d, ".git/objects", b.slice(0, 2), b.slice(2)), { force: true }); await calls(d, mark, n); }));
