// One ACP chat session. It holds no pipeline of its own: a prompt is answered by calling the functions behind the MCP tools (planOsaRun, startOsaSpec,
// startOsaBuild, cancelOsaRun, osaRunStatus), so every rule of that flow (spec hash, risky assumptions, one run per folder, carry-on) applies unchanged.
//
// The conversation has two stops, and at each the prompt turn ENDS and KStack waits for the person's next message:
//   1. the plan   `go` starts research and the spec (this spends money, so it is never started unasked); answers and changes make a new plan.
//   2. the spec   `approve 7f3a` starts the build; `reject` ends it. The code is made from the spec and the summary shown, so an approval typed (or held back
//                 by the app) before they existed cannot match, and neither can one for an earlier spec.
// Approval is deliberately NOT asked with session/request_permission: a client may answer that by itself (T3 Code does in Auto and Full access), and the
// answer does not say who gave it. A message in the chat is the only thing taken as a person's decision. See docs/osa/ACP.md.
//
// Stopping: many clients turn a message typed while a run works into "cancel, then this message" (T3 Code does by default). So a cancel never ends a run for
// good: a build is interrupted, as when the client goes away, and the next message is answered with a question instead of starting a new, paid plan.

import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { PromptResponse, StopReason } from "@agentclientprotocol/sdk";
import { hasEvent, readTestsState } from "../cli/harnessify/run-store.ts";
import { LockHeldError } from "../domain/errors.ts";
import type { OsaToolDeps, PlanOutput, ResolvedSeats, StatusOutput } from "../mcp/tools/osa.ts";
import { cancelOsaRun, interruptOsaRun, isInterruptedRunEnding, isWaitingAtGate, osaRunStatus, planOsaRun, PlanInput, runningJobs, startOsaBuild, startOsaSpec } from "../mcp/tools/osa.ts";
import { renderOsaRunReport } from "../osa/pipeline.ts";
import type { OsaRunReport } from "../osa/pipeline.ts";
import { buildSpecManifest } from "../osa/spec-gate.ts";
import { loadOsaConfig } from "../util/config-file.ts";
import { runCancelScope } from "../util/exec.ts";
import { sha256String } from "../util/hash.ts";
import { acquireLockAt } from "../util/lock.ts";
import { osaDir } from "../util/paths.ts";
import { CODE_LENGTH, isReplyWord, parseContinue, parseGateReply, parsePlanReply, PromptProblem } from "./prompt.ts";
import type { ParsedPrompt } from "./prompt.ts";
import { codeBlock, inline, quote, quoteList, quoteSummary } from "./quote.ts";
import { planUpdate, RunFollower, STAGE, textUpdate } from "./progress.ts";
import type { AcpUsage, SendUpdate } from "./progress.ts";
import { writeSessionRecord } from "./session-store.ts";
import type { SessionRecord } from "./session-store.ts";

/** Starts a message that leaves an unfinished run behind. */
const NEW = /^new:\s*/i;
const POLL_MS = 400;
/** Below the 15 s after which T3 Code gives up on a cancel and stops the agent process. */
const CANCEL_WAIT_MS = 10_000;
/** A message that comes this soon after a build ended was typed before the person could read how it ended: the app had held it back. */
const HELD_BACK_MS = 3_000;

type Reply = PromptResponse & { usage?: AcpUsage };
/** Why a turn is being stopped: the person cancelled it, or the client is gone (or closed the session) and nobody decided anything about the run. */
type StopWhy = "cancel" | "interrupt";

interface Turn {
  readonly abort: AbortController;
  readonly done: Promise<unknown>;
  why: StopWhy;
  /** How long an interrupted run may take to unwind. */
  waitMs: number;
  /** The run this turn works on, once it may have a job to stop. */
  run: { readonly id: string; readonly building: boolean } | null;
  /** The stop of that run, once asked for: whether there was something to stop. */
  halting: Promise<boolean> | null;
}

const HOW_PLAN = "Reply `go` to start research and write the spec, `cancel` to drop it, or say what to change. Nothing is built yet: you approve the spec first.";
const howToApprove = (code: string, risky: boolean): string =>
  `**To build this, reply \`approve ${code}${risky ? " with risks" : ""}\`. To stop here, reply \`reject\`.** The code belongs to exactly this summary and spec. Only a message from you in this chat counts; nothing is built until then.`;
const CHANGED_SPEC = "The spec files are not the ones KStack wrote and summarised: they were changed, or cannot be read. So this spec cannot be approved, and nothing was built. Undo the change in the files and reply `continue` to see the summary again, or reply `reject`. After `reject`, `continue` writes the spec again (this uses your AI tools), and `new: ...` asks for something else.";
const NEXT_AFTER_STOP = "Reply `continue` to carry this run on, or start your message with `new:` to leave it and ask for something else.";
const STILL_ENDING = "The run that was stopped in this folder is still ending, so nothing was started. Send the same reply again in a moment.";

const seatName = (s: { readonly provider: string; readonly model: string | null }): string => (s.model === null ? `${inline(s.provider)} (its default model)` : `${inline(s.provider)} (${inline(s.model)})`);
const bullets = (items: readonly string[]): string => items.map((i) => `- ${i}`).join("\n");

/**
 * The MCP functions also say which MCP tool to call next. In this chat the person acts by replying, so those sentences are left out. Only for sentences
 * KStack wrote: never for the summary a person approves (see gateMessage). A list line holds an assumption or a reason, so it is always kept whole. Pure.
 */
export function forChat(message: string): string {
  const all = message.split("\n");
  const kept = all.map((line) => (/^\s*- /.test(line) ? line : line.split(/(?<=[.;:!?])\s+/).filter((part) => !/\bosa_(?:plan|spec|build|cancel|status)\b/.test(part)).join(" ")));
  return kept.filter((line, i) => line !== "" || all[i] === "").join("\n").trim();
}

/** What an approval is bound to: the run, its spec files, and the summary and risks shown with them. Its first characters are the code to repeat. Pure. */
function fingerprintOf(s: StatusOutput): string {
  return sha256String(JSON.stringify([s.run_id, s.spec_sha256, s.tldr, s.risky_assumptions]));
}

/** Whether the run can be carried on, as osa_status says it: by giving the spec hash a build needs, or by naming osa_spec. Pure. */
const canCarryOn = (s: StatusOutput): boolean => s.state !== "finished" && (s.spec_sha256 !== null || /call osa_spec/.test(s.message));

export class AcpSession {
  readonly cwd: string;
  private readonly record: SessionRecord;
  private readonly send: SendUpdate;
  private readonly deps: OsaToolDeps;
  private turn: Turn | null = null;
  private claims = 0;
  private buildEndedAt = Number.NEGATIVE_INFINITY;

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
    const turn: Turn = { abort: new AbortController(), done: new Promise<void>((r) => { finished = r; }), why: "cancel", waitMs: CANCEL_WAIT_MS, run: null, halting: null };
    this.turn = turn;
    try {
      return await this.answer(turn, await read());
    } catch (err) {
      if (turn.abort.signal.aborted) return { stopReason: "cancelled" };
      await this.say(err instanceof PromptProblem ? err.message : `KStack stopped. The reason:\n\n${quote(err instanceof Error ? err.message : String(err))}`);
      return { stopReason: "end_turn" };
    } finally {
      if (turn.run?.building === true) this.buildEndedAt = performance.now();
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
      // At once, not when the turn notices: a client that no longer reads keeps the turn waiting in a write, and the AI tools must stop all the same.
      turn.halting = this.halt(turn);
      turn.halting.catch(() => undefined);
    }
    await turn?.done;
  }

  /** Stops the job of the turn's run. A build is interrupted, never cancelled: see "Stopping" at the top of this file. False when there was no job. */
  private async halt(turn: Turn): Promise<boolean> {
    const run = turn.run;
    if (run === null) return false;
    if (turn.why === "interrupt" || run.building || (await hasEvent(`${osaDir(this.cwd)}/runs/${run.id}`, "build_started"))) return interruptOsaRun(run.id, turn.waitMs);
    return (await cancelOsaRun({ repo_dir: this.cwd, run_id: run.id }, { waitMs: turn.waitMs })).status === "cancelled";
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
    if (runningJobs().includes(runId) && !isWaitingAtGate(runId)) {
      turn.run = { id: runId, building: false };
      return this.follow(turn, await this.follower(runId, STAGE.research));
    }

    const status = await osaRunStatus({ repo_dir: this.cwd, run_id: runId }, this.deps);
    // The gate in this process counts even when its files cannot be read: the person must be able to reject.
    if (isWaitingAtGate(runId)) return this.gateReply(turn, "refusal" in status ? null : status, p);
    if ("refusal" in status) return this.newRequest(turn, p.text, p.files);
    if (status.state === "awaiting_confirmation") return status.stage === "plan" ? this.planReply(turn, p) : this.gateReply(turn, status, p);

    const carryOn = parseContinue(p.text);
    const built = await hasEvent(`${osaDir(this.cwd)}/runs/${runId}`, "build_started");
    if (canCarryOn(status)) {
      if (carryOn !== null) {
        if (p.files.length > 0) return this.unusedFile(p.files, "`continue`");
        // Before the build began there is nothing approved to carry on: the run goes back to its approval, reusing the research and spec it has.
        return built && status.spec_sha256 !== null ? this.startBuild(turn, status.spec_sha256, "continue with risks", { acceptRisks: carryOn.acceptRisks, accepted: [], corrections: [] }) : this.startSpec(turn);
      }
      // After a rejection the next message is a new request. After a stop it may be a remark typed while the run worked, so it starts nothing by itself.
      if (!NEW.test(p.text) && (!this.record.rejected || isReplyWord(p.text))) {
        return this.note(`This chat has an unfinished run. Nothing was started. Reply \`continue\` to carry it on${built ? "" : " (you will be asked before anything is built)"}, or start your message with \`new:\` to leave it and ask for something else.\n\n${quote(forChat(status.message))}`);
      }
    }
    const heldBack = performance.now() - this.buildEndedAt < HELD_BACK_MS;
    this.buildEndedAt = Number.NEGATIVE_INFINITY;
    if (heldBack && !NEW.test(p.text) && !isReplyWord(p.text)) return this.note("That message came at the moment the build ended, so you probably typed it while KStack was still working. Nothing was started. If it is a new request, send it again.");
    return this.newRequest(turn, p.text.replace(NEW, ""), p.files);
  }

  /** A request in a chat with nothing waiting. A bare `approve` or `continue` is a reply to something that is not there, not something to build. */
  private async newRequest(turn: Turn, text: string, files: readonly string[]): Promise<Reply> {
    if (text !== "" && !isReplyWord(text)) return this.plan(turn, text, files);
    return this.note("Nothing in this chat is waiting for that reply, so nothing was started. Tell KStack what you want built.");
  }

  /** A file came with a reply that starts work. That work would not read it, so the person decides again, knowing that. */
  private unusedFile(files: readonly string[], reply: string): Promise<Reply> {
    return this.note(`Nothing was started, because a file came with your reply and would not be used:\n${quoteList(files)}\n\nKStack reads files only with a request or a change to a plan. Send ${reply} again without a file to go on without it.`);
  }

  // ---- stop 1: the plan ----

  private async plan(turn: Turn, request: string, files: readonly string[], answers: Readonly<Record<string, string>> = {}): Promise<Reply> {
    const input = PlanInput.safeParse({ repo_dir: this.cwd, prompt: request, files, answers });
    if (!input.success) throw new PromptProblem("That message is too long, or has too many files, for one request (40,000 characters and 20 files at most). Nothing was started.");
    await this.send(planUpdate(STAGE.plan));
    await this.say("Reading your request and writing a plan. This takes about a minute.");
    const plan = await runCancelScope(turn.abort.signal, () => planOsaRun(input.data, this.deps));
    if (turn.abort.signal.aborted) return { stopReason: "cancelled" };
    await this.save({ run_id: plan.run_id, plan_sha256: plan.plan_sha256, request, files: [...files], questions: plan.recommended_questions.map((q) => q.question), answers: { ...answers }, shown_spec_sha256: null, rejected: false });
    await this.say(await this.planMessage(plan));
    return { stopReason: "end_turn" };
  }

  private async planReply(turn: Turn, p: ParsedPrompt): Promise<Reply> {
    const reply = parsePlanReply(p.text, this.record.questions);
    const files = [...new Set([...this.record.files, ...p.files])];
    switch (reply.kind) {
      case "go":
        return p.files.length > 0 ? this.unusedFile(p.files, "`go`") : this.startSpec(turn);
      case "too_early":
        return this.note(`This is only the plan: there is no spec to approve yet, and nothing was started. ${HOW_PLAN}`);
      case "cancel": {
        await startOsaSpec({ repo_dir: this.cwd, run_id: this.record.run_id as string, plan_sha256: this.record.plan_sha256 as string, decision: "cancel" }, this.deps);
        await this.save({ run_id: null, plan_sha256: null });
        return this.note("The plan was dropped. Nothing was built.");
      }
      case "answers":
        return this.plan(turn, this.record.request, files, { ...this.record.answers, ...reply.answers });
      case "change":
        return this.plan(turn, `${this.record.request}\n\nChange asked for after seeing the first plan:\n${reply.text}`, files, this.record.answers);
    }
  }

  private async planMessage(plan: PlanOutput): Promise<string> {
    const L = ["## The plan", quote(plan.tldr)];
    if (plan.light_risk !== undefined) L.push(`**Light process:**\n${quote([plan.light_risk.message, ...plan.light_risk.reasons.map((t) => `- ${t}`)].join("\n"))}`);
    if (plan.risky_assumptions.length > 0) L.push(`**Risky assumptions (wrong ones would change the result, the cost or your data):**\n${quoteList(plan.risky_assumptions)}`);
    if (plan.safe_assumptions.length > 0) L.push(`**Other assumptions:**\n${quoteList(plan.safe_assumptions)}`);
    if (plan.warnings.length > 0) L.push(`**Warnings:**\n${quoteList(plan.warnings)}`);
    L.push(await this.costNotes(plan.seats, "Research and the spec usually take 15 to 20 minutes."));
    if (plan.recommended_questions.length > 0) {
      L.push(`## Questions\nAnswering now avoids paying for research and a spec that go the wrong way.\n${quoteList(plan.recommended_questions.map((q) => `${q.question}\nSuggested answer: ${q.default}`), true)}`);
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
    if (elsewhere !== null) return this.note(elsewhere);
    turn.run = { id: runId, building: false };
    const started = turn.abort.signal.aborted ? null : await startOsaSpec({ repo_dir: this.cwd, run_id: runId, plan_sha256: this.record.plan_sha256 as string, decision: "go" }, this.deps);
    void this.freeFolder(runId);
    if (started === null) return { stopReason: "cancelled" };
    if ("refusal" in started) return this.refused(started.refusal);
    if (this.record.rejected) await this.save({ rejected: false });
    if (!turn.abort.signal.aborted) await this.say("Research has started, then the spec is written. You will be asked before anything is built.");
    return this.follow(turn, follower);
  }

  // ---- stop 2: the spec, the one approval ----

  private async showGate(status: StatusOutput): Promise<Reply> {
    if (!(await this.specIntact(status))) return this.note(CHANGED_SPEC);
    // Only what reached the client counts as shown: an approval is bound to it.
    if (await this.say(await this.gateMessage(status))) await this.save({ shown_spec_sha256: fingerprintOf(status) });
    return { stopReason: "end_turn" };
  }

  private async gateMessage(status: StatusOutput): Promise<string> {
    const summary = status.tldr ?? [];
    // The message is KStack's notes around the summary. The notes lose their sentences about MCP tools; the summary is shown whole.
    const text = summary.join("\n");
    const at = status.message.indexOf(text);
    const notes = (at < 0 ? [status.message] : [status.message.slice(0, at), status.message.slice(at + text.length)]).map(forChat).filter((t) => t !== "");
    const title = "## Ready to build?";
    const code = fingerprintOf(status).slice(0, CODE_LENGTH);
    const risky = status.risky_assumptions.length > 0;
    const L = [title, "This is the whole summary of the spec. What is in a quote bar comes from the plan and the spec, which AI tools wrote; KStack itself speaks only outside of it.", quoteSummary(summary[0] === title ? summary.slice(summary[1] === "" ? 2 : 1) : summary)];
    if (notes.length > 0) L.push(`**Notes:**\n${quote(notes.join("\n\n"))}`);
    if (risky) {
      L.push(`**Risky assumptions to decide:**\n${quoteList(status.risky_assumptions, true)}`);
      L.push(`To build, each one needs your decision: reply \`approve ${code} with risks\` to accept all of them, or decide one by one, for example:\n\`\`\`\naccept 1\ncorrect 2: what should hold instead\napprove ${code}\n\`\`\``);
    }
    L.push(await this.costNotes(status.seats, "A build usually takes 30 to 60 minutes."));
    L.push(`The full spec is in \`runs/${status.run_id}/spec/\`.`, howToApprove(code, risky));
    return L.join("\n\n");
  }

  /** Whether the spec on disk is still the one the summary was made from. Anything that cannot be read counts as changed. */
  private async specIntact(status: StatusOutput): Promise<boolean> {
    try {
      return status.spec_sha256 !== null && status.tldr !== null && (await buildSpecManifest(this.cwd, status.run_id)).gateHash === status.spec_sha256;
    } catch {
      return false;
    }
  }

  private async gateReply(turn: Turn, status: StatusOutput | null, p: ParsedPrompt): Promise<Reply> {
    const reply = parseGateReply(p.text);
    // Before any check of the files: not building must always be possible.
    if (reply.kind === "reject" || NEW.test(p.text)) {
      const kept = await this.reject(this.record.run_id as string, status);
      if (reply.kind !== "reject") return this.newRequest(turn, p.text.replace(NEW, ""), p.files);
      const unused = p.files.length > 0 ? `\n\nThe attached file was not used:\n${quoteList(p.files)}` : "";
      return this.note(`Rejected. Nothing was built. ${kept}${unused}`);
    }
    if (status === null || !(await this.specIntact(status))) return this.note(CHANGED_SPEC);
    // An approval holds for what this chat showed. When that is not what is there now, it is shown (again) first.
    const shown = fingerprintOf(status);
    if (shown !== this.record.shown_spec_sha256 || parseContinue(p.text) !== null) return this.showGate(status);
    const code = shown.slice(0, CODE_LENGTH);
    const how = howToApprove(code, status.risky_assumptions.length > 0);
    if (reply.kind === "unclear") return this.note(`That was not taken as an approval, and nothing was started. ${how}\n\nTo change the plan, reply \`reject\` and then send your request again with the change.`);
    if (reply.code !== code) return this.note(`That was not taken as an approval, and nothing was started: ${reply.code === null ? "it has no code" : "its code belongs to another spec"}. The code shows that you wrote it after seeing this spec, so please read the summary above first. ${how}`);
    if (p.files.length > 0) return this.unusedFile(p.files, "your approval");
    return this.startBuild(turn, status.spec_sha256 as string, `approve ${code} with risks`, reply);
  }

  /** Ends the wait at the gate without building, whatever state the run's files are in. Returns what can be done next. */
  private async reject(runId: string, status: StatusOutput | null): Promise<string> {
    const intact = status !== null && (await this.specIntact(status));
    const declined = intact ? await startOsaBuild({ repo_dir: this.cwd, run_id: runId, spec_sha256: status.spec_sha256 as string, decision: "cancel" }, this.deps) : null;
    if (declined !== null && !("refusal" in declined)) {
      while (runningJobs().includes(runId) || isInterruptedRunEnding(this.cwd)) await new Promise((next) => setTimeout(next, 50));
      await this.save({ rejected: true });
      return "The research and the spec are kept: reply `continue` to see the spec again, or send a new request.";
    }
    // Declining through osa_build is bound to the spec's fingerprint, so it is refused for a changed spec. Ending the run needs no fingerprint.
    if (runningJobs().includes(runId)) await cancelOsaRun({ repo_dir: this.cwd, run_id: runId }, { waitMs: CANCEL_WAIT_MS });
    else await startOsaSpec({ repo_dir: this.cwd, run_id: runId, plan_sha256: this.record.plan_sha256 as string, decision: "cancel" }, this.deps);
    const after = await osaRunStatus({ repo_dir: this.cwd, run_id: runId }, this.deps);
    if (!("refusal" in after) && after.state !== "awaiting_confirmation" && canCarryOn(after)) {
      await this.save({ rejected: true });
      return "The spec files had been changed or could not be read. Reply `continue` to have the spec written again (this uses your AI tools), or send a new request.";
    }
    await this.save({ run_id: null, plan_sha256: null });
    return "The run's files could not be read, so this chat has left it. Send a new request to start again.";
  }

  /** `withRisks`: the reply that does the same and accepts every risk, for the answer to a refusal. */
  private async startBuild(turn: Turn, specSha256: string, withRisks: string, d: { readonly acceptRisks: boolean; readonly accepted: readonly number[]; readonly corrections: readonly { readonly target: number; readonly correction: string }[] }): Promise<Reply> {
    const runId = this.record.run_id as string;
    const follower = await this.follower(runId, STAGE.build);
    const elsewhere = await this.claimFolder(runId);
    if (elsewhere !== null) return this.note(elsewhere);
    turn.run = { id: runId, building: true };
    const r = turn.abort.signal.aborted ? null : await startOsaBuild(
      { repo_dir: this.cwd, run_id: runId, spec_sha256: specSha256, decision: "lock", accept_risky_assumptions: d.acceptRisks, accepted_assumptions: [...d.accepted], assumption_corrections: [...d.corrections] },
      this.deps,
    );
    void this.freeFolder(runId);
    if (r === null) return { stopReason: "cancelled" };
    if ("refusal" in r && r.refusal.startsWith("The seats changed")) return this.refused(r.refusal, "Reply `reject`, then `continue`, and approve again: the build then uses the AI tools your config names now.");
    if ("refusal" in r) return this.refused(r.refusal, `To accept every risky assumption, reply \`${withRisks}\`.`);
    if (!turn.abort.signal.aborted) await this.say("Approved. The build has started.");
    return this.follow(turn, follower);
  }

  /** Says something of KStack's own and ends the turn. */
  private async note(text: string): Promise<Reply> {
    await this.say(text);
    return { stopReason: "end_turn" };
  }

  /** Passes on why the MCP functions refused. The reason can hold assumptions and error texts, so it is quoted. */
  private refused(message: string, hint = ""): Promise<Reply> {
    return this.note(["That was not done. The reason:", quote(forChat(message)), hint].filter((t) => t !== "").join("\n\n"));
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
    if (isInterruptedRunEnding(this.cwd)) return STILL_ENDING;
    this.claims += 1;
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
    const claim = this.claims;
    while (runningJobs().includes(runId)) await new Promise((r) => setTimeout(r, 200).unref());
    // The same run was carried on meanwhile: the folder is that attempt's to give back.
    if (claim !== this.claims) return;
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
    let stopped = (await turn.halting) ?? false;
    // The stop was asked for while the run was still being started: stop the job it has now.
    if (runningJobs().includes(f.runId)) stopped = await this.halt(turn);
    if (turn.why === "interrupt") return cancelled;
    await f.finish("stopped", "Cancelled.");
    const status = await osaRunStatus({ repo_dir: this.cwd, run_id: f.runId }, this.deps);
    const canContinue = !("refusal" in status) && canCarryOn(status);
    await this.say(`${stopped ? "Cancelled. The AI tools were stopped. Work already committed stays in the folder." : "The run had already ended."} ${canContinue ? NEXT_AFTER_STOP : "This run cannot be carried on; send a new request to start again."}`);
    return cancelled;
  }

  private async endMessage(status: StatusOutput): Promise<string> {
    const report = status.report as OsaRunReport | null;
    if (report === null || typeof report !== "object") return `The run has ended:\n\n${quote(forChat(status.message))}`;
    const text = renderOsaRunReport(report, await readTestsState(`${osaDir(this.cwd)}/runs/${status.run_id}`));
    const next = canCarryOn(status) ? "\n\nReply `continue` to carry this build on from where it stopped." : "";
    return `${status.state === "finished" ? "## Finished" : "## Stopped before the end"}\n${codeBlock(text)}${next}`;
  }
}
