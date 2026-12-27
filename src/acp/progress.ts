// What a running KStack run looks like in an ACP client. Reads the files the run already writes (events.jsonl, build-turns.json, parts.json,
// live-turns.json: the same ones `harnessify watch` reads) and turns them into session updates: the stages as a plan, each builder and reviewer turn as a
// tool call, one tool call per part when several builders work at once, and the files each of them changed as diffs. Read-only: it never touches the run.

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { PlanEntryStatus, SessionUpdate, ToolCallContent, ToolCallStatus, ToolKind } from "@agentclientprotocol/sdk";
import { eventLogPath } from "../cli/harnessify/run-store.ts";
import { readLiveTurns, renderLiveLine } from "../cli/harnessify/live-view.ts";
import type { LiveTurnView } from "../cli/harnessify/live-view.ts";
import { EventTailer } from "../cli/harnessify/tailer.ts";
import { readPartsIndex } from "../dispatch/parts-index.ts";
import { readTurnLedger } from "../dispatch/turn-ledger.ts";
import type { TurnLedgerEntry } from "../dispatch/turn-ledger.ts";
import { readWorktreeRegistry } from "../dispatch/worktree-registry.ts";
import { osaDir } from "../util/paths.ts";
import { inline, quoteList } from "./quote.ts";
import { blobContentAt, changedPathsNoRenames, isOsaPath, projectIn } from "../verify/git.ts";

/** Sends one update; false when the client could not be reached. */
export type SendUpdate = (update: SessionUpdate) => Promise<boolean>;

/** The stages a person sees, in order. */
export const STAGES = ["Understand the request and write a plan", "Research", "Write and check the spec", "Your approval", "Build, with an independent review", "Final check and summary"] as const;
export const STAGE = { plan: 0, research: 1, spec: 2, approval: 3, build: 4, final: 5 } as const;

/** The plan update when `current` is the stage under way; `STAGES.length` means everything is done. Pure. */
export function planUpdate(current: number, buildNote = ""): SessionUpdate {
  return {
    sessionUpdate: "plan",
    entries: STAGES.map((content, i) => ({
      content: i === STAGE.build && buildNote !== "" ? `${content} (${buildNote})` : content,
      priority: "medium" as const,
      status: (i < current ? "completed" : i === current ? "in_progress" : "pending") satisfies PlanEntryStatus,
    })),
  };
}

/** One message of its own. The blank line keeps messages apart in clients that join chunks and ignore message ids. */
export function textUpdate(text: string): SessionUpdate {
  return { sessionUpdate: "agent_message_chunk", messageId: randomUUID(), content: { type: "text", text: `${text.trim()}\n\n` } };
}

/** Provider-reported usage of a whole run, in the shape ACP gives `PromptResponse.usage`. */
export interface AcpUsage {
  readonly totalTokens: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedReadTokens: number;
  readonly cachedWriteTokens: number;
}

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const record = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

/**
 * The usage in a run's `token_breakdown` event, or null unless every AI call of the run reported its own numbers: KStack's totals are otherwise estimates
 * (characters / 4), which are never passed on as usage. Claude Code counts cached input apart from `inputTokens`, Codex inside it; ACP's input is all of it. Pure.
 */
export function usageOf(data: Record<string, unknown>): AcpUsage | null {
  if (data["scope"] !== "run" || data["unreportedRuns"] !== 0) return null;
  const runs = count(data["reportedRuns"]);
  if (runs === 0 || runs < count(data["calls"])) return null;
  const sum = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0 };
  for (const [provider, raw] of Object.entries(record(data["byProvider"]))) {
    const u = record(raw);
    const read = count(u["cacheReadTokens"]);
    const write = count(u["cacheCreationTokens"]);
    if (provider !== "claude-code" && provider !== "codex-cli") return null;
    sum.inputTokens += count(u["inputTokens"]) + (provider === "claude-code" ? read + write : 0);
    sum.outputTokens += count(u["outputTokens"]);
    sum.cachedReadTokens += read;
    sum.cachedWriteTokens += write;
  }
  return { totalTokens: sum.inputTokens + sum.outputTokens, ...sum };
}

// ---- file changes ----------------------------------------------------------------------------------------------------------------

const MAX_DIFF_FILES = 20;
const MAX_DIFF_CHARS = 100_000;

export interface Changes {
  readonly content: ToolCallContent[];
  readonly locations: { path: string }[];
}

/** The committed changes between two commits as ACP diffs. Run records (`runs/`, `.osa/`) are left out; big or binary files are only named. */
export async function changesBetween(repoDir: string, from: string, to: string): Promise<Changes> {
  const none: Changes = { content: [], locations: [] };
  if (from === to) return none;
  try {
    const paths = (await changedPathsNoRenames(repoDir, from, to)).filter((p) => !isOsaPath(p) && !p.startsWith("runs/"));
    const content: ToolCallContent[] = [];
    const named: string[] = [];
    for (const [i, p] of paths.entries()) {
      if (i >= MAX_DIFF_FILES) {
        named.push(p);
        continue;
      }
      const [oldText, newText] = [await blobContentAt(repoDir, from, p), await blobContentAt(repoDir, to, p)];
      const all = (oldText ?? "") + (newText ?? "");
      if (all.length > MAX_DIFF_CHARS || all.includes("\0")) named.push(p);
      else content.push({ type: "diff", path: join(repoDir, p), oldText, newText: newText ?? "" });
    }
    if (named.length > 0) content.push(textContent(`Also changed (not shown)${named.length > 50 ? `, with ${String(named.length - 50)} more` : ""}:\n${quoteList(named.slice(0, 50))}`));
    return { content, locations: paths.slice(0, MAX_DIFF_FILES).map((p) => ({ path: join(repoDir, p) })) };
  } catch {
    // Showing changes is a courtesy: a commit that cannot be read never disturbs the run.
    return none;
  }
}

const textContent = (text: string): ToolCallContent => ({ type: "content", content: { type: "text", text } });

// ---- the follower ----------------------------------------------------------------------------------------------------------------

/** One entry of the client's list: a turn, a whole part, or a stage. */
interface Item {
  readonly id: string;
  readonly title: string;
  readonly kind: ToolKind;
  readonly status: ToolCallStatus;
  /** What it is doing now, or how it ended. */
  readonly line: string;
  /** The commits it made, once it has ended. */
  readonly range: { readonly from: string; readonly to: string } | null;
}

const TURN_STATUS: Readonly<Record<TurnLedgerEntry["state"], ToolCallStatus>> = { started: "in_progress", completed: "completed", failed: "failed", stopped: "failed" };
const PART_STATUS = { pending: "pending", running: "in_progress", built: "completed", stopped: "failed", failed: "failed" } as const;
const turnKey = (e: TurnLedgerEntry): string => `${e.phase_run_id}/t${String(e.turn_index)}`;
const letterOf = (part: string): string => part.slice(-1).toUpperCase();

function turnTitle(e: TurnLedgerEntry): string {
  const role = e.archetype === "reviewer" ? (e.purpose === "spec_fix" ? "Reviewer, correction" : "Reviewer") : e.purpose === "fix" ? "Builder, fixing the tests" : "Builder";
  return `Phase ${String(e.phase)} · ${e.part !== undefined ? `Part ${letterOf(e.part)} · ` : ""}${role} (${e.provider})`;
}

/** The commits of a turn (or of a part's turns, in order), when all of them have ended. */
function rangeOf(turns: readonly TurnLedgerEntry[]): Item["range"] {
  const from = turns[0]?.head_before;
  const to = turns.at(-1)?.head_after;
  return from === undefined || to === undefined ? null : { from, to };
}

/** The result of a test run in the words of the last message: what nobody can say is not said as a failure. */
function testsWords(result: string, skipped: unknown): string {
  if (result === "no_tests") return "no tests yet";
  if (result === "could_not_start") return "KStack could not run them on this computer, so it cannot say";
  return `${inline(result)}${typeof skipped === "number" ? `, ${String(skipped)} skipped` : ""}`;
}

export class RunFollower {
  readonly runId: string;
  private readonly repoDir: string;
  private readonly folder: string;
  private readonly send: SendUpdate;
  private readonly tailer: EventTailer;
  /** Per tool call: what the client was last told. */
  private readonly sent = new Map<string, { item: Item; key: string }>();
  /** Turns and parts that had already ended when following began: an earlier turn of this chat showed them. */
  private readonly before = new Set<string>();
  private readonly shownRanges = new Set<string>();
  private readonly stages = new Map<string, Item>();
  /** The turns of each part, by its name. */
  private readonly partTurns = new Map<string, readonly TurnLedgerEntry[]>();
  private stage: number;
  private buildNote = "";
  private researched = 0;
  private lastSaid = "";
  /** The reasons for building one part after the other that were said already. */
  private readonly saidOneAfterTheOther = new Set<string>();
  usage: AcpUsage | null = null;

  constructor(input: { readonly repoDir: string; readonly runId: string; readonly stage: number; readonly send: SendUpdate }) {
    this.repoDir = input.repoDir;
    this.runId = input.runId;
    this.stage = input.stage;
    this.send = input.send;
    this.folder = join(osaDir(input.repoDir), "runs", input.runId);
    this.tailer = new EventTailer(eventLogPath(this.folder));
  }

  /** Notes what has already happened, so only what is new is shown. Call it before the run is started or released. */
  async start(): Promise<void> {
    await this.tailer.poll();
    for (const item of await this.buildItems()) if (item.status === "completed" || item.status === "failed") this.before.add(item.id);
    await this.showPlan();
  }

  private async showPlan(): Promise<void> {
    await this.send(planUpdate(this.stage, this.buildNote));
  }

  private async moveTo(stage: number): Promise<void> {
    if (stage <= this.stage) return;
    this.stage = stage;
    await this.showPlan();
  }

  /** Shows everything that changed since the last call. */
  async poll(): Promise<void> {
    for (const line of await this.tailer.poll()) {
      let event: unknown;
      let data: Record<string, unknown> = {};
      try {
        const e = record(JSON.parse(line));
        event = e["event"];
        data = record(e["data"]);
      } catch {
        continue;
      }
      if (typeof event === "string") await this.onEvent(event, data);
    }
    for (const item of [...this.stages.values(), ...(await this.buildItems())]) await this.show(item);
  }

  /** The run has ended or stopped being followed: nothing is left "in progress" in the client. */
  async finish(outcome: "done" | "gate" | "stopped", why = "The run stopped."): Promise<void> {
    await this.poll();
    for (const { item } of [...this.sent.values()]) {
      if (item.status !== "in_progress" && item.status !== "pending") continue;
      await this.show(outcome === "stopped" ? { ...item, status: "failed", line: why } : { ...item, status: "completed", line: "Done." });
    }
    if (outcome === "done") this.stage = STAGES.length;
    if (outcome === "gate") this.stage = STAGE.approval;
    await this.showPlan();
  }

  private setStage(name: "research" | "spec", status: ToolCallStatus, line: string): void {
    this.stages.set(name, { id: `${this.runId}:${name}`, title: name === "research" ? "Research" : "Write and check the spec", kind: name === "research" ? "search" : "think", status, line, range: null });
  }

  private async onEvent(event: string, d: Record<string, unknown>): Promise<void> {
    const phase = String(d["phase"]);
    const say = async (text: string): Promise<void> => {
      if (text === this.lastSaid) return;
      this.lastSaid = text;
      await this.send(textUpdate(text));
    };
    switch (event) {
      case "prd_locked":
        // Also logged when the spec is approved.
        if (this.stage > STAGE.research) return;
        await this.moveTo(STAGE.research);
        this.setStage("research", "in_progress", "Looking things up.");
        return;
      case "research_item_done":
        this.researched += 1;
        this.setStage("research", "in_progress", `${String(this.researched)} topic(s) finished.`);
        return;
      case "progress_marked":
        if (d["stage"] === "research") {
          this.setStage("research", "completed", `${String(this.researched)} topic(s) finished.`);
          this.setStage("spec", "in_progress", "Writing the spec.");
          await this.moveTo(STAGE.spec);
        } else if (d["stage"] === "spec") this.setStage("spec", "in_progress", "The spec is written; other AIs are checking it.");
        else if (d["stage"] === "agents") this.setStage("spec", "completed", "The spec is written and checked.");
        return;
      case "build_started":
        await this.moveTo(STAGE.build);
        return;
      case "parallel_decided":
        if (d["parallel"] === true) await say(`Phase ${phase} is built in parts, by several builders at once.`);
        else if (typeof d["to_person"] === "string") {
          // The same reason holds for most phases of a run: it is said once.
          const why = d["to_person"].replace(/^Phase \d+ /, "");
          if (!this.saidOneAfterTheOther.has(why)) await say(inline(d["to_person"]));
          this.saidOneAfterTheOther.add(why);
        }
        return;
      case "review_carried_on":
        await say(`Phase ${phase}: the joint review had already ended when the build stopped, and nothing changed since. It is not done again; the build goes on from there.`);
        return;
      case "review_restarted_from_join":
        if (d["cut_off"] === "review") {
          await say(`Phase ${phase}: the build had stopped while the joined work was being reviewed. KStack went back to the joined work and does the test run and the review again. What the earlier attempt had changed is kept on the branch \`${inline(String(d["branch"]))}\`.`);
          return;
        }
        await say(`Phase ${phase}: the build had stopped after the repair of the joined work had begun. KStack went back to the joined work and does the test run, the repair and the review again. The earlier repair is kept on the branch \`${inline(String(d["branch"]))}\`.`);
        return;
      case "part_waits_for_provider":
        await say(
          d["limited"] === true
            ? `Phase ${phase}: ${inline(String(d["provider"]))} is limiting requests right now (a usage limit, or it is busy). One of the two builders waits for the other, then tries again.`
            : `Phase ${phase}: ${inline(String(d["provider"]))} did not let two builders work at the same time. One of them waits for the other, then goes on.`,
        );
        return;
      case "combine_done":
        await say(`Phase ${phase}: the parts were combined. An independent reviewer checks the result.`);
        return;
      case "step14_done":
        this.buildNote = `phase ${phase} ${d["ok"] === true ? "finished" : "did not finish"}`;
        await this.showPlan();
        return;
      case "test_rerun":
        await say(`Phase ${phase}: ${inline(String(d["to_person"]))}`);
        return;
      case "test_suite_run":
        await say(`${d["kind"] === "baseline" ? "Tests before the build" : `Tests after phase ${phase}`}: ${testsWords(String(d["result"]), d["skipped"])}.`);
        return;
      case "turn_retried":
        await say(`A ${d["role"] === "reviewer" ? "reviewer" : "builder"} turn is tried again (${inline(String(d["reason"]))}).`);
        return;
      case "application_check":
        await this.moveTo(STAGE.final);
        return;
      case "token_breakdown":
        if (d["scope"] === "run") {
          this.usage = usageOf(d);
          await this.moveTo(STAGE.final);
        }
        return;
      default:
        return;
    }
  }

  /** The builder and reviewer turns, and the parts, as the run's own records show them now. A record that cannot be read shows nothing. */
  private async buildItems(): Promise<Item[]> {
    const turns = (await readTurnLedger(this.repoDir, this.runId).catch(() => null))?.entries ?? [];
    const parts = (await readPartsIndex(this.repoDir, this.runId).catch(() => null))?.entries ?? [];
    if (turns.length === 0 && parts.length === 0) return [];
    // Each part keeps the ledger of its own turns in its worktree, which is removed at some point after the parts are combined: what was read last is kept.
    if (parts.length > 0) {
      const worktrees = (await readWorktreeRegistry(this.repoDir, this.runId).catch(() => null))?.entries ?? [];
      for (const w of worktrees) {
        const own = await projectIn(w.path, this.repoDir).then((dir) => readTurnLedger(dir, this.runId)).catch(() => null);
        if (own !== null) this.partTurns.set(w.part, own.entries);
      }
    }
    const live = new Map<string, LiveTurnView>((await readLiveTurns(this.folder)).map((t) => [t.turn_id, t]));
    const lineFor = (last: TurnLedgerEntry | undefined): string => {
      if (last === undefined) return "Waiting to start.";
      if (last.state === "started") {
        const t = live.get(turnKey(last));
        return t === undefined ? "Working." : renderLiveLine(t, Date.now());
      }
      return last.state === "completed" ? "Done." : `Stopped${last.failure_kind === null ? "" : ` (${last.failure_kind})`}.`;
    };
    const items: Item[] = [];
    for (const p of [...parts].sort((x, y) => x.phase - y.phase || x.part.localeCompare(y.part))) {
      const own = (this.partTurns.get(p.name) ?? []).filter((t) => t.archetype === "executor");
      const status = PART_STATUS[p.state];
      const providers = [...new Set(own.map((t) => t.provider))].join(", ");
      items.push({
        id: `${this.runId}:${p.name}`,
        title: `Phase ${String(p.phase)} · Part ${p.part}${providers === "" ? "" : ` · ${providers}`}`,
        kind: "other",
        status,
        line: status === "completed" ? "Built." : lineFor(own.at(-1)),
        range: status === "completed" || status === "failed" ? rangeOf(own) : null,
      });
    }
    for (const t of [...turns, ...[...this.partTurns].flatMap(([part, own]) => own.filter((t) => t.archetype === "reviewer").map((t) => ({ ...t, part })))]) {
      items.push({ id: turnKey(t), title: turnTitle(t), kind: "other", status: TURN_STATUS[t.state], line: lineFor(t), range: t.state === "started" ? null : rangeOf([t]) });
    }
    return items;
  }

  private async show(item: Item): Promise<void> {
    if (this.before.has(item.id)) {
      // Shown to its end before. A part that is retried comes back to life and is shown again.
      if (item.status === "completed" || item.status === "failed") return;
      this.before.delete(item.id);
    }
    const last = this.sent.get(item.id);
    const key = [item.title, item.status, stableLine(item.line)].join("\u0001");
    if (last?.key === key) return;
    this.sent.set(item.id, { item, key });
    const body = { title: item.title, kind: item.kind, status: item.status, content: [textContent(inline(item.line))] };
    await this.send(last === undefined ? { sessionUpdate: "tool_call", toolCallId: item.id, ...body } : { sessionUpdate: "tool_call_update", toolCallId: item.id, ...body });
    // The files are an entry of their own: T3 Code names any entry with a diff "Changed files", which would hide whose turn, or which part, it was.
    if ((item.status !== "completed" && item.status !== "failed") || item.range === null || this.shownRanges.has(`${item.id} ${item.range.to}`)) return;
    this.shownRanges.add(`${item.id} ${item.range.to}`);
    const { content, locations } = await changesBetween(this.repoDir, item.range.from, item.range.to);
    if (content.length > 0) await this.send({ sessionUpdate: "tool_call", toolCallId: `${item.id}:files:${item.range.to.slice(0, 12)}`, title: `${item.title}: files changed`, kind: "edit", status: "completed", content, locations });
  }
}

/** A live line without its clock, so a turn is not resent every poll merely because time passed. */
function stableLine(line: string): string {
  return line.split(" | ").filter((p) => !/^(?:\d+m )?\d+s$/.test(p)).map((p) => p.replace(/\(?\d+ (?:bytes\)|s$)/, "")).join(" | ");
}
