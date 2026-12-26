// The real `harnessify acp` process when things end badly: cancel, a client that goes away, a signal, malformed input. No AI process may survive.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { methods } from "@agentclientprotocol/sdk";
import { TEST_MS, alive, assertProtocolOnly, codeOf, folders, go, goOf, hangingPids, repo, say, startAgent, until } from "./client-kit.test.ts";
import type { Harness } from "./client-kit.test.ts";
import type { FakeScenario } from "./fakes.test.ts";

const gone = (pids: readonly number[]): Promise<void> => until("every AI process is gone", () => pids.every((p) => !alive(p)), 15_000);

/** Brings a session to a step that hangs, with real child processes running. */
async function hangAt(h: Harness, id: string, messages: readonly string[]): Promise<{ reply: Promise<{ stopReason: string }>; pids: number[] }> {
  const typed = (m: string): string => (m === "approve" ? `approve ${codeOf(h, id)}` : m === "go" ? goOf(h, id) : m);
  for (const m of messages.slice(0, -1)) await h.send(id, typed(m));
  const reply = h.send(id, typed(messages.at(-1) as string));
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
    const other = (await say(h, id, "new: make something else")).text;
    assert.match(other, /Nothing was started[\s\S]*reply `new [0-9a-f]{4}`/, "it may have waited since before the stop");
    assert.match((await say(h, id, /`(new [0-9a-f]{4})`/.exec(other)?.[1] as string)).text, /## The plan/);
  } finally {
    await h.stop();
  }
  assertProtocolOnly(h.stdout());
});

test("a stop while the spec is written ends every process also when the system's process list hangs, and claims no more than it knows", { timeout: TEST_MS, skip: process.platform === "win32" ? "Windows does not read the list for a stop" : false }, async () => {
  for (const hangs of [false, true]) {
    const h = await startAgent({ hang: "spec" }, hangs ? { ps: "exec sleep 60" } : {});
    try {
      const id = await h.open(await repo());
      const { reply, pids } = await hangAt(h, id, TO_BUILD.slice(0, 2));
      await h.connection.agent.notify(methods.agent.session.cancel, { sessionId: id });
      assert.equal((await reply).stopReason, "cancelled");
      await gone(pids);
      assert.match(h.seen(id).text(), hangs ? /Cancelled\. KStack told the AI tools to stop, but could not check/ : /Cancelled\. The AI tools were stopped/);
    } finally {
      await h.stop();
    }
  }
});

// T3 Code does this by default with any message typed while KStack works: session/cancel, then the message.
const CUT_OFF: readonly [string, Omit<FakeScenario, "dir">][] = [
  ["the first turn", {}],
  ["a turn that had already committed", { commitFirst: true }],
  ["the reviewer", { hangAt: 3 }],
  ["one of several builders", { parts: true }],
  ["a build with accepted risks", { risky: true }],
];
for (const [name, scenario] of CUT_OFF) {
  test(`a message typed during a build does not end it or start a plan, and \`continue\` finishes it: ${name}`, { timeout: TEST_MS }, async () => {
    const h = await startAgent({ ...scenario, hang: "turn-once" });
    try {
      const dir = await repo();
      const id = await h.open(dir);
      await say(h, id, "make me a word counter");
      await go(h, id);
      const build = h.send(id, `approve ${codeOf(h, id)}${scenario.risky === true ? " with risks" : ""}`);
      const pids = await hangingPids(h.dir);
      await h.connection.agent.notify(methods.agent.session.cancel, { sessionId: id });
      const typed = await say(h, id, "how is it going?");
      assert.equal((await build).stopReason, "cancelled");
      await gone(pids);
      assert.match(typed.text, /Cancelled\. The AI tools were stopped[\s\S]*Reply `continue(?: with risks)?`[\s\S]*unfinished run\. Nothing was started/);
      assert.equal((await readFile(join(h.dir, "intake.txt"), "utf8")).split("=====\n").length - 1, 1, "only the first message was planned");
      // With risky assumptions a plain `continue` is refused, so the chat names the word that is not.
      assert.equal(/Reply `continue with risks`/.test(typed.text) && !/[Rr]eply `continue`/.test(typed.text), scenario.risky === true, typed.text);
      if (scenario.risky === true) assert.match((await say(h, id, "continue")).text, /remain unaccepted[\s\S]*`continue with risks`/);
      assert.match((await say(h, id, scenario.risky === true ? "continue with risks" : "continue")).text, /## Finished/);
      assert.ok(["a-p1.txt", "b-p1.txt"].every((f) => execFileSync("git", ["ls-files"], { cwd: dir, encoding: "utf8" }).split("\n").includes(f)) && execFileSync("git", ["ls-files"], { cwd: dir, encoding: "utf8" }).split("\n").some((f) => /^runs\/[^/]+\/BUILD_COMPLETE\.md$/.test(f)));
    } finally {
      await h.stop();
    }
  });
}

test("a message typed during research does not start a plan either", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ hang: "spec" });
  try {
    const id = await h.open(await repo());
    const { pids } = await hangAt(h, id, TO_BUILD.slice(0, 2));
    await h.connection.agent.notify(methods.agent.session.cancel, { sessionId: id });
    assert.match((await say(h, id, "how is it going?")).text, /unfinished run\. Nothing was started[\s\S]*`continue`[\s\S]*`new:`/);
    await gone(pids);
  } finally {
    await h.stop();
  }
});

test("Stop works when the client no longer reads what KStack writes", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ hang: "turn" }, { raw: true });
  const send = (m: object): void => void h.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  const reply = async (id: number): Promise<Record<string, unknown>> => {
    let result: Record<string, unknown> | undefined;
    await until(`answer ${String(id)}`, () => (result = h.stdout().split("\n").slice(0, -1).map((l) => JSON.parse(l) as { id?: number; result?: Record<string, unknown> }).find((m) => m.id === id)?.result) !== undefined);
    return result as Record<string, unknown>;
  };
  try {
    send({ id: 1, method: "initialize", params: { protocolVersion: 1 } });
    const dir = await repo();
    send({ id: 2, method: "session/new", params: { cwd: dir, mcpServers: [] } });
    const { sessionId } = await reply(2);
    folders.set(sessionId as string, dir);
    const prompt = async (id: number, text: string): Promise<void> => send({ id, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text }] } });
    await prompt(3, "make me a word counter");
    await reply(3);
    await prompt(4, goOf(h, sessionId as string));
    await reply(4);
    await prompt(5, `approve ${codeOf(h, sessionId as string)}`);
    const pids = await hangingPids(h.dir);
    const [run] = await readdir(join(dir, "runs"));
    const events = join(dir, ".osa", "runs", run as string, "events.jsonl");
    h.child.stdout.removeAllListeners("data");
    h.child.stdout.pause();
    // Answers nobody reads fill the pipe, so KStack's next write waits for ever.
    for (let i = 0; i < 6000; i++) send({ id: 10_000 + i, method: `no/such/method/${"x".repeat(200)}` });
    await until("the pipe is full", () => h.child.stdin.writableLength === 0);
    // The build then has something to say itself. KStack waits in that write when the Stop comes: that is the moment this test is about.
    for (let i = 0; i < 5; i++) {
      await appendFile(events, `${JSON.stringify({ at: new Date().toISOString(), event: "turn_retried", data: { role: "builder", reason: `reason ${String(i)}` } })}\n`);
      await new Promise((r) => setTimeout(r, 500));
    }
    send({ method: "session/cancel", params: { sessionId } });
    const t0 = Date.now();
    const state = (): string => `after ${String(Date.now() - t0)} ms: ${String(pids.filter(alive).length)} of ${String(pids.length)} AI processes alive; KStack exit ${String(h.child.exitCode)} ${String(h.child.signalCode)}; not yet read by KStack ${String(h.child.stdin.writableLength)}, closed ${String(h.child.stdin.destroyed)}; not read from KStack ${String(h.child.stdout.readableLength)}; stderr: ${h.stderr().slice(-1500)}`;
    await until("every AI process is gone", () => pids.every((p) => !alive(p)), 10_000).catch(async (err: unknown) => {
      const first = state();
      await new Promise((r) => setTimeout(r, 15_000));
      throw new Error(`${String(err)}\n${first}\n${state()}`);
    });
    // The app goes away altogether: KStack ends too.
    h.child.stdin.end();
    h.child.stdout.destroy();
    await until("KStack has ended", () => h.child.exitCode !== null, 15_000);
  } finally {
    h.child.kill("SIGKILL");
    await h.exited;
  }
});

test("KStack ends when the client closes its side but keeps the output open without reading it", { timeout: TEST_MS }, async () => {
  const h = await startAgent({}, { raw: true });
  const send = (m: object): void => void h.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  try {
    send({ id: 1, method: "initialize", params: { protocolVersion: 1 } });
    await until("the first answer", () => h.stdout().includes("\n"));
    h.child.stdout.removeAllListeners("data");
    h.child.stdout.pause();
    for (let i = 0; i < 6000; i++) send({ id: 10 + i, method: `no/such/method/${"x".repeat(200)}` });
    await until("KStack has read them", () => h.child.stdin.writableLength === 0);
    await new Promise((r) => setTimeout(r, 1000));
    h.child.stdin.end();
    await until("KStack has ended", () => h.child.exitCode !== null || h.child.signalCode !== null, 20_000);
  } finally {
    h.child.kill("SIGKILL");
    await h.exited;
  }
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
    assert.match(h.seen(id).text(), /## Finished/);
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
    await go(h, waiting);
    assert.match(h.seen(waiting).text(), /say `approve`/);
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
