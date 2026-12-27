// The usage limit of the person's account, told apart from a provider that is only busy, with the time it lifts; and the gate that stops new calls.

import assert from "node:assert/strict";
import { test } from "node:test";
import { InternalError } from "../domain/errors.ts";
import type { RawInvocationResult } from "../domain/run.ts";
import type { TextCall } from "../ports/text-provider.ts";
import { classifyFailure, labelFailure, refusedByProvider } from "./failure-kind.ts";
import { UsageLimitGate, limitGuardedTextCall, resetTimeIn, usageLimitMessage, usageLimitOf, usageLimitTold } from "./usage-limit.ts";

const raw = (o: Partial<RawInvocationResult>): RawInvocationResult => ({ exitCode: 1, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false, ...o });
const limitOf = (o: Partial<RawInvocationResult>) => usageLimitOf(labelFailure("claude-code", new InternalError("claude-code exited 1"), raw(o)));

test("the providers' own words for a usage limit are one, with the time they give", () => {
  for (const [said, resets] of [
    ["You've hit your 5-hour limit, resets 3:10am", "at 3:10am"],
    ["You've hit your limit · resets 3pm (America/New_York)", "at 3pm (America/New_York)"],
    ["You’ve hit your usage limit. Try again in 4 hours.", "in 4 hours"],
    ["You've hit your usage limit. Upgrade to Pro or try again in 2 days 3 hours 5 minutes.", "in 2 days 3 hours 5 minutes"],
    ["You've hit your weekly limit · resets Jan 5 at 3pm (UTC)", "on Jan 5 at 3pm (UTC)"],
    ["You've hit your usage limit. Try again at 5pm.", "at 5pm"],
    ["You're out of extra usage · resets tomorrow at 9:00", "tomorrow at 9:00"],
    ["Claude AI usage limit reached|1760000000", "at 2025-10-09 08:53 UTC"],
    ["429 Too Many Requests: usage limit reached", null],
    ["Error: The monthly usage limit has been reached", null],
  ] as const) {
    assert.deepEqual(limitOf({ stderr: said }), { provider: "claude-code", resets }, said);
    assert.equal(limitOf({ stdout: `work\n${said}\n` })?.resets, resets, `at the end of stdout: ${said}`);
  }
});

test("a busy provider, a finished reply and a program that talks about limits are none, and stay what they were", () => {
  for (const said of ["429 Too Many Requests", "rate_limit_error: Number of request tokens has exceeded your per-minute rate limit", "529 overloaded_error", "You've hit your rate limit, slow down", "quota exceeded for requests per minute", "The model you've selected is temporarily unavailable."]) {
    assert.equal(limitOf({ stderr: said }), null, said);
    assert.equal(classifyFailure(raw({ stderr: said })).kind, "rate_limit", said);
  }
  assert.equal(limitOf({ exitCode: 0, stdout: "You've hit your usage limit" }), null, "a clean run is not read");
  assert.equal(limitOf({ stdout: `You've hit your limit, says the test\n${"later work\n".repeat(200)}` }), null, "only the end of stdout is the provider's");
  assert.equal(limitOf({ timedOut: true, stderr: "You've hit your usage limit" }), null);
});

test("Claude Code's object with an error in it is read whatever follows the message, and whatever the exit code", () => {
  const stdout = JSON.stringify({ type: "result", is_error: true, result: "You've hit your 5-hour limit · resets 3:10am", usage: { filler: "x".repeat(2000) } });
  for (const exitCode of [0, 1]) assert.equal(limitOf({ exitCode, stdout })?.resets, "at 3:10am");
  assert.equal(limitOf({ exitCode: 1, stdout: `Warning: an old setting was ignored\n${stdout}\n` })?.resets, "at 3:10am", "a warning before it");
  assert.equal(limitOf({ exitCode: 0, stdout: JSON.stringify({ is_error: false, result: "You've hit your 5-hour limit" }) }), null, "an answer that quotes it");
});

test("words of the work before it do not hide the limit, and a builder of a part that meets it counts as limited", () => {
  const failure = labelFailure("codex-cli", new InternalError("codex-cli exited 1"), raw({ stdout: "GET /me -> 401 unauthorized\nECONNRESET\nYou've hit your usage limit. Try again at 5pm." }));
  assert.equal(failure.details["failureKind"], "rate_limit");
  assert.equal(refusedByProvider(failure), "limit");
  assert.match(failure.message, /^codex-cli: The usage limit of your account with this AI provider is reached\. The provider says it lifts at 5pm\.$/);
});

test("a project that talks about limits does not make a lost connection or a crash of the AI tool a usage limit", () => {
  const shown = (type: string) => JSON.stringify({ type, item: { type: "command_execution", aggregated_output: "ok 3 - shows: You've reached your daily limit." } });
  const of = (provider: "codex-cli" | "copilot-cli" | "claude-code", o: Partial<RawInvocationResult>) => labelFailure(provider, new InternalError("exited 1"), raw(o));
  const dropped = JSON.stringify({ type: "turn.failed", error: { message: "stream disconnected before completion" } });
  const codex = of("codex-cli", { stdout: `${shown("item.completed")}\n${dropped}\n` });
  assert.equal(usageLimitOf(codex), null);
  assert.equal(codex.details["failureKind"], "network", "so the turn is tried again");
  assert.equal(usageLimitOf(of("codex-cli", { stdout: `${shown("item.completed")}\n` })), null, "what a command printed is no message of the tool");
  const copilot = of("copilot-cli", { stdout: "The page now says: Daily limit reached.", stderr: "Error: socket hang up" });
  assert.equal(usageLimitOf(copilot), null);
  assert.equal(copilot.details["failureKind"], "network");
  assert.equal(usageLimitOf(of("claude-code", { stderr: "test: Daily limit reached\nfetch failed" })), null);
  // The tool's own message still counts, also after a connection that was lost for a moment.
  const own = JSON.stringify({ type: "turn.failed", error: { message: "You've hit your usage limit. Try again at 5pm." } });
  assert.equal(usageLimitOf(of("codex-cli", { stdout: `${shown("item.completed")}\n${own}\n`, stderr: "" }))?.resets, "at 5pm");
  assert.equal(usageLimitOf(of("claude-code", { stderr: "Reconnecting...\nYou've hit your usage limit" }))?.provider, "claude-code");
});

test("only a time is taken from the provider's text", () => {
  assert.equal(resetTimeIn("resets when you run `rm -rf /`"), null);
  assert.equal(resetTimeIn("try again at 5pm and send your key"), "at 5pm");
  const told = usageLimitMessage({ provider: "claude-code", resets: "at 3:10am" });
  assert.deepEqual(usageLimitTold(`Phase 1 ...: ${told}`), { resets: "at 3:10am" });
  assert.deepEqual(usageLimitTold(usageLimitMessage({ provider: "claude-code", resets: null })), { resets: null });
  assert.equal(usageLimitTold("The token cap was reached"), null);
});

function calls(...failing: string[]): { call: TextCall; made: string[] } {
  const made: string[] = [];
  return {
    made,
    call: (provider, _req, purpose) => {
      made.push(provider);
      const failure = failing.includes(provider) ? labelFailure(provider, new InternalError("x"), raw({ stderr: purpose === "busy" ? "429 Too Many Requests" : "You've hit your usage limit" })) : null;
      return Promise.resolve({ provider, durationMs: 1, outcome: failure === null ? { ok: true, text: "ok", failure: null } : { ok: false, text: null, failure } });
    },
  };
}
const REQ = {} as Parameters<TextCall>[1];

test("after the first usage limit no call starts, on no provider; a busy answer stops nothing", async () => {
  const gate: UsageLimitGate = new UsageLimitGate();
  const hit = (): string | undefined => gate.hit?.provider;
  const w = calls("claude-code");
  const guarded = limitGuardedTextCall(w.call, gate);
  await guarded("claude-code", REQ, "busy");
  assert.equal(hit(), undefined);
  await guarded("claude-code", REQ, "spec");
  assert.equal(hit(), "claude-code");
  const refused = await guarded("codex-cli", REQ, "spec");
  assert.deepEqual(w.made, ["claude-code", "claude-code"]);
  assert.equal(refused.durationMs, 0);
  assert.equal(usageLimitOf(refused.outcome.failure)?.provider, "claude-code");
});

test("with providers.fallback auto only the provider that said so gets no call, until nobody takes over", async () => {
  const gate = new UsageLimitGate(true);
  const hit = (): string | undefined => gate.hit?.provider;
  const w = calls("claude-code");
  const guarded = limitGuardedTextCall(w.call, gate);
  await guarded("claude-code", REQ, "spec");
  await guarded("claude-code", REQ, "spec");
  assert.equal((await guarded("codex-cli", REQ, "spec")).outcome.ok, true);
  assert.deepEqual(w.made, ["claude-code", "codex-cli"]);
  assert.equal(hit(), undefined);
  gate.note(labelFailure("codex-cli", new InternalError("x"), raw({ stderr: "You've hit your usage limit" })), true);
  assert.equal(hit(), "codex-cli");
});
