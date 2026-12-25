// A run in a folder of a repository, then one at the top of the same repository: what becomes of the first one's .osa?
import { writeFileSync, mkdirSync } from "node:fs"; import { join } from "node:path";
const root = process.env.KS as string; const k = await import(root + "/src/acp/client-kit.test.ts");
const { execFileSync } = await import("node:child_process"); const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd, encoding: "utf8" });
await Promise.all([false, true].map(async (parts) => { const h = await k.startAgent({ parts }); const h2 = await k.startAgent({ parts });
  try { const top = await k.repo(); mkdirSync(join(top, "pkg")); writeFileSync(join(top, "pkg", "README.md"), "p\n"); git(top, "add", "-A"); git(top, "commit", "-qm", "start");
    const end = (r: { text: string }) => /FINISHED OK/.test(r.text) ? "FINISHED OK" : "stopped: " + (/First problem: ([^\n]{0,400})/.exec(r.text)?.[1] ?? r.text.slice(0, 400));
    const first = end(await k.approve(h, await k.atGate(h, join(top, "pkg")))); const second = end(await k.approve(h2, await k.atGate(h2, top)));
    const osa = git(top, "ls-files").split("\n").filter((f: string) => f.includes(".osa/"));
    console.log(parts ? "several builders" : "one builder", "| in pkg:", first, "| then at the top:", second, "| .osa files committed:", osa.length, osa.slice(0, 3).join(", "));
  } finally { await Promise.all([h.stop(), h2.stop()]); } }));
