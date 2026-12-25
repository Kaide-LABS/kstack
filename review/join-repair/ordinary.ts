// Ordinary use of a chat (fake AI tools) on ordinary repositories, and git over a remote before and after the approval. `KS=<copy> node ordinary.ts`
import { execFileSync, spawnSync } from "node:child_process"; import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
const root = process.env.KS as string; const k = await import(root + "/src/acp/client-kit.test.ts");
const { beforeApproval, giveApproval, runProcess } = await import(root + "/src/util/exec.ts");
const mk = () => mkdtempSync(join(tmpdir(), "ord-"));
const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "protocol.file.allow=always", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
async function origin() { const o = await k.repo(); writeFileSync(join(o, "old.txt"), "version one\n"); g(o, "add", "-A"); g(o, "commit", "-qm", "one"); writeFileSync(join(o, "old.txt"), "version two\n"); g(o, "commit", "-qam", "two"); g(o, "config", "uploadpack.allowFilter", "true"); return o; }
async function partial() { const o = await origin(); const d = join(mk(), "p"); g(o, "clone", "-q", "--filter=blob:none", "file://" + o, d); return d; }
const kinds: Record<string, () => Promise<string>> = {
  "plain": origin,
  "a changed file not committed": async () => { const d = await origin(); writeFileSync(join(d, "old.txt"), "mine\n"); return d; },
  "submodule with a changed file": async () => { const s = await origin(); const d = await origin(); g(d, "submodule", "add", "-q", s, "sub"); g(d, "commit", "-qm", "sub"); writeFileSync(join(d, "sub/old.txt"), "mine\n"); return d; },
  "partial clone, all needed files here": partial,
  "partial clone, a needed file missing": async () => { const d = await partial(); const lost = g(d, "rev-parse", "HEAD:old.txt").trim(); g(d, "rm", "-q", "--cached", "old.txt"); g(d, "read-tree", "HEAD"); const f = join(d, ".git/objects", lost.slice(0, 2), lost.slice(2)); spawnSync("sh", ["-c", `cd "${d}" && for p in .git/objects/pack/*.pack; do mv "$p" ../held.pack; rm .git/objects/pack/*; git unpack-objects -q < ../held.pack; done; rm -f ${f.slice(d.length + 1)}; touch old.txt`]); return d; },
};
for (const [name, make] of Object.entries(kinds)) {
  if (process.env.ONLY !== undefined && !name.includes(process.env.ONLY)) continue;
  const d = await make(); const h = await k.startAgent({}); const head = g(d, "rev-parse", "HEAD").trim();
  try {
    const id = await h.open(d); const a = await k.say(h, id, "make me a word counter");
    if (!/Reply `go /.test(a.text)) { console.log(`${name}: no plan | ${a.text.slice(0, 700)}`); continue; }
    const s = await k.go(h, id);
    if (!/To build this, reply/.test(s.text)) { console.log(`${name}: no approval asked | ${s.text.slice(0, 700)}`); continue; }
    const done = await k.approve(h, id);
    console.log(`${name}: new commits ${g(d, "rev-list", "--count", head + "..HEAD").trim()} | ${done.text.replace(/[0-9a-f]{8}-[0-9a-f-]{27}|\b[0-9a-f]{7,40}\b/g, "ID").replace(/\/tmp\/\S+/g, "PATH").replace(/\s+/g, " ").slice(process.env.ONLY ? 0 : -260)}`);
  } catch (e) { console.log(`${name}: ERROR ${(e as Error).message.slice(0, 500)}`); } finally { await h.stop(); }
}
for (const when of ["before", "after"]) {
  const d = await partial(); const old = g(d, "rev-parse", "HEAD~1:old.txt").trim();
  await beforeApproval(async () => { if (when === "after") giveApproval(); for (const a of [["cat-file", "blob", old], ["ls-remote", "origin", "HEAD"], ["fetch", "origin"]]) { const r = await runProcess({ command: "git", args: a, cwd: d, timeoutMs: 30000 }); console.log(`${when} the approval, git ${a[0]}: exit ${r.exitCode}${a[0] === "cat-file" && r.exitCode !== 0 ? " | " + r.stderr.split("\n")[0] : ""}`); } });
}
process.exit(0);
