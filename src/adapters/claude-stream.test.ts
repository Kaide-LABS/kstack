import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { makeTextCall } from "../dispatch/text-call.ts";
import type { RawInvocationResult } from "../domain/run.ts";
import { TokenAccountant, accountedRunProcess } from "../osa/tokens.ts";
import type { TextRequest } from "../ports/text-provider.ts";
import { runCancelScope, runProcess } from "../util/exec.ts";
import { ClaudeCodeAdapter } from "./claude-code.ts";
import { CLAUDE_NEWS, ClaudeKeeper, claudeResult } from "./claude-stream.ts";

const J = (e: object): string => `${JSON.stringify(e)}\n`;
const RESULT = J({ type: "result", subtype: "success", is_error: false, result: 'done: "type":"result" é', session_id: "0f8fad5b-d9cb-469f-a165-70867728950e", total_cost_usd: 0.12, usage: { input_tokens: 5 } });
const STREAM = [
  J({ type: "system", subtype: "init", session_id: "s" }),
  J({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "é" } } }),
  J({ type: "assistant", message: { content: [{ type: "text", text: 'a text with "type":"result" in it' }] } }),
  J({ type: "user", message: { content: [{ type: "tool_result", content: "x".repeat(5000) }] } }),
  J({ session_id: "s", type: "a_kind_from_the_future", more: { deep: [1, 2] } }),
];

function keep(text: string, size = 1 << 20): string {
  const k = new ClaudeKeeper();
  const bytes = Buffer.from(text, "utf8");
  for (let i = 0; i < bytes.length; i += size) k.push(bytes.subarray(i, i + size));
  return k.end().toString("utf8");
}

test("the live form becomes exactly what the plain form prints, however the output is cut into pieces", () => {
  for (const size of [1, 2, 3, 7, 64, 255, 256, 257, 4096, 1 << 20]) assert.equal(keep(STREAM.join("") + RESULT, size), RESULT, `pieces of ${String(size)}`);
  assert.equal(keep(STREAM.join("") + RESULT.trimEnd(), 5), RESULT.trimEnd(), "no line end after the last line");
});

test("output that is no stream stays as it is: the plain form, text, a result over several lines, nothing", () => {
  for (const text of [RESULT, RESULT.trimEnd(), "hello\n", "", JSON.stringify(JSON.parse(RESULT), null, 2), '{"result":"OK"}', "Error: something\n{ not json\n\nmore"]) for (const size of [1, 9, 4096]) assert.equal(keep(text, size), text);
});

test("a stream without its result leaves nothing, as a program that dies leaves nothing in the plain form; what else was printed is kept", () => {
  const cut = STREAM.join("").slice(0, -40);
  assert.equal(keep(cut, 11), "");
  assert.equal(keep(`a warning\n${STREAM.join("")}Killed\n`), "a warning\nKilled\n");
  assert.equal(keep(STREAM.join("") + RESULT.slice(0, 80)), RESULT.slice(0, 80), "a result that was cut off is there as it is, and does not parse");
  assert.equal(keep(STREAM.join("") + RESULT + RESULT.slice(0, 80)), RESULT, "a whole one counts before a cut one");
  assert.equal(keep(J({ type: "result", result: "first" }) + STREAM.join("") + RESULT), RESULT, "the last result counts");
});

test("huge lines: a 60 MB line of the stream is not held, and the result behind it is found", () => {
  const k = new ClaudeKeeper();
  const before = process.memoryUsage().arrayBuffers;
  k.push(Buffer.from('{"type":"user","message":{"content":"'));
  const mb = Buffer.alloc(1 << 20, "x");
  for (let i = 0; i < 60; i++) k.push(mb);
  assert.ok(process.memoryUsage().arrayBuffers - before < 20 << 20, "the line is not held");
  k.push(Buffer.from(`"}}\n${RESULT}`));
  assert.equal(k.end().toString("utf8"), RESULT);
  const odd = new ClaudeKeeper();
  for (let i = 0; i < 60; i++) odd.push(mb);
  assert.ok(odd.end().length <= (20 << 20) + 1, "a line of no known kind is held to the limit of the output");
});

test("news are no output: only what is kept counts as a sign of life", () => {
  const k = new ClaudeKeeper();
  assert.deepEqual(STREAM.map((l) => k.push(Buffer.from(l))), STREAM.map(() => false));
  assert.equal(k.push(Buffer.from(RESULT)), true);
  assert.equal(new ClaudeKeeper().push(Buffer.from("hello\n")), true);
});

test("the result is found in the plain form, in a whole stream, and nowhere else", () => {
  assert.deepEqual(claudeResult(RESULT), JSON.parse(RESULT));
  assert.deepEqual(claudeResult(STREAM.join("") + RESULT), JSON.parse(RESULT));
  assert.equal(claudeResult(STREAM.join("")), null);
  assert.equal(claudeResult('text about "result"\n{"type":"result"'), null);
});

test("only a refusal of the options themselves starts the program again", () => {
  const raw = (over: Partial<RawInvocationResult>): RawInvocationResult => ({ exitCode: 1, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false, ...over });
  for (const said of ["error: unknown option '--include-partial-messages'", "error: option '--output-format <format>' argument 'stream-json' is invalid. Allowed choices are text, json.", "Error: When using --print, --output-format=stream-json requires --verbose"]) {
    assert.equal(CLAUDE_NEWS.refused(raw({ stderr: said }), false), true, said);
    assert.equal(CLAUDE_NEWS.refused(raw({ stderr: said }), true), false, "it had begun to work");
    assert.equal(CLAUDE_NEWS.refused(raw({ stderr: said, exitCode: 0 }), false), false);
    assert.equal(CLAUDE_NEWS.refused(raw({ stderr: said, timedOut: true }), false), false);
  }
  for (const said of ["Claude AI usage limit reached|1766790000", "Invalid API key", "error: unknown option '--session-id'", "No conversation found with session ID: x", ""]) assert.equal(CLAUDE_NEWS.refused(raw({ stderr: said }), false), false, said);
  assert.equal(CLAUDE_NEWS.refused(raw({ stdout: J({ type: "result", is_error: true, result: "unknown option --output-format" }) }), false), false);
});

// ---- with a stand-in for the program, started as KStack starts the real one ------------------------------------------------------------------------------

/** What the stand-in does, by the first word of its prompt. `old`: it knows neither the live form nor its options. */
const STAND_IN = String.raw`
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(process.env.STAND_IN_LOG, JSON.stringify(args) + "\n");
const how = readFileSync(0, "utf8").trim();
const live = args.includes("stream-json");
if (how.includes("old") && live) {
  process.stderr.write("error: option '--output-format <format>' argument 'stream-json' is invalid. Allowed choices are text, json.\n");
  process.exit(1);
}
const say = (e) => { if (live) return new Promise((r) => process.stdout.write(JSON.stringify(e) + "\n", r)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const result = (over) => new Promise((r) => process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "the answer", session_id: "0f8fad5b-d9cb-469f-a165-70867728950e", total_cost_usd: 0.5, ...over }) + "\n", r));
await say({ type: "system", subtype: "init" });
if (how.includes("huge")) for (let i = 0; i < 30; i++) await say({ type: "user", message: { content: [{ type: "tool_result", content: "x".repeat(1 << 20) }] } });
if (how.includes("limit")) { await say({ type: "assistant", message: { content: [{ type: "text", text: "Claude AI usage limit reached|1766790000" }] } }); await result({ is_error: true, result: "Claude AI usage limit reached|1766790000" }); process.exit(1); }
if (how.includes("dies")) { await say({ type: "assistant", message: { content: [{ type: "text", text: "half" }] } }); process.stderr.write("Killed\n"); process.exit(137); }
if (how.includes("cut")) { process.stdout.write('{"type":"result","result":"ha', () => process.exit(0)); await sleep(5000); }
if (how.includes("sleeps")) for (;;) { await say({ type: "system", subtype: "api_retry" }); await sleep(50); }
await result({});
`;

interface StandIn {
  readonly dir: string;
  starts(): Promise<string[][]>;
  call(how: string, over?: Partial<TextRequest>): ReturnType<ReturnType<typeof makeTextCall>>;
  readonly acct: TokenAccountant;
}

async function withStandIn(plain: boolean, body: (s: StandIn) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "claude-stand-in-"));
  try {
    const log = join(dir, "starts.txt");
    await writeFile(join(dir, "claude.mjs"), STAND_IN);
    await writeFile(log, "");
    await mkdir(join(dir, "work"));
    const acct = new TokenAccountant({ transcriptRoot: join(dir, "none") });
    const adapter = new ClaudeCodeAdapter();
    // The stand-in is a script, so node starts it; everything else is the real way to a call. `plain`: as KStack asked before there were news.
    const run: typeof runProcess = ({ news, ...o }) => {
      const args = [join(dir, "claude.mjs"), ...o.args];
      const env = { ...o.env, STAND_IN_LOG: log, PATH: `${dir}${delimiter}${o.env?.["PATH"] ?? ""}` };
      return runProcess(plain || news === undefined ? { ...o, command: process.execPath, env, args: CLAUDE_NEWS.plainArgs(args) } : { ...o, command: process.execPath, env, args, news });
    };
    const call = makeTextCall({ adapters: { "claude-code": adapter }, runProcessFn: accountedRunProcess(run, acct) });
    await body({
      dir, acct,
      starts: async () => (await readFile(log, "utf8")).split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as string[]),
      call: (how, over = {}) => call("claude-code", { prompt: how, cwd: join(dir, "work"), timeoutMs: 20_000, tier: "high-volume-low-effort", webSearch: false, modelOverride: null, ...over }, "spec"),
    });
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test("the answer, every failure and the token figures are the same with and without news", async () => {
  const seen: unknown[] = [];
  for (const plain of [true, false]) {
    await withStandIn(plain, async (s) => {
      const out: unknown[] = [];
      for (const how of ["answers", "limit", "dies", "cut", "huge"]) {
        const r = await s.call(how);
        out.push({ how, ok: r.outcome.ok, text: r.outcome.text, message: r.outcome.failure?.message ?? null, details: r.outcome.failure?.details ?? null });
      }
      const { reportedRuns, unreportedRuns, total, calls } = s.acct.breakdown(null);
      seen.push({ out, reportedRuns, unreportedRuns, total, calls });
      assert.equal((await s.starts()).length, 5, "each call starts the program once");
      assert.equal((await s.starts()).every((a) => a.includes("stream-json") !== plain), true);
    });
  }
  assert.deepEqual(seen[1], seen[0]);
  const [first, limit] = (seen[1] as { out: { ok: boolean; text: string; details: Record<string, unknown> }[] }).out;
  assert.equal(first?.text, "the answer");
  assert.equal(limit?.details["failureKind"], "rate_limit");
});

test("a version without the live form is asked once, answers as before, counts as one call, and is not asked again", async () => {
  await withStandIn(false, async (s) => {
    assert.equal((await s.call("old")).outcome.text, "the answer");
    assert.equal((await s.call("old")).outcome.text, "the answer");
    const starts = await s.starts();
    assert.deepEqual(starts.map((a) => a.includes("stream-json")), [true, false, false]);
    assert.ok(starts.slice(1).every((a) => a[a.indexOf("--output-format") + 1] === "json" && !a.includes("--verbose") && !a.includes("--include-partial-messages")));
    assert.equal(s.acct.breakdown(null).unreportedRuns, 2, "the refused start is no call");
  });
});

test("the time limit, a stall and a stop end a program that goes on reporting", async () => {
  await withStandIn(false, async (s) => {
    const late = await s.call("sleeps", { timeoutMs: 1500 });
    assert.equal(late.outcome.failure?.details["failureKind"], "timeout");

    const stop = new AbortController();
    setTimeout(() => stop.abort(), 800);
    const at = Date.now();
    await runCancelScope(stop.signal, () => s.call("sleeps")).catch(() => undefined);
    assert.ok(Date.now() - at < 10_000, "it ended at the stop");

    // The watchdog of a build turn: reports are no sign of life, or a program that only says that it tries again would never be stopped.
    const raw = await runProcess({ command: process.execPath, args: [join(s.dir, "claude.mjs"), "--output-format", "stream-json"], cwd: s.dir, env: { ...(process.env as Record<string, string>), STAND_IN_LOG: join(s.dir, "starts.txt") }, stdin: "sleeps", timeoutMs: 20_000, news: CLAUDE_NEWS, activity: { stallMs: 1200, pollMs: 100, probes: [] } });
    assert.equal(raw.stop?.reason, "stall");
    assert.equal(raw.stdout, "");
  });
});

test("a listener that throws at every piece changes nothing", async () => {
  await withStandIn(false, async (s) => {
    const raw = await runProcess({ command: process.execPath, args: [join(s.dir, "claude.mjs"), "--output-format", "stream-json"], cwd: s.dir, env: { ...(process.env as Record<string, string>), STAND_IN_LOG: join(s.dir, "starts.txt") }, stdin: "answers", timeoutMs: 20_000, news: CLAUDE_NEWS, onStdout: () => { throw new Error("no"); } });
    assert.equal(raw.exitCode, 0);
    assert.equal((claudeResult(raw.stdout) as { result: string }).result, "the answer");
  });
});
