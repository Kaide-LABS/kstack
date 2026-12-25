// The build-turn activity probes: session-log locations per provider, and the repo, commit and session-log fingerprints.

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProbeContext, ProbeSample } from "../util/exec.ts";
import { runProcess } from "../util/exec.ts";
import { commitProbe, encodeClaudeProjectDir, fileChangeProbe, processTreeProbe, sessionLogProbe, sessionLogTargets } from "./activity.ts";
import { initRepo } from "./fake-provider-kit.test.ts";

const CTX: ProbeContext = { pid: process.pid, viaCmdShim: false, startedAt: Date.now() };
const HOME = join("H:", "home", "me");

async function withRepo<T>(fn: (repo: string) => Promise<T>): Promise<T> {
  const repo = await mkdtemp(join(tmpdir(), "osa-probe-"));
  try {
    await initRepo(repo);
    return await fn(repo);
  } finally {
    await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function fingerprintOf(s: ProbeSample): string {
  assert.ok(s !== null && "fingerprint" in s, `expected a fingerprint, got ${JSON.stringify(s)}`);
  return s.fingerprint;
}

test("encodeClaudeProjectDir replaces every non-alphanumeric character with '-' (win32)", { skip: process.platform !== "win32" }, () => {
  assert.equal(encodeClaudeProjectDir("C:\\Users\\me\\repo"), "C--Users-me-repo");
});

test("encodeClaudeProjectDir replaces every non-alphanumeric character with '-' (POSIX)", { skip: process.platform === "win32" }, () => {
  assert.equal(encodeClaudeProjectDir("/home/me/my repo"), "-home-me-my-repo");
});

test("sessionLogTargets: claude-code watches its project dir under CLAUDE_CONFIG_DIR or ~/.claude", () => {
  const cwd = join(tmpdir(), "repo");
  const enc = encodeClaudeProjectDir(cwd);
  assert.deepEqual(sessionLogTargets({ provider: "claude-code", repoDir: cwd, cwd, env: {}, homeDir: HOME }), [
    { type: "dir", path: join(HOME, ".claude", "projects", enc), depth: 3, suffix: ".jsonl" },
  ]);
  assert.deepEqual(sessionLogTargets({ provider: "claude-code", repoDir: cwd, cwd, env: { CLAUDE_CONFIG_DIR: join(HOME, "cfg") }, homeDir: HOME }), [
    { type: "dir", path: join(HOME, "cfg", "projects", enc), depth: 3, suffix: ".jsonl" },
  ]);
  const longCwd = join(tmpdir(), "x".repeat(220));
  assert.deepEqual(sessionLogTargets({ provider: "claude-code", repoDir: longCwd, cwd: longCwd, env: {}, homeDir: HOME }), [
    { type: "dir", path: join(HOME, ".claude", "projects"), depth: 4, suffix: ".jsonl" },
  ]);
});

test("sessionLogTargets: claude-code narrows to <session-id>.jsonl when the turn has a session id; long paths keep the dir fallback", () => {
  const id = "0f8e2c1a-7b3d-4e5f-9a6b-1c2d3e4f5a6b";
  const cwd = join(tmpdir(), "repo");
  const enc = encodeClaudeProjectDir(cwd);
  assert.deepEqual(sessionLogTargets({ provider: "claude-code", repoDir: cwd, cwd, env: {}, homeDir: HOME, sessionId: id }), [
    { type: "file", path: join(HOME, ".claude", "projects", enc, `${id}.jsonl`) },
    { type: "dir", path: join(HOME, ".claude", "projects", enc, id, "subagents"), depth: 1, suffix: ".jsonl" },
  ]);
  assert.deepEqual(sessionLogTargets({ provider: "claude-code", repoDir: cwd, cwd, env: { CLAUDE_CONFIG_DIR: join(HOME, "cfg") }, homeDir: HOME, sessionId: id }), [
    { type: "file", path: join(HOME, "cfg", "projects", enc, `${id}.jsonl`) },
    { type: "dir", path: join(HOME, "cfg", "projects", enc, id, "subagents"), depth: 1, suffix: ".jsonl" },
  ]);
  const longCwd = join(tmpdir(), "x".repeat(220));
  assert.deepEqual(sessionLogTargets({ provider: "claude-code", repoDir: longCwd, cwd: longCwd, env: {}, homeDir: HOME, sessionId: id }), [
    { type: "dir", path: join(HOME, ".claude", "projects"), depth: 4, suffix: ".jsonl" },
  ]);
  const data = join(HOME, "oc");
  assert.deepEqual(
    sessionLogTargets({ provider: "opencode-cli", repoDir: ".", cwd: ".", env: { OPENCODE_DATA: data }, homeDir: HOME, sessionId: "ses_0123456789ABCDEFGHIJabcdef" }),
    sessionLogTargets({ provider: "opencode-cli", repoDir: ".", cwd: ".", env: { OPENCODE_DATA: data }, homeDir: HOME }),
  );
});

test("sessionLogTargets: opencode-cli watches its database, WAL and log dir", () => {
  const data = join(HOME, "oc-data");
  assert.deepEqual(sessionLogTargets({ provider: "opencode-cli", repoDir: ".", cwd: ".", env: { OPENCODE_DATA: data }, homeDir: HOME }), [
    { type: "file", path: join(data, "opencode.db") },
    { type: "file", path: join(data, "opencode.db-wal") },
    { type: "dir", path: join(data, "log"), depth: 1, suffix: ".log" },
  ]);
});

test("sessionLogTargets: opencode-cli's default data folder is ~/.local/share/opencode on every platform (`opencode debug paths` on Windows); XDG_DATA_HOME and OPENCODE_DATA override, LOCALAPPDATA is not used", () => {
  const dataDir = (env: Record<string, string>): string | undefined => sessionLogTargets({ provider: "opencode-cli", repoDir: ".", cwd: ".", env, homeDir: HOME })[0]?.path;
  const home = join(HOME, ".local", "share", "opencode", "opencode.db");
  assert.equal(dataDir({}), home);
  assert.equal(dataDir({ LOCALAPPDATA: join(HOME, "AppData", "Local") }), home, "OpenCode does not keep its data under LOCALAPPDATA");
  assert.equal(dataDir({ XDG_DATA_HOME: join(HOME, "xdg") }), join(HOME, "xdg", "opencode", "opencode.db"));
  assert.equal(dataDir({ XDG_DATA_HOME: join(HOME, "xdg"), OPENCODE_DATA: join(HOME, "oc") }), join(HOME, "oc", "opencode.db"));
  assert.deepEqual(
    sessionLogTargets({ provider: "opencode-cli", repoDir: ".", cwd: ".", env: {}, homeDir: HOME }).map((t) => t.path),
    [join(HOME, ".local", "share", "opencode", "opencode.db"), join(HOME, ".local", "share", "opencode", "opencode.db-wal"), join(HOME, ".local", "share", "opencode", "log")],
  );
});

test("sessionLogTargets: codex-cli watches today's and yesterday's session dirs under CODEX_HOME", () => {
  const now = new Date(2026, 2, 1, 12, 0, 0).getTime();
  const root = join(HOME, "codex");
  assert.deepEqual(sessionLogTargets({ provider: "codex-cli", repoDir: ".", cwd: ".", env: { CODEX_HOME: root }, homeDir: HOME, now: () => now }), [
    { type: "dir", path: join(root, "sessions", "2026", "03", "01"), depth: 1, suffix: ".jsonl" },
    { type: "dir", path: join(root, "sessions", "2026", "02", "28"), depth: 1, suffix: ".jsonl" },
  ]);
});

test("sessionLogTargets: copilot-cli watches session-state and logs under COPILOT_HOME; antigravity has none", () => {
  assert.deepEqual(sessionLogTargets({ provider: "copilot-cli", repoDir: ".", cwd: ".", env: {}, homeDir: HOME }), [
    { type: "dir", path: join(HOME, ".copilot", "session-state"), depth: 2 },
    { type: "dir", path: join(HOME, ".copilot", "logs"), depth: 1 },
  ]);
  assert.deepEqual(sessionLogTargets({ provider: "antigravity-cli", repoDir: ".", cwd: ".", env: {}, homeDir: HOME }), []);
});

test("fileChangeProbe: in a project in a subfolder of a repository, writes under its .osa/ do not count either", { timeout: 20_000 }, async () => {
  await withRepo(async (repo) => {
    await mkdir(join(repo, "app", ".osa"), { recursive: true });
    const probe = fileChangeProbe(join(repo, "app"));
    const fp = async (): Promise<unknown> => fingerprintOf(await probe.sample(CTX));
    const before = await fp();
    await writeFile(join(repo, "app", ".osa", "events.jsonl"), "one\n", "utf8");
    assert.deepEqual(await fp(), before);
    await writeFile(join(repo, "app", "code.txt"), "one\n", "utf8");
    assert.notDeepEqual(await fp(), before);
  });
});

test("fileChangeProbe: a re-edit of an already-modified file changes the fingerprint; writes under .osa/ do not", { timeout: 20_000 }, async () => {
  await withRepo(async (repo) => {
    const probe = fileChangeProbe(repo);
    await writeFile(join(repo, "a.txt"), "one");
    const first = fingerprintOf(await probe.sample(CTX));
    await writeFile(join(repo, "a.txt"), "one two");
    const second = await probe.sample(CTX);
    assert.notEqual(fingerprintOf(second), first);
    assert.match((second as { detail: string }).detail, /files changed: a\.txt/);
    await mkdir(join(repo, ".osa", "runs"), { recursive: true });
    await writeFile(join(repo, ".osa", "runs", "x.json"), "{}");
    assert.equal(fingerprintOf(await probe.sample(CTX)), fingerprintOf(second));
  });
});

test("commitProbe: an unborn repo fingerprints as '(no commits)', then a commit changes it", { timeout: 20_000 }, async () => {
  await withRepo(async (repo) => {
    const probe = commitProbe(repo);
    assert.equal(fingerprintOf(await probe.sample(CTX)), "(no commits)");
    const r = await runProcess({ command: "git", args: ["commit", "-q", "--allow-empty", "-m", "c1"], cwd: repo, timeoutMs: 15_000 });
    assert.equal(r.exitCode, 0, r.stderr);
    const s = await probe.sample(CTX);
    assert.match(fingerprintOf(s), /^[0-9a-f]{40,64}$/);
    assert.match((s as { detail: string }).detail, /^new commit [0-9a-f]{12}$/);
  });
});

test("sessionLogProbe: a Claude session's subagent logs count as growth (a new helper log, or more lines in one), another session's do not", { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "osa-claude-home-"));
  try {
    const cwd = join(home, "repo");
    const id = "0f8e2c1a-7b3d-4e5f-9a6b-1c2d3e4f5a6b";
    const projectDir = join(home, ".claude", "projects", encodeClaudeProjectDir(cwd));
    const subagents = join(projectDir, id, "subagents");
    await mkdir(subagents, { recursive: true });
    await mkdir(join(projectDir, "11111111-2222-4333-8444-555555555555", "subagents"), { recursive: true });
    await writeFile(join(projectDir, `${id}.jsonl`), "{}\n");
    const probe = sessionLogProbe(() => sessionLogTargets({ provider: "claude-code", repoDir: cwd, cwd, env: {}, homeDir: home, sessionId: id }));
    const base = fingerprintOf(await probe.sample(CTX));
    assert.equal(fingerprintOf(await probe.sample(CTX)), base, "nothing written: nothing grew");
    await writeFile(join(projectDir, "11111111-2222-4333-8444-555555555555", "subagents", "agent-other.jsonl"), "{}\n");
    assert.equal(fingerprintOf(await probe.sample(CTX)), base, "a helper log of a different session is not this turn's");
    await writeFile(join(subagents, "agent-a1.jsonl"), "{}\n");
    const created = fingerprintOf(await probe.sample(CTX));
    assert.notEqual(created, base, "a new helper log is growth");
    await appendFile(join(subagents, "agent-a1.jsonl"), "{}\n");
    const grown = await probe.sample(CTX);
    assert.notEqual(fingerprintOf(grown), created, "a helper log that gets longer is growth");
    assert.match((grown as { detail: string }).detail, /subagents/);
    const unknownId = sessionLogProbe(() => sessionLogTargets({ provider: "claude-code", repoDir: cwd, cwd, env: {}, homeDir: home }));
    const before = fingerprintOf(await unknownId.sample(CTX));
    await appendFile(join(subagents, "agent-a1.jsonl"), "{}\n");
    assert.notEqual(fingerprintOf(await unknownId.sample(CTX)), before, "without the id the project folder is walked down to the helper logs");
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("sessionLogProbe: a missing path is a stable 'absent' fingerprint, not an error", async () => {
  const missing = join(tmpdir(), "osa-no-such-dir", "nothing");
  const probe = sessionLogProbe(() => [
    { type: "file", path: join(missing, "s.jsonl") },
    { type: "dir", path: missing, depth: 2, suffix: ".jsonl" },
  ]);
  const a = fingerprintOf(await probe.sample(CTX));
  const b = fingerprintOf(await probe.sample(CTX));
  assert.equal(a, "absent|absent");
  assert.equal(a, b);
});

test("processTreeProbe: a listing error is no evidence, an empty tree is null, a child is busy", async () => {
  assert.deepEqual(await processTreeProbe(() => Promise.resolve({ error: "ps: boom" })).sample(CTX), { error: "ps: boom" });
  assert.equal(await processTreeProbe(() => Promise.resolve({ rows: [{ pid: 1, ppid: 0 }] })).sample({ ...CTX, pid: 1 }), null);
  const busy = processTreeProbe(() => Promise.resolve({ rows: [{ pid: 1, ppid: 0 }, { pid: 2, ppid: 1 }, { pid: 3, ppid: 2 }] }));
  assert.deepEqual(await busy.sample({ ...CTX, pid: 1 }), { busy: true, detail: "2 running child process(es) (pids 2, 3)" });
  assert.deepEqual(busy.trackedPids?.(), [2, 3]);
  const viaShim = processTreeProbe(() => Promise.resolve({ rows: [{ pid: 1, ppid: 0 }, { pid: 2, ppid: 1 }] }));
  assert.equal(await viaShim.sample({ ...CTX, pid: 1, viaCmdShim: true }), null, "through the cmd.exe shim the provider itself is depth 1");
  assert.equal(await processTreeProbe(() => Promise.resolve({ rows: [] })).sample({ ...CTX, pid: undefined }), null);
});
