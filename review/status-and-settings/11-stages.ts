// A process that works on a run is killed (or paused, or on another computer) in each stage. What do osa_status, harnessify status and resume say, and does the advice work?
//   ROOT=<checkout> node stages.ts <way> <when> <follow>    way: osa_spec | resume    when: text | gate | turn    follow: mcp | terminal | paused | otherhost
import { existsSync, readFileSync, readdirSync, writeFileSync, utimesSync } from "node:fs"; import { join } from "node:path"; import { hostname } from "node:os";
import { ROOT, info } from "./kit.ts"; import { brief, decide, did, field, lines, rescue, start, until, pause } from "./field.ts"; import { build, mcp, resume, runHarnessify } from "./kit2.ts";
const [way = "", when = "", follow = ""] = process.argv.slice(2); const tag = `${way}/${when}/${follow}`; const out: string[] = [];
const terminal = async (r: any, verb: string): Promise<string> => { let t = ""; const io = { write: (s: string) => void (t += s) }; await runHarnessify([verb, r.id], { runsDir: r.runsDir, now: () => Date.now(), out: io, err: io } as any); return t; };
const note = (s: string): string => brief(/note: [\s\S]*/.exec(s)?.[0] ?? s, 420);
const timed = async <T,>(f: () => Promise<T>): Promise<[T, string]> => { const t = Date.now(); const x = await f(); return [x, `${((Date.now() - t) / 1000).toFixed(1)}s`]; };
const r = await field(way === "resume" ? "terminal" : "MCP"); const c = start(r, way, { say: r.say, textMs: 800, turnMs: 1500 });
await until(() => (when === "text" ? lines(r).length > 0 : when === "gate" ? did(r, c.pid, "gate", "G") : (did(r, c.pid, "gate", "G") && decide(r, "yes"), did(r, c.pid, "turn")))); await pause(150);
if (follow === "paused") c.kill("SIGSTOP"); else { c.kill("SIGKILL"); await c.ended; }
if (follow === "otherhost") { const f = readdirSync(r.dir).filter((n: string) => /^owner/.test(n)).sort().at(-1) as string; const p = join(r.dir, f); writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, "utf8")), host: "other-computer" })); setInterval(() => { const n = new Date(); utimesSync(p, n, n); }, 2000); }
const [s, ts] = await timed(() => r.status()); out.push(`osa_status ${ts} ${(s as any).state}: ${brief((s as any).message, 430)}`);
const [h, th] = await timed(() => terminal(r, "status")); out.push(`harnessify status ${th}: ${note(h)}`);
if (follow === "otherhost") { const a = await mcp.startOsaSpec(r.go, r.tool()); out.push(`osa_spec: ${brief(a.refusal ?? a.status, 160)}`); }
else if (follow === "terminal") { const x = await resume(r, { answer: true }); out.push(`harnessify resume: exit ${String(x.code)} ${brief(x.text, 300)}`); const e = await r.status(); out.push(`then osa_status: ${e.state}`); if (e.state !== "finished") out.push(`and by osa_status's advice: ${await rescue(r)}`); }
else { out.push(`by osa_status's advice: ${await rescue(r)}`); if (follow === "paused") { c.kill("SIGCONT"); await Promise.race([c.ended, pause(15000)]); out.push(`the paused one, woken: ${brief(c.out.slice(-260), 260)}`); c.kill("SIGKILL"); } }
console.log(`\n== ${tag}\n   ${out.join("\n   ")}`); process.exit(0);
