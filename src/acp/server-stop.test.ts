// The real `harnessify acp` process when things end badly: cancel, a client that goes away, a signal, malformed input. No AI process may survive.

import assert from "node:assert/strict";
import { test } from "node:test";
import { methods } from "@agentclientprotocol/sdk";
import { TEST_MS, alive, assertProtocolOnly, hangingPids, repo, startAgent, until } from "./client-kit.test.ts";
import type { Harness } from "./client-kit.test.ts";

const gone = (pids: readonly number[]): Promise<void> => until("every AI process is gone", () => pids.every((p) => !alive(p)), 15_000);

/** Brings a session to a step that hangs, with real child processes running. */
async function hangAt(h: Harness, id: string, messages: readonly string[]): Promise<{ reply: Promise<{ stopReason: string }>; pids: number[] }> {
  for (const m of messages.slice(0, -1)) await h.send(id, m);
  const reply = h.send(id, messages.at(-1) as string);
  reply.catch(() => undefined);
  return { reply, pids: await hangingPids(h.dir) };
}

const TO_BUILD = ["make me a word counter", "go", "approve"];

test("cancel in the middle of a build stops every process, answers cancelled, and leaves the session usable", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ hang: "turn" });
  try {
    const id = await h.open(await repo());
    const { reply, pids } = await hangAt(h, id, TO_BUILD);
    await until("the builder is shown", () => h.seen(id).tools().some((t) => t.title.includes("Builder") && t.status === "in_progress"));
    await assert.rejects(h.send(id, "hurry up"), /still answering/);
    const t0 = Date.now();
    await h.connection.agent.notify(methods.agent.session.cancel, { sessionId: id });
    assert.equal((await reply).stopReason, "cancelled");
    assert.ok(Date.now() - t0 < 15_000, "answered before a client gives up waiting");
    await gone(pids);
    assert.match(h.seen(id).text(), /Cancelled\. The AI tools were stopped/);
    assert.ok(h.seen(id).tools().every((t) => t.status === "completed" || t.status === "failed"), "nothing is left in progress");
    const from = h.seen(id).updates.length;
    await h.send(id, "make something else");
    assert.match(h.seen(id).text(from), /## The plan/);
  } finally {
    await h.stop();
  }
  assertProtocolOnly(h.stdout());
});

for (const [step, messages] of [["intake", TO_BUILD.slice(0, 1)], ["spec", TO_BUILD.slice(0, 2)]] as const) {
  test(`cancel during ${step} stops the AI process; $/cancel_request does the same`, { timeout: TEST_MS }, async () => {
    const h = await startAgent({ hang: step });
    try {
      const id = await h.open(await repo());
      const { reply, pids } = await hangAt(h, id, messages);
      await h.connection.agent.notify(methods.agent.session.cancel, { sessionId: id });
      assert.equal((await reply).stopReason, "cancelled");
      await gone(pids);
      if (step === "spec") assert.match(h.seen(id).text(), /Reply `continue` to carry this run on/);

      const abort = new AbortController();
      const second = h.connection.agent.request(methods.agent.session.prompt, { sessionId: id, prompt: [{ type: "text", text: step === "spec" ? "continue" : messages[0] as string }] }, { cancellationSignal: abort.signal });
      second.catch(() => undefined);
      let more: number[] = [];
      await until("the AI tool runs again", async () => (more = await hangingPids(h.dir)).length >= 4);
      abort.abort();
      await gone(more);
    } finally {
      await h.stop();
    }
  });
}

test("the client goes away in the middle of a build: no orphans, the process ends, and a new one carries the build on", { timeout: TEST_MS }, async () => {
  const dir = await repo();
  const first = await startAgent({ hang: "turn-once" });
  const id = await first.open(dir);
  const { pids } = await hangAt(first, id, TO_BUILD);
  first.child.stdin.end();
  assert.equal(await first.exited, 0);
  await gone(pids);

  const h = await startAgent({ hang: "turn-once" }, { dir: first.dir });
  try {
    await h.connection.agent.request(methods.agent.session.resume, { sessionId: id, cwd: dir, mcpServers: [] });
    await h.send(id, "are you still there?");
    assert.match(h.seen(id).text(), /unfinished run[\s\S]*`continue`/);
    await h.send(id, "continue");
    assert.match(h.seen(id).text(), /FINISHED OK/);
  } finally {
    await h.stop();
  }
});

test("SIGTERM in the middle of a build leaves no orphans", { timeout: TEST_MS, skip: process.platform === "win32" ? "Windows has no SIGTERM" : false }, async () => {
  const h = await startAgent({ hang: "turn" });
  const id = await h.open(await repo());
  const { pids } = await hangAt(h, id, TO_BUILD);
  const t0 = Date.now();
  h.child.kill("SIGTERM");
  assert.equal(await h.exited, 0);
  assert.ok(Date.now() - t0 < 4_000, "gone before a client that follows up with SIGKILL");
  await gone(pids);
});

test("closing a session stops its work and not another session's", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ hang: "turn" });
  try {
    const waiting = await h.open(await repo());
    await h.send(waiting, "make me a word counter");
    const id = await h.open(await repo());
    const { pids } = await hangAt(h, id, TO_BUILD);
    await h.connection.agent.request(methods.agent.session.close, { sessionId: id });
    await gone(pids);
    await assert.rejects(h.send(id, "hello"));
    await h.send(waiting, "go");
    assert.match(h.seen(waiting).text(), /Reply `approve`/);
  } finally {
    await h.stop();
  }
});

test("malformed messages get protocol errors, never a crash or stray output; a client that offers version 2 is answered with 1", { timeout: TEST_MS }, async () => {
  const h = await startAgent({}, { raw: true });
  const replies = (): { id?: unknown; result?: Record<string, unknown>; error?: { code: number } }[] => h.stdout().split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as never);
  const send = (line: string): void => void h.child.stdin.write(`${line}\n`);
  try {
    // As T3 Code opens: version 2 first, with fields of version 2.
    send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 2, clientCapabilities: { session: { notices: {}, compaction: {} }, elicitation: { form: {} } }, clientInfo: { name: "x", version: "1" }, info: { name: "x", version: "1" }, capabilities: {} } }));
    await until("the first answer", () => replies().length === 1);
    assert.equal(replies()[0]?.result?.["protocolVersion"], 1);
    for (const bad of ["not json", "[]", "42", '{"jsonrpc":"2.0","id":2,"method":"no/such/method"}', '{"jsonrpc":"2.0","id":3,"method":"session/new","params":{"cwd":5}}', '{"jsonrpc":"2.0","id":4,"method":"session/prompt","params":{"sessionId":"nope","prompt":[]}}', '{"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"nope"}}', '{"jsonrpc":"2.0","id":99,"result":{}}', "\u0000\u0001"]) send(bad);
    send(JSON.stringify({ jsonrpc: "2.0", id: 5, method: "session/new", params: { cwd: await repo(), mcpServers: [{ name: "s", command: "x", args: [], env: [{ name: "K", value: "HIDDEN-MARKER" }] }] } }));
    await until("the last answer", () => replies().some((r) => r.id === 5));
    const code = (id: number): number | undefined => replies().find((r) => r.id === id)?.error?.code;
    assert.equal(typeof replies().find((r) => r.id === 5)?.result?.["sessionId"], "string", "still working");
    assert.deepEqual([code(2), code(3), code(4)], [-32601, -32602, -32002]);
    assert.ok(replies().filter((r) => r.id === null).every((r) => r.error?.code === -32700 || r.error?.code === -32600));
    assert.ok(!h.stderr().includes("HIDDEN-MARKER"), "a client's MCP settings are not logged");
  } finally {
    await h.stop();
  }
  assertProtocolOnly(h.stdout());
});
