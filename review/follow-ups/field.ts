// Shared by the ownership scripts: start workers, read their log, wait for something, and ask at the end whether the run can still be carried on.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, git } from "./kit.ts";
import { HUGE, brief, build, capped, events, mcp, pause, resume, setCap } from "./kit2.ts";
export const text = (p: string): string => (existsSync(p) ? readFileSync(p, "utf8") : "");
export interface Line { kind: string; pid: number; what: string; at: number }
export const lines = (r: any): Line[] => text(r.log).split("\n").filter(Boolean).map((l) => { const [kind = "", pid, what = "", at] = l.split(" "); return { kind, pid: Number(pid), what, at: Number(at) }; });
export async function field(stopped: "MCP" | "terminal" = "MCP"): Promise<any> {
  const r: any = await capped(); setCap(r.repo, HUGE); r.log = join(r.repo, ".osa", "work.log"); r.say = join(r.repo, ".osa", "say");
  if (stopped === "terminal") renameSync(join(r.dir, "mcp-result.json"), join(r.dir, "cli-result.json"));
  return r;
}
export function start(r: any, way: string, o: any = {}, env: any = {}, pre: string[] = []): any {
  const c: any = spawn(pre[0] ?? process.execPath, [...pre.slice(1), ...(pre.length > 0 ? [process.execPath] : []), ...(env.PRELOAD ? ["--import", env.PRELOAD] : []), join(import.meta.dirname, "worker.ts"), r.repo, r.id, r.go.plan_sha256, way, r.log, JSON.stringify(o)], { env: { ...process.env, ROOT, ...env } });
  c.out = ""; c.stdout.on("data", (x: Buffer) => (c.out += x)); c.stderr.on("data", (x: Buffer) => { if (process.env["LOUD"]) process.stderr.write(x); }); c.ended = new Promise((ok) => c.on("exit", (code: any, sig: any) => { c.over = true; ok(`${sig ?? code}`); })); return c;
}
export const until = async (what: () => boolean, ms = 60_000): Promise<boolean> => { const end = Date.now() + ms; while (Date.now() < end) { if (what()) return true; await pause(20); } return false; };
export const did = (r: any, pid: number, what: string, kind = "S"): boolean => lines(r).some((l) => l.pid === pid && l.kind === kind && l.what.startsWith(what));
export const decide = (r: any, a: "yes" | "no"): void => writeFileSync(r.say, a);
/** True when two processes had an AI tool at work in the same moment (starts and ends from the log; `from`/`to` limit the time looked at). */
export function together(r: any): boolean {
  const spans: { pid: number; a: number; b: number }[] = []; for (const l of lines(r)) if (l.kind === "S") spans.push({ pid: l.pid, a: l.at, b: lines(r).find((x) => x.kind === "D" && x.pid === l.pid && x.what === l.what && x.at >= l.at)?.at ?? l.at });
  return spans.some((x) => spans.some((y) => x.pid !== y.pid && x.a <= y.b && y.a <= x.b));
}
export const starts = (r: any, pid: number, after = 0): string[] => lines(r).filter((l) => l.kind === "S" && l.pid === pid && l.at > after).map((l) => l.what);
/** Carries the run on in this process, by whatever osa_status and the two commands offer, to a finished build. Says how, or LOST. */
export async function rescue(r: any): Promise<string> {
  const how: string[] = [];
  for (let i = 0; i < 4; i++) {
    const s = await r.status(); how.push(s.state);
    if (s.state === "finished") return how.join(" > ");
    let x: any = s.spec_sha256 ? await build(r, s.spec_sha256) : await mcp.startOsaSpec(r.go, r.tool());
    if (x.refusal !== undefined && s.spec_sha256) { how.push(`osa_build refused (${brief(x.refusal, 140)})`); x = await mcp.startOsaSpec(r.go, r.tool()); }
    if (x.refusal !== undefined) { how.push(`osa_spec refused (${brief(x.refusal, 160)})`); const y = await resume(r, { answer: true }); how.push(`resume ${brief(y.text, 160)}`); if (y.code !== 0) return `LOST ${how.join(" > ")}`; }
    let g = await r.settle(); if (g.state === "awaiting_confirmation" && i === 3) return `LOST ${how.join(" > ")}`; void g;
  }
  return `LOST ${how.join(" > ")}`;
}
export { brief, events, git, pause };
