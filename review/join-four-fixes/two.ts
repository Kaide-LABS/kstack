// Two projects in two folders of one repository, built at the same time from two processes; and a person who commits beside while a build works.
import { existsSync, writeFileSync, mkdirSync, readFileSync } from "node:fs"; import { join } from "node:path";
const root = process.env.KS as string; const k = await import(root + "/src/acp/client-kit.test.ts"); const parts = process.env.PARTS === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function mk() { const top = await k.repo(); for (const p of ["a", "b"]) { mkdirSync(join(top, p)); writeFileSync(join(top, p, "README.md"), p + "\n"); } k.git(top, "add", "-A"); k.git(top, "commit", "-qm", "two projects"); return top; }
async function both() {
  const [h1, h2] = await Promise.all([k.startAgent({ parts }), k.startAgent({ parts })]);
  try { const top = await mk(); const i1 = await k.atGate(h1, join(top, "a")); const i2 = await k.atGate(h2, join(top, "b"));
    const [r1, r2] = await Promise.all([k.approve(h1, i1), sleep(Number(process.env.LAG ?? 0)).then(() => k.approve(h2, i2))]);
    for (const [n, r, p] of [["a", r1, "a"], ["b", r2, "b"]] as const) { console.log(`two projects, ${n}:`, /FINISHED OK/.test(r.text) ? "FINISHED OK" : "stopped: " + (/First problem: ([^\n]{0,420})/.exec(r.text)?.[1] ?? r.text.slice(0, 500)), "| files on disk", ["a-p1.txt", "b-p1.txt"].map((f) => existsSync(join(top, p, f))).join(), "| in HEAD", k.git(top, "ls-tree", "--name-only", "HEAD", p + "/").trim().split("\n").join()); }
    console.log("status:", JSON.stringify(k.git(top, "status", "--porcelain")));
    console.log(k.git(top, "log", "--format=%h %s", "--name-only").split("\n").filter((l: string) => l && !l.includes("runs/")).slice(0, 24).join("\n"));
  } finally { await Promise.all([h1.stop(), h2.stop()]); }
}
async function person() {
  const h = await k.startAgent({ parts }); let made = 0;
  try { const top = await mk(); const id = await k.atGate(h, join(top, "a")); let on = true;
    const loop = (async () => { while (on) { writeFileSync(join(top, "b", "mine.txt"), `edit ${made}\n`); try { k.git(top, "add", "b/mine.txt"); k.git(top, "commit", "-qm", `person ${made}`, "--", "b/mine.txt"); made++; } catch { /* busy */ } await sleep(700); } })();
    const r = await k.approve(h, id); on = false; await loop;
    console.log("a person commits beside:", /FINISHED OK/.test(r.text) ? "FINISHED OK" : "stopped: " + (/First problem: ([^\n]{0,420})/.exec(r.text)?.[1] ?? r.text.slice(0, 500)));
    const kept = k.git(top, "log", "--format=%s").split("\n").filter((l: string) => l.startsWith("person")).length; console.log(`person's commits made ${made}, still on the branch ${kept}; file: ${readFileSync(join(top, "b", "mine.txt"), "utf8").trim()}`);
  } finally { await h.stop(); }
}
await Promise.all([both(), person()].map((p) => p.catch((e) => console.log("ERR", String(e).slice(0, 600)))));
