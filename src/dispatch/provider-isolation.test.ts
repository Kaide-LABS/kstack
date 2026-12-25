// Suite 5/2 regression: a Codex call made by OSA must not inherit the OPERATOR's personal tool plugins. Live-verified on this machine:
// with `web_search="disabled"` a Codex call still looked up a GitHub star count, because the `apps` feature exposes a `codex_apps`
// connector with a web-search tool outside that setting, and the operator's own `node_repl` MCP server (a browser/JS runtime that runs
// outside the read-only sandbox) was loaded too. An OSA "no web" call has to be genuinely offline.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { ClaudeCodeAdapter } from "../adapters/claude-code.ts";
import { runProcess } from "../util/exec.ts";
import { claudePersonalMemoryExcludes, codexIsolationArgs, isolateInvocation, parseMcpServerNames, readCodexMcpServerNames } from "./provider-isolation.ts";
import { makeTextCall } from "./text-call.ts";
import type { RawInvocationResult, TurnRequest } from "../domain/run.ts";
import type { Invocation } from "../ports/provider-adapter.ts";
import type { TextRequest } from "../ports/text-provider.ts";

const TOML = [
  'model = "gpt-5.5"',
  "[features]",
  "js_repl = false",
  "[mcp_servers.node_repl]",
  "args = []",
  "[mcp_servers.node_repl.env]",
  'CODEX_HOME = "x"',
  "  [mcp_servers.figma]  ",
  'url = "https://example.test/mcp"',
  '[mcp_servers."has space"]',
  "[mcp_servers.a.b]",
  "[projects.'c:\\x']",
].join("\n");

test("parseMcpServerNames: top-level server tables only -- not their sub-tables, quoted or dotted names, or other sections", () => {
  assert.deepEqual(parseMcpServerNames(TOML), ["node_repl", "figma"]);
  assert.deepEqual(parseMcpServerNames(""), []);
  assert.deepEqual(parseMcpServerNames("[mcp_servers.x]\n[mcp_servers.x]\n"), ["x"], "duplicates collapse");
});

test("codexIsolationArgs: disables the apps feature and every named MCP server", () => {
  assert.deepEqual(codexIsolationArgs(["node_repl", "figma"]), ["--disable", "apps", "-c", "mcp_servers.node_repl.enabled=false", "-c", "mcp_servers.figma.enabled=false"]);
  assert.deepEqual(codexIsolationArgs([]), ["--disable", "apps"]);
});

test("readCodexMcpServerNames reads $CODEX_HOME/config.toml; a missing file means no servers", async () => {
  const home = await mkdtemp(`${tmpdir()}/osa-codex-home-`);
  await writeFile(`${home}/config.toml`, TOML, "utf8");
  assert.deepEqual(await readCodexMcpServerNames({ CODEX_HOME: home }), ["node_repl", "figma"]);
  assert.deepEqual(await readCodexMcpServerNames({ CODEX_HOME: `${home}/nope` }), []);
});

test("isolateInvocation inserts the isolation right after `exec` for Codex, leaves every other provider and non-exec invocation alone", async () => {
  const home = await mkdtemp(`${tmpdir()}/osa-codex-home-`);
  await writeFile(`${home}/config.toml`, TOML, "utf8");
  const inv: Invocation = { command: "codex", args: ["exec", "-c", 'approval_policy="never"', "--json", "-"], env: {}, cwd: "/r", stdin: "p" };
  const out = await isolateInvocation("codex-cli", inv, { CODEX_HOME: home });
  assert.deepEqual(out.args.slice(0, 7), ["exec", "--disable", "apps", "-c", "mcp_servers.node_repl.enabled=false", "-c", "mcp_servers.figma.enabled=false"]);
  assert.deepEqual(out.args.slice(7), ["-c", 'approval_policy="never"', "--json", "-"], "the original arguments follow, untouched and in order");
  for (const other of ["antigravity-cli", "opencode-cli", "copilot-cli"] as const) assert.deepEqual(await isolateInvocation(other, inv, { CODEX_HOME: home }), inv);
  const odd = { ...inv, args: ["login", "status"] };
  assert.deepEqual(await isolateInvocation("codex-cli", odd, { CODEX_HOME: home }), odd);
});

test("makeTextCall applies the isolation to a Codex call (web or not) and not to a Claude call", async () => {
  const home = await mkdtemp(`${tmpdir()}/osa-codex-home-`);
  await writeFile(`${home}/config.toml`, TOML, "utf8");
  const saved = process.env["CODEX_HOME"];
  process.env["CODEX_HOME"] = home;
  try {
    const seen: string[][] = [];
    const raw = (stdout: string): RawInvocationResult => ({ exitCode: 0, signal: null, stdout, stderr: "", durationMs: 1, timedOut: false });
    const call = makeTextCall({
      runProcessFn: (o) => {
        seen.push([o.command, ...o.args]);
        return Promise.resolve(raw(o.command === "codex" ? JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "ok" } }) : JSON.stringify({ type: "result", result: "ok" })));
      },
    });
    const base = { prompt: "P", cwd: process.cwd(), timeoutMs: 1000, tier: "research-grade" as const, modelOverride: null };
    await call("codex-cli", { ...base, webSearch: false }, "spec");
    await call("codex-cli", { ...base, webSearch: true }, "research-crosscheck");
    await call("claude-code", { ...base, webSearch: false }, "spec");
    for (const line of seen.filter((l) => l[0] === "codex")) {
      assert.deepEqual(line.slice(1, 4), ["exec", "--disable", "apps"], line.join(" "));
      assert.ok(line.includes("mcp_servers.node_repl.enabled=false") && line.includes("mcp_servers.figma.enabled=false"));
    }
    const offline = seen.filter((l) => l[0] === "codex")[0] as string[];
    const online = seen.filter((l) => l[0] === "codex")[1] as string[];
    assert.ok(offline.includes('web_search="disabled"') && !offline.includes('web_search="live"'));
    assert.ok(online.includes('web_search="live"'));
    assert.ok(!(seen.find((l) => l[0] === "claude") as string[]).includes("--disable"));
  } finally {
    if (saved === undefined) delete process.env["CODEX_HOME"];
    else process.env["CODEX_HOME"] = saved;
  }
});

// ---- Claude Code: the operator's personal memory must not reach an OSA-run agent ---------------------------------------------------
// Live-verified (claude 2.1.211, `/context` lists the memory files a headless turn loads): with `--setting-sources project`, the operator's
// `<home>/.claude/CLAUDE.md` still loads whenever the project sits under the home directory (Claude Code reads `<ancestor>/.claude/CLAUDE.md`
// and `<ancestor>/.claude/rules/*.md` for every ancestor of the working directory), and it did so even with CLAUDE_CONFIG_DIR pointing
// elsewhere. A rule there ("when I paste a handoff, give a diagnosis") derailed an executor turn that nobody could answer.

const SESSION_UUID = "0f8e2c1a-7b3d-4e5f-9a6b-1c2d3e4f5a6b";
const HOME = "C:\\Users\\Op";
const SETTINGS_DIR = `${tmpdir()}/osa-iso-settings-test`;
const WHERE = { home: HOME, settingsDir: SETTINGS_DIR };
const HOME_EXCLUDES = ["C:/Users/Op/.claude/CLAUDE.md", "C:/Users/Op/.claude/rules/**"];

function turnRequest(overrides: Partial<TurnRequest> = {}): TurnRequest {
  return {
    runId: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    phase: 1,
    turnIndex: 0,
    archetype: "executor",
    provider: "claude-code",
    tier: "high-volume-low-effort",
    modelOverride: null,
    repoDir: "/repo",
    specRef: { path: "PHASE_2_SPEC.md", sha256: "c".repeat(64) },
    priorRecord: null,
    prompt: "Implement it. Handoff: ...",
    timeoutMs: 1_800_000,
    babyPrdPath: ".claude/loopr/baby_prd.md",
    contextPath: ".claude/loopr/context.md",
    expectedArtifactPath: null,
    chatLogId: "run-1",
    chatLogGitignored: true,
    ...overrides,
  };
}

function textRequest(overrides: Partial<TextRequest> = {}): TextRequest {
  return { prompt: "P", cwd: "/repo", timeoutMs: 1000, tier: "research-grade", modelOverride: null, webSearch: false, ...overrides };
}

/** The settings the invocation points at: `--settings <file>`, never inline JSON (see provider-isolation.ts for why). */
function settingsOf(args: readonly string[]): { claudeMdExcludes: string[]; disableAllHooks?: boolean } {
  const at = args.indexOf("--settings");
  assert.ok(at >= 0, `no --settings in ${args.join(" ")}`);
  const file = args[at + 1] as string;
  assert.ok(!file.trim().startsWith("{"), "the settings must be a file path, not inline JSON");
  return JSON.parse(readFileSync(file, "utf8")) as { claudeMdExcludes: string[]; disableAllHooks?: boolean };
}

test("claude-code build turn: --settings excludes the operator's memory files by absolute forward-slash path, auto-memory is off, project files are not excluded", async () => {
  const base = new ClaudeCodeAdapter().buildInvocation(turnRequest());
  const out = await isolateInvocation("claude-code", base, {}, WHERE);
  assert.deepEqual(settingsOf(out.args), { claudeMdExcludes: HOME_EXCLUDES });
  assert.equal(out.env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"], "1");
  assert.deepEqual(out.args.slice(0, base.args.length), base.args, "every original argument stays, in order");
  assert.ok(!out.args.includes("--bare") && !out.args.includes("--safe-mode"));
  assert.equal(out.args[out.args.indexOf("--setting-sources") + 1], "project");
  for (const e of settingsOf(out.args).claudeMdExcludes) assert.ok(/^[A-Za-z]:\//.test(e) && !e.includes("\\") && !e.includes("~"), e);
  assert.equal(out.command, base.command);
  assert.equal(out.cwd, base.cwd);
  assert.equal(out.stdin, base.stdin);
});

test("claude-code text call: the same exclusion and env var, for a repository-reading call, a web call and an execute call", async () => {
  const adapter = new ClaudeCodeAdapter();
  for (const req of [textRequest(), textRequest({ webSearch: true }), textRequest({ execute: true })]) {
    const base = adapter.buildTextInvocation(req);
    const out = await isolateInvocation("claude-code", base, {}, WHERE);
    assert.deepEqual(settingsOf(out.args).claudeMdExcludes, HOME_EXCLUDES);
    assert.equal(out.env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"], "1");
    assert.deepEqual(out.args.slice(0, base.args.length), base.args);
  }
});

test("claude-code: CLAUDE_CONFIG_DIR is respected when set and non-empty (backslashes and a trailing slash become clean forward slashes); empty or unset means <home>/.claude", async () => {
  const inv = new ClaudeCodeAdapter().buildInvocation(turnRequest());
  const excludes = async (env: Record<string, string | undefined>): Promise<string[]> => settingsOf((await isolateInvocation("claude-code", inv, env, WHERE)).args).claudeMdExcludes;
  assert.deepEqual(await excludes({ CLAUDE_CONFIG_DIR: "D:\\Cfg Dir\\claude\\" }), ["D:/Cfg Dir/claude/CLAUDE.md", ...HOME_EXCLUDES]);
  assert.deepEqual(await excludes({ CLAUDE_CONFIG_DIR: "/srv/cfg" }), ["/srv/cfg/CLAUDE.md", ...HOME_EXCLUDES]);
  assert.deepEqual(await excludes({ CLAUDE_CONFIG_DIR: "" }), HOME_EXCLUDES);
  assert.deepEqual(await excludes({}), HOME_EXCLUDES);
  assert.deepEqual(await excludes({ CLAUDE_CONFIG_DIR: "C:/Users/Op/.claude" }), HOME_EXCLUDES, "no duplicates when they coincide");
});

test("claude-code: the resume / session arguments survive untouched", async () => {
  for (const mode of ["create", "reopen"] as const) {
    const base = new ClaudeCodeAdapter().buildInvocation(turnRequest({ modelOverride: "m", session: { id: SESSION_UUID, mode } }));
    const flag = mode === "create" ? "--session-id" : "--resume";
    const out = await isolateInvocation("claude-code", base, {}, WHERE);
    assert.equal(out.args[out.args.indexOf(flag) + 1], SESSION_UUID);
    assert.equal(out.args.filter((a) => a === flag).length, 1);
    assert.deepEqual(out.args.slice(0, base.args.length), base.args);
    assert.equal(out.args.length, base.args.length + 2, "exactly one --settings pair was added");
  }
});

test("claude-code: the invocation's own env entries are kept and the input invocation is not mutated", async () => {
  const base: Invocation = { ...new ClaudeCodeAdapter().buildInvocation(turnRequest()), env: { KEEP: "1" } };
  const snapshot = JSON.stringify(base);
  const out = await isolateInvocation("claude-code", base, {}, WHERE);
  assert.deepEqual(out.env, { KEEP: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });
  assert.equal(JSON.stringify(base), snapshot);
});

test("claude-code: an invocation that already carries --settings is never silently replaced -- isolation refuses loudly instead", async () => {
  const base = new ClaudeCodeAdapter().buildInvocation(turnRequest());
  for (const mine of [["--settings", "{}"], ["--settings=./x.json"]]) {
    const inv = { ...base, args: [...base.args, ...mine] };
    await assert.rejects(isolateInvocation("claude-code", inv, {}, WHERE), /--settings/);
  }
});

test("providers other than Claude Code and Codex come back exactly as given; Codex gets no Claude switch and no env change", async () => {
  const inv: Invocation = { command: "x", args: ["run", "--settings", "{}"], env: { A: "1" }, cwd: "/r", stdin: "p" };
  for (const p of ["antigravity-cli", "opencode-cli", "copilot-cli"] as const) assert.deepEqual(await isolateInvocation(p, inv, { CLAUDE_CONFIG_DIR: "/c" }, WHERE), inv);
  const codex: Invocation = { command: "codex", args: ["exec", "--json", "-"], env: {}, cwd: "/r", stdin: "p" };
  const out = await isolateInvocation("codex-cli", codex, { CODEX_HOME: `${tmpdir()}/osa-no-such-codex-home`, CLAUDE_CONFIG_DIR: "/c" }, WHERE);
  assert.deepEqual(out, { ...codex, args: ["exec", "--disable", "apps", "--json", "-"] });
});

test("makeTextCall sends the exclusion in the args and the env var in the environment of a Claude call, and neither to a Codex call", async () => {
  const seen: { command: string; args: readonly string[]; env: Readonly<Record<string, string>> | undefined }[] = [];
  const call = makeTextCall({
    runProcessFn: (o) => {
      seen.push({ command: o.command, args: o.args, env: o.env });
      const stdout = o.command === "codex" ? JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "ok" } }) : JSON.stringify({ type: "result", result: "ok" });
      return Promise.resolve({ exitCode: 0, signal: null, stdout, stderr: "", durationMs: 1, timedOut: false });
    },
  });
  const base = { prompt: "P", cwd: process.cwd(), timeoutMs: 1000, tier: "research-grade" as const, modelOverride: null, webSearch: false };
  await call("claude-code", base, "spec");
  await call("codex-cli", base, "spec");
  const claude = seen.find((s) => s.command === "claude");
  const codex = seen.find((s) => s.command === "codex");
  assert.ok(claude !== undefined && codex !== undefined);
  assert.ok(settingsOf(claude.args).claudeMdExcludes.length >= 2);
  // A text call is made before the approval too, so the hooks of a project's .claude/settings.json are off; a build turn (test above) keeps them.
  assert.equal(settingsOf(claude.args).disableAllHooks, true);
  assert.equal(claude.env?.["CLAUDE_CODE_DISABLE_AUTO_MEMORY"], "1");
  assert.ok(!codex.args.includes("--settings"));
  assert.equal(codex.env?.["CLAUDE_CODE_DISABLE_AUTO_MEMORY"], undefined);
});

test("claude-code: the settings file is content-addressed, written once, leaves no temp files, and a different exclusion set gets a different file", async () => {
  const dir = await mkdtemp(`${tmpdir()}/osa-iso-files-`);
  try {
    const inv = new ClaudeCodeAdapter().buildInvocation(turnRequest());
    const a = await isolateInvocation("claude-code", inv, {}, { home: HOME, settingsDir: dir });
    const b = await isolateInvocation("claude-code", inv, {}, { home: HOME, settingsDir: dir });
    const c = await isolateInvocation("claude-code", inv, { CLAUDE_CONFIG_DIR: "D:/Other" }, { home: HOME, settingsDir: dir });
    const file = (i: Invocation): string => i.args[i.args.indexOf("--settings") + 1] as string;
    assert.equal(file(a), file(b));
    assert.notEqual(file(a), file(c));
    assert.deepEqual((await readdir(dir)).sort(), [file(a), file(c)].map((f) => basename(f)).sort(), "exactly the two settings files, no temp leftovers");
    assert.equal(readFileSync(file(a), "utf8"), JSON.stringify({ claudeMdExcludes: HOME_EXCLUDES }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test(
  "WINDOWS: the claude-code invocation (with its --settings path) reaches a program behind a `%*`-forwarding .cmd shim, relaunched through cmd.exe by runProcess, as exactly the same argument strings -- and the settings file it names is intact",
  { skip: process.platform !== "win32" },
  async () => {
    const dir = await mkdtemp(`${tmpdir()}/osa-iso-shim-`);
    const originalPath = process.env["PATH"];
    try {
      const echoArgs = join(dir, "echoargs.js");
      await writeFile(echoArgs, "console.log(JSON.stringify(process.argv.slice(2)));\n");
      // The shape of npm's claude.cmd shim: it forwards the raw command tail with %*. A bare command name makes the first spawn fail ENOENT, which arms the cmd.exe relaunch.
      await writeFile(join(dir, "osaisofakecli.cmd"), `@ECHO off\r\n"${process.execPath}" "${echoArgs}" %*\r\n`);
      process.env["PATH"] = `${dir}${delimiter}${originalPath ?? ""}`;
      const cases: [string, string, string | undefined][] = [
        ["C:\Users\Op", join(dir, "plain"), undefined],
        ["C:\Users\Op Name (work)", join(dir, "with space (x)"), "D:\Cfg Dir\claude"],
        ["C:\Users\O'Brien & Co", join(dir, "a & b ^ c"), "C:\Program Files (x86)\cfg^dir\\"],
      ];
      for (const [home, settingsDir, cfg] of cases) {
        const base = new ClaudeCodeAdapter().buildInvocation(turnRequest({ session: { id: SESSION_UUID, mode: "reopen" } }));
        const inv = await isolateInvocation("claude-code", base, cfg === undefined ? {} : { CLAUDE_CONFIG_DIR: cfg }, { home, settingsDir });
        const raw = await runProcess({ command: "osaisofakecli", args: inv.args, cwd: dir, timeoutMs: 30_000 });
        assert.equal(raw.exitCode, 0, raw.stderr);
        const received = JSON.parse(raw.stdout.trim()) as string[];
        assert.deepEqual(received, [...inv.args], `argv changed in transit for home=${home} config=${String(cfg)}`);
        const at = inv.args.indexOf("--settings");
        assert.equal(received[at + 1], inv.args[at + 1], "the settings argument arrived as exactly the same string");
        assert.deepEqual(settingsOf(received).claudeMdExcludes, claudePersonalMemoryExcludes(cfg === undefined ? {} : { CLAUDE_CONFIG_DIR: cfg }, home));
      }
    } finally {
      process.env["PATH"] = originalPath;
      await rm(dir, { recursive: true, force: true });
    }
  },
);
