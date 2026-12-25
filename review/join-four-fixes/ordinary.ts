// Ordinary use, the same steps on `main` and on the join: plan, spec, approve, build, status, cancel in the middle, carry on. Prints result, seconds, commits and event names.
import { execFileSync as x } from "node:child_process"; import { readFileSync, readdirSync, writeFileSync } from "node:fs"; import { join } from "node:path"; import { createHash } from "node:crypto";
const root = process.env.KS as string; const k = await import(root + "/src/acp/client-kit.test.ts"); const g = (d: string, ...a: string[]) => x("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: d, encoding: "utf8" });
const id0 = (s: string) => s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "ID"); const say = async (h: any, id: string, t: string) => { const n = h.seen(id).updates.length; await h.send(id, t); return h.seen(id).text(n) as string; };
const code = (h: any, id: string, re: RegExp) => [...h.seen(id).text().matchAll(re)].at(-1)?.[1] as string;
for (const parts of [false, true]) for (const stop of [false, true]) {
  const h = await k.startAgent({ parts, ...(stop ? { hang: "turn-once" } : {}) }); const t0 = performance.now(); const t = () => ((performance.now() - t0) / 1000).toFixed(1);
  try { const d = await k.repo(); writeFileSync(join(d, "mine.txt"), "mine\n"); g(d, "add", "-A"); g(d, "commit", "-qm", "mine"); const id = await h.open(d); await say(h, id, "make me a word counter"); const a = t();
    await say(h, id, code(h, id, /Reply `(go [0-9a-f]{4})` to start research/g)); const b = t(); const ok = "approve " + code(h, id, /To build this, reply `approve ([0-9a-f]{4})/g); let last: string;
    if (stop) { const p = say(h, id, ok); await k.hangingPids(h.dir); await h.connection.agent.notify("session/cancel", { sessionId: id }); const c = await p; last = (/Cancelled\.[^\n]*/.exec(c)?.[0] ?? c.slice(-200)); const r = await say(h, id, "continue"); last = last.slice(0, 110) + " | then: " + (/FINISHED OK/.exec(r)?.[0] ?? r.slice(0, 500)); }
    else { const r = await say(h, id, ok); last = /FINISHED OK/.exec(r)?.[0] ?? r.slice(0, 500); }
    const run = readdirSync(join(d, ".osa/runs")).map((r) => join(d, ".osa/runs", r, "events.jsonl")).find((f) => { try { return readFileSync(f, "utf8").includes("build_started"); } catch { return false; } }) as string;
    const ev = readFileSync(run, "utf8").trim().split("\n").map((l) => JSON.parse(l).event as string); const log = id0(g(d, "log", "--reverse", "--format=%s", "--name-status")); const c2 = g(d, "status", "--porcelain").trim();
    const h8 = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 8);
    console.log(`${parts ? "parts " : "single"} ${stop ? "stop+continue" : "straight     "} plan ${a}s spec ${b}s end ${t()}s | ${last} | commits ${g(d, "rev-list", "--count", "HEAD").trim()} log ${h8(log.split("\n").sort().join())} events ${ev.length} ${h8([...ev].sort().join())} | status "${c2}"`);
    if (process.env.OUT) writeFileSync(`${process.env.OUT}-${parts}-${stop}.txt`, [...ev].sort().join("\n") + "\n" + log.split("\n").sort().join("\n"));
  } catch (e) { console.log(parts, stop, "ERR", String(e).slice(0, 400)); } finally { await h.stop(); }
}
