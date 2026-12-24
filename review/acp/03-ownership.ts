// A terminal, an MCP server and an ACP agent on the same folder or run. Run: node review/acp/03-ownership.ts [case ...]
// Cases marked [main] use no ACP code at all, so they show what is already so on main.
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hangingPids } from "../../src/acp/client-kit.test.ts";
import { events, files, peer, repo, runIds, say, short, startAgent, until, alive } from "./kit.ts";

const head = (d: string): string => execFileSync("git", ["log", "--oneline", "-12", "--format=%s"], { cwd: d, encoding: "utf8" }).trim().split("\n").join(" | ");
const tmp = (): Promise<string> => mkdtemp(join(tmpdir(), "kstack-peer-"));
const show = (t: string): void => console.log(t.trimEnd().split("\n").map((l) => `   ${l}`).join("\n"));
const starts = async (d: string, r: string): Promise<number> => (await events(d, r)).filter((e) => e === "build_started").length;

const only = process.argv.slice(2);
const on = (n: number): boolean => only.length === 0 || only.includes(String(n));
if (on(1)) {
  console.log("1. ACP is building; MCP is asked for the same run");
  const h = await startAgent({ hang: "turn" });
  const dir = await repo();
  const id = await h.open(dir);
  await say(h, id, "make me a word counter");
  await say(h, id, "go");
  const building = h.send(id, "approve");
  const pids = await hangingPids(h.dir);
  const [run] = await runIds(dir);
  const p = peer(["mcp-build", dir, await tmp(), run as string]);
  await p.exited;
  show(p.out());
  console.log(`   ACP builder still alive: ${String(pids.every(alive))}; build_started events in the run: ${String(await starts(dir, run as string))}; files: ${files(dir).join(", ")}`);
  show(`log: ${head(dir)}`);
  await h.stop(); await building.catch(() => undefined);
}
if (on(2)) {
  console.log("2. ACP waits for approval; MCP approves the same run; then the person approves in ACP");
  const h = await startAgent({});
  const dir = await repo();
  const id = await h.open(dir);
  await say(h, id, "make me a word counter");
  await say(h, id, "go");
  const [run] = await runIds(dir);
  const p = peer(["mcp-build", dir, await tmp(), run as string]);
  await p.exited;
  show(p.out());
  show(`ACP 'approve' after that: ${short(await say(h, id, "approve"), 400)}`);
  console.log(`   build_started events: ${String(await starts(dir, run as string))}`);
  show(`log: ${head(dir)}`);
  await h.stop();
}
if (on(3)) {
  console.log("3. ACP is building; a terminal run starts in the same folder");
  const h = await startAgent({ hang: "turn" });
  const dir = await repo();
  const id = await h.open(dir);
  await say(h, id, "make me a word counter");
  await say(h, id, "go");
  const building = h.send(id, "approve");
  await hangingPids(h.dir);
  const before = head(dir);
  const p = peer(["terminal", dir, await tmp()]);
  await p.exited;
  show(p.out());
  show(`log before: ${before}`); show(`log after : ${head(dir)}`);
  await h.stop(); await building.catch(() => undefined);
}
if (on(4)) {
  console.log("4. A terminal run is building; ACP is asked to build in the same folder");
  const fakeDir = await tmp();
  process.env["PEER_HANG"] = "turn";
  const dir = await repo();
  const p = peer(["terminal", dir, fakeDir]);
  delete process.env["PEER_HANG"];
  await hangingPids(fakeDir);
  const h = await startAgent({});
  const id = await h.open(dir);
  await say(h, id, "make me a word counter");
  show(`ACP 'go': ${short(await say(h, id, "go"), 200)}`);
  show(`ACP 'approve': ${short(await say(h, id, "approve"), 700)}`);
  show(`log: ${head(dir)}`);
  p.kill(); await p.exited; await h.stop();
}
if (on(5)) {
  console.log("5. [main] A terminal run is building; MCP plans and builds in the same folder");
  const fakeDir = await tmp();
  process.env["PEER_HANG"] = "turn";
  const dir = await repo();
  const p = peer(["terminal", dir, fakeDir]);
  delete process.env["PEER_HANG"];
  await hangingPids(fakeDir);
  const q = peer(["mcp", dir, await tmp()]);
  await q.exited; show(q.out()); show(`log: ${head(dir)}`);
  p.kill(); await p.exited;
}
if (on(6)) {
  console.log("6. [main] A terminal run is building; another MCP process is asked for that same run");
  const fakeDir = await tmp();
  process.env["PEER_HANG"] = "turn";
  const dir = await repo();
  const p = peer(["terminal", dir, fakeDir]);
  delete process.env["PEER_HANG"];
  await hangingPids(fakeDir);
  const [run] = await runIds(dir);
  const q = peer(["mcp-build", dir, await tmp(), run as string]);
  await q.exited; show(q.out()); show(`build_started events: ${String(await starts(dir, run as string))}; log: ${head(dir)}`);
  p.kill(); await p.exited;
}
if (on(7)) {
  console.log("7. An ACP run that ended: what the terminal's `status` says");
  const h = await startAgent({});
  const dir = await repo();
  const id = await h.open(dir);
  await say(h, id, "make me a word counter"); await say(h, id, "go");
  const [run] = await runIds(dir);
  const { readRunSnapshot } = await import("../../src/cli/harnessify/run-store.ts");
  const snap = async (): Promise<string> => String((await readRunSnapshot(join(dir, ".osa", "runs"), run as string))?.status);
  console.log(`   waiting for approval: ${await snap()}`);
  await say(h, id, "approve");
  console.log(`   finished: ${await snap()}`);
  await h.stop();
}
if (on(8)) {
  console.log("8. [main] As case 2 without ACP: two MCP processes, both asked, both approve");
  const dir = await repo();
  const hold = join(await tmp(), "go");
  process.env["PEER_HOLD"] = hold;
  const a = peer(["mcp", dir, await tmp()]);
  delete process.env["PEER_HOLD"];
  await until("the first is waiting", () => a.out().includes("awaiting_confirmation"));
  const [run] = await runIds(dir);
  const b = peer(["mcp-build", dir, await tmp(), run as string]);
  await b.exited;
  console.log(`   second process: ${short(b.out().split("\n").filter((l) => l.includes("ended")).join(), 200)}`);
  await writeFile(hold, "");
  await a.exited;
  console.log(`   first process : ${short(a.out().split("\n").filter((l) => l.includes("ended")).join(), 260)}`);
  console.log(`   build_started events: ${String(await starts(dir, run as string))}`);
}
if (on(9)) {
  console.log("9. As case 2, but the person approves in ACP while the MCP build is still running");
  const h = await startAgent({});
  const dir = await repo();
  const id = await h.open(dir);
  await say(h, id, "make me a word counter"); await say(h, id, "go");
  const [run] = await runIds(dir);
  const fakeDir = await tmp();
  process.env["PEER_HANG"] = "turn";
  const p = peer(["mcp-build", dir, fakeDir, run as string]);
  delete process.env["PEER_HANG"];
  await hangingPids(fakeDir);
  console.log(`   ACP 'approve': ${short(await say(h, id, "approve"), 420)}`);
  console.log(`   build_started events: ${String(await starts(dir, run as string))}`);
  show(`log: ${head(dir)}`);
  p.kill(); await p.exited; await h.stop();
}
void until;
process.exit(0);
