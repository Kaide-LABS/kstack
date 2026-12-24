// Cancel, close, kill, and a client that stops reading, with real (silent) child processes. Run: node review/acp/04-processes.ts [case ...]
import { methods } from "@agentclientprotocol/sdk";
import { hangingPids } from "../../src/acp/client-kit.test.ts";
import { alive, repo, row, say, short, startAgent } from "./kit.ts";
import type { Harness } from "./kit.ts";

const only = process.argv.slice(2);
const on = (n: number): boolean => only.length === 0 || only.includes(String(n));
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const left = (pids: number[]): string => `${String(pids.filter(alive).length)} of ${String(pids.length)} AI processes alive`;
const goneIn = async (pids: number[], ms: number): Promise<string> => {
  const t = Date.now();
  while (pids.some(alive) && Date.now() - t < ms) await wait(50);
  return pids.some(alive) ? `STILL ALIVE after ${String(ms / 1000)} s (${left(pids)})` : `gone in ${String(((Date.now() - t) / 1000).toFixed(1))} s`;
};
async function building(h: Harness): Promise<{ id: string; dir: string; pids: number[] }> {
  const dir = await repo();
  const id = await h.open(dir);
  await say(h, id, "make me a word counter");
  await say(h, id, "go");
  h.send(id, "approve").catch(() => undefined);
  return { id, dir, pids: await hangingPids(h.dir) };
}
const kill = (pids: number[]): void => { for (const p of pids) try { process.kill(p, "SIGKILL"); } catch { /* gone */ } };

if (on(1)) {
  const h = await startAgent({ hang: "turn" });
  const { id, pids } = await building(h);
  h.child.stdout.pause();
  h.child.stdout.removeAllListeners("data"); h.child.stdout.removeAllListeners("readable");
  // Fill the pipe: answers the client never reads. In a real run a few file diffs do the same.
  for (let i = 0; i < 4000; i++) h.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 10_000 + i, method: `no/such/method/${"x".repeat(60)}` })}\n`);
  await wait(1500);
  h.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: id } })}\n`);
  row("1. client stops reading, then cancels", await goneIn(pids, 14_000));
  h.child.kill("SIGTERM");
  row("   ... then SIGTERM", await goneIn(pids, 6_000));
  h.child.stdin.end();
  row("   ... then stdin closed", await goneIn(pids, 8_000));
  h.child.kill("SIGKILL");
  await wait(500);
  row("   ... then SIGKILL of KStack", left(pids));
  kill(pids);
}
if (on(2)) {
  const h = await startAgent({ hang: "turn" });
  const { pids } = await building(h);
  h.child.kill("SIGKILL");
  await wait(2000);
  row("2. KStack killed by force during a build (documented)", left(pids));
  kill(pids);
}
for (const [n, step, msgs] of [[3, "intake", ["make me a word counter"]], [4, "spec", ["make me a word counter", "go"]]] as const) if (on(n)) {
  const h = await startAgent({ hang: step });
  const id = await h.open(await repo());
  for (const m of msgs.slice(0, -1)) await say(h, id, m);
  h.send(id, msgs.at(-1) as string).catch(() => undefined);
  const pids = await hangingPids(h.dir);
  h.child.kill("SIGTERM");
  const code = await h.exited;
  await wait(300);
  row(`${String(n)}. SIGTERM during ${step}`, `exit ${String(code)}, ${await goneIn(pids, 3000)}`);
  kill(pids);
}
if (on(5)) {
  const h = await startAgent({});
  const dir = await repo();
  const id = await h.open(dir);
  await say(h, id, "make me a word counter");
  await say(h, id, "go");
  await h.connection.agent.request(methods.agent.session.close, { sessionId: id });
  const next = await h.open(dir);
  await say(h, next, "make me a line counter");
  row("5. chat closed while its spec waited; new chat, same app, 'go'", short(await say(h, next, "go"), 220));
  const other = await startAgent({});
  const o = await other.open(dir);
  await say(other, o, "make me a line counter");
  row("   ... new chat in a second process, 'go'", short(await say(other, o, "go"), 220));
  await other.stop(); await h.stop();
}
if (on(6)) {
  const h = await startAgent({ hang: "turn" });
  const { id, pids } = await building(h);
  const t = Date.now();
  await h.connection.agent.request(methods.agent.session.close, { sessionId: id });
  row("6. session/close during a build", `answered in ${String(((Date.now() - t) / 1000).toFixed(1))} s, ${await goneIn(pids, 8000)}`);
  await h.stop();
}
if (on(7)) {
  // As 1, but over raw pipes that are certainly not read, and stopped BEFORE the build reports anything: the follower itself waits in a write.
  const h = await startAgent({ hang: "turn" }, { raw: true });
  const dir = await repo();
  const send = (m: object): void => void h.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  const reply = async (id: number): Promise<Record<string, unknown>> => {
    for (;;) {
      const m = h.stdout().split("\n").slice(0, -1).map((l) => JSON.parse(l) as { id?: number; result?: Record<string, unknown> }).find((x) => x.id === id && x.result !== undefined);
      if (m?.result !== undefined) return m.result;
      await wait(50);
    }
  };
  send({ id: 1, method: "initialize", params: { protocolVersion: 1 } }); await reply(1);
  send({ id: 2, method: "session/new", params: { cwd: dir, mcpServers: [] } });
  const sessionId = (await reply(2))["sessionId"];
  const prompt = (id: number, text: string): void => send({ id, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text }] } });
  prompt(3, "make me a word counter"); await reply(3);
  prompt(4, "go"); await reply(4);
  prompt(5, "approve");
  const started = await hangingPids(h.dir);
  h.child.stdout.removeAllListeners("data"); h.child.stdout.pause();
  for (let i = 0; i < 6000; i++) send({ id: 10_000 + i, method: `no/such/method/${"x".repeat(200)}` });
  await wait(2500);
  row("7. raw client stops reading during a build", `unread bytes held for it: ${String(h.child.stdout.readableLength)} here, pipe full; ${left(started)}`);
  send({ method: "session/cancel", params: { sessionId } });
  row("   ... then session/cancel", await goneIn(started, 12_000));
  if (started.some(alive)) { h.child.kill("SIGTERM"); row("   ... then SIGTERM", await goneIn(started, 6_000)); }
  if (started.some(alive)) { h.child.stdin.end(); row("   ... then stdin closed", await goneIn(started, 8_000)); }
  kill(started);
  h.child.kill("SIGKILL");
}
process.exit(0);
