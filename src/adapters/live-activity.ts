// Live activity of one running provider turn: small pure parsers that read the provider's line-by-line JSON output AS IT ARRIVES and reduce it to
// a short record (what the agent is doing now, how many tool calls, which files). This is read-only observation. The end-of-turn interpretation in
// each adapter (`interpretResult`) is untouched and still reads the whole output after the process ends.
//
// What is understood, and from where (never guessed beyond it):
//   * codex-cli   `codex exec --json`: `item.started` / `item.completed` with an item of type command_execution {command}, file_change {changes:[{path}]},
//                 mcp_tool_call {server, tool}, agent_message (the shapes in src/osa/tokens.ts and its tests).
//   * opencode    `run --format json`: `step_start`, `tool_use`, `step_finish`, `text`, `error` (src/adapters/opencode-cli.ts). A tool_use is counted; its
//                 own fields are not read, so no path is shown.
//   * antigravity `stream-json`: `init`, `step_update {step_type, state}`, `result` (agy 1.3.3 fixture in antigravity-cli.test.ts). A step whose type is
//                 neither user_input nor agent_response counts as a tool call; its fields are not read.
//   * kiro-cli    `stream-json` `{type, data}`: only `runStarted`, `metadata` and `runFinished` are known (kiro-cli.ts). Anything else is "activity seen".
//   * claude-code `--output-format json` prints ONE object at the end of the turn, so nothing streams: only bytes and time are known.
// A provider without a parser gets the generic line: bytes received and the time of the last output.
//
// Nothing long or private is kept: paths are shortened, a command is reduced to its program (and one plain sub-command), and prompt text, file
// contents and command output are never read into the record.

import { StringDecoder } from "node:string_decoder";
import type { ProviderId } from "../domain/run.ts";

/** A line longer than this is cut (its tail is dropped); it is the cap that keeps memory bounded on any stream. */
export const MAX_LIVE_LINE_CHARS = 64 * 1024;
/** Most files kept in the record. */
export const MAX_FILES_TOUCHED = 20;
const MAX_PATH_CHARS = 80;
const MAX_COMMAND_CHARS = 40;

/** What an agent is doing right now. `working` is the honest word for a tool step whose kind is not understood. */
export type LiveAction = "reading" | "editing" | "running" | "thinking" | "writing reply" | "working";

/** One understood event, reduced. */
export interface LiveEvent {
  /** This event counts as one more tool call. */
  readonly toolCall?: boolean;
  /** The text of `last_action`: "editing src/a.js", "running npm test", "thinking", "writing reply", "working". */
  readonly lastAction?: string;
  /** A file this event touched. */
  readonly file?: string;
  /** Short name of the event, shown only for a provider whose events are not understood. */
  readonly seen?: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Control characters out, length capped. */
function clean(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A path shortened for display: forward slashes, the repo folder prefix removed when there is one, capped at 80 characters (the tail is kept). */
export function shortPath(path: string, repoDir?: string): string {
  let p = clean(path, 400).replace(/\\/g, "/");
  if (repoDir !== undefined) {
    const root = repoDir.replace(/\\/g, "/").replace(/\/+$/, "");
    if (root !== "" && p.toLowerCase().startsWith(`${root.toLowerCase()}/`)) p = p.slice(root.length + 1);
  }
  return p.length > MAX_PATH_CHARS ? `…${p.slice(p.length - (MAX_PATH_CHARS - 1))}` : p;
}

const SECRETISH = /(token|secret|passw|apikey|api[_-]key|bearer|authorization|=\S{12,})/i;

/** A command reduced to its program and, when plain, one sub-command: `npm test --foo=1` becomes "npm test". Arguments are never kept. */
export function summarizeCommand(command: string): string {
  const trimmed = command.trim();
  // A quoted program (a Windows path with spaces) is one token.
  const quoted = /^(["'])(.*?)\1\s*(.*)$/.exec(trimmed);
  const tokens = [...(quoted !== null ? [quoted[2] ?? ""] : []), ...(quoted !== null ? quoted[3] ?? "" : trimmed).split(/\s+/)].filter((t) => t !== "");
  const first = tokens[0];
  if (first === undefined) return "a command";
  const program = first.replace(/^["']|["']$/g, "").replace(/\\/g, "/").split("/").pop() ?? first;
  if (program === "" || SECRETISH.test(program)) return "a command";
  const second = tokens[1];
  const plainSub = second !== undefined && /^[a-z][a-z0-9:_-]{0,15}$/i.test(second) && !SECRETISH.test(second);
  return clean(plainSub ? `${program} ${second}` : program, MAX_COMMAND_CHARS);
}

function parseObject(line: string): Record<string, unknown> | null {
  const text = line.trim();
  if (text === "" || text[0] !== "{") return null;
  try {
    const v: unknown = JSON.parse(text);
    return isRecord(v) ? v : null;
  } catch {
    return null;
  }
}

function typeOf(ev: Record<string, unknown>, key: string): string | null {
  const v = ev[key];
  return typeof v === "string" ? v : null;
}

/** codex: item.started / item.completed. A tool call is counted once, when it completes. */
function parseCodex(ev: Record<string, unknown>, repoDir: string | undefined): LiveEvent | null {
  const type = typeOf(ev, "type");
  if (type === null) return null;
  if (type === "turn.started" || type === "thread.started") return { lastAction: "thinking" };
  if (type !== "item.started" && type !== "item.completed") return { seen: type };
  const item = ev["item"];
  if (!isRecord(item)) return { seen: type };
  const done = type === "item.completed";
  switch (item["type"]) {
    case "command_execution":
      return { ...(done ? { toolCall: true } : {}), lastAction: `running ${summarizeCommand(typeof item["command"] === "string" ? item["command"] : "")}` };
    case "file_change": {
      const changes = item["changes"];
      const first = Array.isArray(changes) && isRecord(changes[0]) && typeof changes[0]["path"] === "string" ? shortPath(changes[0]["path"], repoDir) : null;
      return { ...(done ? { toolCall: true } : {}), lastAction: first === null ? "editing files" : `editing ${first}`, ...(first !== null ? { file: first } : {}) };
    }
    case "mcp_tool_call":
      return { ...(done ? { toolCall: true } : {}), lastAction: "working" };
    case "agent_message":
      return { lastAction: "writing reply" };
    default:
      return { lastAction: "thinking" };
  }
}

/** opencode: step_start / tool_use / step_finish / text / error. */
function parseOpenCode(ev: Record<string, unknown>): LiveEvent | null {
  const type = typeOf(ev, "type");
  switch (type) {
    case "step_start":
      return { lastAction: "thinking" };
    case "tool_use":
      return { toolCall: true, lastAction: "working" };
    case "text":
      return { lastAction: "writing reply" };
    case "step_finish":
    case "error":
      return { seen: type };
    default:
      return type === null ? null : { seen: type };
  }
}

/** antigravity: step_update with a step_type and a state. A new tool step is counted once, when it first appears as ACTIVE or DONE. */
function parseAntigravity(ev: Record<string, unknown>, counted: Set<string>): LiveEvent | null {
  const kind = typeOf(ev, "event");
  if (kind === null) return null;
  if (kind !== "step_update") return { seen: kind };
  const step = ev["step_update"];
  if (!isRecord(step)) return { seen: kind };
  const stepType = typeOf(step, "step_type");
  if (stepType === "agent_response") return { lastAction: "writing reply" };
  if (stepType === "user_input" || stepType === null) return { lastAction: "thinking" };
  const index = String(step["step_index"] ?? "");
  const first = !counted.has(index);
  if (first && counted.size < 10_000) counted.add(index);
  return { ...(first ? { toolCall: true } : {}), lastAction: "working" };
}

/** kiro: only the event type is read; the tool events' shape is not known, so nothing else is. */
function parseKiro(ev: Record<string, unknown>): LiveEvent | null {
  const type = typeOf(ev, "type");
  return type === null ? null : { seen: type };
}

/** The parser state that one provider needs between lines (small and bounded). */
export interface LiveParser {
  /** One line in; the understood event, or null when the line is not a JSON event. Never throws. */
  parse(line: string): LiveEvent | null;
}

/** A parser for one provider's stream. A provider with no streamed events (claude-code) or no parser returns a parser that understands nothing. */
export function liveParserFor(provider: ProviderId, repoDir?: string): LiveParser {
  const counted = new Set<string>();
  return {
    parse(line: string): LiveEvent | null {
      try {
        const ev = parseObject(line);
        if (ev === null) return null;
        switch (provider) {
          case "codex-cli":
            return parseCodex(ev, repoDir);
          case "opencode-cli":
            return parseOpenCode(ev);
          case "antigravity-cli":
            return parseAntigravity(ev, counted);
          case "kiro-cli":
            return parseKiro(ev);
          default:
            return null;
        }
      } catch {
        return null;
      }
    },
  };
}

/**
 * Splits a byte stream into lines with a bounded buffer. A line may end in `\n` or `\r\n`. A line longer than {@link MAX_LIVE_LINE_CHARS} keeps its
 * head and drops the rest, so memory stays bounded however large the stream is. Multi-byte characters split across chunks are decoded whole.
 */
export class LineSplitter {
  private readonly decoder = new StringDecoder("utf8");
  private carry = "";
  private overflowed = false;
  /** Total bytes pushed. */
  bytes = 0;

  /** Feeds a chunk; calls `onLine` for each complete line. */
  push(chunk: Buffer, onLine: (line: string) => void): void {
    this.bytes += chunk.length;
    const text = this.decoder.write(chunk);
    let start = 0;
    let nl = text.indexOf("\n", start);
    while (nl !== -1) {
      const room = MAX_LIVE_LINE_CHARS - this.carry.length;
      const line = this.overflowed ? this.carry : this.carry + text.slice(start, Math.min(nl, start + Math.max(0, room)));
      this.carry = "";
      this.overflowed = false;
      onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
      start = nl + 1;
      nl = text.indexOf("\n", start);
    }
    if (start < text.length && !this.overflowed) {
      const room = MAX_LIVE_LINE_CHARS - this.carry.length;
      const rest = text.length - start;
      this.carry += text.slice(start, start + Math.max(0, room));
      if (rest > room) this.overflowed = true;
    }
  }
}

/** The common live record of one turn (what is written for `watch` and `status`). */
export interface LiveTurnRecord {
  readonly turn_id: string;
  readonly role: string;
  readonly part: string | null;
  readonly provider: ProviderId;
  readonly started_at: string;
  readonly last_activity_at: string;
  readonly tool_calls: number;
  /** Null until the first event that says what the agent is doing, and always null for a provider with no parser. */
  readonly last_action: string | null;
  readonly files_touched: readonly string[];
  readonly bytes_received: number;
  readonly quiet: boolean;
  /** The last event name, for a provider whose events are not understood. */
  readonly last_event: string | null;
}

/** Folds one event into a copy of the record's counters. */
export interface LiveCounters {
  toolCalls: number;
  lastAction: string | null;
  lastEvent: string | null;
  files: string[];
}

export function newCounters(): LiveCounters {
  return { toolCalls: 0, lastAction: null, lastEvent: null, files: [] };
}

export function applyLiveEvent(c: LiveCounters, ev: LiveEvent): void {
  if (ev.toolCall === true) c.toolCalls += 1;
  if (ev.lastAction !== undefined) c.lastAction = ev.lastAction;
  if (ev.seen !== undefined) c.lastEvent = clean(ev.seen, 40);
  if (ev.file !== undefined && !c.files.includes(ev.file) && c.files.length < MAX_FILES_TOUCHED) c.files.push(ev.file);
}
