// The entries of a run in the chat, from the files a run writes: how many messages a long turn makes, and that no entry stays "running" for ever.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { buildTurnsPath, osaDir } from "../util/paths.ts";
import { RunFollower, STAGE } from "./progress.ts";

const RUN = "77777777-7777-4777-8777-777777777777";
const STARTED = "2026-12-27T10:00:00.000Z";

async function world(t: TestContext): Promise<{ readonly dir: string; readonly live: (turns: readonly object[], ended?: readonly object[]) => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "kstack-progress-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const folder = join(osaDir(dir), "runs", RUN);
  await mkdir(folder, { recursive: true });
  return { dir, live: (turns, ended = []) => writeFile(join(folder, "live-turns.json"), JSON.stringify({ pid: process.pid, turns, ended })) };
}

const call = (id: string, action: string): object => ({ turn_id: id, role: "call", part: null, provider: "claude-code", purpose: id === "a" ? "spec" : "red-team", started_at: STARTED, doing: "tool", doing_since: new Date(Date.now()).toISOString(), last_action: action, steps: [action], bytes_received: 1 });
const entry = (u: SessionUpdate): { readonly id: string; readonly title: string; readonly status: string } | null =>
  u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update" ? { id: u.toolCallId, title: String(u.title), status: String(u.status) } : null;

test("two AIs that take a new step twice a second for an hour: the chat gets a few messages a minute for each, quick ones at first, and the end at once", async (t) => {
  const { dir, live } = await world(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(STARTED) });
  let sent: SessionUpdate[] = [];
  const f = new RunFollower({ repoDir: dir, runId: RUN, stage: STAGE.spec, send: (u) => Promise.resolve(sent.push(u) > 0) });
  await f.start();
  const look = async (n: number): Promise<void> => {
    t.mock.timers.setTime(Date.parse(STARTED) + n * 500);
    await live([call("a", `reading ${String(n)}.ts`), call("b", `reading ${String(n)}.md`)]);
    await f.poll();
  };
  for (let n = 1; n <= 60; n++) await look(n);
  assert.ok(sent.length > 50, `news come quickly at first: ${String(sent.length)} in 30 s`);
  for (let n = 61; n <= 7200; n++) await look(n);
  assert.ok(sent.length < 2500, `${String(sent.length)} messages in an hour`);
  sent = [];
  await live([], [{ ...call("a", "x"), ended_at: new Date(Date.now()).toISOString(), ok: true, result: null }]);
  await f.poll();
  assert.deepEqual(sent.flatMap((u) => entry(u)?.status ?? []), ["completed"]);
});

test("an older look that waits for a slow app does not reopen an entry that the end has closed", async (t) => {
  const { dir, live } = await world(t);
  const last = new Map<string, string>();
  let slow: (() => void) | null = null;
  let block = true;
  const f = new RunFollower({
    repoDir: dir, runId: RUN, stage: STAGE.spec, planning: true,
    send: async (u) => {
      const e = entry(u);
      if (block && e !== null) {
        block = false;
        await new Promise<void>((r) => (slow = r));
      }
      if (e !== null) last.set(e.id, e.status);
      return true;
    },
  });
  await live([call("a", "reading a"), call("b", "reading b")]);
  const old = f.poll();
  while (slow === null) await new Promise((r) => setTimeout(r, 5));
  const over = { ended_at: new Date().toISOString(), ok: true, result: null };
  await live([], [{ ...call("a", "x"), ...over }, { ...call("b", "x"), ...over }]);
  const end = f.finish("done");
  await new Promise((r) => setTimeout(r, 100));
  (slow as () => void)();
  await Promise.all([old, end]);
  assert.deepEqual([...last.values()], ["completed", "completed"]);
});

test("a turn whose KStack was killed is not shown as running beside the turn that took its place", async (t) => {
  const { dir } = await world(t);
  const turn = (index: number, state: string): object => ({
    phase: 1, phase_run_id: RUN, turn_index: index, slot_index: 0, archetype: "executor", provider: "claude-code", session: { support: "none", mode: "none", id: null }, state, head_before: "a".repeat(40),
    commits: [], handoff_path: "h.md", failure_kind: null, started_at: STARTED, ended_at: null,
  });
  const path = buildTurnsPath(dir, RUN);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, JSON.stringify({ schema_version: 1, osa_run_id: RUN, entries: [turn(0, "started"), turn(1, "started")] }));
  const seen = new Map<string, string>();
  const f = new RunFollower({ repoDir: dir, runId: RUN, stage: STAGE.build, send: (u) => {
    const e = entry(u);
    if (e !== null) seen.set(e.id, e.status);
    return Promise.resolve(true);
  } });
  await f.poll();
  assert.deepEqual([...seen], [[`${RUN}/t0`, "failed"], [`${RUN}/t1`, "in_progress"]]);
});
