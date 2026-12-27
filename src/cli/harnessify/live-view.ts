// The live view of running turns for `harnessify watch` and `status`: reads the small file the turn monitor writes (src/dispatch/live-turn.ts) and
// shows one line per running turn, e.g. `Part A | kiro-cli | builder | 42s | editing src/lru.js | 3 tool calls`. Read-only; a missing or unreadable
// file just means there is nothing to show.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { nowWords, purposeWords, secondsSince } from "./turn-words.ts";

/** Same name as `LIVE_TURNS_FILE` in src/dispatch/live-turn.ts (kept here so the CLI reader has no dependency on the dispatch code). */
const LIVE_FILE = "live-turns.json";
const MAX_TURNS = 50;

/** One running turn as read from the live file. */
export interface LiveTurnView {
  turn_id: string;
  role: string;
  part: string | null;
  provider: string;
  started_at: string;
  last_activity_at: string;
  tool_calls: number;
  last_action: string | null;
  files_touched: string[];
  bytes_received: number;
  quiet: boolean;
  last_event: string | null;
  /** Null for a builder's or reviewer's turn. */
  purpose: string | null;
  about: string | null;
  model: string | null;
  /** Null when nothing is known of what it does, also in a file an earlier version wrote. */
  doing: "thinking" | "writing" | "tool" | null;
  doing_since: string | null;
  written: number;
  steps: string[];
  note: string | null;
}

/** A turn that has ended, as the live file keeps the last few. */
export interface EndedTurnView extends LiveTurnView {
  ended_at: string;
  ok: boolean;
  result: string | null;
}

/** What the live file of a run says. */
export interface LiveFile {
  readonly turns: LiveTurnView[];
  readonly ended: EndedTurnView[];
  /** The process that wrote it, or null. */
  readonly pid: number | null;
}

function str(v: unknown, fallback: string): string {
  return typeof v === "string" ? v.slice(0, 200) : fallback;
}
function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

const text = (v: unknown, max = 200): string | null => (typeof v === "string" ? v.slice(0, max) : null);

function viewOf(o: Record<string, unknown>): LiveTurnView {
  const doing = o["doing"];
  return {
    turn_id: str(o["turn_id"], "?"),
    role: str(o["role"], "turn"),
    part: typeof o["part"] === "string" ? o["part"].slice(0, 40) : null,
    provider: str(o["provider"], o["provider"] === null ? "" : "?"),
    started_at: str(o["started_at"], ""),
    last_activity_at: str(o["last_activity_at"], ""),
    tool_calls: num(o["tool_calls"]),
    last_action: typeof o["last_action"] === "string" ? o["last_action"] : null,
    files_touched: Array.isArray(o["files_touched"]) ? o["files_touched"].filter((f): f is string => typeof f === "string").slice(0, 20) : [],
    bytes_received: num(o["bytes_received"]),
    quiet: o["quiet"] === true,
    last_event: typeof o["last_event"] === "string" ? o["last_event"] : null,
    purpose: text(o["purpose"]),
    about: text(o["about"]),
    model: text(o["model"], 80),
    doing: doing === "thinking" || doing === "writing" || doing === "tool" ? doing : null,
    doing_since: text(o["doing_since"], 40),
    written: num(o["written"]),
    steps: Array.isArray(o["steps"]) ? o["steps"].flatMap((x) => (typeof x === "string" ? [x.slice(0, 200)] : [])).slice(-8) : [],
    note: text(o["note"], 400),
  };
}

const views = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.slice(0, MAX_TURNS).filter((t): t is Record<string, unknown> => typeof t === "object" && t !== null) : []);

/** The live file of a run folder; empty when there is none or it does not parse. Never throws. */
export async function readLiveFile(folder: string): Promise<LiveFile> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(folder, LIVE_FILE), "utf8"));
    const file = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
    return {
      turns: views(file["turns"]).map(viewOf),
      ended: views(file["ended"]).map((o) => ({ ...viewOf(o), ended_at: str(o["ended_at"], ""), ok: o["ok"] === true, result: text(o["result"]) })),
      pid: typeof file["pid"] === "number" ? file["pid"] : null,
    };
  } catch {
    return { turns: [], ended: [], pid: null };
  }
}

/** `42s`, `3m 05s`. */
export function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${String(seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m)}m ${String(s).padStart(2, "0")}s`;
}

/** The part of a line that does not change with the clock, so a plain (non-terminal) watch prints a line again only when something real changed. */
export function liveLineKey(t: LiveTurnView): string {
  if (t.doing !== null || t.purpose !== null) return [t.part ?? "", t.provider, t.role, t.purpose ?? "", t.last_action ?? "", t.doing === "thinking" && t.quiet ? "quiet" : "", t.note ?? ""].join("\u0001");
  return [t.part ?? "", t.provider, t.role, t.last_action ?? "", String(t.tool_calls), t.last_event ?? "", t.bytes_received > 0 ? "out" : "", t.quiet ? "quiet" : ""].join("\u0001");
}

/** One line for one running turn. `nowMs` is the clock the elapsed time and the quiet wording are read from. */
export function renderLiveLine(t: LiveTurnView, nowMs: number): string {
  const parts: string[] = [];
  if (t.part !== null) parts.push(`Part ${t.part}`);
  if (t.provider !== "") parts.push(t.provider);
  parts.push(purposeWords(t) ?? t.role, formatElapsed(Math.round(secondsSince(t.started_at, nowMs))));
  if (t.doing !== null || t.purpose !== null) {
    parts.push(nowWords(t, nowMs));
    if (t.provider !== "") parts.push(`${String(t.tool_calls)} tool call${t.tool_calls === 1 ? "" : "s"}`);
    if (t.note !== null) parts.push(`"${t.note}"`);
    if (t.quiet && t.provider !== "") parts.push(`no output for ${String(Math.round(secondsSince(t.last_activity_at, nowMs)))} s`);
    return parts.join(" | ");
  }
  if (t.last_action !== null) {
    parts.push(t.last_action, `${String(t.tool_calls)} tool call${t.tool_calls === 1 ? "" : "s"}`);
  } else if (t.last_event !== null) {
    parts.push(`activity seen (${t.last_event})`);
  } else if (t.bytes_received > 0) {
    parts.push(`output received (${String(t.bytes_received)} bytes)`);
  } else {
    parts.push("no output yet");
  }
  if (t.quiet) parts.push(`no output for ${String(Math.round(secondsSince(t.last_activity_at, nowMs)))} s`);
  return parts.join(" | ");
}

/** A turn can work for a quarter of an hour without news. Its line is then printed again now and then, so that a log shows that it still works. */
const SAY_AGAIN_MS = 180_000;

/**
 * Prints the live lines of `watch`. On a terminal the block of lines is redrawn in place; otherwise a line is appended only when its content
 * changed (not merely its elapsed time), or after minutes without a change, so a log stays short.
 */
export class LiveWatchPrinter {
  private readonly tty: boolean;
  private drawn = 0;
  private readonly lastKey = new Map<string, { readonly key: string; readonly at: number }>();

  constructor(tty: boolean) {
    this.tty = tty;
  }

  /** Removes the drawn block (terminal only), so an event line can be printed above it. */
  clear(write: (s: string) => void): void {
    if (this.tty && this.drawn > 0) write(`\x1b[${String(this.drawn)}A\x1b[0J`);
    this.drawn = 0;
  }

  /** Shows the current turns. `last` is the final call: a terminal block is left cleared. */
  update(turns: readonly LiveTurnView[], nowMs: number, write: (s: string) => void): void {
    if (this.tty) {
      this.clear(write);
      for (const t of turns) write(`${renderLiveLine(t, nowMs)}\n`);
      this.drawn = turns.length;
      return;
    }
    const seen = new Set<string>();
    for (const t of turns) {
      seen.add(t.turn_id);
      const key = liveLineKey(t);
      const last = this.lastKey.get(t.turn_id);
      if (last?.key === key && nowMs - last.at < SAY_AGAIN_MS) continue;
      this.lastKey.set(t.turn_id, { key, at: nowMs });
      write(`${renderLiveLine(t, nowMs)}\n`);
    }
    for (const id of [...this.lastKey.keys()]) if (!seen.has(id)) this.lastKey.delete(id);
  }
}
