// Shared helpers, taken from the third review (branch review/acp-3), with two more at the end. They drive the real `harnessify acp` process with the branch's own fake AI tools: no model, no network, no cost.
import { execFileSync, execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { methods } from "@agentclientprotocol/sdk";
import { alive, approve, codeOf, go, goOf, hangingPids, repo, say, startAgent, until } from "../../src/acp/client-kit.test.ts";
import type { Harness } from "../../src/acp/client-kit.test.ts";

export { alive, approve, codeOf, go, goOf, hangingPids, methods, repo, say, startAgent, until };
export type { Harness };

export const git = (dir: string, ...a: string[]): string => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
export const files = (dir: string): string[] => git(dir, "ls-files").split("\n");
export const built = (dir: string): boolean => files(dir).some((f) => /^[ab]-p1\.txt$|^BUILD_COMPLETE/.test(f));
export const lines = async (path: string): Promise<string[]> => (await readFile(path, "utf8").catch(() => "")).split("\n").filter((l) => l !== "");
/** How often each kind of AI text call was made. */
export async function paid(h: Harness): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const c of await lines(join(h.dir, "calls.txt"))) out[c] = (out[c] ?? 0) + 1;
  return out;
}
export const cancel = (h: Harness, id: string): Promise<void> => h.connection.agent.notify(methods.agent.session.cancel, { sessionId: id });
export const resume = (h: Harness, id: string, cwd: string): Promise<unknown> => h.connection.agent.request(methods.agent.session.resume, { sessionId: id, cwd, mcpServers: [] });
export const short = (s: string, n = 230): string => s.replace(/\s+/g, " ").slice(0, n);
export const row = (name: string, result: unknown): void => console.log(`${name.padEnd(74)} ${String(result)}`);
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
export async function runsOf(dir: string): Promise<string[]> {
  const all = await readdir(join(dir, ".osa", "runs")).catch(() => []);
  return all.filter((r) => existsSync(join(dir, ".osa", "runs", r, "plan-request.json")));
}
export const eventsOf = async (dir: string, run: string): Promise<string[]> => (await lines(join(dir, ".osa", "runs", run, "events.jsonl"))).map((l) => (JSON.parse(l) as { event: string }).event);
/** Small seeded random numbers, so a failing case can be run again. */
export function random(seed: number): (n: number) => number {
  let s = (seed * 2654435761) >>> 0;
  return (n) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor((s / 4294967296) * n); };
}
export async function each<T>(items: readonly T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
  const left = [...items];
  await Promise.all(Array.from({ length: width }, async () => { for (let i = left.shift(); i !== undefined; i = left.shift()) await work(i); }));
}
export async function atGate(h: Harness, dir: string): Promise<string> {
  const id = await h.open(dir);
  await say(h, id, "make me a word counter");
  await go(h, id);
  return id;
}
/** The lines in the code blocks of a message. */
export const blocks = (t: string): string[] => [...t.matchAll(/```\n([\s\S]*?)\n```/g)].map((m) => m[1] as string);
/** Runs a line as a person does in a terminal; returns "ok" or the first lines of the error. */
export function line(c: string): string {
  try { execSync(c, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }); return "ok"; } catch (e) { return `FAILED: ${String((e as { stderr?: string }).stderr).trim().split("\n").slice(0, 2).join(" / ")}`; }
}
