// Kiro CLI adapter. No real Kiro is ever called: every process here is a fake Node program that records its argv, its working directory and the
// entries in that directory, then prints a canned `--output-format stream-json` stream chosen by FAKE_KIRO_SCENARIO. The invocation the adapter
// builds is the one actually spawned, so these tests check what the real binary would receive.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { labelFailure } from "../dispatch/failure-kind.ts";
import type { OsaError } from "../domain/errors.ts";
import type { RawInvocationResult, TurnRequest } from "../domain/run.ts";
import { type RunProcessOptions, runProcess } from "../util/exec.ts";
import type { TextRequest } from "../ports/text-provider.ts";
import { assertAdapterConformance } from "./conformance.test-helper.ts";
import { KIRO_EFFORT_VALUES, KiroCliAdapter, parseKiroModelList } from "./kiro-cli.ts";

const FAKE_KIRO = String.raw`
import { createHash } from "node:crypto";
import { readdirSync, writeFileSync } from "node:fs";
const chunks = [];
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
const input = Buffer.concat(chunks);
writeFileSync(process.env.FAKE_KIRO_RECORD, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), entries: readdirSync(process.cwd()), stdin: input.toString("utf8"), stdinBytes: input.length, stdinSha256: createHash("sha256").update(input).digest("hex") }));
const line = (type, data) => JSON.stringify({ type, data }) + "\n";
const started = line("runStarted", { engine: "v2" }) + line("metadata", { sessionId: "sess-1", contextUsagePercentage: 3 });
const finished = (over) => line("runFinished", { sessionId: "sess-1", status: "success", stopReason: "end_turn", finalText: "OK", finalTextTruncated: false, ...over });
switch (process.env.FAKE_KIRO_SCENARIO) {
  case "ok": process.stdout.write(started + finished({})); break;
  case "error": process.stdout.write(started + finished({ status: "error", stopReason: "error", finalText: "" })); process.stderr.write("Error: The monthly usage limit has been reached\n"); process.exitCode = 1; break;
  case "truncated": process.stdout.write(started + finished({ finalText: "The first part", finalTextTruncated: true })); break;
  case "logged-out": process.stdout.write("Not logged in. Set the KIRO_API_KEY environment variable or run kiro-cli login first.\n"); process.exitCode = 1; break;
  case "mentions-login": process.stdout.write(started + finished({ finalText: "Not logged in is the usual cause of this error" })); break;
  case "no-finish": process.stdout.write(started); break;
  case "error-plain": process.stdout.write(started + finished({ status: "error", stopReason: "error", finalText: "" })); break;
  case "error-limit-tail": process.stdout.write("agent work line\n".repeat(400) + finished({ status: "error", stopReason: "error", finalText: "" }) + "Error: The monthly usage limit has been reached\n"); break;
  case "error-limit-head": process.stdout.write("You've hit your limit · resets 3pm\n" + "agent work line\n".repeat(400) + finished({ status: "error", stopReason: "error", finalText: "" })); break;
  case "list": process.stdout.write(JSON.stringify({ models: [{ model_id: "auto", description: "Models chosen by task" }, { model_id: "claude-sonnet-5.5", description: "Claude Sonnet 5.5 model" }, { model_id: "kimi-k3", description: "Kimi K3 is a Kiro Excluded Model." }] })); break;
  case "hang": setInterval(() => {}, 1000); break;
  default: process.exitCode = 2;
}
});
`;

let fakeProgram: Promise<string> | undefined;
function fakeKiro(): Promise<string> {
  fakeProgram ??= (async () => {
    const dir = await mkdtemp(join(tmpdir(), "osa-kiro-fake-"));
    const path = join(dir, "fake-kiro.mjs");
    await writeFile(path, FAKE_KIRO, "utf8");
    return path;
  })();
  return fakeProgram;
}

interface FakeRecord {
  readonly argv: string[];
  readonly cwd: string;
  readonly entries: string[];
  readonly stdin: string;
  readonly stdinBytes: number;
  readonly stdinSha256: string;
}

async function runFake(inv: { readonly args: readonly string[]; readonly cwd: string; readonly stdin: string | null }, scenario: string, timeoutMs = 20_000): Promise<{ raw: RawInvocationResult; record: FakeRecord | null }> {
  const program = await fakeKiro();
  const recordPath = join(dirname(program), `${randomUUID()}.json`);
  const env: Record<string, string> = { FAKE_KIRO_SCENARIO: scenario, FAKE_KIRO_RECORD: recordPath };
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  const raw = await runProcess({ command: process.execPath, args: [program, ...inv.args], cwd: inv.cwd, env, stdin: inv.stdin, timeoutMs });
  const record = await readFile(recordPath, "utf8").then((t) => JSON.parse(t) as FakeRecord, () => null);
  return { raw, record };
}

/** A runner for the adapter's model listing that starts the fake (so the cwd and folder entries are recorded), and reads that record afterwards. */
function fakeListing(scenario: string): { run: (o: RunProcessOptions) => Promise<RawInvocationResult>; record: () => Promise<FakeRecord | null> } {
  let recordPath = "";
  const run = async (o: RunProcessOptions): Promise<RawInvocationResult> => {
    const program = await fakeKiro();
    recordPath = join(dirname(program), `${randomUUID()}.json`);
    const env: Record<string, string> = { FAKE_KIRO_SCENARIO: scenario, FAKE_KIRO_RECORD: recordPath };
    return runProcess({ ...o, command: process.execPath, args: [program, ...o.args], env });
  };
  return { run, record: () => readFile(recordPath, "utf8").then((t) => JSON.parse(t) as FakeRecord, () => null) };
}

function failureOf(outcome: { readonly failure: OsaError | null }): OsaError {
  assert.ok(outcome.failure !== null, "expected a failure");
  return outcome.failure;
}

function request(overrides: Partial<TurnRequest> = {}): TurnRequest {
  return { runId: "3fa85f64-5717-4562-b3fc-2c963f66afa6", phase: 1, turnIndex: 0, archetype: "executor", provider: "kiro-cli", tier: "high-volume-low-effort", modelOverride: null, repoDir: "/repo", specRef: { path: "PHASE_1_SPEC.md", sha256: "a".repeat(64) }, priorRecord: null, prompt: "do the work\n\"quoted\" 'x'", timeoutMs: 1_800_000, babyPrdPath: "a.md", contextPath: "b.md", expectedArtifactPath: null, chatLogId: "run", chatLogGitignored: true, ...overrides };
}

function textRequest(overrides: Partial<TextRequest> = {}): TextRequest {
  return { prompt: "PROMPT-TEXT", cwd: "/scratch", timeoutMs: 60_000, tier: "research-grade", webSearch: false, modelOverride: null, ...overrides };
}

const BUILD_TRUST = "--trust-tools=fs_read,fs_write,execute_bash";

test("KiroCliAdapter conforms", () => assertAdapterConformance(new KiroCliAdapter(), request()));

test("preflight reports the Kiro identity", async () => {
  assert.equal((await new KiroCliAdapter().preflight()).provider, "kiro-cli");
});

test("a build turn: headless v2, named build tools only, model and effort passed through, the prompt on stdin (not argv), run in the project folder", () => {
  const inv = new KiroCliAdapter("C:\\Tools\\kiro-cli.exe").buildInvocation(request({ modelOverride: "claude-sonnet-5.5" }));
  assert.equal(inv.command, "C:\\Tools\\kiro-cli.exe");
  assert.deepStrictEqual(inv.args, ["chat", "--no-interactive", "--agent-engine", "v2", BUILD_TRUST, "--model", "claude-sonnet-5.5", "--effort", "low", "--output-format", "stream-json"]);
  assert.equal(inv.cwd, "/repo");
  assert.equal(inv.stdin, "do the work\n\"quoted\" 'x'");
});

test("a build turn never trusts every tool, never adds a workspace-trust or agent flag, and omits --model when none is set", () => {
  const args = new KiroCliAdapter("kiro-cli").buildInvocation(request({ tier: "research-grade" })).args;
  assert.ok(!args.includes("--model"));
  assert.equal(args[args.indexOf("--effort") + 1], "high");
  for (const banned of ["--trust-all-tools", "-a", "--trust-workspace", "--agent", "--resume-id"]) assert.ok(!args.includes(banned), banned);
});

test("a text call: no tools trusted at all (--trust-tools=), headless v2, the model and effort passed through, the prompt on stdin (not argv)", () => {
  const inv = new KiroCliAdapter("kiro-cli").buildTextInvocation(textRequest({ modelOverride: "gpt-5.6-terra", cwd: "/scratch" }));
  assert.deepStrictEqual(inv.args, ["chat", "--no-interactive", "--agent-engine", "v2", "--trust-tools=", "--model", "gpt-5.6-terra", "--effort", "high", "--output-format", "stream-json"]);
  assert.equal(inv.stdin, "PROMPT-TEXT");
  assert.equal(inv.cwd, "/scratch");
  assert.ok(!inv.args.some((a) => a.includes("fs_write") || a.includes("execute_bash") || a.includes("web_")));
});

test("the prompt never reaches argv: a text call and a build turn send it on stdin, and the fake CLI receives it there", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-stdin-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const prompt = "PROMPT-MARKER-42 and the rest of it";
  const build = await runFake(adapter.buildInvocation(request({ repoDir: dir, prompt })), "ok");
  const text = await runFake(adapter.buildTextInvocation(textRequest({ cwd: dir, prompt })), "ok");
  for (const record of [build.record, text.record]) {
    assert.ok(record !== null, "the fake Kiro ran");
    assert.ok(!record.argv.some((a) => a.includes("PROMPT-MARKER-42")), "the prompt is not on argv");
    assert.equal(record.stdin, prompt);
  }
  await rm(dir, { recursive: true, force: true });
});

test("a 400,000-byte prompt reaches the fake CLI byte for byte, on stdin, for a build turn and a text call alike", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-big-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const unit = "research report line \u00e9 \u201cquoted\u201d %PATH% & | < > ^ \r\n";
  const prompt = unit.repeat(Math.ceil(400_000 / Buffer.byteLength(unit))) + "ZEBRA-7731";
  assert.ok(Buffer.byteLength(prompt) >= 400_000);
  const expectedHash = createHash("sha256").update(prompt, "utf8").digest("hex");
  const build = await runFake(adapter.buildInvocation(request({ repoDir: dir, prompt })), "ok");
  const text = await runFake(adapter.buildTextInvocation(textRequest({ cwd: dir, prompt })), "ok");
  for (const record of [build.record, text.record]) {
    assert.ok(record !== null, "the fake Kiro ran");
    assert.equal(record.stdinBytes, Buffer.byteLength(prompt));
    assert.equal(record.stdinSha256, expectedHash);
    assert.ok(!record.argv.some((a) => a.includes("ZEBRA-7731")), "the prompt is not on argv");
  }
  assert.equal(adapter.interpretResult(build.raw).ok, true);
  assert.equal(adapter.interpretTextResult(text.raw).text, "OK");
  await rm(dir, { recursive: true, force: true });
});

test("a prompt that starts with -- and holds quotes, newlines and Windows special characters arrives unchanged on stdin, never on argv", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-tricky-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const prompt = "--not-a-flag \"double\" 'single' `back` $HOME %PATH% !bang! ^caret & | < > \\ C:\\dir\\file.md\nsecond line\r\n\"--resume-id\" end";
  const build = await runFake(adapter.buildInvocation(request({ repoDir: dir, prompt })), "ok");
  const text = await runFake(adapter.buildTextInvocation(textRequest({ cwd: dir, prompt })), "ok");
  assert.equal(build.record?.stdin, prompt);
  assert.equal(text.record?.stdin, prompt);
  assert.deepStrictEqual(build.record?.argv, adapter.buildInvocation(request({ repoDir: dir, prompt })).args);
  assert.deepStrictEqual(text.record?.argv, adapter.buildTextInvocation(textRequest({ cwd: dir, prompt })).args);
  await rm(dir, { recursive: true, force: true });
});

test("resume: a reopen passes --resume-id <sessionId> before --output-format; a create (which Kiro cannot do under a chosen id) passes nothing", () => {
  const adapter = new KiroCliAdapter("kiro-cli");
  const reopened = adapter.buildInvocation(request({ session: { id: "sess-1", mode: "reopen" } })).args;
  const at = reopened.indexOf("--resume-id");
  assert.deepStrictEqual(reopened.slice(at, at + 2), ["--resume-id", "sess-1"]);
  assert.equal(reopened.at(-1), "stream-json");
  assert.ok(!adapter.buildInvocation(request({ session: { id: "sess-2", mode: "create" } })).args.includes("--resume-id"));
});

test("effort: every tier maps to a value Kiro accepts", () => {
  const adapter = new KiroCliAdapter("kiro-cli");
  assert.equal(adapter.resolveEffort("research-grade"), "high");
  assert.equal(adapter.resolveEffort("verification-grade"), "high");
  assert.equal(adapter.resolveEffort("high-volume-low-effort"), "low");
  assert.deepStrictEqual([...KIRO_EFFORT_VALUES], ["low", "medium", "high", "xhigh", "max"]);
});

test("parseKiroModelList: the ids Kiro lists, in order; its Excluded Models stay in the list, flagged kiroExcluded, with their description", () => {
  const json = JSON.stringify({
    models: [
      { model_id: "auto", model_name: "auto", description: "Models chosen by task" },
      { model_id: "kimi-k3", model_name: "kimi-k3", description: "Kimi K3 is a Kiro Excluded Model. For more info, see documentation." },
      { model_id: "claude-sonnet-5.5", model_name: "claude-sonnet-5.5", description: "Claude Sonnet 5.5 model" },
    ],
  });
  assert.deepStrictEqual(parseKiroModelList(json), [
    { id: "auto", description: "Models chosen by task", kiroExcluded: false },
    { id: "kimi-k3", description: "Kimi K3 is a Kiro Excluded Model. For more info, see documentation.", kiroExcluded: true },
    { id: "claude-sonnet-5.5", description: "Claude Sonnet 5.5 model", kiroExcluded: false },
  ]);
  assert.deepStrictEqual(parseKiroModelList("not json"), []);
  assert.deepStrictEqual(parseKiroModelList(JSON.stringify({ models: "x" })), []);
});

test("parseKiroModelList: a model whose description says Excluded Model is flagged even when OSA's own list does not name it", () => {
  const json = JSON.stringify({ models: [{ model_id: "some-new-model", description: "A new model. This is a Kiro Excluded Model." }] });
  assert.deepStrictEqual(parseKiroModelList(json).map((m) => [m.id, m.kiroExcluded]), [["some-new-model", true]]);
});

test("an explicitly named kimi-k3 is accepted: it reaches the CLI as --model in a build turn and in a text call", () => {
  const adapter = new KiroCliAdapter("kiro-cli");
  const build = adapter.buildInvocation(request({ modelOverride: "kimi-k3" })).args;
  assert.deepStrictEqual(build.slice(build.indexOf("--model"), build.indexOf("--model") + 2), ["--model", "kimi-k3"]);
  const text = adapter.buildTextInvocation(textRequest({ modelOverride: "kimi-k3" })).args;
  assert.deepStrictEqual(text.slice(text.indexOf("--model"), text.indexOf("--model") + 2), ["--model", "kimi-k3"]);
});

test("listModels: the list command runs in a NEW EMPTY temporary folder, never the project folder, and that folder is removed afterwards", async () => {
  const fake = fakeListing("list");
  const models = await new KiroCliAdapter("kiro-cli").listModels(fake.run);
  assert.deepStrictEqual(models.map((m) => [m.id, m.kiroExcluded]), [["auto", false], ["claude-sonnet-5.5", false], ["kimi-k3", true]]);
  const record = await fake.record();
  assert.ok(record !== null, "the fake Kiro ran");
  assert.deepStrictEqual(record.argv, ["chat", "--list-models", "-f", "json"]);
  assert.deepStrictEqual(record.entries, [], "the folder it ran in held nothing");
  assert.notEqual(resolve(record.cwd), resolve(process.cwd()), "not the project folder");
  assert.equal(existsSync(record.cwd), false, "the folder is removed afterwards");
});

test("listModels: a listing that exits non-zero, or lists no model, throws, and its folder is still removed", async () => {
  const failed = fakeListing("error");
  await assert.rejects(new KiroCliAdapter("kiro-cli").listModels(failed.run));
  const failedRecord = await failed.record();
  assert.ok(failedRecord !== null && !existsSync(failedRecord.cwd));
  await assert.rejects(new KiroCliAdapter("kiro-cli").listModels(fakeListing("ok").run), /no model/);
});

test("FAKE CLI, build turn: the argv the binary receives is the one built; it runs in the project folder; a success is ok", async () => {
  const repo = await realpath(await mkdtemp(join(tmpdir(), "osa-kiro-repo-")));
  await writeFile(join(repo, "README.md"), "# demo\n", "utf8");
  const adapter = new KiroCliAdapter("kiro-cli");
  const inv = adapter.buildInvocation(request({ repoDir: repo, modelOverride: "claude-haiku-5.5", tier: "research-grade" }));
  const { raw, record } = await runFake({ ...inv, cwd: repo }, "ok");
  assert.deepStrictEqual(record?.argv, [...inv.args]);
  assert.equal(record?.cwd, repo);
  assert.ok(record?.entries.includes("README.md"), "a build turn runs IN the project folder");
  assert.deepStrictEqual(adapter.interpretResult(raw), { ok: true, record: null, failure: null });
  await rm(repo, { recursive: true, force: true });
});

test("FAKE CLI, text call in an EMPTY folder: the reply is the final text; nothing in the folder is visible to the CLI", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "osa-kiro-scratch-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const inv = adapter.buildTextInvocation(textRequest({ cwd: scratch }));
  const { raw, record } = await runFake(inv, "ok");
  assert.deepStrictEqual(record?.entries, []);
  assert.equal(adapter.interpretTextResult(raw).text, "OK");
  await rm(scratch, { recursive: true, force: true });
});

test("FAKE CLI: a run that finished with a status other than success is a failed turn, with the status in the message and details", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-run-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const { raw } = await runFake(adapter.buildInvocation(request({ repoDir: dir })), "error");
  const outcome = adapter.interpretResult(raw);
  assert.equal(outcome.ok, false);
  assert.match(failureOf(outcome).message, /status error/);
  assert.equal(failureOf(outcome).details["status"], "error");
  await rm(dir, { recursive: true, force: true });
});

test("FAKE CLI: a truncated final text is unusable, for a build turn and a text call alike", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-trunc-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const { raw: build } = await runFake(adapter.buildInvocation(request({ repoDir: dir })), "truncated");
  assert.equal(adapter.interpretResult(build).ok, false);
  assert.match(failureOf(adapter.interpretResult(build)).message, /truncated/);
  const { raw: text } = await runFake(adapter.buildTextInvocation(textRequest({ cwd: dir })), "truncated");
  const reply = adapter.interpretTextResult(text);
  assert.equal(reply.ok, false);
  assert.equal(reply.text, null, "the partial text is never handed on as an answer");
  await rm(dir, { recursive: true, force: true });
});

test("FAKE CLI: a run that ends with an error status on a clean exit, with a usage-limit message in the last 600 characters of stdout, is a rate_limit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-tail-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const { raw } = await runFake(adapter.buildInvocation(request({ repoDir: dir })), "error-limit-tail");
  const outcome = adapter.interpretResult(raw);
  assert.equal(outcome.ok, false);
  assert.equal(labelFailure("kiro-cli", failureOf(outcome), raw).details["failureKind"], "rate_limit");
  await rm(dir, { recursive: true, force: true });
});

test("FAKE CLI: a run that ends with an error status on a clean exit, with an ordinary error and no limit wording, stays malformed_output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-plain-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const { raw } = await runFake(adapter.buildInvocation(request({ repoDir: dir })), "error-plain");
  const outcome = adapter.interpretResult(raw);
  assert.equal(labelFailure("kiro-cli", failureOf(outcome), raw).details["failureKind"], "malformed_output");
  await rm(dir, { recursive: true, force: true });
});

test("FAKE CLI: a usage-limit message only at the start of a long stdout (beyond the last 600 characters) is not a rate_limit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-head-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const { raw } = await runFake(adapter.buildInvocation(request({ repoDir: dir })), "error-limit-head");
  const outcome = adapter.interpretResult(raw);
  assert.equal(labelFailure("kiro-cli", failureOf(outcome), raw).details["failureKind"], "malformed_output");
  await rm(dir, { recursive: true, force: true });
});

test("FAKE CLI: a failed turn and a failed text call each say which one it was", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-kind-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const { raw: build } = await runFake(adapter.buildInvocation(request({ repoDir: dir })), "truncated");
  assert.match(failureOf(adapter.interpretResult(build)).message, /build turn/);
  const { raw: text } = await runFake(adapter.buildTextInvocation(textRequest({ cwd: dir })), "truncated");
  assert.match(failureOf(adapter.interpretTextResult(text)).message, /text call/);
  await rm(dir, { recursive: true, force: true });
});

test("FAKE CLI: not logged in is reported as a sign-in failure and labelled auth", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-auth-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const { raw } = await runFake(adapter.buildTextInvocation(textRequest({ cwd: dir })), "logged-out");
  const outcome = adapter.interpretTextResult(raw);
  assert.equal(outcome.ok, false);
  assert.match(failureOf(outcome).message, /not signed in/);
  assert.equal(labelFailure("kiro-cli", failureOf(outcome), raw).details["failureKind"], "auth");
  await rm(dir, { recursive: true, force: true });
});

test("FAKE CLI: a successful reply that merely mentions not being logged in is still a success", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-mention-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const { raw } = await runFake(adapter.buildTextInvocation(textRequest({ cwd: dir })), "mentions-login");
  assert.equal(adapter.interpretTextResult(raw).text, "Not logged in is the usual cause of this error");
  await rm(dir, { recursive: true, force: true });
});

test("FAKE CLI: a clean exit with no runFinished event is a failed turn, never a silent success", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-nofinish-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const { raw } = await runFake(adapter.buildInvocation(request({ repoDir: dir })), "no-finish");
  const outcome = adapter.interpretResult(raw);
  assert.equal(outcome.ok, false);
  assert.match(failureOf(outcome).message, /no runFinished/);
  await rm(dir, { recursive: true, force: true });
});

test("FAKE CLI: a run that outlives its time limit is a turn timeout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-hang-"));
  const adapter = new KiroCliAdapter("kiro-cli");
  const { raw } = await runFake(adapter.buildInvocation(request({ repoDir: dir })), "hang", 1_500);
  assert.equal(raw.timedOut, true);
  assert.equal(failureOf(adapter.interpretResult(raw)).code, "TURN_TIMEOUT");
  await rm(dir, { recursive: true, force: true });
});

test("a missing binary is labelled cli_missing, not auth or a rate limit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-kiro-missing-"));
  const adapter = new KiroCliAdapter(join(dir, "no-such-dir", "kiro-cli"));
  const inv = adapter.buildTextInvocation(textRequest({ cwd: dir }));
  const raw = await runProcess({ command: inv.command, args: inv.args, cwd: inv.cwd, timeoutMs: 10_000 });
  const outcome = adapter.interpretTextResult(raw);
  assert.equal(outcome.ok, false);
  assert.equal(labelFailure("kiro-cli", failureOf(outcome), raw).details["failureKind"], "cli_missing");
  await rm(dir, { recursive: true, force: true });
});
