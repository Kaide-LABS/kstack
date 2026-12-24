import assert from "node:assert/strict";
import { test } from "node:test";
import type { RawInvocationResult, TurnRequest } from "../domain/run.ts";
import { assertAdapterConformance } from "./conformance.test-helper.ts";
import { OpenCodeCliAdapter, parseOpenCodeEvents, textPermissionConfig } from "./opencode-cli.ts";

function request(overrides: Partial<TurnRequest> = {}): TurnRequest {
  return { runId: "3fa85f64-5717-4562-b3fc-2c963f66afa6", phase: 1, turnIndex: 0, archetype: "executor", provider: "opencode-cli", tier: "research-grade", modelOverride: null, repoDir: "/repo", specRef: { path: "PHASE_1_SPEC.md", sha256: "a".repeat(64) }, priorRecord: null, prompt: "do the work\n\"quoted\"", timeoutMs: 1_800_000, babyPrdPath: "a.md", contextPath: "b.md", expectedArtifactPath: null, chatLogId: "run", chatLogGitignored: true, ...overrides };
}
function raw(overrides: Partial<RawInvocationResult> = {}): RawInvocationResult { return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false, ...overrides }; }
const lines = (...events: object[]): string => events.map((e) => JSON.stringify(e)).join("\n");

// Event streams captured from the installed OpenCode v2.1.1 (2026-10-23), ids shortened.
const TEXT_ONLY = lines(
  { type: "text", sessionID: "s", part: { messageID: "m1", type: "text", text: "pong" } },
);
const WITH_TOOL = lines(
  { type: "step_start", part: { messageID: "m1", type: "step-start" } },
  { type: "text", part: { messageID: "m1", type: "text", text: "I'll run that command for you." } },
  { type: "tool_use", part: { messageID: "m1", type: "tool", tool: "shell", state: { status: "completed", output: "hello-from-shell\n" } } },
  { type: "step_finish", part: { messageID: "m1", type: "step-finish", reason: "tool-calls" } },
  { type: "text", part: { messageID: "m2", type: "text", text: "The command output was:\n\n```\nhello-from-shell\n```" } },
  { type: "step_finish", part: { messageID: "m2", type: "step-finish", reason: "stop" } },
);
// Captured from the installed OpenCode v2.1.1 on 2026-11-16: it never sends the closing step_finish ("stop"), for any model, with or without --standalone.
const LIVE_TEXT_ONLY = lines(
  { type: "step_start", part: { messageID: "m1", type: "step-start" } },
  { type: "text", part: { messageID: "m1", type: "text", text: "OK" } },
);
const LIVE_TOOL_THEN_TEXT = lines(
  { type: "step_start", part: { messageID: "m1", type: "step-start" } },
  { type: "tool_use", part: { messageID: "m1", type: "tool", tool: "write", state: { status: "completed" } } },
  { type: "step_finish", part: { messageID: "m1", type: "step-finish", reason: "tool-calls" } },
  { type: "text", part: { messageID: "m2", type: "text", text: "DONE" } },
);
// cut off mid-work: the last thing it did was call a tool, or finish a tool-calling step with no answer after it
const CUT_OFF_AT_TOOL = lines(
  { type: "step_start", part: { messageID: "m1", type: "step-start" } },
  { type: "text", part: { messageID: "m1", type: "text", text: "I'll write the file." } },
  { type: "tool_use", part: { messageID: "m1", type: "tool", tool: "write", state: { status: "running" } } },
);
const CUT_OFF_AFTER_STEP = lines(
  { type: "step_start", part: { messageID: "m1", type: "step-start" } },
  { type: "tool_use", part: { messageID: "m1", type: "tool", tool: "write", state: { status: "completed" } } },
  { type: "step_finish", part: { messageID: "m1", type: "step-finish", reason: "tool-calls" } },
);
const BILLING_ERROR =lines({ type: "error", sessionID: "s", error: { type: "provider.invalid-request", message: "Your credit balance is too low to access the Anthropic API.", status: 400 } });

test("OpenCodeCliAdapter conforms", () => assertAdapterConformance(new OpenCodeCliAdapter(), request()));

test("preflight reports the OpenCode identity", async () => {
  assert.equal((await new OpenCodeCliAdapter().preflight()).provider, "opencode-cli");
});

test("a build turn: private server, JSON events, auto-approve, the prompt on stdin (never on argv), the model when one is set", () => {
  const a = new OpenCodeCliAdapter();
  const inv = a.buildInvocation(request());
  assert.deepStrictEqual(inv.args, ["run", "--standalone", "--format", "json", "--auto"]);
  assert.equal(inv.command, "opencode");
  assert.equal(inv.stdin, "do the work\n\"quoted\"");
  assert.deepStrictEqual(a.buildInvocation(request({ modelOverride: "anthropic/claude-opus-4-8" })).args.slice(-2), ["--model", "anthropic/claude-opus-4-8"]);
});

test("a text call is read-only: no --auto, and the permission rules (env) switch off every tool that changes anything or reaches the web", () => {
  const a = new OpenCodeCliAdapter();
  const inv = a.buildTextInvocation({ prompt: "p", cwd: "/r", timeoutMs: 1000, tier: "research-grade", webSearch: false, modelOverride: "opencode/big-pickle" });
  assert.deepStrictEqual(inv.args, ["run", "--standalone", "--format", "json", "--model", "opencode/big-pickle"]);
  assert.ok(!inv.args.includes("--auto"));
  const rules = JSON.parse(inv.env["OPENCODE_CONFIG_CONTENT"] ?? "{}") as { permission: Record<string, string> };
  for (const tool of ["bash", "edit", "write", "task", "subagent", "execute", "websearch", "webfetch"]) assert.equal(rules.permission[tool], "deny", `${tool} is denied`);
  // the application check may run the built project, so only then does the shell stay
  const exec = JSON.parse(textPermissionConfig({ execute: true })) as { permission: Record<string, string> };
  assert.equal(exec.permission["bash"], undefined);
  assert.equal(exec.permission["edit"], "deny", "it still cannot edit");
});

test("parseOpenCodeEvents: the answer is the LAST assistant message, not the text said before a tool call", () => {
  assert.deepEqual(parseOpenCodeEvents(TEXT_ONLY), { answer: "pong", errorMessage: null, finished: false, endedOnText: true });
  const p = parseOpenCodeEvents(WITH_TOOL);
  assert.match(p.answer ?? "", /^The command output was:/);
  assert.doesNotMatch(p.answer ?? "", /I'll run that command/);
  assert.equal(p.finished, true);
  assert.equal(parseOpenCodeEvents("not json\n\n").answer, null);
});

test("interpretTextResult: text on a finished stream; an error event, a non-zero exit, a timeout and an unfinished stream are failures", () => {
  const a = new OpenCodeCliAdapter();
  const ok = a.interpretTextResult(raw({ stdout: WITH_TOOL }));
  assert.equal(ok.ok, true);
  assert.match(ok.text ?? "", /hello-from-shell/);
  const billing = a.interpretTextResult(raw({ stdout: BILLING_ERROR, exitCode: 1 }));
  assert.equal(billing.ok, false);
  assert.match(billing.failure?.message ?? "", /credit balance is too low/);
  assert.equal(a.interpretTextResult(raw({ stdout: WITH_TOOL, exitCode: 1 })).ok, false);
  assert.equal(a.interpretTextResult(raw({ stdout: WITH_TOOL, timedOut: true })).ok, false);
  assert.equal(a.interpretResult(raw()).ok, false, "an empty successful process is not a success");
  assert.equal(a.interpretResult(raw({ stdout: WITH_TOOL })).ok, true);
});

test("the installed OpenCode sends no closing step_finish: an exit-0 stream that ENDS ON TEXT is a complete reply; one cut off at a tool call, a tool-calls step, a non-zero exit, a timeout or an error event is not", () => {
  const a = new OpenCodeCliAdapter();
  for (const stdout of [LIVE_TEXT_ONLY, LIVE_TOOL_THEN_TEXT, TEXT_ONLY]) {
    assert.equal(a.interpretResult(raw({ stdout })).ok, true);
    assert.equal(a.interpretTextResult(raw({ stdout })).ok, true);
  }
  assert.equal(a.interpretTextResult(raw({ stdout: LIVE_TEXT_ONLY })).text, "OK");
  assert.equal(a.interpretTextResult(raw({ stdout: LIVE_TOOL_THEN_TEXT })).text, "DONE");
  for (const stdout of [CUT_OFF_AT_TOOL, CUT_OFF_AFTER_STEP]) {
    assert.equal(a.interpretResult(raw({ stdout })).ok, false, "cut off mid-work");
    assert.equal(a.interpretTextResult(raw({ stdout })).ok, false, "cut off mid-work");
  }
  assert.equal(a.interpretResult(raw({ stdout: LIVE_TEXT_ONLY, exitCode: 1 })).ok, false, "a non-zero exit is a failure even if the text arrived");
  assert.equal(a.interpretResult(raw({ stdout: LIVE_TEXT_ONLY, timedOut: true })).ok, false);
  assert.equal(a.interpretResult(raw({ stdout: `${BILLING_ERROR}\n${LIVE_TEXT_ONLY}` })).ok, false, "an error event wins");
});

test("capabilities: OpenCode claims no web search (its websearch tool was cancelled in every headless run) but can run commands", () => {
  const caps = new OpenCodeCliAdapter().textCapabilities;
  assert.equal(caps.webSearch, false);
  assert.equal(caps.execute, true);
});

const OPENCODE_SESSION = "ses_0123456789ABCDEFGHIJabcdef";

test("buildInvocation: no session gives the same argv as before sessions existed", () => {
  assert.deepEqual(new OpenCodeCliAdapter().buildInvocation(request()).args, ["run", "--standalone", "--format", "json", "--auto"]);
  assert.deepEqual(new OpenCodeCliAdapter().buildInvocation(request({ modelOverride: "a/b" })).args, ["run", "--standalone", "--format", "json", "--auto", "--model", "a/b"]);
});

test("buildInvocation: create and reopen both add --session <id>, never --fork or --continue", () => {
  for (const mode of ["create", "reopen"] as const) {
    const args = new OpenCodeCliAdapter().buildInvocation(request({ modelOverride: "a/b", session: { id: OPENCODE_SESSION, mode } })).args;
    assert.deepEqual(args, ["run", "--standalone", "--format", "json", "--auto", "--model", "a/b", "--session", OPENCODE_SESSION]);
    assert.ok(!args.includes("--fork") && !args.includes("--continue") && !args.includes("-c"));
  }
});

test("buildTextInvocation ignores sessions entirely (text calls unchanged)", () => {
  const inv = new OpenCodeCliAdapter().buildTextInvocation({ prompt: "p", cwd: "/repo", tier: "research-grade", modelOverride: null, timeoutMs: 1000, webSearch: false });
  assert.ok(!inv.args.includes("--session"));
});

test("interpretResult: 'Session not found' in an error event or on stderr marks the failure sessionRejected", () => {
  const adapter = new OpenCodeCliAdapter();
  const fromEvent = adapter.interpretResult(raw({ exitCode: 1, stdout: lines({ type: "error", error: { message: "Session not found" } }) }));
  assert.equal(fromEvent.ok, false);
  assert.equal(fromEvent.failure?.code, "INTERNAL");
  assert.equal(fromEvent.failure?.details["sessionRejected"], true);
  const fromStderr = adapter.interpretResult(raw({ exitCode: 1, stderr: "Error: session not found: ses_x" }));
  assert.equal(fromStderr.failure?.details["sessionRejected"], true);
  const other = adapter.interpretResult(raw({ exitCode: 1, stderr: "boom" }));
  assert.equal(other.failure?.details["sessionRejected"], undefined);
});
