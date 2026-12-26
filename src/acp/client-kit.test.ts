// Test client for the ACP tests (no test() calls): starts the real `acp` command with fake AI tools and talks to it with the official SDK's client.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { client, methods, ndJsonStream } from "@agentclientprotocol/sdk";
import type { ClientConnection, ContentBlock, PromptResponse, RequestPermissionRequest, SessionUpdate } from "@agentclientprotocol/sdk";
import { fakeEnv } from "../dispatch/fake-provider-kit.test.ts";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import type { FakeScenario } from "./fakes.test.ts";

export const MAIN = fileURLToPath(new URL("../cli/main.ts", import.meta.url));
export const FAKES = new URL("./fakes.test.ts", import.meta.url).href;
export const TEST_MS = 240_000;

export type Tool = { id: string; title: string; status: string; text: string; diffs: { path: string; oldText?: string | null; newText: string }[]; history: string[] };

/** What one session of the client saw. */
export class Seen {
  readonly updates: SessionUpdate[] = [];
  /** When each of them came. */
  readonly times: number[] = [];
  text(from = 0): string {
    return this.updates.slice(from).flatMap((u) => (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text" ? [u.content.text] : [])).join("");
  }
  /** The tool calls as a client holds them after every update. */
  tools(): Tool[] {
    const out = new Map<string, Tool>();
    for (const u of this.updates) {
      if (u.sessionUpdate !== "tool_call" && u.sessionUpdate !== "tool_call_update") continue;
      const t = out.get(u.toolCallId) ?? { id: u.toolCallId, title: "", status: "", text: "", diffs: [], history: [] };
      assert.equal(u.sessionUpdate === "tool_call", !out.has(u.toolCallId), "a tool call is announced once, then updated");
      if (u.title != null) t.title = u.title;
      if (u.status != null) {
        t.status = u.status;
        t.history.push(u.status);
      }
      if (u.content != null) {
        t.text = u.content.flatMap((c) => (c.type === "content" && c.content.type === "text" ? [c.content.text] : [])).join("\n");
        t.diffs = u.content.flatMap((c) => (c.type === "diff" ? [c] : []));
      }
      out.set(u.toolCallId, t);
    }
    return [...out.values()];
  }
  plan(): { content: string; status: string }[] {
    const p = this.updates.filter((u) => u.sessionUpdate === "plan").at(-1);
    return p?.sessionUpdate === "plan" ? p.entries.map((e) => ({ content: e.content, status: e.status })) : [];
  }
}

/** The folder of every session, of every agent a test started: ids are unique. */
export const folders = new Map<string, string>();

export interface Harness {
  readonly child: ChildProcessWithoutNullStreams;
  readonly connection: ClientConnection;
  readonly dir: string;
  readonly permissionRequests: RequestPermissionRequest[];
  seen(sessionId: string): Seen;
  open(cwd: string): Promise<string>;
  /** The folder a session was opened or reopened in. */
  folderOf(sessionId: string): string;
  send(sessionId: string, prompt: string | ContentBlock[]): Promise<PromptResponse>;
  stdout(): string;
  stderr(): string;
  exited: Promise<number | null>;
  stop(): Promise<void>;
}

/** Starts the agent. `ps` is a shell script that stands for the system's process list. `raw` keeps the SDK client off, for tests that write their own bytes. */
export async function startAgent(scenario: Omit<FakeScenario, "dir"> = {}, options: { readonly dir?: string; readonly raw?: boolean; readonly ps?: string } = {}): Promise<Harness> {
  const dir = options.dir ?? (await mkdtemp(join(tmpdir(), "kstack-acp-")));
  const env = fakeEnv();
  if (!existsSync(join(dir, "clock"))) setClock({ dir }, T0);
  if (options.ps !== undefined) {
    await mkdir(join(dir, "bin"));
    await writeFile(join(dir, "bin", "ps"), `#!/bin/sh\n${options.ps}\n`, { mode: 0o755 });
    env["PATH"] = `${join(dir, "bin")}:${env["PATH"] ?? ""}`;
  }
  const child = spawn(process.execPath, ["--import", FAKES, MAIN, "acp"], { cwd: dir, env: { ...env, KSTACK_ACP_FAKE: JSON.stringify({ ...scenario, dir }), OSA_MEMORY_DB: join(dir, "memory.db"), HOME: dir, USERPROFILE: dir }, windowsHide: true });
  let out = "";
  let err = "";
  child.stdout.on("data", (c: Buffer) => void (out += c.toString("utf8")));
  child.stderr.on("data", (c: Buffer) => void (err += c.toString("utf8")));
  child.stdin.on("error", () => undefined);
  const exited = new Promise<number | null>((r) => void child.on("exit", (code) => r(code)));
  const sessions = new Map<string, Seen>();
  const seen = (id: string): Seen => {
    const s = sessions.get(id) ?? new Seen();
    sessions.set(id, s);
    return s;
  };
  const permissionRequests: RequestPermissionRequest[] = [];
  const app = client({ name: "test-client" })
    .onNotification(methods.client.session.update, ({ params }) => {
      const s = seen(params.sessionId);
      s.updates.push(params.update);
      s.times.push(Date.now());
    })
    // The client every approval must be safe against: it says yes to everything by itself, as T3 Code does in Full access.
    .onRequest(methods.client.session.requestPermission, ({ params }) => {
      permissionRequests.push(params);
      const yes = params.options.find((o) => o.kind.startsWith("allow"));
      return { outcome: yes === undefined ? { outcome: "cancelled" } : { outcome: "selected", optionId: yes.optionId } };
    });
  const stream = options.raw === true
    ? { readable: new ReadableStream<never>(), writable: new WritableStream<never>() }
    : ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>);
  const connection = app.connect(stream);
  if (options.raw !== true) await connection.agent.request(methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
  return {
    child, connection, dir, permissionRequests, seen, exited,
    folderOf: (id) => folders.get(id) as string,
    open: async (cwd) => {
      const { sessionId } = await connection.agent.request(methods.agent.session.new, { cwd, mcpServers: [] });
      folders.set(sessionId, cwd);
      return sessionId;
    },
    send: (sessionId, prompt) => connection.agent.request(methods.agent.session.prompt, { sessionId, prompt: typeof prompt === "string" ? [{ type: "text", text: prompt }] : prompt }),
    stdout: () => out,
    stderr: () => err,
    stop: async () => {
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
      await exited;
      clearTimeout(timer);
    },
  };
}

/** What the chat remembers of the session, read from its file. */
export function recordOf(h: Harness, sessionId: string): { plan_code: string | null; shown_spec_sha256: string | null; plan_shown_at: number | null; spec_shown_at: number | null; chosen_roles: Record<string, { provider: string; model: string | null }>; run_id: string | null } {
  return JSON.parse(readFileSync(join(h.folderOf(sessionId), ".osa", "acp", `${sessionId}.json`), "utf8")) as ReturnType<typeof recordOf>;
}

/** The code of the spec the session was last shown; fails when none was shown. It is not printed any more, and still works. */
export function codeOf(h: Harness, sessionId: string): string {
  const code = recordOf(h, sessionId).shown_spec_sha256?.slice(0, 4);
  assert.ok(code !== undefined, "a spec was shown");
  return code;
}

/** `go` with the code of the plan the session was last shown; fails when none was shown. */
export function goOf(h: Harness, sessionId: string): string {
  const code = recordOf(h, sessionId).plan_code;
  assert.ok(code !== null, "a plan was shown whole");
  return `go ${code}`;
}

/** The time of every agent in a test, until {@link setClock} changes it: no message comes "a while later" by accident of a slow machine. */
export const T0 = Date.UTC(2026, 0, 1);
/** Sets what time it is for the agent. */
export const setClock = (h: { readonly dir: string }, ms: number): void => writeFileSync(join(h.dir, "clock"), String(ms));

/** Sends a message; returns its reply and only the text it brought. */
export async function say(h: Harness, id: string, prompt: string | ContentBlock[]): Promise<{ stop: string; text: string; usage: unknown }> {
  const from = h.seen(id).updates.length;
  const r = await h.send(id, prompt);
  return { stop: r.stopReason, text: h.seen(id).text(from), usage: (r as { usage?: unknown }).usage };
}

/** Starts research for the plan the session was last shown, as the person is told to. */
export function go(h: Harness, id: string): Promise<{ stop: string; text: string; usage: unknown }> {
  return say(h, id, goOf(h, id));
}

/** Approves the spec the session was last shown, as the person is told to. */
export function approve(h: Harness, id: string, how = ""): Promise<{ stop: string; text: string; usage: unknown }> {
  return say(h, id, `approve ${codeOf(h, id)}${how}`);
}

/** Whether no chat claims the folder: the last claim was given back (or none was made). */
export async function folderIsFree(dir: string): Promise<boolean> {
  const claims = join(dir, ".osa", "acp", "folder");
  const numbers = (await readdir(claims).catch(() => [])).map((n) => Number(/^owner\.(\d+)\.json$/.exec(n)?.[1] ?? 0));
  return numbers.length === 0 || (await readFile(join(claims, `owner.${String(Math.max(...numbers))}.json`), "utf8")).includes('"released":true');
}

export async function repo(): Promise<string> {
  return realpath(await tempGitRepo("kstack-acp-repo-"));
}

/** A project in the folder `pkg` of a larger repository, with a file `beside.txt` next to it. */
export async function repoInFolder(): Promise<{ readonly top: string; readonly dir: string }> {
  const top = await repo();
  const dir = join(top, "pkg");
  await mkdir(dir);
  await writeFile(join(dir, "README.md"), "a package\n");
  await writeFile(join(top, "beside.txt"), "first\n");
  git(top, "add", "-A");
  git(top, "commit", "-qm", "a larger repository");
  return { top, dir };
}

/** Every line of stdout is one JSON-RPC 2.0 message, and nothing else is there. */
export function assertProtocolOnly(stdout: string): void {
  assert.ok(stdout.endsWith("\n"), "the last message is complete");
  const lines = stdout.split("\n").slice(0, -1);
  assert.ok(lines.length > 0);
  for (const line of lines) assert.equal((JSON.parse(line) as { jsonrpc?: unknown }).jsonrpc, "2.0", line.slice(0, 200));
}

export async function until(what: string, check: () => boolean | Promise<boolean>, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting until ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The pids the hanging fake wrote (itself and its child), once both are there. */
export async function hangingPids(dir: string): Promise<number[]> {
  const file = join(dir, "pids.txt");
  let pids: number[] = [];
  await until("the fake AI tool runs", async () => {
    pids = existsSync(file) ? (await readFile(file, "utf8")).split("\n").filter((l) => l !== "").map(Number) : [];
    return pids.length >= 2;
  });
  return pids;
}

export const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
export const cancel = (h: Harness, sessionId: string): Promise<void> => h.connection.agent.notify(methods.agent.session.cancel, { sessionId });
export const runOf = async (dir: string): Promise<string> => (await readdir(join(dir, "runs")))[0] as string;

export async function atGate(h: Harness, dir: string): Promise<string> {
  const id = await h.open(dir);
  await say(h, id, "make me a word counter");
  await go(h, id);
  return id;
}

/** Ends the agent as a crash does, and opens the chat again in a new one. */
export async function killAndReopen(h: Harness, id: string, dir: string, scenario: Omit<FakeScenario, "dir"> = {}, pids: readonly number[] = []): Promise<Harness> {
  h.child.kill("SIGKILL");
  await h.exited;
  for (const p of pids) try { process.kill(p, "SIGKILL"); } catch { /* gone */ }
  const next = await startAgent(scenario, { dir: h.dir });
  await next.connection.agent.request(methods.agent.session.resume, { sessionId: id, cwd: dir, mcpServers: [] });
  folders.set(id, dir);
  return next;
}

/** The commands under "To take them off", exactly as they are written. */
export function takeOff(text: string): string[] {
  const block = /To take them off[^\n]*\n```\n([\s\S]*?)\n```/.exec(text)?.[1];
  assert.ok(block !== undefined, text);
  return block.split("\n");
}
