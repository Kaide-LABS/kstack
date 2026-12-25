// How long is the window in which a Stop leaves a build that cannot be carried on? From `build_started` to the commit that closes the setup, in a given project.
// Usage: 07-window.ts <folder whose files are put into the test project, or "-" for the tiny test project alone>
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atGate, cancel, codeOf, events, repo, row, runOf, say, short, sleep, startAgent } from "./kit.ts";
const from = process.argv[2] ?? "-";
const make = async (): Promise<string> => {
  const d = await repo();
  if (from !== "-") { cpSync(from, join(d, "code"), { recursive: true }); execFileSync("git", ["add", "-A"], { cwd: d }); execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "code"], { cwd: d }); }
  return d;
};
const n = (d: string): string => execFileSync("git", ["log", "-1", "--format=%s"], { cwd: d, encoding: "utf8" }).trim();
const started = async (d: string): Promise<void> => { const p = join((await runOf(d)).state, "events.jsonl"); while (!existsSync(p) || !readFileSync(p, "utf8").includes('"event":"build_started"')) await sleep(5); };
{ const h = await startAgent({ hang: "turn" }); const d = await make(); const { id } = await atGate(h, d);
  const b = h.send(id, `approve ${codeOf(h, id)}`).catch(() => undefined); await started(d); const t0 = performance.now(); while (!n(d).startsWith("chore: initial phase context")) await sleep(5);
  row(`window in ${from} (${execFileSync("git", ["ls-files"], { cwd: d, encoding: "utf8" }).split("\n").length - 1} files)`, `${Math.round(performance.now() - t0)} ms`); await cancel(h, id); await b; await h.stop(); }
{ const h = await startAgent({}); const d = await make(); const { id } = await atGate(h, d);
  const b = h.send(id, `approve ${codeOf(h, id)}`); await started(d); await sleep(60); const t0 = Date.now(); await cancel(h, id); await b; row("  Stop inside it: answered after", `${Date.now() - t0} ms; last events ${(await events(d)).slice(-3)}`);
  const c = await say(h, id, "continue"); row("  continue", /FINISHED OK/.test(c.text) ? "FINISHED OK" : short(/Problems:[\s\S]*/.exec(c.text)?.[0] ?? c.text)); await h.stop(); }
process.exit(0);
