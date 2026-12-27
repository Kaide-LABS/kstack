// Live activity of one running provider turn: small pure parsers that read the provider's line-by-line JSON output AS IT ARRIVES and reduce it to
// a short record (what the agent is doing now, how many tool calls, which files). This is read-only observation. The end-of-turn interpretation in
// each adapter (`interpretResult`) is untouched and still reads the whole output after the process ends.
//
// What is understood, and from where (never guessed beyond it):
//   * codex-cli   `codex exec --json`: `item.started` / `item.completed` with an item of type command_execution {command}, file_change {changes:[{path}]},
//                 mcp_tool_call {server, tool}, agent_message (the shapes in src/osa/tokens.ts and its tests).
//                 web_search {query}, reasoning. A command shows its line when it starts.
//   * opencode    `run --format json`: `step_start`, `tool_use`, `step_finish`, `text`, `error` (src/adapters/opencode-cli.ts). A `tool_use` is printed when the
//                 tool has ENDED; its `part` holds {tool, state: {input}} (OpenCode's public source, `cli/cmd/run`).
//   * antigravity `stream-json`: `init`, `step_update {step_type, state}`, `result` (agy 1.3.3 fixture in antigravity-cli.test.ts). A step whose type is
//                 neither user_input nor agent_response counts as a tool call; only the name of its type is shown.
//   * kiro-cli    `stream-json` `{type, data}`: only `runStarted`, `metadata` and `runFinished` are known (kiro-cli.ts). Anything else is "activity seen".
//   * claude-code the live form (claude-stream.ts): `assistant` messages with text and tool_use blocks, `user` messages with the tools' results, and
//                 `stream_event`, the pieces of a message as the model writes it. A version without it prints one object at the end: only time is known.
//   * copilot     prints its answer only: only time is known.
// A provider without a parser gets the generic line: bytes received and the time of the last output.
//
// Nothing long or private is kept: paths are shortened, a command is cut and reduced to its program when anything in it looks like a secret, a web address
// loses what follows its path, and of what the AI writes only a short text between two steps is kept, cleaned of secrets before it is cut. Prompts, file
// contents, command output, the AI's thinking and answers in a form for machines are never read into the record.

import { StringDecoder } from "node:string_decoder";
import type { ProviderId } from "../domain/run.ts";
import { redactText } from "../util/redact.ts";

/** A line longer than this is cut (its tail is dropped); it is the cap that keeps memory bounded on any stream. */
export const MAX_LIVE_LINE_CHARS = 64 * 1024;
/** Most files kept in the record. */
export const MAX_FILES_TOUCHED = 20;
const MAX_PATH_CHARS = 80;
const MAX_COMMAND_CHARS = 40;
const MAX_SHOWN_CHARS = 80;
/** Steps kept in the record, the newest last. */
export const MAX_STEPS = 8;
const MAX_NOTE_CHARS = 200;
const NOTE_STEPS = 5;
/** How much of a long text is looked at: more than enough to take a secret out whole before it is cut. */
const MAX_READ_CHARS = 4000;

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
  /** What the agent does from this event on. */
  readonly doing?: LiveDoing;
  /** `lastAction` is a step of its own: a file, a command, a search. */
  readonly step?: boolean;
  /** The step before this event failed. */
  readonly failed?: boolean;
  /** Which steps failed, by their text, when the event says so: several can be under way at once. */
  readonly failedSteps?: readonly string[];
  /** So many characters more were written, of the answer or of what a tool is about to write. */
  readonly wrote?: number;
  /** A short text the AI wrote for a person between two steps, clean. */
  readonly note?: string;
}

/** `tool`: `lastAction` is under way. `writing`: a text or a file comes out of the model. `thinking`: neither. */
export type LiveDoing = "thinking" | "writing" | "tool";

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
  let p = path.slice(0, MAX_READ_CHARS).replace(/\\/g, "/");
  if (repoDir !== undefined) {
    const root = repoDir.replace(/\\/g, "/").replace(/\/+$/, "");
    if (root !== "" && p.toLowerCase().startsWith(`${root.toLowerCase()}/`)) p = p.slice(root.length + 1);
  }
  // Secrets out before the cut: half of one is no longer known as one.
  p = clean(redactText(p), MAX_READ_CHARS);
  return p.length > MAX_PATH_CHARS ? `…${p.slice(p.length - (MAX_PATH_CHARS - 1))}` : p;
}

/** Places where a command can hold a secret that has no look of its own: a name and password, a value given to a variable, a password option, the end of an address. */
const MAY_HOLD_SECRET = [
  /\s(?:-u|--user|--proxy-user)[\s=]*["']?[^\s"':]+:\S/,
  /(?:^|[\s;&|(])[A-Za-z_][A-Za-z0-9_]*=["']?[^\s"']/,
  /:\/\/[^\s/]*@|:\/\/[^\s"']*[?#]\S/,
  /\b(?:mysql\w*|mariadb\S*|sshpass)\b[^;&|]*\s-p/,
  /\blogin\b[^;&|]*\s-p/,
  /\bopenssl\b[^;&|]*\s-(?:k|K|pass\w*)\s/,
];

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
  if (program === "" || SECRETISH.test(program) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(first)) return "a command";
  const second = tokens[1];
  const plainSub = second !== undefined && /^[a-z][a-z0-9:_-]{0,15}$/i.test(second) && !SECRETISH.test(second);
  return clean(plainSub ? `${program} ${second}` : program, MAX_COMMAND_CHARS);
}

/** Text of an AI, a file name or a search, for one line: secrets out first, then the cut. */
function safe(text: string, max: number): string {
  return clean(redactText(text.slice(0, MAX_READ_CHARS)), max);
}

/** The command an agent runs, for a person: without the shell around it, `cd ... &&` and variables before it. Reduced to its program when it may hold a secret. */
export function describeCommand(command: string): string {
  let text = command.trim().slice(0, MAX_READ_CHARS);
  const wrapped = /^\S*(?:bash|zsh|sh)(?:\.exe)?\s+-l?c\s+(["'])([\s\S]*)\1$/.exec(text);
  if (wrapped !== null) text = wrapped[2] as string;
  text = text.replace(/^(?:cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*)+/, "");
  const plain = text.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s"']*)\s+)+/, "");
  // The program alone: the word behind it can be the secret (`echo hunter2 | docker login --password-stdin`).
  if (plain === "" || SECRETISH.test(text) || MAY_HOLD_SECRET.some((r) => r.test(plain)) || redactText(text) !== text) return summarizeCommand(/^(?:"[^"]*"|'[^']*'|\S+)/.exec(plain)?.[0] ?? "");
  return clean(plain, MAX_SHOWN_CHARS);
}

/** An address without its scheme and without what follows its path, where a key can stand. */
function describeAddress(url: string): string {
  const bare = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^/@\s]*@/, "").replace(/[?#][\s\S]*$/, "").replace(/^www\./i, "").replace(/\/$/, "");
  return safe(bare, MAX_SHOWN_CHARS);
}

/** What the AI wrote between two steps, for a person; null for an answer in a form for machines (JSON, code, KStack's own section marks) and for nothing. */
export function noteOf(text: string): string | null {
  const t = text.trim();
  if (t === "" || /^(?:[[{<]|```|={3,}|-{3,})/.test(t)) return null;
  return safe(t.replace(/^#+\s*/, ""), MAX_NOTE_CHARS);
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The step a tool call is, by the names the tools of Claude Code and OpenCode have. */
function describeTool(name: string, input: Record<string, unknown>, repoDir: string | undefined): { readonly lastAction: string; readonly file?: string } {
  const path = str(input["file_path"]) || str(input["filePath"]) || str(input["notebook_path"]) || str(input["path"]);
  const file = path === "" ? null : safe(shortPath(path, repoDir), MAX_SHOWN_CHARS);
  const quoted = (v: unknown): string => (str(v) === "" ? "" : ` for "${safe(str(v), 60)}"`);
  switch (name.toLowerCase()) {
    case "read":
    case "notebookread":
      return { lastAction: file === null ? "reading a file" : `reading ${file}` };
    case "write":
      return file === null ? { lastAction: "writing a file" } : { lastAction: `writing ${file}`, file };
    case "edit":
    case "multiedit":
    case "notebookedit":
    case "patch":
      return file === null ? { lastAction: "editing files" } : { lastAction: `editing ${file}`, file };
    case "bash":
    case "powershell":
    case "shell":
      return { lastAction: `running ${str(input["command"]) === "" ? "a command" : describeCommand(str(input["command"]))}` };
    case "grep":
      return { lastAction: `searching the files${quoted(input["pattern"])}` };
    case "glob":
    case "list":
    case "ls":
      return { lastAction: `looking for files${quoted(input["pattern"])}` };
    case "websearch":
      return { lastAction: `searching the web${quoted(input["query"])}` };
    case "webfetch":
      return { lastAction: str(input["url"]) === "" ? "reading a web page" : `reading the web page ${describeAddress(str(input["url"]))}` };
    case "task":
    case "agent":
      return { lastAction: "working with a helper of its own" };
    case "todowrite":
    case "todoread":
      return { lastAction: "updating its list of steps" };
    default:
      return { lastAction: `using the tool ${safe(name, 40)}` };
  }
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
  if (type === "turn.started" || type === "thread.started") return { lastAction: "thinking", doing: "thinking" };
  if (type !== "item.started" && type !== "item.completed") return { seen: type };
  const item = ev["item"];
  if (!isRecord(item)) return { seen: type };
  const done = type === "item.completed";
  const when = { ...(done ? { toolCall: true } : {}), step: true, doing: done ? "thinking" : "tool" } as const;
  switch (item["type"]) {
    case "command_execution": {
      const exit = item["exit_code"];
      return { ...when, ...(done && typeof exit === "number" && exit !== 0 ? { failed: true } : {}), lastAction: `running ${str(item["command"]) === "" ? "a command" : describeCommand(str(item["command"]))}` };
    }
    case "file_change": {
      const changes = item["changes"];
      const first = Array.isArray(changes) && isRecord(changes[0]) && typeof changes[0]["path"] === "string" ? shortPath(changes[0]["path"], repoDir) : null;
      return { ...when, lastAction: first === null ? "editing files" : `editing ${first}`, ...(first !== null ? { file: first } : {}) };
    }
    case "web_search":
      return { ...when, lastAction: str(item["query"]) === "" ? "searching the web" : `searching the web for "${safe(str(item["query"]), 60)}"` };
    case "mcp_tool_call":
      return { ...when, lastAction: str(item["tool"]) === "" ? "working" : `using the tool ${safe(str(item["tool"]), 40)}` };
    case "agent_message": {
      const note = done ? noteOf(str(item["text"])) : null;
      return { lastAction: "writing reply", doing: "thinking", ...(note === null ? {} : { note }) };
    }
    default:
      return { lastAction: "thinking", doing: "thinking" };
  }
}

/** opencode: step_start / tool_use / step_finish / text / error. A tool_use tells of a tool that has ended. */
function parseOpenCode(ev: Record<string, unknown>, repoDir: string | undefined): LiveEvent | null {
  const type = typeOf(ev, "type");
  const part = isRecord(ev["part"]) ? ev["part"] : {};
  switch (type) {
    case "step_start":
      return { lastAction: "thinking", doing: "thinking" };
    case "tool_use": {
      const state = isRecord(part["state"]) ? part["state"] : {};
      const tool = str(part["tool"]);
      const what = tool === "" ? { lastAction: "working" } : describeTool(tool, isRecord(state["input"]) ? state["input"] : {}, repoDir);
      return { toolCall: true, step: true, doing: "thinking", ...(state["status"] === "error" ? { failed: true } : {}), ...what };
    }
    case "text": {
      const note = noteOf(str(part["text"]));
      return { lastAction: "writing reply", doing: "thinking", ...(note === null ? {} : { note }) };
    }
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
  if (stepType === "agent_response") return { lastAction: "writing reply", doing: "writing", wrote: str(step["text_delta"]).length };
  if (stepType === "user_input" || stepType === null) return { lastAction: "thinking", doing: "thinking" };
  const index = String(step["step_index"] ?? "");
  const first = !counted.has(index);
  if (first && counted.size < 10_000) counted.add(index);
  const name = safe(stepType.replace(/[_-]+/g, " "), 40);
  return { ...(first ? { toolCall: true } : {}), step: true, doing: step["state"] === "DONE" ? "thinking" : "tool", lastAction: name === "run command" ? "running a command" : `working (${name})` };
}

/** claude-code, one per turn: what a message holds, and its pieces while the model writes it. */
class ClaudeReader {
  private readonly repoDir: string | undefined;
  private readonly counted = new Set<string>();
  /** The steps under way, by the id of their tool call: Claude Code can start several at once. */
  private readonly open = new Map<string, string>();
  /** The tool whose input the model is writing now, with the start of that input. */
  private tool: { readonly name: string; json: string; named: boolean } | null = null;

  constructor(repoDir: string | undefined) {
    this.repoDir = repoDir;
  }

  read(ev: Record<string, unknown>): LiveEvent | null {
    const type = typeOf(ev, "type");
    if (type === null) return null;
    if (type === "stream_event") {
      if (!isRecord(ev["event"])) return null;
      // The model speaks again only when all its tools have answered; a result too long to be read is made good here. A helper's messages say whose they are.
      if (ev["event"]["type"] === "message_start" && typeof ev["parent_tool_use_id"] !== "string") this.open.clear();
      return this.piece(ev["event"]);
    }
    if (type === "assistant") return this.message(ev["message"]);
    if (type === "user") return this.results(ev["message"]);
    if (type === "system" && ev["subtype"] === "api_retry") return { lastAction: "waiting, because the AI service did not answer; it is asked again", doing: "tool" };
    if (type === "system" && ev["subtype"] === "init") return { doing: "thinking" };
    return { seen: type };
  }

  /** A line that was too long to be read whole: what its start says. */
  cut(line: string): LiveEvent | null {
    if (/^\{"type":"user"/.test(line)) {
      this.open.clear();
      return { doing: "thinking" };
    }
    const m = /^\{"type":"assistant"[\s\S]*?"type":"tool_use"[\s\S]*?"name":"(\w{1,60})"/.exec(line);
    if (m === null) return null;
    const path = /"(?:file_path|notebook_path)":"((?:[^"\\]|\\.){1,400})"/.exec(line)?.[1];
    return { toolCall: true, step: true, doing: "tool", ...describeTool(m[1] as string, path === undefined ? {} : { file_path: unquoted(path) }, this.repoDir) };
  }

  private message(message: unknown): LiveEvent | null {
    const content = isRecord(message) ? message["content"] : null;
    if (!Array.isArray(content)) return null;
    let out: LiveEvent = {};
    for (const b of content) {
      if (!isRecord(b)) continue;
      if (b["type"] === "text") {
        const note = noteOf(str(b["text"]));
        if (note !== null) out = { ...out, note };
      } else if (b["type"] === "tool_use") {
        const id = str(b["id"]);
        const fresh = !this.counted.has(id);
        if (fresh && this.counted.size < 10_000) this.counted.add(id);
        const what = describeTool(str(b["name"]), isRecord(b["input"]) ? b["input"] : {}, this.repoDir);
        if (fresh && this.open.size < 100) this.open.set(id, what.lastAction);
        out = { ...out, ...(fresh ? { toolCall: true } : {}), step: true, doing: "tool", ...what };
      }
    }
    return Object.keys(out).length === 0 ? null : out;
  }

  private results(message: unknown): LiveEvent | null {
    const content = isRecord(message) ? message["content"] : null;
    const results = Array.isArray(content) ? content.filter((b): b is Record<string, unknown> => isRecord(b) && b["type"] === "tool_result") : [];
    if (results.length === 0) return null;
    const failedSteps = results.flatMap((b) => (b["is_error"] === true ? [this.open.get(str(b["tool_use_id"])) ?? ""] : [])).filter((s) => s !== "");
    for (const b of results) this.open.delete(str(b["tool_use_id"]));
    const still = [...this.open.values()].at(-1);
    return { ...(still === undefined ? { doing: "thinking" } : { doing: "tool", lastAction: still }), ...(failedSteps.length > 0 ? { failedSteps } : {}) };
  }

  private piece(ev: Record<string, unknown>): LiveEvent | null {
    const block = isRecord(ev["content_block"]) ? ev["content_block"] : {};
    const delta = isRecord(ev["delta"]) ? ev["delta"] : {};
    switch (ev["type"]) {
      case "content_block_start":
        this.tool = block["type"] === "tool_use" ? { name: str(block["name"]), json: "", named: false } : null;
        return block["type"] === "text" ? { doing: "writing", lastAction: "writing reply" } : { doing: "thinking" };
      case "content_block_delta": {
        if (delta["type"] === "text_delta") return { doing: "writing", lastAction: "writing reply", wrote: str(delta["text"]).length };
        if (delta["type"] !== "input_json_delta" || this.tool === null) return null;
        const more = str(delta["partial_json"]);
        const { tool } = this;
        // Only a file is long enough in the making to be worth a word before the tool itself starts.
        if (!/^(?:write|edit|multiedit|notebookedit)$/i.test(tool.name)) return null;
        if (tool.json.length < 1000) tool.json += more.slice(0, 1000);
        const path = tool.named ? undefined : /"(?:file_path|notebook_path)"\s*:\s*"((?:[^"\\]|\\.){1,400})"/.exec(tool.json)?.[1];
        if (path !== undefined) tool.named = true;
        return { doing: "writing", wrote: more.length, ...(path === undefined ? {} : { lastAction: describeTool("write", { file_path: unquoted(path) }, this.repoDir).lastAction }) };
      }
      case "content_block_stop":
        this.tool = null;
        return null;
      default:
        return null;
    }
  }
}

/** The text of a JSON string whose quotes were taken off. */
function unquoted(json: string): string {
  try {
    return JSON.parse(`"${json}"`) as string;
  } catch {
    return json;
  }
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

/** A parser for one provider's stream. A provider with no streamed events (copilot) or no parser returns a parser that understands nothing. */
export function liveParserFor(provider: ProviderId, repoDir?: string): LiveParser {
  const counted = new Set<string>();
  const claude = new ClaudeReader(repoDir);
  return {
    parse(line: string): LiveEvent | null {
      try {
        const ev = parseObject(line);
        if (ev === null) {
          if (line.length < MAX_LIVE_LINE_CHARS) return null;
          if (provider === "claude-code") return claude.cut(line);
          // The long output of a command stands behind what it was.
          return provider === "codex-cli" && /^\{"type":"item\.completed"[\s\S]{0,300}?"type":"(?:command_execution|mcp_tool_call)"/.test(line) ? { toolCall: true, doing: "thinking" } : null;
        }
        switch (provider) {
          case "codex-cli":
            return parseCodex(ev, repoDir);
          case "opencode-cli":
            return parseOpenCode(ev, repoDir);
          case "antigravity-cli":
            return parseAntigravity(ev, counted);
          case "kiro-cli":
            return parseKiro(ev);
          case "claude-code":
            return claude.read(ev);
          default:
            return null;
        }
      } catch {
        return null;
      }
    },
  };
}

/** True for a provider whose events are understood well enough to show an action. */
export function hasLiveParser(provider: ProviderId): boolean {
  return provider === "claude-code" || provider === "codex-cli" || provider === "opencode-cli" || provider === "antigravity-cli";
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

/** The common live record of one turn (what is written for `watch`, `status` and the chat). */
export interface LiveTurnRecord {
  readonly turn_id: string;
  readonly role: string;
  readonly part: string | null;
  /** Null for a test run, which is no AI. */
  readonly provider: ProviderId | null;
  readonly model?: string | null;
  /** What a call outside the build is for (`intake`, `research:<topic>`, `spec`, ...), or `tests`. Absent for a builder's or reviewer's turn. */
  readonly purpose?: string;
  /** More about that: the topic, the debater, when the tests run. */
  readonly about?: string;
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
  /** What it does since `doing_since`; null while nothing is known. */
  readonly doing: LiveDoing | null;
  readonly doing_since: string;
  /** Characters written since then. */
  readonly written: number;
  /** The last steps, the newest last. */
  readonly steps: readonly string[];
  /** The last short text the AI wrote between its steps. */
  readonly note: string | null;
}

/** A turn that has ended. */
export interface EndedTurnRecord extends LiveTurnRecord {
  readonly ended_at: string;
  readonly ok: boolean;
  /** Why it failed, or what came out of it, in a few words. */
  readonly result: string | null;
}

/** Folds one event into a copy of the record's counters. */
export interface LiveCounters {
  toolCalls: number;
  lastAction: string | null;
  lastEvent: string | null;
  files: string[];
  doing: LiveDoing | null;
  written: number;
  steps: string[];
  note: string | null;
  /** Steps since the note. */
  noteAge: number;
}

export function newCounters(): LiveCounters {
  return { toolCalls: 0, lastAction: null, lastEvent: null, files: [], doing: null, written: 0, steps: [], note: null, noteAge: 0 };
}

/** Folds one event in; true when what the agent does is another thing from here on. */
export function applyLiveEvent(c: LiveCounters, ev: LiveEvent): boolean {
  const changed = (ev.doing !== undefined && ev.doing !== c.doing) || (ev.step === true && ev.doing === "tool" && ev.lastAction !== c.lastAction);
  if (ev.toolCall === true) c.toolCalls += 1;
  if (ev.lastAction !== undefined) c.lastAction = ev.lastAction;
  if (ev.seen !== undefined) c.lastEvent = clean(ev.seen, 40);
  if (ev.file !== undefined && !c.files.includes(ev.file) && c.files.length < MAX_FILES_TOUCHED) c.files.push(ev.file);
  if (changed) c.written = 0;
  if (ev.doing !== undefined) c.doing = ev.doing;
  if (ev.wrote !== undefined) c.written += ev.wrote;
  if (ev.note !== undefined) {
    c.note = ev.note;
    c.noteAge = 0;
  }
  // The end of a step repeats its start.
  if (ev.step === true && ev.lastAction !== undefined && c.steps.at(-1) !== ev.lastAction) {
    c.steps.push(ev.lastAction);
    if (c.steps.length > MAX_STEPS) c.steps.shift();
    // What it wrote belongs to the steps right after it.
    c.noteAge += 1;
    if (c.noteAge > NOTE_STEPS) c.note = null;
  }
  if (ev.failed === true && c.steps.length > 0) {
    const last = c.steps.at(-1) as string;
    if (!last.endsWith(" (failed)")) c.steps[c.steps.length - 1] = `${last} (failed)`;
  }
  for (const step of ev.failedSteps ?? []) {
    const at = c.steps.lastIndexOf(step);
    if (at !== -1) c.steps[at] = `${step} (failed)`;
  }
  return changed;
}
