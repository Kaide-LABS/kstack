// Shared helpers for the second review's scripts. Everything uses the branch's own fake AI tools: no model, no network, no cost.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { methods } from "@agentclientprotocol/sdk";
import { alive, approve, codeOf, hangingPids, repo, say, startAgent, until } from "../../src/acp/client-kit.test.ts";
import type { Harness } from "../../src/acp/client-kit.test.ts";

export { alive, approve, codeOf, hangingPids, methods, repo, say, startAgent, until };
export type { Harness };

export const files = (dir: string): string[] => execFileSync("git", ["ls-files"], { cwd: dir, encoding: "utf8" }).split("\n").filter((f) => f !== "" && !f.startsWith("runs/"));
export const built = (dir: string): boolean => files(dir).some((f) => /-p1\.txt$|BUILD_COMPLETE/.test(f));
export const plans = async (h: Harness): Promise<number> => (await readFile(join(h.dir, "intake.txt"), "utf8").catch(() => "")).split("=====\n").length - 1;
export const cancel = (h: Harness, id: string): Promise<void> => h.connection.agent.notify(methods.agent.session.cancel, { sessionId: id });
export const short = (s: string, n = 230): string => s.replace(/\s+/g, " ").slice(0, n);
export const row = (name: string, result: unknown): void => console.log(`${name.padEnd(74)} ${String(result)}`);
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function runOf(dir: string): Promise<{ run: string; spec: string; state: string }> {
  const all = await readdir(join(dir, ".osa", "runs"));
  const run = all.find((r) => existsSync(join(dir, ".osa", "runs", r, "plan-request.json"))) as string;
  return { run, spec: join(dir, "runs", run, "spec"), state: join(dir, ".osa", "runs", run) };
}
export const events = async (dir: string): Promise<string[]> =>
  (await readFile(join((await runOf(dir)).state, "events.jsonl"), "utf8")).split("\n").filter((l) => l !== "").map((l) => (JSON.parse(l) as { event: string }).event);

/** A new chat brought to the approval. */
export async function atGate(h: Harness, dir: string): Promise<{ id: string; gate: string }> {
  const id = await h.open(dir);
  await say(h, id, "make me a word counter");
  return { id, gate: (await say(h, id, "go")).text };
}
/** Runs only the cases named on the command line, or all. */
export async function cases(all: Record<string, () => Promise<void>>): Promise<void> {
  const want = process.argv.slice(2);
  for (const [name, run] of Object.entries(all)) {
    if (want.length > 0 && !want.includes(name)) continue;
    console.log(`\n== ${name}`);
    await run().catch((e: unknown) => row("THE SCRIPT ITSELF FAILED", e instanceof Error ? e.stack : e));
  }
}

/** Whether every answer from `first` on is there exactly once and in order. */
export function assertOnce(stdout: string, first: number, n: number): string {
  const ids = stdout.split("\n").slice(0, -1).map((l) => (JSON.parse(l) as { id?: number }).id).filter((i): i is number => typeof i === "number" && i >= first);
  const sorted = ids.every((v, i) => i === 0 || v > (ids[i - 1] as number));
  return `${ids.length} of ${n} answers, ${new Set(ids).size === ids.length ? "none doubled" : "DOUBLED"}, ${sorted ? "in order" : "not in order"}`;
}
