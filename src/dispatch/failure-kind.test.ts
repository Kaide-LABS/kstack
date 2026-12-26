// Suite 6 -- provider failure injection. Every way a provider call can fail must produce (a) a clear plain-language halt reason and
// (b) a correct machine label in the log. Before this, every non-timeout failure was just "<provider> exited N", so a signed-out CLI, a
// missing CLI and a real rate limit were indistinguishable -- and a naive classifier would have called anything containing the word
// "limit" a rate limit. These tests are the "no mislabelled rate limits" proof.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProcessStop, RawInvocationResult } from "../domain/run.ts";
import { InternalError, TurnTimeoutError } from "../domain/errors.ts";
import { ADAPTER_REGISTRY } from "../adapters/registry.ts";
import { MemoryEventSink } from "../osa/events.ts";
import { isTextCapable } from "../ports/text-provider.ts";
import { classifyFailure, describeStop, formatDuration, labelFailure } from "./failure-kind.ts";
import { makeTextCall } from "./text-call.ts";

const raw = (over: Partial<RawInvocationResult> = {}): RawInvocationResult => ({ exitCode: 1, signal: null, stdout: "", stderr: "", durationMs: 5, timedOut: false, ...over });

test("TIMEOUT: a timed-out process is a timeout whatever else it printed", () => {
  const c = classifyFailure(raw({ timedOut: true, exitCode: null, stderr: "401 unauthorized rate limit" }));
  assert.equal(c.kind, "timeout");
  assert.match(c.plain, /took too long/i);
});

test("CLI MISSING: ENOENT, 'not recognized', 'command not found' and shell exit codes 127 / 9009 are 'cli_missing' -- never auth, never a rate limit", () => {
  for (const r of [
    raw({ exitCode: null, stderr: "spawn claude ENOENT" }),
    raw({ exitCode: 1, stderr: "'codex' is not recognized as an internal or external command,\r\noperable program or batch file." }),
    raw({ exitCode: 127, stderr: "bash: agy: command not found" }),
    raw({ exitCode: 9009, stderr: "" }),
  ]) {
    const c = classifyFailure(r);
    assert.equal(c.kind, "cli_missing", JSON.stringify(r));
    assert.match(c.plain, /isn't installed|not installed|could not be started/i);
  }
});

test("AUTH: signed-out and bad-credential messages from all three CLIs are 'auth'", () => {
  for (const text of [
    "Invalid API key · Please run /login",
    "Not logged in. Run `claude auth login` first.",
    "ERROR: 401 Unauthorized: Missing bearer or basic authentication in header",
    "Your session has expired. Please sign in again.",
    "authentication required: no credentials found",
    "403 Forbidden: this account does not have access to this model",
  ]) {
    const c = classifyFailure(raw({ stderr: text }));
    assert.equal(c.kind, "auth", text);
    assert.match(c.plain, /sign(ed)? in|signed-in|credentials|access/i);
  }
});

test("RATE LIMIT: real rate-limit / usage-limit / overload messages are 'rate_limit'", () => {
  for (const text of [
    "429 Too Many Requests",
    "API Error: Rate limit reached for requests",
    "You've hit your usage limit. Try again in 4 hours.",
    "Claude AI usage limit reached|1760000000",
    "rate_limit_error: Number of request tokens has exceeded your per-minute rate limit",
    "quota exceeded for this billing period",
    "529 overloaded_error: Overloaded",
  ]) {
    const c = classifyFailure(raw({ stderr: text }));
    assert.equal(c.kind, "rate_limit", text);
    assert.match(c.plain, /limit|busy|overloaded|wait/i);
  }
});

test("NETWORK: a dropped connection or a provider-side gateway outage is 'network' (retryable), and it wins over a rate-limit word echoed in the same output", () => {
  for (const text of [
    "getaddrinfo ENOTFOUND api.anthropic.com",
    "Error: read ECONNRESET",
    "fetch failed",
    "ERROR codex_models_manager: failed to refresh available models: unexpected status 502 Bad Gateway: origin request failed",
    "Reconnecting... 5/5 (workspace routing discovery failed)",
    "503 Service Unavailable",
    "network is unreachable",
    "socket hang up",
  ]) {
    const c = classifyFailure(raw({ stderr: text }));
    assert.equal(c.kind, "network", text);
    assert.match(c.plain, /could not be reached/i);
  }
  // the real mislabel: a DNS outage whose stdout head carried the words "rate limiting" was reported as a rate limit
  assert.equal(classifyFailure(raw({ stdout: "... add rate limiting to public forms ...", stderr: "getaddrinfo ENOTFOUND api.anthropic.com" })).kind, "network");
  // sign-in problems and a missing CLI stay what they were
  assert.equal(classifyFailure(raw({ stderr: "401 Unauthorized" })).kind, "auth");
  assert.equal(classifyFailure(raw({ exitCode: null, stderr: "spawn codex ENOENT" })).kind, "cli_missing");
  // a clean exit that merely mentions one of these words is not a network failure
  assert.equal(classifyFailure(raw({ exitCode: 0, stdout: "the page returned 502 Bad Gateway in the mock", stderr: "" }), { malformed: true }).kind, "malformed_output");
});

test("NO MISLABELLED RATE LIMITS: other 'limit' / 'too many' / 'exceeded' messages are NOT rate limits", () => {
  const notRate: [string, string][] = [
    ["context_length_exceeded: this model's maximum context length is 200000 tokens", "nonzero_exit"],
    ["Prompt is too long: 250000 tokens > 200000 maximum", "nonzero_exit"],
    ["error: file size limit exceeded (10 MB)", "nonzero_exit"],
    ["Too many open files (EMFILE)", "nonzero_exit"],
    ["max_tokens limit reached; output truncated", "nonzero_exit"],
    ["The command line is too long.", "nonzero_exit"],
    ["fatal: unable to access repository: limit of 5 worktrees exceeded", "nonzero_exit"],
    ["Error: build failed with 429 type errors", "nonzero_exit"],
    ["unexpected token } at position 429", "nonzero_exit"],
  ];
  for (const [text, want] of notRate) assert.equal(classifyFailure(raw({ stderr: text })).kind, want, text);
});

test("MALFORMED OUTPUT: exit 0 with unusable stdout is 'malformed_output'; a plain non-zero exit with no clue is 'nonzero_exit' and says the exit code", () => {
  const m = classifyFailure(raw({ exitCode: 0, stdout: "<<<not json>>>" }), { malformed: true });
  assert.equal(m.kind, "malformed_output");
  assert.match(m.plain, /reply wasn't in the expected form|unexpected|malformed/i);
  const n = classifyFailure(raw({ exitCode: 3, stderr: "something odd" }));
  assert.equal(n.kind, "nonzero_exit");
  assert.match(n.plain, /code 3/);
});

test("labelFailure keeps the original error and adds kind + plain text; a timeout stays a TurnTimeoutError", () => {
  const timeout = labelFailure("claude-code", new TurnTimeoutError("claude-code turn timed out", {}), raw({ timedOut: true, exitCode: null }));
  assert.ok(timeout instanceof TurnTimeoutError);
  assert.equal((timeout.details as Record<string, unknown>)["failureKind"], "timeout");
  const auth = labelFailure("codex-cli", new InternalError("codex-cli exited 1"), raw({ stderr: "401 Unauthorized" }));
  assert.match(auth.message, /^codex-cli: .*sign/i);
  assert.equal((auth.details as Record<string, unknown>)["failureKind"], "auth");
});

// ---- end to end through makeTextCall with injected process results ----

const cases: { name: string; provider: "claude-code" | "codex-cli"; result: RawInvocationResult; kind: string; plain: RegExp }[] = [
  { name: "timeout", provider: "claude-code", result: raw({ timedOut: true, exitCode: null }), kind: "timeout", plain: /took too long/i },
  { name: "auth", provider: "claude-code", result: raw({ stdout: JSON.stringify({ is_error: true, result: "Invalid API key · Please run /login" }), exitCode: 1, stderr: "Invalid API key · Please run /login" }), kind: "auth", plain: /sign/i },
  { name: "CLI missing", provider: "codex-cli", result: raw({ exitCode: null, stderr: "spawn codex ENOENT" }), kind: "cli_missing", plain: /install/i },
  { name: "malformed output", provider: "claude-code", result: raw({ exitCode: 0, stdout: "this is not json" }), kind: "malformed_output", plain: /expected form|unexpected/i },
  { name: "rate limit", provider: "codex-cli", result: raw({ exitCode: 1, stderr: "429 Too Many Requests: usage limit reached" }), kind: "rate_limit", plain: /limit|wait/i },
  { name: "context too long (not a rate limit)", provider: "claude-code", result: raw({ exitCode: 1, stderr: "Prompt is too long" }), kind: "nonzero_exit", plain: /exit/i },
];

for (const c of cases) {
  test(`END TO END text call -- ${c.name}: a clear failure message, the right label on the failure AND in the text_call event`, async () => {
    assert.ok(isTextCapable(ADAPTER_REGISTRY[c.provider]));
    const events = new MemoryEventSink();
    const call = makeTextCall({ events, runProcessFn: () => Promise.resolve(c.result) });
    const r = await call(c.provider, { prompt: "p", cwd: process.cwd(), timeoutMs: 1000, tier: "research-grade", webSearch: false, modelOverride: null }, "spec");
    assert.equal(r.outcome.ok, false);
    assert.match(r.outcome.failure?.message ?? "", c.plain);
    assert.equal((r.outcome.failure?.details as Record<string, unknown> | undefined)?.["failureKind"], c.kind);
    const ev = events.events.find((e) => e.event === "text_call");
    assert.equal(ev?.data["ok"], false);
    assert.equal(ev?.data["failureKind"], c.kind);
    assert.ok(String(ev?.data["failure"]).startsWith(c.provider), "the message names the provider");
  });
}

test("a failed call's text_call event carries what the CLI itself said (short, whitespace-folded), and redacts a credential in it (found by the live e2e run: 'exited with code 1' twice and nothing to diagnose it with)", async () => {
  const run = async (stderr: string): Promise<Record<string, unknown>> => {
    const events = new MemoryEventSink();
    const call = makeTextCall({ events, runProcessFn: () => Promise.resolve(raw({ exitCode: 1, stderr })) });
    await call("codex-cli", { prompt: "p", cwd: process.cwd(), timeoutMs: 1000, tier: "research-grade", webSearch: false, modelOverride: null }, "spec");
    return events.events.find((e) => e.event === "text_call")?.data ?? {};
  };
  const said = await run("error: unexpected argument\n   --foo   found\n".repeat(60));
  const evidence = String(said["evidence"]);
  assert.ok(evidence.length <= 500, "bounded");
  assert.match(evidence, /unexpected argument --foo found/, "whitespace folded, the end of the output kept");
  const leaky = await run("auth failed for key sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGh");
  assert.match(String(leaky["evidence"]), /auth failed for key \[redacted:/);
  assert.ok(!String(leaky["evidence"]).includes("sk-ant"));
  const ok = new MemoryEventSink();
  const okCall = makeTextCall({ events: ok, runProcessFn: () => Promise.resolve(raw({ exitCode: 0, stdout: JSON.stringify({ result: "fine", is_error: false }) })) });
  await okCall("claude-code", { prompt: "p", cwd: process.cwd(), timeoutMs: 1000, tier: "research-grade", webSearch: false, modelOverride: null }, "spec");
  assert.ok(!("evidence" in (ok.events.find((e) => e.event === "text_call")?.data ?? {})), "a successful call logs no evidence");
});

// ---- build-turn watchdog stops (stalled / hit the hard ceiling) ----

const STARTED = Date.UTC(2026, 0, 1, 9, 0, 0);
const stopOf = (over: Partial<ProcessStop> = {}): ProcessStop => ({
  reason: "stall",
  startedAt: STARTED,
  stoppedAt: STARTED + 700_000,
  stallMs: 600_000,
  ceilingMs: 7_200_000,
  lastActivity: { kind: "file_change", at: STARTED + 100_000, detail: "files changed: a.ts" },
  probeErrors: [],
  ...over,
});

test("STOP: a watchdog stop is classified 'stalled' or 'ceiling' before any other check, with the last sign of life and its ISO time", () => {
  const stalled = classifyFailure(raw({ timedOut: true, exitCode: null, stderr: "401 unauthorized", stop: stopOf() }));
  assert.equal(stalled.kind, "stalled");
  assert.equal(
    stalled.plain,
    "The build turn stalled: no sign of life for 10m 0s (stall window 10m 0s), so it was stopped. " +
      `Last sign of life: file change in the repository (files changed: a.ts) at ${new Date(STARTED + 100_000).toISOString()}.`,
  );
  const ceiling = classifyFailure(raw({ timedOut: true, exitCode: null, stop: stopOf({ reason: "ceiling", lastActivity: { kind: "output", at: STARTED + 5, detail: "stdout (+5 bytes)" } }) }));
  assert.equal(ceiling.kind, "ceiling");
  assert.match(ceiling.plain, /^The build turn hit the hard ceiling of 2h 0m 0s \(providers\.turnTimeoutMs\) and was stopped\. Last sign of life: process output/);
});

test("STOP: no sign of life at all names the turn's start; probe errors are appended", () => {
  const msg = describeStop(stopOf({ lastActivity: null, probeErrors: ["ps: exited 1", "git ls-files: exited 128"] }));
  assert.match(msg, new RegExp(`Last sign of life: none since the turn started at ${new Date(STARTED).toISOString().replace(/[.]/g, "\.")}\.`));
  assert.match(msg, /no sign of life for 11m 40s/);
  assert.match(msg, / Some activity checks could not run: ps: exited 1; git ls-files: exited 128\.$/);
});

test("STOP: a ceiling reached while the process check could not run says so, and no stall is claimed", () => {
  const msg = describeStop(stopOf({ reason: "ceiling", stallHeldBack: true, probeErrors: ["ps: exited 1"], stoppedAt: STARTED + 7_200_000 }));
  assert.match(msg, /^The build turn hit the hard ceiling of 2h 0m 0s/);
  assert.match(msg, /The check for running processes could not run, so Harnessify could not tell whether the turn was still working and did not declare a stall; only the hard ceiling stopped it\./);
  assert.match(msg, /Some activity checks could not run: ps: exited 1\.$/);
  assert.doesNotMatch(describeStop(stopOf({ reason: "ceiling" })), /could not run/);
});

test("STOP: labelFailure keeps the TurnTimeoutError class and puts failureKind and the stop in the details", () => {
  const stop = stopOf();
  const e = labelFailure("claude-code", new TurnTimeoutError("claude-code turn timed out", {}), raw({ timedOut: true, exitCode: null, stop }));
  assert.ok(e instanceof TurnTimeoutError);
  assert.match(e.message, /^claude-code: The build turn stalled/);
  const details = e.details as Record<string, unknown>;
  assert.equal(details["failureKind"], "stalled");
  assert.deepEqual(details["stop"], stop);
  const plain = labelFailure("claude-code", new TurnTimeoutError("x", {}), raw({ timedOut: true, exitCode: null }));
  assert.equal((plain.details as Record<string, unknown>)["stop"], undefined);
});

test("formatDuration", () => {
  assert.equal(formatDuration(999), "999 ms");
  assert.equal(formatDuration(42_000), "42s");
  assert.equal(formatDuration(600_000), "10m 0s");
  assert.equal(formatDuration(7_200_000), "2h 0m 0s");
  assert.equal(formatDuration(3_661_000), "1h 1m 1s");
});

test("USAGE LIMIT MESSAGES: the sample wordings and the wordings found in the installed tools are 'rate_limit'", () => {
  for (const text of [
    "You've hit your limit · resets 3pm",
    "5-hour limit reached ∙ resets 2am",
    "You've reached your daily limit.",
    "Weekly limit reached",
    "stream error: usage_limit_reached",
    "You’ve hit your usage limit. Upgrade to Pro to keep going.",
    "You've reached your usage limit. Increase your limits to continue using Codex.",
    "You've reached your Fable 5 limit.",
    "ERROR: usage_limit_exceeded",
    "workspace_owner_usage_limit_reached",
    "ChatGPT usage limit reached. Check ChatGPT Settings.",
  ]) {
    const c = classifyFailure(raw({ stderr: text }));
    assert.equal(c.kind, "rate_limit", text);
    assert.match(c.plain, /limit|busy|wait/i);
  }
});

test("USAGE LIMIT MESSAGES: ordinary sentences are NOT rate limits, and a limit message in the stdout of a clean exit is only malformed output", () => {
  for (const text of ["add a daily limit to the to-do app", "// rate the limit reached by the user", "The test checks the weekly limit of 5 items passes", "the report says the daily limit was reached by 3 users"]) {
    assert.equal(classifyFailure(raw({ stdout: text })).kind, "nonzero_exit", text);
  }
  assert.equal(classifyFailure(raw({ exitCode: 0, stdout: "You've hit your limit · resets 3pm" }), { malformed: true }).kind, "malformed_output");
  assert.equal(classifyFailure(raw({ exitCode: 0, stdout: "Weekly limit reached" }), { malformed: true }).kind, "malformed_output");
  assert.equal(classifyFailure(raw({ exitCode: 1, stdout: "You've reached your daily limit." })).kind, "rate_limit");
});

// A failed run's stdout is the agent's own work, so a limit wording there counts only near its end (the last 600 characters), where a
// provider's error is printed. A wording the agent quoted earlier (code, a spec line) and a normal ending is not a rate limit.
const NORMAL_ENDING = "all the tests above pass and the build is clean.\n".repeat(20);

test("LIMIT WORDING IN STDOUT: a failed run that quotes a limit message earlier in its output, then ends normally, is not a rate limit", () => {
  for (const quoted of [
    'if (error.code === "usage_limit_reached") retryLater();',
    '- the page must show "You\'ve reached your daily limit" when a user is out of quota',
  ]) {
    const c = classifyFailure(raw({ exitCode: 1, stdout: `${quoted}\n${NORMAL_ENDING}`, stderr: "" }));
    assert.equal(c.kind, "nonzero_exit", quoted);
  }
});

test("LIMIT WORDING IN STDERR: the same wording as the failed run's error is a rate limit, and so is a wording in the last 600 characters of stdout", () => {
  for (const wording of ["usage_limit_reached", "You've reached your daily limit."]) {
    assert.equal(classifyFailure(raw({ exitCode: 1, stderr: wording, stdout: NORMAL_ENDING })).kind, "rate_limit", wording);
    assert.equal(classifyFailure(raw({ exitCode: 1, stdout: `${NORMAL_ENDING}${wording}\n` })).kind, "rate_limit", wording);
  }
});

test("LIMIT WORDING ON A CLEAN EXIT: stdout still never counts as a rate limit; stderr still does", () => {
  const quoted = 'if (error.code === "usage_limit_reached") retryLater();';
  assert.equal(classifyFailure(raw({ exitCode: 0, stdout: `${quoted}\n${NORMAL_ENDING}${quoted}`, stderr: "" }), { malformed: true }).kind, "malformed_output");
  assert.equal(classifyFailure(raw({ exitCode: 0, stdout: NORMAL_ENDING, stderr: "You've reached your daily limit." }), { malformed: true }).kind, "rate_limit");
});

// Kiro CLI wording. Each phrase was found in the installed program's own file (kiro-cli.exe, strings search, 2026-12-01); no pattern was assumed.
test("KIRO: the monthly usage limit message is a rate_limit when it is the failure text; a clean reply that quotes it is not", () => {
  const message = "Error: The monthly usage limit has been reached";
  assert.equal(classifyFailure(raw({ exitCode: 1, stderr: message })).kind, "rate_limit");
  assert.equal(classifyFailure(raw({ exitCode: 1, stderr: "", stdout: `${NORMAL_ENDING}${message}` })).kind, "rate_limit", "a failed run's stdout tail counts");
});

test("KIRO: the 'model is temporarily unavailable' message is a rate_limit (busy), not an auth or nonzero_exit failure", () => {
  const message = "The model you've selected is temporarily unavailable. Please use '/model' to select a different model and try again.";
  assert.equal(classifyFailure(raw({ exitCode: 1, stderr: message })).kind, "rate_limit");
});

test("KIRO: 'Not logged in' (the chat's sign-in check) and 'not logged in - no valid token found' are auth failures", () => {
  assert.equal(classifyFailure(raw({ exitCode: 1, stdout: "Not logged in. Set the KIRO_API_KEY environment variable or run kiro-cli login first." })).kind, "auth");
  assert.equal(classifyFailure(raw({ exitCode: 1, stderr: "not logged in - no valid token found" })).kind, "auth");
});

// A Kiro run that finished with a status other than success exits 0; its limit or sign-in words are then read from the last 600 characters of stdout.
const LONG_WORK = "agent work line\n".repeat(400);
test("KIRO: a clean exit with a non-success run status reads a limit or sign-in message from the last 600 characters of stdout", () => {
  const kiroRun = new InternalError("kiro-cli run ended with status error", { status: "error" });
  assert.equal(labelFailure("kiro-cli", kiroRun, raw({ exitCode: 0, stdout: `${LONG_WORK}You've hit your limit · resets 3pm` })).details["failureKind"], "rate_limit");
  assert.equal(labelFailure("kiro-cli", kiroRun, raw({ exitCode: 0, stdout: `${LONG_WORK}Not logged in. Run kiro-cli login first.` })).details["failureKind"], "auth");
  assert.equal(labelFailure("kiro-cli", kiroRun, raw({ exitCode: 0, stdout: `${LONG_WORK}Error: an ordinary failure` })).details["failureKind"], "malformed_output");
  assert.equal(labelFailure("kiro-cli", kiroRun, raw({ exitCode: 0, stdout: `You've hit your limit · resets 3pm\n${LONG_WORK}` })).details["failureKind"], "malformed_output", "beyond the last 600 characters");
});

test("a model that is not there for the account is its own kind, in words that say no other model took over; prose of a clean run is not", () => {
  for (const r of [
    { stdout: `${LONG_WORK}There's an issue with the selected model (claude-x). It may not exist or you may not have access to it.` },
    { stderr: 'API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-x"}}' },
    { stderr: "The model `gpt-x` does not exist or you do not have access to it." },
    { stderr: "The 'gpt-x' model is not supported when using Codex with a ChatGPT account." },
  ]) {
    assert.equal(classifyFailure(raw({ exitCode: 1, ...r })).kind, "model_missing", JSON.stringify(r).slice(-120));
  }
  assert.match(classifyFailure(raw({ exitCode: 1, stderr: "model_not_found" })).plain, /no other model took over the work/);
  assert.equal(classifyFailure(raw({ exitCode: 0, stdout: "There's an issue with the selected model" })).kind, "malformed_output");
});

test("KIRO: the tail rule applies only to a Kiro run with a finished status; other providers and runs with no status are unchanged", () => {
  const tail = raw({ exitCode: 0, stdout: `${LONG_WORK}You've hit your limit · resets 3pm` });
  assert.equal(labelFailure("claude-code", new InternalError("claude-code exited 0"), tail).details["failureKind"], "malformed_output");
  assert.equal(labelFailure("kiro-cli", new InternalError("kiro-cli produced no runFinished event"), tail).details["failureKind"], "malformed_output");
});

test("KIRO: 'Too many requests have been sent recently' is a rate_limit", () => {
  assert.equal(classifyFailure(raw({ exitCode: 1, stderr: "Too many requests have been sent recently, please wait and try again later" })).kind, "rate_limit");
});

test("a project's own \"model 'User' not found\" is not a missing AI model when a usage limit or a missing sign-in is the cause", () => {
  const stdout = "not ok 3 - loads a user\n  Error: model 'User' not found\n";
  assert.equal(classifyFailure(raw({ exitCode: 1, stdout, stderr: "You've hit your usage limit." })).kind, "rate_limit");
  assert.equal(classifyFailure(raw({ exitCode: 1, stdout, stderr: "Not logged in. Please run /login" })).kind, "auth");
  assert.equal(classifyFailure(raw({ exitCode: 1, stdout })).kind, "model_missing", "with no other cause it reads as before");
});
