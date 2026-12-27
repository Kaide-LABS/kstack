import { test } from "node:test";
import assert from "node:assert/strict";
import { LineSplitter, MAX_LIVE_LINE_CHARS, applyLiveEvent, describeCommand, liveParserFor, newCounters, noteOf, shortPath, summarizeCommand } from "./live-activity.ts";
import type { LiveCounters } from "./live-activity.ts";
import type { ProviderId } from "../domain/run.ts";

const J = (e: object): string => JSON.stringify(e);

/** Feeds whole lines through a provider parser and returns the counters. */
function run(provider: ProviderId, lines: readonly string[], repoDir?: string): LiveCounters {
  const parser = liveParserFor(provider, repoDir);
  const c = newCounters();
  for (const l of lines) {
    const ev = parser.parse(l);
    if (ev !== null) applyLiveEvent(c, ev);
  }
  return c;
}

test("codex: commands, file changes and replies are reduced to a short action, files and a tool-call count", () => {
  const c = run(
    "codex-cli",
    [
      J({ type: "thread.started" }),
      J({ type: "turn.started" }),
      J({ type: "item.started", item: { type: "command_execution", command: "npm test --foo=1" } }),
      J({ type: "item.completed", item: { type: "command_execution", command: "npm test --foo=1", aggregated_output: "SECRET OUTPUT" } }),
      J({ type: "item.completed", item: { type: "file_change", changes: [{ path: "C:\\repo\\src\\lru.js" }] } }),
    ],
    "C:\\repo",
  );
  assert.equal(c.toolCalls, 2);
  assert.equal(c.lastAction, "editing src/lru.js");
  assert.deepEqual(c.files, ["src/lru.js"]);
  const reply = run("codex-cli", [J({ type: "item.completed", item: { type: "agent_message", text: "PRIVATE ANSWER" } })]);
  assert.equal(reply.lastAction, "writing reply");
  assert.equal(reply.note, "PRIVATE ANSWER", "what the AI writes between its steps is shown, short");
  assert.equal(run("codex-cli", [J({ type: "item.completed", item: { type: "agent_message", text: '{"answer": "PRIVATE"}' } })]).note, null, "an answer in a form for machines is not");
});

test("opencode: step_start, tool_use and text are understood; of a tool only its name and what it works on are read", () => {
  const c = run("opencode-cli", [J({ type: "step_start" }), J({ type: "tool_use", part: { tool: "bash", state: { status: "completed", input: { command: "npm test" }, output: "TOOL OUTPUT" } } }), J({ type: "step_finish", part: { reason: "tool-calls" } })]);
  assert.equal(c.toolCalls, 1);
  assert.equal(c.lastAction, "running npm test");
  assert.equal(JSON.stringify(c).includes("TOOL OUTPUT"), false);
  assert.equal(run("opencode-cli", [J({ type: "tool_use", part: { type: "tool" } })]).lastAction, "working", "a form that is not known is only counted");
  assert.equal(run("opencode-cli", [J({ type: "text", part: { text: "hello" } })]).lastAction, "writing reply");
});

test("antigravity: the 1.3.3 stream counts each tool step once and shows replies", () => {
  const lines = [
    J({ event: "init", conversation_id: "a", init: { cwd: "C:\\repo", tools: ["run_command"] } }),
    J({ event: "step_update", step_update: { step_index: 0, state: "DONE", step_type: "user_input" } }),
    J({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "run_command" } }),
    J({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "run_command" } }),
    J({ event: "step_update", step_update: { step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: "OK" } }),
  ];
  const c = run("antigravity-cli", lines);
  assert.equal(c.toolCalls, 1);
  assert.equal(c.lastAction, "writing reply");
});

test("kiro: only the event type is known, so the record says 'activity seen' and no action is guessed", () => {
  const c = run("kiro-cli", [J({ type: "runStarted", data: { engine: "v2" } }), J({ type: "metadata", data: { sessionId: "s", contextUsagePercentage: 3 } })]);
  assert.equal(c.lastAction, null);
  assert.equal(c.toolCalls, 0);
  assert.equal(c.lastEvent, "metadata");
});

test("claude-code without its live form prints one object at the end, so no line is understood", () => {
  assert.equal(run("claude-code", [J({ result: "ok", session_id: "s1" })]).lastEvent, null);
});

const tool = (id: string, name: string, input: object): string => J({ type: "assistant", message: { id: "m1", content: [{ type: "tool_use", id, name, input }] } });
const result = (id: string, content: string, isError = false): string => J({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] } });
const piece = (event: object): string => J({ type: "stream_event", event });

test("claude-code: each step, the text between the steps, and a file while it is written", () => {
  const parser = liveParserFor("claude-code", "/repo");
  const c = newCounters();
  const feed = (line: string): void => {
    const ev = parser.parse(line);
    if (ev !== null) applyLiveEvent(c, ev);
  };
  feed(J({ type: "system", subtype: "init", session_id: "s" }));
  assert.equal(c.doing, "thinking");
  feed(J({ type: "assistant", message: { content: [{ type: "thinking", thinking: "SECRET THOUGHT" }, { type: "text", text: "First I look at the parser." }] } }));
  assert.equal(c.note, "First I look at the parser.");
  feed(tool("t1", "Read", { file_path: "/repo/src/a.ts" }));
  assert.deepEqual([c.doing, c.lastAction], ["tool", "reading src/a.ts"]);
  feed(result("t1", "FILE CONTENT"));
  assert.equal(c.doing, "thinking");
  feed(piece({ type: "content_block_start", content_block: { type: "tool_use", id: "t2", name: "Write", input: {} } }));
  feed(piece({ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: '{"file_path":"/repo/src/n' } }));
  feed(piece({ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: 'ew.ts","content":"FILE CONTENT' } }));
  assert.deepEqual([c.doing, c.lastAction, c.written > 30], ["writing", "writing src/new.ts", true]);
  feed(tool("t2", "Write", { file_path: "/repo/src/new.ts", content: "FILE CONTENT" }));
  feed(tool("t2", "Write", { file_path: "/repo/src/new.ts", content: "FILE CONTENT" }));
  feed(result("t2", "ok"));
  feed(tool("t3", "Bash", { command: "cd /repo && npm test -- --grep parser" }));
  feed(result("t3", "TEST OUTPUT", true));
  feed(tool("t4", "WebSearch", { query: "acp tool calls" }));
  feed(result("t4", "x"));
  feed(tool("t5", "WebFetch", { url: "https://docs.example.com/guide/?token=abc123#top", prompt: "p" }));
  feed(piece({ type: "content_block_start", content_block: { type: "text", text: "" } }));
  feed(piece({ type: "content_block_delta", delta: { type: "text_delta", text: "=== TLDR ===" } }));
  assert.deepEqual([c.doing, c.written, c.toolCalls], ["writing", 12, 5]);
  assert.deepEqual(c.steps, ["reading src/a.ts", "writing src/new.ts", "running npm test -- --grep parser (failed)", 'searching the web for "acp tool calls"', "reading the web page docs.example.com/guide"]);
  for (const leak of ["SECRET THOUGHT", "FILE CONTENT", "TEST OUTPUT", "abc123"]) assert.equal(JSON.stringify(c).includes(leak), false, leak);
});

test("claude-code: a line too long to be read whole still says what it was", () => {
  const long = (line: string): string => line.slice(0, MAX_LIVE_LINE_CHARS);
  const c = run("claude-code", [long(tool("t1", "Write", { file_path: "/repo/src/big.ts", content: "x".repeat(MAX_LIVE_LINE_CHARS) }))], "/repo");
  assert.deepEqual([c.doing, c.lastAction, c.toolCalls], ["tool", "writing src/big.ts", 1]);
  assert.equal(run("claude-code", [tool("t1", "Read", { file_path: "a" }), long(result("t1", "x".repeat(MAX_LIVE_LINE_CHARS)))]).doing, "thinking");
  assert.equal(run("codex-cli", [long(J({ type: "item.completed", item: { id: "i", type: "command_execution", command: "npm test", aggregated_output: "x".repeat(MAX_LIVE_LINE_CHARS) } }))]).toolCalls, 1);
});

test("claude-code: lines of an unknown kind, of a wrong form and cut lines change nothing and never throw", () => {
  const strange = ["{", '{"type":"assistant"}', '{"type":"assistant","message":{"content":[null,5,{"type":"tool_use"}]}}', '{"type":"user","message":null}', '{"type":"stream_event"}', '{"type":"stream_event","event":{"type":"content_block_delta","delta":7}}', '{"type":7}', '{"type":"a_new_kind","x":1}', "\u0000", "[]"];
  assert.doesNotThrow(() => run("claude-code", strange));
  assert.equal(run("claude-code", strange).note, null);
});

test("commands: the shell around them goes, their arguments stay, and what may be a secret takes the arguments with it", () => {
  assert.equal(describeCommand(`/bin/zsh -lc 'cd /repo && NODE_ENV=test npm run build'`), "npm run build");
  assert.equal(describeCommand("git diff --stat HEAD~1"), "git diff --stat HEAD~1");
  assert.equal(describeCommand("mysql --password hunter2x -e 'select 1'"), "mysql");
  assert.equal(describeCommand("curl -H 'Authorization: Bearer abc' https://x"), "curl");
  assert.equal(describeCommand(`deploy ghp_${"aB3".repeat(12)}`), "deploy");
  assert.ok(describeCommand(`echo ${"word ".repeat(100)}`).length <= 80);
  assert.equal(noteOf(`The key is sk-ant-${"a1".repeat(20)} and it is long`)?.includes("a1a1"), false, "a secret is taken out before the text is cut");
});

test("junk lines, arrays and half lines are ignored without throwing", () => {
  const c = run("codex-cli", ["not json", "[1,2]", "{", "", "5"]);
  assert.deepEqual(c, newCounters());
});

test("summarizeCommand keeps the program and one plain sub-command, never arguments or secrets", () => {
  assert.equal(summarizeCommand("npm test --foo=1"), "npm test");
  assert.equal(summarizeCommand('"C:\\Program Files\\Git\\bin\\git.exe" push origin main'), "git.exe push");
  assert.equal(summarizeCommand("curl -H 'Authorization: Bearer abc' https://x"), "curl");
  assert.equal(summarizeCommand("API_TOKEN=abcdefghijklmnop node x.js"), "a command");
  assert.equal(summarizeCommand(""), "a command");
});

test("shortPath trims the repo folder, uses forward slashes and caps the length", () => {
  assert.equal(shortPath("C:\\repo\\src\\a.js", "C:\\repo"), "src/a.js");
  assert.equal(shortPath("/work/repo/src/a.js", "/work/repo"), "src/a.js");
  assert.ok(shortPath("a/".repeat(200)).length <= 80);
});

test("LineSplitter handles \\r\\n, split chunks and split multi-byte characters", () => {
  const s = new LineSplitter();
  const got: string[] = [];
  const bytes = Buffer.from('{"a":"é"}\r\n{"b":2}\n{"c"', "utf8");
  for (let i = 0; i < bytes.length; i += 3) s.push(bytes.subarray(i, i + 3), (l) => got.push(l));
  assert.deepEqual(got, ['{"a":"é"}', '{"b":2}']);
});

test("a very large stream keeps memory bounded: a 40 MB line is cut at the cap and 200 MB of small lines are never held", () => {
  const s = new LineSplitter();
  const lines: string[] = [];
  const before = process.memoryUsage().heapUsed;
  const big = Buffer.alloc(1024 * 1024, "x");
  for (let i = 0; i < 40; i++) s.push(big, (l) => lines.push(l));
  s.push(Buffer.from("\n"), (l) => lines.push(l));
  assert.equal(lines.length, 1);
  assert.ok((lines[0] ?? "").length <= MAX_LIVE_LINE_CHARS);
  const small = Buffer.from(`${J({ type: "item.completed", item: { type: "command_execution", command: "npm test" } })}\n`.repeat(10_000));
  const parser = liveParserFor("codex-cli");
  const counters = newCounters();
  let seen = 0;
  for (let i = 0; i < 100; i++) {
    s.push(small, (l) => {
      seen += 1;
      const ev = parser.parse(l);
      if (ev !== null) applyLiveEvent(counters, ev);
    });
  }
  assert.equal(seen, 1_000_000);
  assert.equal(counters.toolCalls, 1_000_000);
  assert.equal(s.bytes > 100 * 1024 * 1024, true);
  global.gc?.();
  assert.ok(process.memoryUsage().heapUsed - before < 80 * 1024 * 1024, "heap grew by more than 80 MB");
});

test("no part of a secret is left where a path is cut, and a command that may hold one is reduced to its program", () => {
  const key = `ghp_${"aB3dE5fG7h".repeat(4)}`;
  const path = `/repo/src/${key}/${"a".repeat(50)}.txt`;
  assert.equal(shortPath(path, "/repo").includes("fG7h"), false);
  const c = run("codex-cli", [J({ type: "item.started", item: { type: "file_change", changes: [{ path }] } })], "/repo");
  assert.equal(JSON.stringify(c).includes("fG7h"), false);
  for (const [command, shown] of [
    ["curl -u joe:hunter22 https://x.example", "curl"],
    ["curl https://x.example/s?sig=hunter22", "curl"],
    ["mysql -phunter22 shop", "mysql"],
    ["sshpass -p hunter22 ssh x", "sshpass"],
    ["export PGPASS=hunter22; psql", "export"],
    ["DB='hunter22 two' npm test", "npm test"],
    ["echo hunter22 | docker login --password-stdin", "echo"],
    ["docker login -u joe -p hunter22", "docker"],
  ] as const) assert.equal(describeCommand(command), shown);
  for (const same of ["npm test -- --grep=parser", "node --test src/a.test.ts", "git log -p -3", "mkdir -p src/a", "curl https://x.example/guide"]) assert.equal(describeCommand(same), same);
});

test("claude-code: of several steps at once the right one is marked as failed, and it is not 'thinking' while one still works", () => {
  const start = [tool("t1", "Read", { file_path: "a.ts" }), tool("t2", "Bash", { command: "npm test" })];
  const one = run("claude-code", [...start, result("t1", "no such file", true)]);
  assert.deepEqual(one.steps, ["reading a.ts (failed)", "running npm test"]);
  assert.deepEqual([one.doing, one.lastAction], ["tool", "running npm test"]);
  assert.equal(run("claude-code", [...start, result("t2", "ok")]).lastAction, "reading a.ts");
  assert.equal(run("claude-code", [...start, result("t1", "x"), result("t2", "ok")]).doing, "thinking");
  // A result that was too long to be read: the next message of the AI says that all is over.
  const lost = [...start, result("t1", "x"), piece({ type: "message_start" }), tool("t3", "Read", { file_path: "b.ts" }), result("t3", "x")];
  assert.equal(run("claude-code", lost).doing, "thinking");
});
