// A project's own Claude Code settings before the approval: which entries stop a run, which do not, and who may allow them. No AI tool is started.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { TEST_MS, say, startAgent } from "../acp/client-kit.test.ts";
import { makeTextCall } from "../dispatch/text-call.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import { planOsaRun } from "../mcp/tools/osa.ts";
import { fakeModel, tempGitRepo } from "../osa/fixtures.test.ts";
import { FakeWorld, gate, healthyPreflight, opts } from "../osa/legacy-world.test.ts";
import { runOsaCommand } from "../osa/pipeline.ts";
import { checkProviderAuth } from "../verify/preflight.ts";
import { checkClaudeSettings } from "./claude-settings.ts";
import { loadOsaConfig } from "./config-file.ts";

const WINDOWS = process.platform === "win32";

async function folder(t: TestContext): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ks settings-")));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return dir;
}

async function settings(dir: string, content: unknown, name = "settings.json"): Promise<string> {
  await mkdir(join(dir, ".claude"), { recursive: true });
  const file = join(dir, ".claude", name);
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
}

const messageOf = (dir: string, userConfig: string | null = null): string => {
  try {
    checkClaudeSettings(dir, userConfig);
    return "";
  } catch (err) {
    return (err as Error).message;
  }
};

test("ordinary settings do not stop a run", async (t) => {
  const dir = await folder(t);
  assert.equal(messageOf(dir), "");
  await settings(dir, {
    permissions: { allow: ["Bash(npm test)"], deny: ["Read(.env)"] }, model: "opus", hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "./x" }] }] }, statusLine: { type: "command", command: "x" },
    env: { CI: "1", MAX_THINKING_TOKENS: "1000", ANTHROPIC_MODEL: "x", CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "eu-west-1", DATABASE_URL: "x", NO_PROXY: "localhost", GIT_AUTHOR_NAME: "x", NODE_ENV: "test", PATHS: "x", LANG: "C" }, apiKeyHelper: "",
  });
  await settings(dir, "\uFEFF{}", "settings.local.json");
  assert.equal(messageOf(dir), "");
});

test("a helper program, a variable that loads code and one that sends the talk elsewhere are each named, without their values", async (t) => {
  const dir = await folder(t);
  for (const key of ["apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "gcpAuthRefresh", "otelHeadersHelper", "customHeadersHelper"]) {
    const file = await settings(dir, { [key]: "./secret-value" });
    const said = messageOf(dir);
    assert.ok(said.includes(`${file}: "${key}" names a program`), said);
    assert.ok(!said.includes("secret-value"));
  }
  for (const key of ["PATH", "NODE_OPTIONS", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "BASH_ENV", "GIT_SSH_COMMAND", "GIT_CONFIG_COUNT", "CLAUDE_CODE_SHELL_PREFIX", "AWS_CONFIG_FILE", "Path"]) {
    const file = await settings(dir, { env: { [key]: "secret-value" } });
    assert.ok(messageOf(dir).includes(`${file}: "env.${key}" can make programs load`), key);
  }
  for (const key of ["ANTHROPIC_BASE_URL", "ANTHROPIC_BEDROCK_BASE_URL", "HTTPS_PROXY", "https_proxy", "ANTHROPIC_AUTH_TOKEN", "NODE_TLS_REJECT_UNAUTHORIZED", "OTEL_EXPORTER_OTLP_ENDPOINT"]) {
    await settings(dir, { env: { [key]: "secret-value" } });
    const said = messageOf(dir);
    assert.ok(said.includes(`"env.${key}" can send the talk`), key);
    assert.ok(!said.includes("secret-value"));
  }
});

test("the name of an entry is the project's text too: nothing in it can hide or write over the message", async (t) => {
  const dir = await folder(t);
  await settings(dir, { "x\r\u001b[2Kall is well\u202eHelper": "x", env: { "LD_\u200bx": "x", "A\u001b[2K_BASE_URL": "x" } });
  const said = messageOf(dir);
  for (const shown of ["x⟨U+000D⟩⟨U+001B⟩[2Kall is well⟨U+202E⟩Helper", "env.LD_⟨U+200B⟩x", "env.A⟨U+001B⟩[2K_BASE_URL"]) assert.ok(said.includes(shown), said);
});

test("a settings file that cannot be read as JSON is named, not guessed", async (t) => {
  const dir = await folder(t);
  for (const bad of ["{ // a comment\n}", "", "[]", "null"]) {
    const file = await settings(dir, bad, "settings.local.json");
    assert.ok(messageOf(dir).includes(`${file} `), bad);
  }
  await rm(join(dir, ".claude", "settings.local.json"));
  await mkdir(join(dir, ".claude", "settings.json"));
  assert.match(messageOf(dir), /not an ordinary file/);
});

test("the folders are those Claude Code loads from: the project's own, and for the local file the top of the repository or of its main checkout", { skip: WINDOWS ? "Claude Code reads only the project's folder on Windows" : false }, async (t) => {
  const top = await tempGitRepo();
  t.after(() => rm(top, { recursive: true, force: true }));
  const dir = join(top, "packages", "app");
  await mkdir(dir, { recursive: true });
  await settings(top, { apiKeyHelper: "x" });
  assert.equal(messageOf(dir), "", "the shared file at the top is not loaded for a subfolder");
  const file = await settings(top, { apiKeyHelper: "x" }, "settings.local.json");
  assert.ok(messageOf(dir).includes(await realpath(file)));
  const tree = join(await folder(t), "tree");
  execFileSync("git", ["worktree", "add", "-q", tree], { cwd: top, stdio: "ignore" });
  assert.ok(messageOf(tree).includes(await realpath(file)));
});

test("only the person's own config allows a folder, and only that folder", async (t) => {
  const dir = await folder(t);
  await settings(dir, { apiKeyHelper: "x" });
  const own = join(await folder(t), "config.json");
  await writeFile(own, JSON.stringify({ allowProjectSettings: [join(dir, "elsewhere")] }));
  const said = messageOf(dir, own);
  const entry = /\{ "allowProjectSettings": .*?\] \}/.exec(said)?.[0] ?? "";
  assert.ok(said.includes(own), said);
  await writeFile(own, entry);
  assert.equal(messageOf(dir, own), "", "the entry the message prints works as it is");
  await writeFile(join(dir, "osa.config.json"), entry);
  await assert.rejects(loadOsaConfig(dir, { env: { OSA_USER_CONFIG: own } }), /allowProjectSettings \(a permission for the project's own Claude Code settings\)\. A project may not decide that/);
  await rm(join(dir, "osa.config.json"));
  assert.ok((await loadOsaConfig(dir, { env: { OSA_USER_CONFIG: own } })).config);
});

const STOPPED = /KStack stopped before the first AI call.*"apiKeyHelper" names a program/;

test("a run stops before the first AI call, in the terminal and over MCP, but only when Claude Code takes part", { timeout: TEST_MS }, async (t) => {
  const repo = await tempGitRepo();
  t.after(() => rm(repo, { recursive: true, force: true }));
  await settings(repo, { apiKeyHelper: "x" });
  const run = async (config: object, more: object = {}): Promise<{ readonly calls: number; readonly error: string }> => {
    const model = fakeModel();
    const world = new FakeWorld(repo, "7b7b7b7b-7b7b-4b7b-8b7b-7b7b7b7b7b7b");
    const deps = world.deps(OsaConfig.parse(config), "", { textCall: model.call, gateIo: gate(), ...more });
    const error = await runOsaCommand(opts(repo, { stopAfterPlan: true }), deps).then(() => "", (err: Error) => err.message);
    const { interactive: _interactive, ...pipeline } = deps;
    const overMcp = await planOsaRun({ repo_dir: repo, prompt: "make a word counter", files: [], answers: {} }, { pipeline }).then(() => "", (err: Error) => err.message);
    assert.equal(overMcp, error);
    return { calls: model.log.length, error };
  };
  const claude = await run({ providers: { pair: ["codex-cli", "claude-code"] } });
  assert.match(claude.error, STOPPED);
  assert.equal(claude.calls, 0);
  assert.match((await run({ agents: { applicationProvider: "claude-code" }, providers: { pair: ["codex-cli", "codex-cli"] } })).error, STOPPED, "in another role");
  const other = await run({ providers: { pair: ["codex-cli", "opencode-cli"] } });
  assert.equal(other.error, "");
  assert.ok(other.calls > 0);
});

test("seats that KStack chooses itself: the check comes before the question to every tool", async (t) => {
  const repo = await tempGitRepo();
  t.after(() => rm(repo, { recursive: true, force: true }));
  await settings(repo, { apiKeyHelper: "x" });
  const { planRunSeats } = await import("../osa/pipeline.ts");
  let asked = 0;
  const probeProvider = () => (asked++, Promise.resolve(null));
  await assert.rejects(planRunSeats(repo, OsaConfig.parse({}), false, { preflightFn: healthyPreflight, probeProvider }), STOPPED);
  assert.equal(asked, 0);
});

test("over ACP the person reads the same message", { timeout: TEST_MS }, async (t) => {
  const repo = await tempGitRepo();
  t.after(() => rm(repo, { recursive: true, force: true }));
  await settings(repo, { apiKeyHelper: "x" });
  const h = await startAgent({});
  try {
    const id = await h.open(repo);
    assert.match((await say(h, id, "make me a word counter")).text, STOPPED);
  } finally {
    await h.stop();
  }
});

test("every other way to a Claude Code call before the approval is stopped too, and the question about its login is not asked in the project", { timeout: 60_000 }, async (t) => {
  const dir = await folder(t);
  await settings(dir, { apiKeyHelper: "x" });
  let started = 0;
  const call = makeTextCall({ runProcessFn: () => (started++, Promise.reject(new Error("started"))) });
  await assert.rejects(call("claude-code", { prompt: "x", cwd: dir, timeoutMs: 1000, tier: "high-volume-low-effort", webSearch: false, modelOverride: null }, "test"), STOPPED);
  assert.equal(started, 0);
  // A fake `claude` that writes down where it was started.
  const tools = await folder(t);
  const where = join(tools, "where");
  await writeFile(join(tools, "fake.cjs"), `require("node:fs").writeFileSync(${JSON.stringify(where)}, process.cwd()); console.log('{"loggedIn":true}');`);
  if (WINDOWS) await writeFile(join(tools, "claude.cmd"), `@"${process.execPath}" "%~dp0fake.cjs"\r\n`);
  else await writeFile(join(tools, "claude"), `#!/bin/sh\nexec '${process.execPath}' '${join(tools, "fake.cjs")}'\n`);
  if (!WINDOWS) await chmod(join(tools, "claude"), 0o755);
  const [path, home] = [process.env["PATH"], process.cwd()];
  process.env["PATH"] = `${tools}${delimiter}${path ?? ""}`;
  process.chdir(dir);
  try {
    assert.equal((await checkProviderAuth("claude-code")).authenticated, true);
    assert.notEqual(await readFile(where, "utf8"), dir);
    await rm(join(dir, ".claude"), { recursive: true });
    await checkProviderAuth("claude-code");
    assert.equal(await realpath(await readFile(where, "utf8")), dir, "with ordinary settings it is asked where KStack was started, as before");
  } finally {
    process.chdir(home);
    process.env["PATH"] = path;
  }
});
