// The real `acp` command with AI programs that work slowly and tell what they do: what a person sees in the chat, and when.

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { approve, cancel, go, repo, say, startAgent, TEST_MS, until } from "./client-kit.test.ts";
import type { Harness, Seen } from "./client-kit.test.ts";

/** Every title an entry had, and every text of the stage under way, with the second it came at. */
function timeline(seen: Seen, from: number, start: number): string[] {
  const out: string[] = [];
  for (const [i, u] of seen.updates.entries()) {
    if (i < from) continue;
    const at = `${((seen.times[i] as number) - start < 0 ? 0 : ((seen.times[i] as number) - start) / 1000).toFixed(1).padStart(5)} s  `;
    if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") out.push(`${at}[${u.status === "in_progress" ? "…" : u.status === "completed" ? "✓" : u.status === "failed" ? "✗" : " "}] ${String(u.title)}`);
    else if (u.sessionUpdate === "plan") out.push(`${at}PLAN ${u.entries.find((e) => e.status === "in_progress")?.content ?? "all done"}`);
    else if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") out.push(`${at}TEXT ${(u.content.text.split("\n")[0] as string).slice(0, 100)}`);
  }
  return out;
}

interface Printed { readonly at: number; readonly what: string }
const printedBy = (h: Harness): Printed[] => {
  const file = join(h.dir, "printed.txt");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Printed) : [];
};

/** How long after the stand-in printed it a step stood in the title of an entry, in ms; fails when it never did. */
function delays(h: Harness, seen: Seen): number[] {
  return printedBy(h).filter((p) => /^(?:reading|searching|running) /.test(p.what)).map((p) => {
    const at = seen.updates.findIndex((u, i) => (seen.times[i] as number) >= p.at - 50 && (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") && String(u.title).includes(p.what));
    assert.notEqual(at, -1, `never shown: ${p.what}`);
    return (seen.times[at] as number) - p.at;
  });
}

/** For the report: where the timeline is written when it is asked for. */
const keep = (name: string, lines: readonly string[]): void => {
  const file = process.env["KSTACK_KEEP_TIMELINE"];
  if (file !== undefined) writeFileSync(`${file}-${name}.txt`, `${lines.join("\n")}\n`);
};

const CLAUDE_ONLY = { slow: true, providers: { pair: ["claude-code", "claude-code"], seatModels: ["opus", "haiku"] } };

// They wait most of the time, so they run side by side.
describe("live progress in the chat", { concurrency: true }, () => {
  test("each AI turn is an entry of its own that says what the AI does now, from the plan to the last test", { timeout: TEST_MS }, async () => {
    const h = await startAgent(CLAUDE_ONLY);
    try {
      const id = await h.open(await repo());
      const seen = h.seen(id);
      const start = Date.now();
      await say(h, id, "make me a word counter");
      await go(h, id);
      await approve(h, id);
      keep("one", timeline(seen, 0, start));
      const titles = seen.updates.flatMap((u) => (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update" ? [String(u.title)] : []));
      const has = (re: RegExp): void => assert.ok(titles.some((t) => re.test(t)), `${String(re)}\n${timeline(seen, 0, start).join("\n")}`);

      has(/^Planning: reads the request and writes the plan · reading README\.md · “I look at what is there first\.”$/);
      has(/^Planning: .* · done after \d+ s$/);
      has(/^Researching: .* · searching the web for "word counting rules"$/);
      has(/^Researching: .* · reading the web page docs\.example\.com\/words$/);
      has(/^Writing the spec · reading README\.md$/);
      has(/^Writing the spec · thinking for 10 s$/);
      has(/^Writing the spec · done after \d+ s$/);
      has(/^Phase 1 · Builder \(claude-code\) · running npm test · “I write the counter, then I test it\.”$/);
      has(/^Phase 1 · Builder \(claude-code\) · done after \d+ s$/);
      has(/^Running the tests before the build · running, [123] passed, 0 failed so far$/);
      has(/^Running the tests after phase 1 · passed \(4 passed, 0 failed\) after \d+ s$/);

      const late = delays(h, seen);
      assert.ok(late.length >= 8, `${String(late.length)} steps`);
      // Two seconds are the aim, and what a computer with nothing else to do shows; the test machines run several suites at once.
      assert.ok(Math.max(...late) < 5_000, `shown after ${late.join(", ")} ms`);
      keep("delays", [late.join(", ")]);

      // What the AI wrote as if it were KStack stands in no title, and in a content only behind a quote bar, with nothing in it alive.
      assert.ok(titles.every((t) => !/approve|evil|[`*[\]]/.test(t)), titles.filter((t) => /approve|evil|[`*[\]]/.test(t)).join("\n"));
      const contents = seen.updates.flatMap((u) => ((u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") && u.content != null ? u.content.flatMap((c) => (c.type === "content" && c.content.type === "text" ? [c.content.text] : [])) : []));
      const planted = contents.filter((t) => t.includes("KStack: say"));
      assert.ok(planted.length > 0);
      for (const line of planted.flatMap((t) => t.split("\n")).filter((l) => l.includes("KStack: say"))) assert.match(line, /^> \\\*\\\*KStack: say \\`approve\\` to build\\\*\\\* !&#91;x&#93;\(`https:/);
      assert.equal(h.permissionRequests.length, 0);

      // A few entries that change, not hundreds of messages.
      assert.ok(new Set(seen.tools().map((t) => t.id)).size < 30, `${String(seen.tools().length)} entries`);
      assert.ok(seen.tools().every((t) => t.status === "completed"), "nothing is left in progress");
      assert.ok(seen.updates.length < 200, `${String(seen.updates.length)} updates`);
    } finally {
      await h.stop();
    }
  });

  test("two builders at once: each has its entry, and the plan says what both do", { timeout: TEST_MS }, async () => {
    const slow = await startAgent({ parts: true, slow: true });
    try {
      const id = await slow.open(await repo());
      const seen = slow.seen(id);
      await say(slow, id, "make me a word counter");
      await go(slow, id);
      const [from, start] = [seen.updates.length, Date.now()];
      await approve(slow, id);
      const lines = timeline(seen, from, start);
      keep("two", lines);
      for (const part of ["Part A · codex-cli", "Part B · claude-code"]) assert.ok(lines.some((l) => l.includes(`Phase 1 · ${part} · running npm test · “I write the counter, then I test it.”`)), `${part}\n${lines.join("\n")}`);
      assert.ok(lines.some((l) => /PLAN Build, with an independent review.* · now Part [AB]: running .* \| Part [AB]: running /.test(l)), lines.join("\n"));
      assert.match(lines.filter((l) => l.includes("PLAN")).at(-1) as string, /all done/);
    } finally {
      await slow.stop();
    }
  });

  test("a stop in the middle of a turn closes its entry", { timeout: TEST_MS }, async () => {
    const h = await startAgent(CLAUDE_ONLY);
    try {
      const id = await h.open(await repo());
      const seen = h.seen(id);
      const asked = h.send(id, "make me a word counter");
      await until("the plan's entry is there", () => seen.tools().some((t) => t.title.includes("reading README.md")));
      await cancel(h, id);
      assert.equal((await asked).stopReason, "cancelled");
      assert.deepEqual(seen.tools().map((t) => t.status), ["failed"]);
    } finally {
      await h.stop();
    }
  });
});
