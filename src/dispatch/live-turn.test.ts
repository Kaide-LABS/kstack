import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryEventSink } from "../osa/events.ts";
import type { EventSink } from "../osa/events.ts";
import { runProcess } from "../util/exec.ts";
import { firstLine, flushLiveTurns, liveTurnsPath, startLiveTurn } from "./live-turn.ts";
import type { LiveContext, LiveTurnInfo } from "./live-turn.ts";

const J = (e: object): Buffer => Buffer.from(`${JSON.stringify(e)}\n`);

async function setup(over: Partial<LiveContext> = {}): Promise<{ dir: string; events: MemoryEventSink; clock: { t: number }; ctx: LiveContext; done: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "live-turn-"));
  const events = new MemoryEventSink();
  const clock = { t: 1_000_000 };
  const ctx: LiveContext = { repoDir: dir, osaRunId: "run-x", events, stallSeconds: 120, now: () => clock.t, noTimers: true, ...over };
  return { dir, events, clock, ctx, done: async () => {
    await flushLiveTurns();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } };
}
const INFO: LiveTurnInfo = { turnId: "p1/t0", role: "builder", part: "A", provider: "codex-cli", repoDir: "/repo" };
/** Waits for the live file to show what `ready` asks for: it is written in the background, on a slow machine well after the call that asked for it. */
async function liveFileWhen(dir: string, ready: (turns: Record<string, unknown>[]) => boolean): Promise<Record<string, unknown>[]> {
  for (const end = Date.now() + 30_000; ; await new Promise((r) => setTimeout(r, 10))) {
    try {
      const { turns } = JSON.parse(await readFile(liveTurnsPath(dir, "run-x"), "utf8")) as { turns: Record<string, unknown>[] };
      if (ready(turns)) return turns;
    } catch (err) {
      if (Date.now() >= end) throw err;
    }
    assert.ok(Date.now() < end, "the live file never showed what the test waits for");
  }
}

test("a quiet spell fires turn_quiet once, in 'no output for N s' words, and output ends the spell", async () => {
  const s = await setup();
  const h = startLiveTurn(s.ctx, INFO);
  h.onStdout(J({ type: "turn.started" }));
  s.clock.t += 119_000;
  h.tick();
  assert.equal(s.events.names().includes("turn_quiet"), false);
  s.clock.t += 2_000;
  h.tick();
  s.clock.t += 60_000;
  h.tick();
  h.tick();
  assert.equal(s.events.names().filter((n) => n === "turn_quiet").length, 1);
  const quiet = s.events.events.find((e) => e.event === "turn_quiet");
  assert.match(String(quiet?.data["message"]), /^no output for 120 s$/);
  assert.equal(h.snapshot().quiet, true);
  h.onStdout(J({ type: "turn.started" }));
  assert.equal(h.snapshot().quiet, false);
  s.clock.t += 130_000;
  h.tick();
  assert.equal(s.events.names().filter((n) => n === "turn_quiet").length, 2, "a new spell may fire again");
  h.finish();
  await s.done();
});

test("turn_activity is sparse: at most one every 15 s however many lines arrive", async () => {
  const s = await setup();
  const h = startLiveTurn(s.ctx, INFO);
  for (let i = 0; i < 200; i++) {
    s.clock.t += 100;
    h.onStdout(J({ type: "item.completed", item: { type: "command_execution", command: "npm test" } }));
  }
  const n = s.events.names().filter((x) => x === "turn_activity").length;
  assert.equal(n, 1, "20 s of output gives one event");
  assert.ok(Number(s.events.events.find((e) => e.event === "turn_activity")?.data["tool_calls"]) > 100);
  h.finish();
  await s.done();
});

test("the live file is written throttled, holds the common record, and drops the turn when it ends", async () => {
  const s = await setup({ noTimers: false });
  const { now: _unused, ...real } = s.ctx;
  void _unused;
  const h = startLiveTurn(real, INFO);
  h.onStdout(J({ type: "item.completed", item: { type: "file_change", changes: [{ path: "/repo/src/lru.js" }] } }));
  h.onStdout(J({ type: "item.completed", item: { type: "file_change", changes: [{ path: "/repo/src/b.js" }] } }));
  const turns = await liveFileWhen(s.dir, (t) => t[0]?.["tool_calls"] === 2);
  assert.equal(turns.length, 1);
  const rec = turns[0] ?? {};
  for (const k of ["turn_id", "role", "part", "provider", "started_at", "last_activity_at", "tool_calls", "last_action", "files_touched"]) assert.ok(k in rec, k);
  assert.equal(rec["part"], "A");
  assert.equal(rec["tool_calls"], 2);
  assert.deepEqual(rec["files_touched"], ["src/lru.js", "src/b.js"]);
  h.finish();
  await flushLiveTurns();
  assert.deepEqual((JSON.parse(await readFile(liveTurnsPath(s.dir, "run-x"), "utf8")) as { turns: unknown[] }).turns, []);
  await s.done();
});

test("no file contents, command output, answer for machines or secrets reach the live file or the events", async () => {
  const s = await setup({ stallSeconds: 10 });
  const h = startLiveTurn(s.ctx, INFO);
  h.onStdout(J({ type: "item.completed", item: { type: "command_execution", command: "curl -H 'Authorization: Bearer SECRETTOKEN123' https://x", aggregated_output: "OUTPUT-LEAK" } }));
  h.onStdout(J({ type: "item.completed", item: { type: "agent_message", text: '{"answer": "PROMPT-LEAK and FILE-CONTENT-LEAK"}' } }));
  h.onStdout(J({ type: "item.completed", item: { type: "file_change", changes: [{ path: "a.js", diff: "FILE-CONTENT-LEAK" }] } }));
  s.clock.t += 5000;
  h.onStdout(Buffer.from(`${"y".repeat(100)}-PLAIN-LEAK\n`));
  s.clock.t += 30_000;
  h.tick();
  // The live file is written in the background (a write is queued behind the one before it). Wait for the queued writes to land, not for a fixed
  // 30 ms: on a slow Windows runner the file did not exist yet when it was read.
  await flushLiveTurns();
  const text = (await readFile(liveTurnsPath(s.dir, "run-x"), "utf8")) + JSON.stringify(s.events.events);
  for (const leak of ["SECRETTOKEN123", "OUTPUT-LEAK", "PROMPT-LEAK", "FILE-CONTENT-LEAK", "PLAIN-LEAK", "Bearer"]) assert.equal(text.includes(leak), false, leak);
  assert.equal(h.snapshot().tool_calls, 2);
  h.finish();
  await s.done();
});

test("a monitor that throws never fails or changes the turn (a throwing event sink, a throwing listener)", async () => {
  const bad: EventSink = {
    emit: () => {
      throw new Error("sink exploded");
    },
  };
  const s = await setup({ events: bad });
  const h = startLiveTurn(s.ctx, INFO);
  s.clock.t += 200_000;
  assert.doesNotThrow(() => {
    h.tick();
    h.onStdout(J({ type: "turn.started" }));
    h.finish();
  });
  // The process wrapper swallows a throwing listener: the child's result is exactly what it would be without one.
  const raw = await runProcess({
    command: process.execPath,
    args: ["-e", 'process.stdout.write("hello\\n")'],
    cwd: s.dir,
    timeoutMs: 20_000,
    onStdout: () => {
      throw new Error("listener exploded");
    },
  });
  assert.equal(raw.exitCode, 0);
  assert.equal(raw.stdout, "hello\n");
  const seen: string[] = [];
  const raw2 = await runProcess({ command: process.execPath, args: ["-e", 'process.stdout.write("a\\n")'], cwd: s.dir, timeoutMs: 20_000, onStdout: (c) => seen.push(c.toString()) });
  assert.equal(raw2.stdout, "a\n");
  assert.equal(seen.join(""), "a\n");
  await s.done();
});

test("firstLine keeps only the first non-empty line, short", () => {
  assert.equal(firstLine("\n\nboom: bad\nstack line"), "boom: bad");
  assert.ok(firstLine("x".repeat(500)).length <= 160);
});

test("a provider event name that carries a secret is redacted in the live file (a second guard behind the summaries)", async () => {
  const s = await setup();
  const h = startLiveTurn(s.ctx, { ...INFO, provider: "claude-code" });
  const gh = "ghp_" + "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789";
  h.onStdout(J({ type: `password=${"hunter2hunter2"} ${gh}` }));
  await flushLiveTurns();
  const text = await readFile(liveTurnsPath(s.dir, "run-x"), "utf8");
  assert.equal(text.includes("hunter2hunter2"), false);
  assert.equal(text.includes("aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"), false);
  const turns = (JSON.parse(text) as { turns: { turn_id: string; tool_calls: number }[] }).turns;
  assert.equal(turns[0]?.turn_id, "p1/t0", "the file is still valid JSON with its ids");
  h.finish();
  await s.done();
});

test("a turn that ended leaves how it ended, only the last ones are kept, and a second end changes nothing", async () => {
  const s = await setup();
  for (let i = 0; i < 60; i++) {
    const h = startLiveTurn(s.ctx, { ...INFO, turnId: `call/${String(i)}`, provider: "claude-code", part: null, purpose: "spec" });
    h.onStdout(J({ type: "assistant", message: { content: [{ type: "text", text: "A word on the way." }] } }));
    s.clock.t += 5000;
    h.finish(i % 2 === 0, i % 2 === 0 ? null : `it failed with ghp_${"aB3".repeat(12)}\nand more`);
    h.finish(true);
  }
  await flushLiveTurns();
  const file = JSON.parse(await readFile(liveTurnsPath(s.dir, "run-x"), "utf8")) as { turns: unknown[]; ended: Record<string, unknown>[] };
  assert.deepEqual([file.turns.length, file.ended.length], [0, 40]);
  const last = file.ended.at(-1) ?? {};
  assert.deepEqual([last["turn_id"], last["ok"], last["note"], last["purpose"]], ["call/59", false, "A word on the way.", "spec"]);
  assert.match(String(last["result"]), /^it failed with \[redacted/);
  assert.equal(s.events.names().length, 0, "a call outside the build has its own event in the log");
  await s.done();
});
