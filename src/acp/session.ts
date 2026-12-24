// One ACP chat session. It holds no pipeline of its own: a prompt is answered by calling the functions behind the MCP tools (planOsaRun, startOsaSpec,
// startOsaBuild, cancelOsaRun, osaRunStatus), so every rule of that flow (spec hash, risky assumptions, one run per folder, carry-on) applies unchanged.
//
// The conversation has two stops, and at each the prompt turn ENDS and KStack waits for the person's next message:
//   1. the plan   `go` starts research and the spec (this spends money, so it is never started unasked); answers and changes make a new plan.
//   2. the spec   `approve` starts the build; `reject` ends it.
// Approval is deliberately NOT asked with session/request_permission: a client may answer that by itself (T3 Code does in Auto and Full access), and the
// answer does not say who gave it. A message in the chat is the only thing taken as a person's decision. See docs/osa/ACP.md.

import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { PromptResponse, StopReason } from "@agentclientprotocol/sdk";
import { hasEvent, readTestsState } from "../cli/harnessify/run-store.ts";
import { LockHeldError } from "../domain/errors.ts";
import type { OsaToolDeps, PlanOutput, ResolvedSeats, StatusOutput } from "../mcp/tools/osa.ts";
import { cancelOsaRun, interruptOsaRun, isWaitingAtGate, osaRunStatus, planOsaRun, PlanInput, runningJobs, startOsaBuild, startOsaSpec } from "../mcp/tools/osa.ts";
import { renderOsaRunReport } from "../osa/pipeline.ts";
import type { OsaRunReport } from "../osa/pipeline.ts";
import { loadOsaConfig } from "../util/config-file.ts";
import { runCancelScope } from "../util/exec.ts";
import { acquireLockAt } from "../util/lock.ts";
import { osaDir } from "../util/paths.ts";
import { parseContinue, parseGateReply, parsePlanReply, PromptProblem } from "./prompt.ts";
import type { ParsedPrompt } from "./prompt.ts";
import { planUpdate, RunFollower, STAGE, textUpdate } from "./progress.ts";
import type { AcpUsage, SendUpdate } from "./progress.ts";
import { writeSessionRecord } from "./session-store.ts";
import type { SessionRecord } from "./session-store.ts";

const POLL_MS = 400;
/** Below the 15 s after which T3 Code gives up on a cancel and stops the agent process. */
const CANCEL_WAIT_MS = 10_000;

type Reply = PromptResponse & { usage?: AcpUsage };
/** Why a turn is being stopped: the person cancelled it, or the client is gone (or closed the session) and nobody decided anything about the run. */
type StopWhy = "cancel" | "interrupt";

interface Turn {
  readonly abort: AbortController;
  readonly done: Promise<unknown>;
  why: StopWhy;
  /** How long an interrupted run may take to unwind. */
  waitMs: number;
}

const HOW_PLAN = "Reply `go` to start research and write the spec, `cancel` to drop it, or say what to change. Nothing is built yet: you approve the spec first.";
const HOW_GATE = "**Reply `approve` to build this, or `reject` to stop here.** Only a message from you in this chat counts; nothing is built until then.";

const bullets = (items: readonly string[]): string => items.map((i) => `- ${i}`).join("\n");
const numbered = (items: readonly string[]): string => items.map((t, i) => `${String(i + 1)}. ${t}`).join("\n");
const seatName = (s: { readonly provider: string; readonly model: string | null }): string => (s.model === null ? `${s.provider} (its default model)` : `${s.provider} (${s.model})`);

/** The MCP functions also say which MCP tool to call next. In this chat the person acts by replying, so those sentences are left out. Pure. */
export function forChat(message: string): string {
  const kept = message.split("\n").map((line) => line.split(/(?<=[.;:!?])\s+/).filter((part) => !/\bosa_(?:plan|spec|build|cancel|status)\b/.test(part)).join(" "));
  return kept.filter((line, i) => line !== "" || message.split("\n")[i] === "").join("\n").trim();
}

/** Whether the run can be carried on, as osa_status says it: by giving the spec hash a build needs, or by naming osa_spec. Pure. */
const canCarryOn = (s: StatusOutput): boolean => s.state !== "finished" && (s.spec_sha256 !== null || /call osa_spec/.test(s.message));

export class AcpSession {
  readonly cwd: string;
  private readonly record: SessionRecord;
  private readonly send: SendUpdate;
  private readonly deps: OsaToolDeps;
  private turn: Turn | null = null;

  constructor(input: { readonly cwd: string; readonly record: SessionRecord; readonly send: SendUpdate; readonly deps: OsaToolDeps }) {
    this.cwd = input.cwd;
    this.record = input.record;
    this.send = input.send;
    this.deps = input.deps;
  }

  /** Answers one prompt. Null when another prompt of this session is still being answered. */
  async prompt(read: () => Promise<ParsedPrompt>): Promise<Reply | null> {
    // A client may cancel and send the next message at once: wait for the cancelled turn to end instead of refusing the message.
    if (this.turn !== null && this.turn.abort.signal.aborted) await this.turn.done;
    if (this.turn !== null) return null;
    let finished: () => void = () => undefined;
    const turn: Turn = { abort: new AbortController(), done: new Promise<void>((r) => { finished = r; }), why: "cancel", waitMs: CANCEL_WAIT_MS };
    this.turn = turn;
    try {
      return await this.answer(turn, await read());
    } catch (err) {
      if (turn.abort.signal.aborted) return { stopReason: "cancelled" };
      await this.say(err instanceof PromptProblem ? err.message : `KStack stopped: ${err instanceof Error ? err.message : String(err)}`);
      return { stopReason: "end_turn" };
    } finally {
      this.turn = null;
      finished();
    }
  }

  /** Stops what the current prompt is doing. Without one there is nothing to stop: a run waiting for a decision keeps waiting. */
  async stop(why: StopWhy, waitMs: number = CANCEL_WAIT_MS): Promise<void> {
    const turn = this.turn;
    if (turn !== null && !turn.abort.signal.aborted) {
      turn.why = why;
      turn.waitMs = waitMs;
      turn.abort.abort();
    }
    await turn?.done;
  }

  private say(text: string): Promise<boolean> {
    return this.send(textUpdate(text));
  }

  private save(change: Partial<SessionRecord>): Promise<void> {
    Object.assign(this.record, change);
    return writeSessionRecord(this.cwd, this.record);
  }

  // ---- what a message means now ----

  private async answer(turn: Turn, p: ParsedPrompt): Promise<Reply> {
    if (p.text === "") throw new PromptProblem("There was no text in that message, so nothing was started. Tell KStack what you want built.");
    const runId = this.record.run_id;
    if (runId === null) return this.newRequest(turn, p.text, p.files);
    if (runningJobs().includes(runId) && !isWaitingAtGate(runId)) return this.follow(turn, await this.follower(runId, STAGE.research));

    const status = await osaRunStatus({ repo_dir: this.cwd, run_id: runId }, this.deps);
    if ("refusal" in status) return this.newRequest(turn, p.text, p.files);
    if (status.state === "awaiting_confirmation" && status.stage === "plan") return this.planReply(turn, p);
    if (status.state === "awaiting_confirmation") return this.gateReply(turn, status, p.text);

    const carryOn = parseContinue(p.text);
    const built = await hasEvent(`${osaDir(this.cwd)}/runs/${runId}`, "build_started");
    if (canCarryOn(status)) {
      if (carryOn !== null) {
        // Before the build began there is nothing approved to carry on: the run goes back to its approval, reusing the research and spec it has.
        return built && status.spec_sha256 !== null ? this.startBuild(turn, status.spec_sha256, { acceptRisks: carryOn.acceptRisks, accepted: [], corrections: [] }) : this.startSpec(turn);
      }
      const onPurpose = status.state === "cancelled" || !built && status.spec_sha256 !== null;
      if (!/^new:/i.test(p.text) && (!onPurpose || parseGateReply(p.text).kind !== "unclear")) {
        await this.say(`This chat has an unfinished run. Reply \`continue\` to carry it on${built ? "" : " (you will be asked before anything is built)"}, or start your message with \`new:\` to leave it and ask for something else.\n\n${forChat(status.message)}`);
        return { stopReason: "end_turn" };
      }
    }
    return this.newRequest(turn, p.text.replace(/^new:\s*/i, ""), p.files);
  }

  /** A request in a chat with nothing waiting. A bare `approve` or `continue` is a reply to something that is not there, not something to build. */
  private async newRequest(turn: Turn, text: string, files: readonly string[]): Promise<Reply> {
    const reply = parsePlanReply(text, []).kind;
    if (reply !== "go" && reply !== "cancel" && parseGateReply(text).kind === "unclear" && parseContinue(text) === null) return this.plan(turn, text, files);
    await this.say("Nothing in this chat is waiting for that reply, so nothing was started. Tell KStack what you want built.");
    return { stopReason: "end_turn" };
  }

  // ---- stop 1: the plan ----

  private async plan(turn: Turn, request: string, files: readonly string[], answers: Readonly<Record<string, string>> = {}): Promise<Reply> {
    const input = PlanInput.safeParse({ repo_dir: this.cwd, prompt: request, files, answers });
    if (!input.success) throw new PromptProblem("That message is too long, or has too many files, for one request (40,000 characters and 20 files at most). Nothing was started.");
    await this.send(planUpdate(STAGE.plan));
    await this.say("Reading your request and writing a plan. This takes about a minute.");
    const plan = await runCancelScope(turn.abort.signal, () => planOsaRun(input.data, this.deps));
    if (turn.abort.signal.aborted) return { stopReason: "cancelled" };
    await this.save({ run_id: plan.run_id, plan_sha256: plan.plan_sha256, request, files: [...files], questions: plan.recommended_questions.map((q) => q.question), answers: { ...answers }, shown_spec_sha256: null });
    await this.say(await this.planMessage(plan));
    return { stopReason: "end_turn" };
  }

  private async planReply(turn: Turn, p: ParsedPrompt): Promise<Reply> {
    const reply = parsePlanReply(p.text, this.record.questions);
    const files = [...new Set([...this.record.files, ...p.files])];
    switch (reply.kind) {
      case "go":
        return this.startSpec(turn);
      case "cancel": {
        await startOsaSpec({ repo_dir: this.cwd, run_id: this.record.run_id as string, plan_sha256: this.record.plan_sha256 as string, decision: "cancel" }, this.deps);
        await this.save({ run_id: null, plan_sha256: null });
        await this.say("The plan was dropped. Nothing was built.");
        return { stopReason: "end_turn" };
      }
      case "answers":
        return this.plan(turn, this.record.request, files, { ...this.record.answers, ...reply.answers });
      case "change":
        return this.plan(turn, `${this.record.request}\n\nChange asked for after seeing the first plan:\n${reply.text}`, files, this.record.answers);
    }
  }

  private async planMessage(plan: PlanOutput): Promise<string> {
    const L = ["## The plan", plan.tldr];
    if (plan.light_risk !== undefined) L.push(`**Light process:** ${plan.light_risk.message}\n${bullets(plan.light_risk.reasons)}`);
    if (plan.risky_assumptions.length > 0) L.push(`**Risky assumptions (wrong ones would change the result, the cost or your data):**\n${bullets(plan.risky_assumptions)}`);
    if (plan.safe_assumptions.length > 0) L.push(`**Other assumptions:**\n${bullets(plan.safe_assumptions)}`);
    if (plan.warnings.length > 0) L.push(`**Warnings:**\n${bullets(plan.warnings)}`);
    L.push(await this.costNotes(plan.seats, "Research and the spec usually take 15 to 20 minutes."));
    if (plan.recommended_questions.length > 0) {
      L.push(`## Questions\nAnswering now avoids paying for research and a spec that go the wrong way.\n${numbered(plan.recommended_questions.map((q) => `${q.question}\n   Suggested answer: ${q.default}`))}`);
      L.push(`${plan.recommended_questions.length === 1 ? "Reply with your answer" : "Reply with one line per answer, like `1: your answer`"}; what you leave out keeps its suggested answer. ${HOW_PLAN}`);
    } else L.push(HOW_PLAN);
    return L.join("\n\n");
  }

  private async costNotes(seats: ResolvedSeats | null, time: string): Promise<string> {
    const L: string[] = [];
    if (seats !== null) {
      const [first, second] = seats.seats;
      L.push(`Builds: ${seatName(seats.build_author ?? second)}. Reviews: ${seatName(seats.build_reviewer ?? first)}.`);
    } else L.push("Which AI tools are used is decided when the work starts.");
    const cap = (this.deps.pipeline?.config ?? (await loadOsaConfig(this.cwd)).config).providers.maxRunTokens;
    L.push(cap === undefined ? "No token limit is set for this run (`providers.maxRunTokens` in the config sets one)." : `The run stops at ${String(cap)} tokens (\`providers.maxRunTokens\`).`);
    L.push("The work is done by your own AI tools and uses their subscriptions or credits. KStack cannot tell the price in advance.", time);
    return `**Cost notes:**\n${bullets(L)}`;
  }

  // ---- research and the spec ----

  private async startSpec(turn: Turn): Promise<Reply> {
    const runId = this.record.run_id as string;
    const follower = await this.follower(runId, STAGE.research);
    const elsewhere = await this.claimFolder(runId);
    if (elsewhere !== null) return this.refused(elsewhere);
    const started = await startOsaSpec({ repo_dir: this.cwd, run_id: runId, plan_sha256: this.record.plan_sha256 as string, decision: "go" }, this.deps);
    void this.freeFolder(runId);
    if ("refusal" in started) return this.refused(started.refusal);
    await this.say("Research has started, then the spec is written. You will be asked before anything is built.");
    return this.follow(turn, follower);
  }

  // ---- stop 2: the spec, the one approval ----

  private async showGate(status: StatusOutput): Promise<Reply> {
    if (status.spec_sha256 === null || status.tldr === null) return this.refused("The spec's record cannot be read, so it cannot be approved. Nothing was built.");
    const L = [forChat(status.message)];
    if (status.risky_assumptions.length > 0) {
      L.push(`**Risky assumptions to decide:**\n${numbered(status.risky_assumptions)}`);
      L.push("To build, each one needs your decision: reply `approve with risks` to accept all of them, or decide one by one, for example:\n```\naccept 1\ncorrect 2: what should hold instead\napprove\n```");
    }
    L.push(await this.costNotes(status.seats, "A build usually takes 30 to 60 minutes."));
    L.push(`The full spec is in \`runs/${status.run_id}/spec/\`.`, HOW_GATE);
    // Only what reached the client counts as shown: an approval is bound to it.
    if (await this.say(L.join("\n\n"))) await this.save({ shown_spec_sha256: status.spec_sha256 });
    return { stopReason: "end_turn" };
  }

  private async gateReply(turn: Turn, status: StatusOutput, text: string): Promise<Reply> {
    // An approval holds for the spec this chat showed. After a restart, or when the spec changed, it is shown (again) first.
    if (status.spec_sha256 === null || status.spec_sha256 !== this.record.shown_spec_sha256) return this.showGate(status);
    const reply = parseGateReply(text);
    if (reply.kind === "approve") return this.startBuild(turn, status.spec_sha256, reply);
    if (reply.kind === "reject") {
      const r = await startOsaBuild({ repo_dir: this.cwd, run_id: status.run_id, spec_sha256: status.spec_sha256, decision: "cancel" }, this.deps);
      if ("refusal" in r) return this.refused(r.refusal);
      while (runningJobs().includes(status.run_id)) await new Promise((next) => setTimeout(next, 50));
      await this.say("Rejected. Nothing was built. The research and the spec are kept: reply `continue` to see the spec again, or send a new request.");
      return { stopReason: "end_turn" };
    }
    await this.say(`That was not taken as an approval, and nothing was started. ${HOW_GATE}\n\nTo change the plan, reply \`reject\` and then send your request again with the change.`);
    return { stopReason: "end_turn" };
  }

  private async startBuild(turn: Turn, specSha256: string, d: { readonly acceptRisks: boolean; readonly accepted: readonly number[]; readonly corrections: readonly { readonly target: number; readonly correction: string }[] }): Promise<Reply> {
    const runId = this.record.run_id as string;
    const follower = await this.follower(runId, STAGE.build);
    const elsewhere = await this.claimFolder(runId);
    if (elsewhere !== null) return this.refused(elsewhere);
    const r = await startOsaBuild(
      { repo_dir: this.cwd, run_id: runId, spec_sha256: specSha256, decision: "lock", accept_risky_assumptions: d.acceptRisks, accepted_assumptions: [...d.accepted], assumption_corrections: [...d.corrections] },
      this.deps,
    );
    void this.freeFolder(runId);
    if ("refusal" in r && r.refusal.startsWith("The seats changed")) return this.refused(r.refusal, "Reply `reject`, then `continue`, and approve again: the build then uses the AI tools your config names now.");
    if ("refusal" in r) return this.refused(r.refusal, "To accept every risky assumption, add `with risks` to your reply: `approve with risks`, or `continue with risks` for a build that had already started.");
    await this.say("Approved. The build has started.");
    return this.follow(turn, follower);
  }

  private async refused(message: string, hint = ""): Promise<Reply> {
    await this.say([forChat(message), hint].filter((t) => t !== "").join("\n\n"));
    return { stopReason: "end_turn" };
  }

  // ---- one run per folder, across processes ----

  private get folderLock(): string {
    return `${osaDir(this.cwd)}/acp/folder.lock`;
  }

  /**
   * A client may start one agent process per chat (T3 Code does), and the rule "one run at a time in a folder" is kept inside a process. This lock keeps it
   * between them. Null when the folder is ours (now, or already: then the rule inside the process decides); otherwise what to tell the person. A process
   * that is gone holds nothing.
   */
  private async claimFolder(runId: string): Promise<string | null> {
    await mkdir(dirname(this.folderLock), { recursive: true });
    try {
      await acquireLockAt(this.folderLock, runId);
      return null;
    } catch (err) {
      if (!(err instanceof LockHeldError)) throw err;
      if (err.details["holderPid"] === process.pid && err.details["reason"] !== "cross-host") return null;
      return "Another KStack chat is working in this folder, or is waiting there for its approval, so nothing was started. Finish or reject that one first, or use a separate folder (a git worktree). Then send the same reply again.";
    }
  }

  /** Gives the folder back when the run no longer has a job in this process. */
  private async freeFolder(runId: string): Promise<void> {
    while (runningJobs().includes(runId)) await new Promise((r) => setTimeout(r, 200).unref());
    try {
      const held = JSON.parse(await readFile(this.folderLock, "utf8")) as { pid?: unknown; runId?: unknown };
      if (held.pid === process.pid && held.runId === runId) await rm(this.folderLock, { force: true });
    } catch {
      // Not there, or not ours.
    }
  }

  // ---- while a run works ----

  private async follower(runId: string, stage: number): Promise<RunFollower> {
    const f = new RunFollower({ repoDir: this.cwd, runId, stage, send: this.send });
    await f.start();
    return f;
  }

  /** Shows the run's progress until it needs a decision, ends or is stopped. */
  private async follow(turn: Turn, f: RunFollower): Promise<Reply> {
    const signal = turn.abort.signal;
    while (!signal.aborted && runningJobs().includes(f.runId) && !isWaitingAtGate(f.runId)) {
      await f.poll();
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          clearTimeout(timer);
          signal.removeEventListener("abort", wake);
          resolve();
        };
        const timer = setTimeout(wake, POLL_MS);
        signal.addEventListener("abort", wake, { once: true });
      });
    }
    if (signal.aborted) return this.stopRun(turn, f);
    const status = await osaRunStatus({ repo_dir: this.cwd, run_id: f.runId }, this.deps);
    if ("refusal" in status) return this.refused(status.refusal);
    if (status.state === "awaiting_confirmation") {
      await f.finish("gate");
      return this.showGate(status);
    }
    await f.finish(status.state === "finished" ? "done" : "stopped");
    await this.say(await this.endMessage(status));
    return { stopReason: "end_turn", ...(f.usage !== null ? { usage: f.usage } : {}) };
  }

  private async stopRun(turn: Turn, f: RunFollower): Promise<Reply> {
    const cancelled: { stopReason: StopReason } = { stopReason: "cancelled" };
    if (turn.why === "interrupt") {
      await interruptOsaRun(f.runId, turn.waitMs);
      return cancelled;
    }
    const r = await cancelOsaRun({ repo_dir: this.cwd, run_id: f.runId }, { waitMs: turn.waitMs });
    await f.finish("stopped", "Cancelled.");
    const status = await osaRunStatus({ repo_dir: this.cwd, run_id: f.runId }, this.deps);
    const canContinue = !("refusal" in status) && canCarryOn(status);
    await this.say(`${r.status === "cancelled" ? "Cancelled. The AI tools were stopped. Work already committed stays in the folder." : "The run had already ended."} ${canContinue ? "Reply `continue` to carry this run on, or send a new request." : "This run cannot be carried on; send a new request to start again."}`);
    return cancelled;
  }

  private async endMessage(status: StatusOutput): Promise<string> {
    const report = status.report as OsaRunReport | null;
    if (report === null || typeof report !== "object") return forChat(status.message);
    const text = renderOsaRunReport(report, await readTestsState(`${osaDir(this.cwd)}/runs/${status.run_id}`));
    const next = canCarryOn(status) ? "\n\nReply `continue` to carry this build on from where it stopped." : "";
    return `${status.state === "finished" ? "## Finished" : "## Stopped before the end"}\n\`\`\`\n${text.trim()}\n\`\`\`${next}`;
  }
}
