// Raw bytes against the real process. Run: node review/acp/05-protocol.ts
import { assertProtocolOnly } from "../../src/acp/client-kit.test.ts";
import { repo, row, short, startAgent, until } from "./kit.ts";
import { readFileSync } from "node:fs";

const h = await startAgent({}, { raw: true });
type Msg = { id?: unknown; method?: string; result?: Record<string, unknown>; error?: { code: number; message: string; data?: unknown } };
const all = (): Msg[] => h.stdout().split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Msg);
const raw = (s: string): void => void h.child.stdin.write(s);
const req = (id: unknown, method: string, params?: unknown): void => raw(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
const answer = async (id: unknown, n = 1): Promise<Msg[]> => { await until(`answer ${String(id)}`, () => all().filter((m) => m.id === id && m.method === undefined).length >= n, 20_000).catch(() => undefined); return all().filter((m) => m.id === id && m.method === undefined); };
const say = (m: Msg[]): string => m.map((x) => (x.error !== undefined ? `error ${String(x.error.code)} ${short(x.error.message, 80)} ${short(JSON.stringify(x.error.data) ?? "", 90)}` : `result ${short(JSON.stringify(x.result), 110)}`)).join(" || ") || "(no answer)";
const rss = (): string => `${String(Math.round(Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${String(h.child.pid)}/status`, "utf8"))?.[1]) / 1024))} MB`;

const dir = await repo();
req(1, "session/new", { cwd: dir, mcpServers: [] });
row("session/new before initialize", say(await answer(1)));
for (const [i, v] of [2, 1, 0, 99, "1"].entries()) { req(10 + i, "initialize", { protocolVersion: v, clientCapabilities: {} }); row(`initialize, version ${JSON.stringify(v)}`, short(say(await answer(10 + i)), 170)); }
req(20, "session/new", { cwd: dir, mcpServers: [] });
const sid = (await answer(20))[0]?.result?.["sessionId"];
for (const [i, m] of ["session/load", "session/list", "session/set_mode", "session/set_config_option", "authenticate", "no/such"].entries()) { req(30 + i, m, { sessionId: sid, cwd: dir, mcpServers: [], modeId: "x", methodId: "x", configId: "x", value: "x" }); row(m, say(await answer(30 + i))); }
req(40, "session/new", { cwd: dir }); row("session/new without mcpServers", say(await answer(40)));
req(41, "session/new", { cwd: dir, mcpServers: [] }); req(41, "session/new", { cwd: dir, mcpServers: [] });
row("one id used twice at once", say(await answer(41, 2)));
req(null, "session/new", { cwd: dir, mcpServers: [] }); req("text-id", "session/new", { cwd: dir, mcpServers: [] }); row("text id", say(await answer("text-id")));
req(50, "session/prompt", { sessionId: sid, prompt: [] }); row("empty prompt", say(await answer(50)));
req(51, "session/prompt", { sessionId: sid, prompt: [{ type: "image", data: "aGk=", mimeType: "image/png" }] }); row("image prompt (not offered)", say(await answer(51)));
req(52, "session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "x".repeat(40_001) }] }); row("40,001 characters", say(await answer(52)));
raw(Buffer.from([0xff, 0xfe, 0x0a]).toString("latin1"));
raw("[{\"jsonrpc\":\"2.0\",\"id\":60,\"method\":\"initialize\",\"params\":{\"protocolVersion\":1}}]\n");
await new Promise((r) => setTimeout(r, 500)); row("a batch", say(all().filter((m) => m.id === null).slice(-1)));
raw("{\"jsonrpc\":\"2.0\",\"id\":61,\"method\":\"initialize\",\"params\":{\"protocolVersion\":1}}\r\n"); row("CRLF line end", short(say(await answer(61)), 80));
await new Promise((r) => setTimeout(r, 300));
if (h.child.exitCode !== null || h.child.signalCode !== null) { row("THE PROCESS IS GONE", `exit ${String(h.child.exitCode)} ${String(h.child.signalCode)}; stderr: ${short(h.stderr(), 600)}`); process.exit(1); }
const before = rss();
const t = Date.now();
req(70, "session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "y".repeat(20_000_000) }] });
const big = await answer(70);
await new Promise((r) => setTimeout(r, 500));
if (h.child.exitCode !== null || h.child.signalCode !== null) { row("a 20 MB message", `THE PROCESS ENDED: exit ${String(h.child.exitCode)} ${String(h.child.signalCode)} after ${String(Date.now() - t)} ms, answer: ${say(big)}; stderr: ${short(h.stderr(), 500)}`); process.exit(1); }
row("a 20 MB message", `${say(big)} in ${String(Date.now() - t)} ms, memory ${before} -> ${rss()}`);
// The SDK's own limit is 32 MiB for one message. What happens above it, with nothing said to the person?
raw("z".repeat(34_000_000));
await new Promise((r) => setTimeout(r, 7000));
row("a message above 32 MiB", `process ${h.child.exitCode === null ? "alive" : `ended, exit ${String(h.child.exitCode)}`}; stderr mentions it: ${String(/limit|exceed|large/i.test(h.stderr()))}`);
await h.stop();
assertProtocolOnly(h.stdout());
row("stdout held only JSON-RPC 2.0 messages", `yes, ${String(all().length)} messages; stderr ${String(h.stderr().length)} characters`);
process.exit(0);
