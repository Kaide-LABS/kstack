// Shared helpers for the review scripts. Everything uses the branch's own fake AI tools: no model, no network.
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { repo, startAgent, until, alive } from "../../src/acp/client-kit.test.ts";
import type { Harness } from "../../src/acp/client-kit.test.ts";

export { repo, startAgent, until, alive };
export type { Harness };

export const files = (dir: string): string[] => execFileSync("git", ["ls-files"], { cwd: dir, encoding: "utf8" }).split("\n").filter((f) => f !== "" && !f.startsWith("runs/"));
export const built = (dir: string): boolean => files(dir).some((f) => /-p1\.txt$|BUILD_COMPLETE/.test(f));
export const runIds = async (dir: string): Promise<string[]> => {
  // The folder also holds the driver's own run folders, which have no event log.
  const all = await readdir(join(dir, ".osa", "runs")).catch(() => []);
  return all.filter((r) => existsSync(join(dir, ".osa", "runs", r, "events.jsonl")));
};
export const events = async (dir: string, run: string): Promise<string[]> =>
  (await readFile(join(dir, ".osa", "runs", run, "events.jsonl"), "utf8").catch(() => "")).split("\n").filter((l) => l !== "").map((l) => (JSON.parse(l) as { event: string }).event);

export async function say(h: Harness, id: string, prompt: Parameters<Harness["send"]>[1]): Promise<string> {
  const from = h.seen(id).updates.length;
  const r = await h.send(id, prompt);
  return `[${r.stopReason}] ${h.seen(id).text(from)}`;
}
export const short = (s: string, n = 260): string => s.replace(/\s+/g, " ").slice(0, n);
export function row(name: string, result: string): void {
  console.log(`${name.padEnd(62)} ${result}`);
}
/** Starts peer.ts in another process: a run driven the way the terminal or the MCP server drives it, with the same fakes. */
export function peer(args: string[]): { out: () => string; exited: Promise<number | null>; kill: () => void } {
  const c = spawn(process.execPath, [fileURLToPath(new URL("./peer.ts", import.meta.url)), ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  c.stdout.on("data", (d: Buffer) => void (out += d.toString()));
  c.stderr.on("data", (d: Buffer) => void (out += d.toString()));
  return { out: () => out, exited: new Promise((r) => void c.on("exit", (code) => r(code))), kill: () => void c.kill("SIGTERM") };
}
