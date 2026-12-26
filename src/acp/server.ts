// `harnessify acp`: KStack as an agent that speaks the Agent Client Protocol (ACP) v1 over stdin and stdout, for any ACP client (T3 Code, Zed and others).
//
// stdout belongs to the protocol. While the agent runs, everything else in this process that writes to stdout is sent to stderr instead, and child
// processes never inherit it (src/util/exec.ts always pipes them).
//
// Version: only v1 is spoken. A client that offers a newer version is answered with 1, which is how ACP negotiates; it then speaks v1 or disconnects.
//
// The end of the connection is the end of the process: running work is interrupted (its child processes are stopped, its files say "interrupted", so it
// can be carried on), and a run waiting for approval simply keeps waiting on disk.

import { randomUUID } from "node:crypto";
import { write } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { Readable } from "node:stream";
import { agent, methods, ndJsonStream, PROTOCOL_VERSION, RequestError } from "@agentclientprotocol/sdk";
import type { AgentConnection, AgentContext, SessionUpdate, Stream } from "@agentclientprotocol/sdk";
import pkg from "../../package.json" with { type: "json" };
import type { OsaToolDeps } from "../mcp/tools/osa.ts";
import { closeCodeSearchers } from "../mcp/tools/code-search.ts";
import { runsAreOpenIn } from "../osa/run-owner.ts";
import { redactJson, redactText } from "../util/redact.ts";
import { buildFreshnessWarning } from "../verify/build-stamp.ts";
import { parsePrompt } from "./prompt.ts";
import { AcpSession } from "./session.ts";
import { newSessionRecord, readSessionRecord } from "./session-store.ts";

const AGENT_NAME = "kstack";
const AGENT_TITLE = "KStack";
/** How long running work may take to unwind when the client goes away. After a signal the wait is short: the sender usually kills the process next. */
const CLOSE_WAIT_MS = 5_000;
const SIGNAL_WAIT_MS = 700;

export type AcpLog = (line: string) => void;

let testDeps: OsaToolDeps | null = null;
/** Test seam, reachable only from code loaded into this process: gives the real `acp` command fake AI tools. */
export function setAcpToolDepsForTests(deps: OsaToolDeps): void {
  testDeps = deps;
}

let testClock: (() => number) | null = null;
/** Test seam: the clock that decides whether a plain `go` or `approve` came late enough. */
export function setAcpClockForTests(now: () => number): void {
  testClock = now;
}

/** The agent on one connection. `stop` interrupts every session's work and resolves when it has unwound (or the wait is over). */
export interface AcpAgent {
  readonly connection: AgentConnection;
  stop(waitMs: number): Promise<void>;
}

/** The session folder a client named: absolute, existing, a directory, with its symbolic links resolved. */
async function sessionFolder(cwd: string): Promise<string> {
  if (!isAbsolute(cwd)) throw RequestError.invalidParams(undefined, "cwd must be an absolute path");
  try {
    const dir = await realpath(cwd);
    if ((await stat(dir)).isDirectory()) return dir;
  } catch {
    // Said below.
  }
  throw RequestError.invalidParams(undefined, "cwd must be an existing folder");
}

/** Connects the agent to a stream. */
export function connectAcpAgent(stream: Stream, deps: OsaToolDeps, log: AcpLog, now: () => number = Date.now): AcpAgent {
  const sessions = new Map<string, AcpSession>();

  const sender = (client: AgentContext, sessionId: string) => async (update: SessionUpdate): Promise<boolean> => {
    try {
      await client.notify(methods.client.session.update, { sessionId, update: redactJson(update) as SessionUpdate });
      return true;
    } catch {
      // The client is gone; the connection's own end stops the work.
      return false;
    }
  };
  const find = (sessionId: string): AcpSession => {
    const s = sessions.get(sessionId);
    if (s === undefined) throw RequestError.resourceNotFound(sessionId);
    return s;
  };
  const noteIgnored = (servers: readonly unknown[] | undefined): void => {
    // Their settings can hold keys, so only the number is written.
    if (servers !== undefined && servers.length > 0) log(`the client offered ${String(servers.length)} MCP server(s); KStack does not use them`);
  };

  const connection = agent({ name: AGENT_NAME })
    .onRequest(methods.agent.initialize, ({ params }) => {
      if (params.protocolVersion !== PROTOCOL_VERSION) log(`the client offered ACP version ${String(params.protocolVersion)}; answered with ${String(PROTOCOL_VERSION)}`);
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { name: AGENT_NAME, title: AGENT_TITLE, version: pkg.version },
        agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false }, sessionCapabilities: { resume: {}, close: {} } },
        authMethods: [],
      };
    })
    .onRequest(methods.agent.session.new, async ({ params, client }) => {
      const cwd = await sessionFolder(params.cwd);
      noteIgnored(params.mcpServers);
      const sessionId = randomUUID();
      sessions.set(sessionId, new AcpSession({ cwd, record: newSessionRecord(sessionId), send: sender(client, sessionId), deps, now }));
      return { sessionId };
    })
    .onRequest(methods.agent.session.resume, async ({ params, client }) => {
      const cwd = await sessionFolder(params.cwd);
      noteIgnored(params.mcpServers);
      const open = sessions.get(params.sessionId);
      if (open !== undefined) {
        if (open.cwd !== cwd) throw RequestError.invalidParams(undefined, "this session belongs to another folder");
        return {};
      }
      const record = await readSessionRecord(cwd, params.sessionId);
      if (record === null) throw RequestError.resourceNotFound(params.sessionId);
      sessions.set(params.sessionId, new AcpSession({ cwd, record, send: sender(client, params.sessionId), deps, now }));
      return {};
    })
    .onRequest(methods.agent.session.close, async ({ params }) => {
      const s = find(params.sessionId);
      sessions.delete(params.sessionId);
      await s.stop("interrupt", CLOSE_WAIT_MS);
      return {};
    })
    .onRequest(methods.agent.session.prompt, async ({ params, signal }) => {
      const s = find(params.sessionId);
      const onAbort = (): void => void s.stop("cancel");
      // `$/cancel_request` for this prompt means the same as session/cancel. The signal also fires when the connection closes, which is not a decision.
      signal.addEventListener("abort", () => { if (!connection.signal.aborted) onAbort(); }, { once: true });
      const reply = await s.prompt(() => parsePrompt(params.prompt, s.cwd));
      if (reply === null) throw RequestError.invalidRequest(undefined, "this session is still answering the previous message; cancel it first or wait");
      return reply;
    })
    .onNotification(methods.agent.session.cancel, async ({ params }) => {
      log("the client asked to stop");
      await sessions.get(params.sessionId)?.stop("cancel");
    })
    .connect(stream);

  return {
    connection,
    stop: async (waitMs) => {
      await Promise.race([Promise.all([...sessions.values()].map((s) => s.stop("interrupt", waitMs))), new Promise((r) => setTimeout(r, waitMs + 200).unref())]);
    },
  };
}

/** Background writes (Windows, below) that have begun and not ended. */
let unfinishedWrites = 0;

/**
 * On Windows Node writes to a stdout or stderr pipe synchronously (`makeSyncWrite` in its lib/net.js). With an app that no longer reads, the whole process would
 * stand still and could not even see a Stop. Elsewhere such writes wait in the background; this gives Windows the same. The stream still sends one chunk at
 * a time and reports a closed pipe as an error.
 */
function writeInBackground(stream: NodeJS.WriteStream, fd: number): void {
  if (process.platform !== "win32" || stream.isTTY) return;
  stream._write = (chunk: Buffer | string, encoding, done) => {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, encoding) : chunk;
    const from = (offset: number): void => {
      write(fd, bytes, offset, bytes.length - offset, null, (err, written) => {
        if (err !== null || offset + written >= bytes.length) {
          unfinishedWrites -= 1;
          done(err);
        } else from(offset + written);
      });
    };
    unfinishedWrites += 1;
    from(0);
  };
}

/** Sends everything but the protocol to stderr, and returns the one way to write to the real stdout. */
function claimStdout(): { readonly write: (bytes: Uint8Array) => Promise<void>; readonly failed: Promise<void> } {
  const out = process.stdout;
  writeInBackground(out, 1);
  writeInBackground(process.stderr, 2);
  const realWrite = out.write.bind(out) as (chunk: Uint8Array, cb: (err?: Error | null) => void) => boolean;
  out.write = process.stderr.write.bind(process.stderr) as typeof out.write;
  return {
    write: (bytes) => new Promise((resolve, reject) => void realWrite(bytes, (err) => (err ? reject(err) : resolve()))),
    // A closed pipe arrives as an error event, which would crash the process if nobody listened.
    failed: new Promise((resolve) => void out.on("error", () => resolve())),
  };
}

/** Runs the agent on this process's stdin and stdout until the client goes away, then ends the process. */
export async function runAcpServer(): Promise<never> {
  runsAreOpenIn("chat");
  const log: AcpLog = (line) => void process.stderr.write(`kstack acp: ${redactText(line)}\n`);
  process.stderr.on("error", () => undefined);
  const stdout = claimStdout();
  const output = new WritableStream<Uint8Array>({ write: (chunk) => stdout.write(chunk) });
  const { connection, stop } = connectAcpAgent(ndJsonStream(output, Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>), testDeps ?? {}, log, testClock ?? Date.now);
  const stale = buildFreshnessWarning();
  if (stale !== null) log(stale);

  // A handler also keeps the default (die at once, leaving children behind) from happening. Windows has no SIGTERM: there the closed stdin ends the agent.
  const signalled = new Promise<number>((resolve) => {
    for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => resolve(SIGNAL_WAIT_MS));
  });
  const waitMs = await Promise.race([signalled, connection.closed.then(() => CLOSE_WAIT_MS), stdout.failed.then(() => CLOSE_WAIT_MS)]);
  // A signal can still arrive while the work unwinds after a closed connection: then the short wait applies.
  await Promise.race([stop(waitMs), signalled.then(() => new Promise((r) => setTimeout(r, SIGNAL_WAIT_MS)))]);
  await Promise.race([closeCodeSearchers(), new Promise((r) => setTimeout(r, 500))]);
  // Unlike the other commands this one ends the process itself: a step that ignores the stop must not keep an agent alive that nobody talks to, and the
  // exit is what makes src/util/exec.ts kill any provider process group that is still there.
  // On Windows an exit waits for a background write that is under way, and with an app that keeps the pipe open but no longer reads that is for ever. Such
  // a process ends itself after the exit listeners before this one, the one just named among them, have run.
  if (unfinishedWrites > 0) process.on("exit", () => process.kill(process.pid, "SIGKILL"));
  process.exit(0);
}
