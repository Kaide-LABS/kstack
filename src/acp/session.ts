// One ACP chat session. It holds no pipeline of its own: a prompt is answered by calling the functions behind the MCP tools (planOsaRun, startOsaSpec,
// startOsaBuild, cancelOsaRun, osaRunStatus), so every rule of that flow (spec hash, risky assumptions, one run per folder, carry-on) applies unchanged.
//
// The conversation has two stops, and at each the prompt turn ENDS and KStack waits for the person's next message:
//   1. the plan   `go 4c1e` starts research and the spec (this spends money, so it is never started unasked); answers and changes make a new plan. The code is
//                 made from the plan, for the reason given next.
//   2. the spec   `approve 7f3a` starts the build; `reject` ends it. The code is made from the spec and the summary shown, so an approval typed (or held back
//                 by the app) before they existed cannot match, and neither can one for an earlier spec.
// Approval is deliberately NOT asked with session/request_permission: a client may answer that by itself (T3 Code does in Auto and Full access), and the
// answer does not say who gave it. A message in the chat is the only thing taken as a person's decision. See docs/osa/ACP.md.
//
// Stopping: many clients turn a message typed while a run works into "cancel, then this message" (T3 Code does by default). So a cancel never ends a run for
// good: a build is interrupted, as when the client goes away, and the next message is answered with a question instead of starting a new, paid plan.
// Other clients hold such messages back and send them when the build has ended, in their own time. No clock can tell those from a new request, so once a
// chat has had a build, every message that is not a reply is answered with a code, and only `new 4c1e` makes a plan of it.

import { randomUUID } from "node:crypto";
import { rename } from "node:fs/promises";
import type { PromptResponse, StopReason } from "@agentclientprotocol/sdk";
import { hasEvent, readTestsState } from "../cli/harnessify/run-store.ts";
import type { OsaToolDeps, PlanOutput, ResolvedSeats, StatusOutput } from "../mcp/tools/osa.ts";
import { cancelOsaRun, interruptOsaRun, isInterruptedRunEnding, isWaitingAtGate, osaRunStatus, planOsaRun, PlanInput, readGateFile, releaseUnstartedBuild, runningJobs, startOsaBuild, startOsaSpec } from "../mcp/tools/osa.ts";
import { finishedMessage, stoppedMessage } from "./end-message.ts";
import type { OsaRunReport } from "../osa/pipeline.ts";
import { recordedRiskStop } from "../osa/light-risk-check.ts";
import { buildSpecManifest } from "../osa/spec-gate.ts";
import { loadOsaConfig } from "../util/config-file.ts";
import { runCancelScope, stopsInDoubt } from "../util/exec.ts";
import { sha256String } from "../util/hash.ts";
import { withoutMarks } from "../util/hidden-meaning.ts";
import { osaDir } from "../util/paths.ts";
import { redactText } from "../util/redact.ts";
import { forChat, wayOutOf } from "./chat-text.ts";
import { claimFolder } from "./folder-claim.ts";
import type { FolderClaim } from "./folder-claim.ts";
import { CODE_LENGTH, EXAMPLE_CORRECTION, isRemark, isReplyWord, isRewrite, parseContinue, parseGateReply, parseNewCode, parsePlanReply, PromptProblem } from "./prompt.ts";
import type { ParsedPrompt } from "./prompt.ts";
import { hidesText, inline, quote, quoteList, quoteSummary } from "./quote.ts";
import { planUpdate, RunFollower, STAGE, textUpdate } from "./progress.ts";
import type { AcpUsage, SendUpdate } from "./progress.ts";
import { writeSessionRecord } from "./session-store.ts";
import type { SessionRecord } from "./session-store.ts";

/** Starts a message that leaves an unfinished run behind. */
const NEW = /^new:\s*/i;
const POLL_MS = 400;
/** Below the 15 s after which T3 Code gives up on a cancel and stops the agent process. */
const CANCEL_WAIT_MS = 10_000;
/** How many messages of a chat wait for their `new` code at most, and how much of one is shown with it. */
const MAX_OFFERS = 50;
const OFFER_SHOWN = 300;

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
  /** How many stops of processes were in doubt before this one. */
  doubt: number;
}

const howPlan = (code: string | null): string =>
  code === null
    ? "Reply `cancel` to drop this plan, or say what to change."
    : `Reply \`go ${code}\` to start research and write the spec, \`cancel\` to drop it, or say what to change. Nothing is built yet: you approve the spec first.`;
/** Said instead of a code when anything was taken out of a text the person must judge. */
const HIDDEN_TEXT = "Part of the text above looks like a password or a key, so KStack took it out (`[redacted: ...]`). You cannot see all of what you would agree to, and an AI tool can hide a risk that way.";
/** The mark of the redactor, as quote.ts shows it. */
const MARK = /&#91;redacted:/;
/** Said when only harmless words were taken out (src/util/hidden-meaning.ts): the person sees a mark there and must know what it stands for. */
const HARMLESS_TEXT = "Where it says `[redacted: ...]` above, KStack took out a short ordinary word or a placeholder, such as `stored` or `your-key-here`, because it stands where a password can stand. KStack checked only that every hidden word is on its list of everyday words, not what they mean together: it can still be a weak choice, such as the password `changeme`.";
const howToApprove = (code: string, risky: boolean): string =>
  `**To build this, reply \`approve ${code}${risky ? " with risks" : ""}\`. To stop here, reply \`reject\`.** The code belongs to exactly this summary and spec. Only a message from you in this chat counts; nothing is built until then.`;
const CHANGED_SPEC = "The spec files are not the ones KStack wrote and summarised: they were changed, or cannot be read. So this spec cannot be approved, and nothing was built. Undo the change in the files and reply `continue` to see the summary again, or reply `reject`. After `reject`, `continue` writes the spec again (this uses your AI tools), and `new: ...` asks for something else.";
const NEXT_AFTER_STOP = "Reply `continue` to carry this run on, or start your message with `new:` to leave it and ask for something else.";
const NOT_SURE = "KStack told the AI tools to stop, but could not check that every program they had started has ended. One may still run and use credits: look at your computer's list of running programs.";
/** The refusals of startOsaBuild that a decision about the risks answers. */
const RISKS_OPEN = /risky assumption\(s\) that remain unaccepted|^Some of the assumption decisions cannot be applied/;
/** How long the look for another process in the folder may take before the person is told. */
const SLOW_LOOK_MS = 3_000;
const SLOW_LOOK = "Checking whether another KStack process still works here. This can take up to a minute.";
const STILL_ENDING = "The run that was stopped in this folder is still ending, so nothing was started. Send the same reply again in a moment.";

const seatName = (s: { readonly provider: string; readonly model: string | null }): string => (s.model === null ? `${inline(s.provider)} (its default model)` : `${inline(s.provider)} (${inline(s.model)})`);
const bullets = (items: readonly string[]): string => items.map((i) => `- ${i}`).join("\n");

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
  /** Messages that were not planned unasked, by the code that makes a plan of them. */
  private readonly offers = new Map<string, ParsedPrompt>();

  constructor(input: { readonly cwd: string; readonly record: SessionRecord; readonly send: SendUpdate; readonly deps: OsaToolDeps }) {
    this.cwd = input.cwd;
    this.record = input.record;
    this.send = input.send;
    // A person can stop a run here at any moment, only by typing, and must be able to carry it on from there.
    this.deps = { ...input.deps, onSlowLook: () => void this.say(SLOW_LOOK), pipeline: { ...input.deps.pipeline, stoppedAnywhere: true } };
  }

  /** Answers one prompt. Null when another prompt of this session is still being answered. */
  async prompt(read: () => Promise<ParsedPrompt>): Promise<Reply | null> {
    // A client may cancel and send the next message at once: wait for the cancelled turn to end instead of refusing the message.
    if (this.turn !== null && this.turn.abort.signal.aborted) await this.turn.done;
    if (this.turn !== null) return null;
    let finished: () => void = () => undefined;
    const turn: Turn = { abort: new AbortController(), done: new Promise<void>((r) => { finished = r; }), why: "cancel", waitMs: CANCEL_WAIT_MS, run: null, halting: null, doubt: 0 };
    this.turn = turn;
    try {
      return await this.answer(turn, await read());
    } catch (err) {
      if (turn.abort.signal.aborted) return { stopReason: "cancelled" };
      await this.say(err instanceof PromptProblem ? err.message : `KStack stopped. The reason:\n\n${quote(err instanceof Error ? err.message : String(err))}`);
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
      turn.doubt = stopsInDoubt();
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
    if (runId === null) return parseNewCode(p.text) !== null ? this.newByCode(turn, parseNewCode(p.text) as string, p.files) : this.newRequest(turn, p);
    if (runningJobs().includes(runId) && !isWaitingAtGate(runId)) {
      turn.run = { id: runId, building: false };
      return this.follow(turn, await this.follower(runId, STAGE.research));
    }

    const status = await osaRunStatus({ repo_dir: this.cwd, run_id: runId }, this.deps);
    // The gate in this process counts even when its files cannot be read: the person must be able to reject.
    if (isWaitingAtGate(runId)) return this.gateReply(turn, "refusal" in status ? null : status, p);
    if ("refusal" in status) return this.newRequest(turn, p, this.record.approved_spec_sha256 !== null);
    if (status.state === "awaiting_confirmation") return status.stage === "plan" ? this.planReply(turn, p) : this.gateReply(turn, status, p);

    // This process has no job for the run (see above), so it is open somewhere else.
    if (status.state === "running") {
      const code = parseNewCode(p.text);
      if (code !== null) return this.newByCode(turn, code, p.files);
      if (NEW.test(p.text)) return this.newRequest(turn, { ...p, text: p.text.replace(NEW, "") }, this.record.approved_spec_sha256 !== null);
      return this.note(`Nothing was started.\n\n${quote(forChat(status.message))}\n\nOnce it is answered or closed there, write here again. To leave this run and ask for something else, start your message with \`new:\`.`);
    }

    // KStack was killed after the run had ended and before this chat was told, or the run was ended somewhere else.
    if (!this.record.end_told && !this.record.rejected && !canCarryOn(status)) {
      await this.sayEnd(status);
      if (isReplyWord(p.text) || isRemark(p.text)) return { stopReason: "end_turn" };
    }
    const carryOn = parseContinue(p.text);
    const built = await hasEvent(`${osaDir(this.cwd)}/runs/${runId}`, "build_started");
    const hadBuild = built || this.record.approved_spec_sha256 !== null;
    const code = parseNewCode(p.text);
    if (code !== null) return this.newByCode(turn, code, p.files);
    if (canCarryOn(status)) {
      if (carryOn !== null) {
        if (p.files.length > 0) return this.unusedFile(p.files, "`continue`");
        // Before the build began there is nothing approved to carry on: the run goes back to its approval, reusing the research and spec it has.
        if (!built || status.spec_sha256 === null) return this.startSpec(turn);
        if (this.record.approved_spec_sha256 !== null && this.record.approved_spec_sha256 !== status.spec_sha256) return this.note(CHANGED_SPEC);
        return this.startBuild(turn, status.spec_sha256, "continue with risks", { acceptRisks: carryOn.acceptRisks, accepted: [], corrections: [] });
      }
      // After a rejection the next message is a new request. After a stop it may be a remark typed while the run worked, so it starts nothing by itself.
      if (!NEW.test(p.text) && (!this.record.rejected || isReplyWord(p.text))) {
        const leave = hadBuild && !isReplyWord(p.text) ? `reply \`new ${this.offer(p)}\` to leave it and have a plan made from the message you just sent` : "start your message with `new:` to leave it and ask for something else";
        return this.note(`This chat has an unfinished run. Nothing was started. Reply \`continue\` to carry it on${built ? "" : " (you will be asked before anything is built)"}, or ${leave}.\n\n${quote(forChat(status.message))}`);
      }
    }
    return this.newRequest(turn, { ...p, text: p.text.replace(NEW, "") }, hadBuild);
  }

  /**
   * A request in a chat with nothing waiting. A bare `approve` or `continue` is a reply to something that is not there, not something to build. After a build
   * (`hadBuild`) the message may have been typed while it ran, whenever it arrives, so it is planned only when the person repeats a code that did not exist then.
   */
  private async newRequest(turn: Turn, p: ParsedPrompt, hadBuild = false): Promise<Reply> {
    if (p.text === "" || isReplyWord(p.text) || (!hadBuild && isRemark(p.text))) return this.note("Nothing in this chat is waiting for that reply, so nothing was started. Tell KStack what you want built.");
    if (!hadBuild) return this.plan(turn, p.text, p.files);
    const code = this.offer(p);
    const shown = p.text.length > OFFER_SHOWN ? `${p.text.slice(0, OFFER_SHOWN)}...` : p.text;
    return this.note(`Nothing was started. This chat has had a build, and you may have typed this while it was still running. If it is a new request, reply \`new ${code}\`, and KStack makes a plan from it:\n${quote(shown)}`);
  }

  /** Keeps a message that is not planned unasked; returns the code that makes a plan of it. */
  private offer(p: ParsedPrompt): string {
    let code: string;
    do code = randomUUID().slice(0, CODE_LENGTH);
    while (this.offers.has(code));
    this.offers.set(code, { text: p.text.replace(NEW, ""), files: p.files });
    const [oldest] = this.offers.keys();
    if (this.offers.size > MAX_OFFERS && oldest !== undefined) this.offers.delete(oldest);
    return code;
  }

  private newByCode(turn: Turn, code: string, files: readonly string[]): Promise<Reply> {
    const p = this.offers.get(code);
    if (p === undefined) return this.note("Nothing was started: KStack has no message with that code here (it forgets them when it is restarted). Send your request itself, and KStack shows its code.");
    if (files.length > 0) return this.unusedFile(files, `\`new ${code}\``);
    return this.plan(turn, p.text, p.files);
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
    await this.save({ run_id: plan.run_id, plan_sha256: plan.plan_sha256, request, files: [...files], questions: plan.recommended_questions.map((q) => q.question), answers: { ...answers }, plan_code: null, shown_spec_sha256: null, approved_spec_sha256: null, rejected: false, end_told: true });
    this.offers.clear();
    const code = sha256String(JSON.stringify([plan.run_id, plan.plan_sha256])).slice(0, CODE_LENGTH);
    const texts = [plan.tldr, ...(plan.light_risk?.reasons ?? []), ...plan.risky_assumptions, ...plan.safe_assumptions, ...plan.warnings, ...plan.recommended_questions.flatMap((q) => [q.question, q.default])];
    const whole = await this.planMessage(plan, code);
    const canGo = !hidesText(texts) && redactText(whole) === whole;
    if ((await this.say(canGo ? whole : await this.planMessage(plan, null))) && canGo) await this.save({ plan_code: code });
    return { stopReason: "end_turn" };
  }

  private async planReply(turn: Turn, p: ParsedPrompt): Promise<Reply> {
    if (parseNewCode(p.text) !== null) return this.note(`Nothing was started: a plan is waiting for your reply already. ${howPlan(this.record.plan_code)}`);
    const reply = parsePlanReply(p.text, this.record.questions);
    const files = [...new Set([...this.record.files, ...p.files])];
    switch (reply.kind) {
      case "go":
        if (this.record.plan_code === null) return this.note(`Nothing was started: this plan was not shown whole. ${howPlan(null)}`);
        if (reply.code !== this.record.plan_code) return this.note(`Nothing was started: ${reply.code === null ? "that reply has no code" : "that code belongs to another plan"}. The code shows that you wrote it after seeing this plan. ${howPlan(this.record.plan_code)}`);
        return p.files.length > 0 ? this.unusedFile(p.files, `\`go ${reply.code}\``) : this.startSpec(turn);
      case "remark":
        return this.note(`Nothing was started, and no new plan was made: that reply is neither a change nor a go-ahead. ${this.record.questions.length > 0 ? "To answer a question, start the line with its number, like `1: your answer`. " : ""}${howPlan(this.record.plan_code)}`);
      case "too_early":
        return this.note(`This is only the plan: there is no spec to approve yet, and nothing was started. ${howPlan(this.record.plan_code)}`);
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

  /** The plan, with the code that starts it, or null when it must not be started. */
  private async planMessage(plan: PlanOutput, code: string | null): Promise<string> {
    const L = ["## The plan", quote(plan.tldr)];
    if (plan.light_risk !== undefined) L.push(`**Light process:**\n${quote([plan.light_risk.message, ...plan.light_risk.reasons.map((t) => `- ${t}`)].join("\n"))}`);
    if (plan.risky_assumptions.length > 0) L.push(`**Risky assumptions (wrong ones would change the result, the cost or your data):**\n${quoteList(plan.risky_assumptions)}`);
    if (plan.safe_assumptions.length > 0) L.push(`**Other assumptions:**\n${quoteList(plan.safe_assumptions)}`);
    if (plan.warnings.length > 0) L.push(`**Warnings:**\n${quoteList(plan.warnings)}`);
    L.push(await this.costNotes(plan.seats, "Research and the spec usually take 15 to 20 minutes."));
    if (plan.recommended_questions.length > 0) {
      L.push(`## Questions\nAnswering now avoids paying for research and a spec that go the wrong way.\n${quoteList(plan.recommended_questions.map((q) => `${q.question}\nSuggested answer: ${q.default}`), true)}`);
      L.push(`${plan.recommended_questions.length === 1 ? "Reply with your answer" : "Reply with one line per answer, like `1: your answer`"}; what you leave out keeps its suggested answer. ${howPlan(code)}`);
    } else L.push(howPlan(code));
    if (code !== null && MARK.test(L.join())) L.push(HARMLESS_TEXT);
    if (code === null) L.push(`**This plan cannot be started.** ${HIDDEN_TEXT} If there is a password or key in your request, reply \`cancel\` and send the request again without it. If you wrote none, reply that this point must be written out in plain words: KStack then makes a new plan.`);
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
    const claim = await this.claim(turn);
    if (typeof claim === "string") return this.note(claim);
    if (claim === null) return { stopReason: "cancelled" };
    turn.run = { id: runId, building: false };
    await this.save({ end_told: false });
    const started = turn.abort.signal.aborted ? null : await startOsaSpec({ repo_dir: this.cwd, run_id: runId, plan_sha256: this.record.plan_sha256 as string, decision: "go" }, this.deps);
    void this.freeFolder(runId, claim);
    if (started === null) return { stopReason: "cancelled" };
    if ("refusal" in started) return this.refused(started.refusal);
    this.offers.clear();
    if (this.record.rejected) await this.save({ rejected: false });
    if (!turn.abort.signal.aborted) await this.say("Research has started, then the spec is written. You will be asked before anything is built.");
    return this.follow(turn, follower);
  }

  // ---- stop 2: the spec, the one approval ----

  private async showGate(status: StatusOutput): Promise<Reply> {
    if (!(await this.specIntact(status))) return this.note(CHANGED_SPEC);
    const code = fingerprintOf(status).slice(0, CODE_LENGTH);
    const whole = await this.gateMessage(status, code);
    // The last thing done to every message is taking out secrets. If that, or an earlier check, hides something that can matter, there is no code.
    if (this.gateHides(status) || redactText(whole) !== whole) return this.note(await this.gateMessage(status, null));
    // Only what reached the client counts as shown: an approval is bound to it.
    if (await this.say(whole)) await this.save({ shown_spec_sha256: fingerprintOf(status) });
    return { stopReason: "end_turn" };
  }

  /** Whether something that can matter was taken out of what is to be approved. The summary, which names the assumed defaults too, was judged when its file was written. */
  private gateHides(status: StatusOutput): boolean {
    const judged = readGateFile(`${osaDir(this.cwd)}/runs/${status.run_id}/mcp-gate.json`)?.hides_meaning === false;
    const summary = [...(status.tldr ?? []), status.message];
    return hidesText(judged ? summary.map(withoutMarks) : summary) || hidesText(status.risky_assumptions);
  }

  /**
   * Has a spec that cannot be approved, because of what was taken out of it, written again. The research is kept. Without the saved state the pipeline does not
   * use the old spec again; the file is only moved aside.
   */
  private async rewriteSpec(turn: Turn, status: StatusOutput): Promise<Reply> {
    await this.reject(status.run_id, status);
    const saved = `${osaDir(this.cwd)}/runs/${status.run_id}/resume-state.json`;
    await rename(saved, `${saved}.refused-${randomUUID().slice(0, 8)}`);
    return this.startSpec(turn);
  }

  /** The spec to approve, with its code, or null when it must not be approved. */
  private async gateMessage(status: StatusOutput, code: string | null): Promise<string> {
    const summary = status.tldr ?? [];
    // The message is KStack's notes around the summary. The notes lose their sentences about MCP tools; the summary is shown whole.
    const text = summary.join("\n");
    const at = status.message.indexOf(text);
    const notes = (at < 0 ? [status.message] : [status.message.slice(0, at), status.message.slice(at + text.length)]).map(forChat).filter((t) => t !== "");
    const title = "## Ready to build?";
    const risky = status.risky_assumptions.length > 0;
    const L = [title, "This is the whole summary of the spec. What is in a quote bar comes from the plan and the spec, which AI tools wrote; KStack itself speaks only outside of it.", quoteSummary(summary[0] === title ? summary.slice(summary[1] === "" ? 2 : 1) : summary)];
    if (notes.length > 0) L.push(`**Notes:**\n${quote(notes.join("\n\n"))}`);
    if (risky) {
      L.push(`**Risky assumptions to decide:**\n${quoteList(status.risky_assumptions, true)}`);
      if (code !== null) L.push(`To build, each one needs your decision: reply \`approve ${code} with risks\` to accept all of them, or decide one by one in one message, for example with your own words instead of \`<...>\`:\n\`\`\`\naccept 1\ncorrect 2: ${EXAMPLE_CORRECTION}\napprove ${code}\n\`\`\``);
    }
    if (code !== null && MARK.test(L.join())) L.push(HARMLESS_TEXT);
    L.push(await this.costNotes(status.seats, "A build usually takes 30 to 60 minutes."));
    L.push(`The full spec is in \`runs/${status.run_id}/spec/\`.`, code !== null ? howToApprove(code, risky) : `**This spec cannot be approved, and nothing was built.** ${HIDDEN_TEXT} Reply \`rewrite\` to have only the spec written again. This uses your AI tools, usually for about six calls: the spec and its reviews, and two that check and sum up the research again. The research itself is kept. The new one may say the same, or there may be a password or key in your request. Reply \`reject\` then, and send the request again without it.`);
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
      // This spec was approved here before, so its build had been asked for: see newRequest.
      if (reply.kind !== "reject" && this.record.approved_spec_sha256 !== null) return this.newRequest(turn, { ...p, text: p.text.replace(NEW, "") }, true);
      const kept = await this.reject(this.record.run_id as string, status);
      if (reply.kind !== "reject") return this.newRequest(turn, { ...p, text: p.text.replace(NEW, "") });
      const unused = p.files.length > 0 ? `\n\nThe attached file was not used:\n${quoteList(p.files)}` : "";
      return this.note(`Rejected. Nothing was built. ${kept}${unused}`);
    }
    const code = parseNewCode(p.text);
    if (code !== null && this.offers.has(code) && p.files.length === 0) await this.reject(this.record.run_id as string, status);
    if (code !== null) return this.newByCode(turn, code, p.files);
    if (status === null || !(await this.specIntact(status))) return this.note(CHANGED_SPEC);
    if (isRewrite(p.text) && this.gateHides(status)) return p.files.length > 0 ? this.unusedFile(p.files, "`rewrite`") : this.rewriteSpec(turn, status);
    // An approval holds for what this chat showed. When that is not what is there now, it is shown (again) first.
    const shown = fingerprintOf(status);
    if (shown !== this.record.shown_spec_sha256 || parseContinue(p.text) !== null) return this.showGate(status);
    const expected = shown.slice(0, CODE_LENGTH);
    const how = howToApprove(expected, status.risky_assumptions.length > 0);
    if (reply.kind === "example") return this.note(`Nothing was started: that is the example as KStack wrote it. Put your own words in place of \`<...>\`, and leave out the lines you do not need. ${how}`);
    if (reply.kind === "unclear") return this.note(`That was not taken as an approval, and nothing was started. ${how}\n\nTo change the plan, reply \`reject\` and then send your request again with the change.`);
    if (reply.code !== expected) return this.note(`That was not taken as an approval, and nothing was started: ${reply.code === null ? "it has no code" : "its code belongs to another spec"}. The code shows that you wrote it after seeing this spec, so please read the summary above first. ${how}`);
    if (p.files.length > 0) return this.unusedFile(p.files, "your approval");
    return this.startBuild(turn, status.spec_sha256 as string, `approve ${expected} with risks`, reply);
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
    const claim = await this.claim(turn);
    if (typeof claim === "string") return this.note(claim);
    if (claim === null) return { stopReason: "cancelled" };
    turn.run = { id: runId, building: true };
    const before = this.record.approved_spec_sha256;
    // After a stop for files in a risky area, which this chat was told about, the build goes on with the full process (see nextStep).
    const full = this.record.end_told && (await recordedRiskStop(this.cwd, runId)) !== null;
    await this.save({ approved_spec_sha256: specSha256, end_told: false });
    // Stopped after the approval but before anything of the build was there: it starts from the approved spec instead.
    if (!turn.abort.signal.aborted) await releaseUnstartedBuild(this.cwd, runId);
    const r = turn.abort.signal.aborted ? null : await startOsaBuild(
      { repo_dir: this.cwd, run_id: runId, spec_sha256: specSha256, decision: "lock", accept_risky_assumptions: d.acceptRisks, accepted_assumptions: [...d.accepted], assumption_corrections: [...d.corrections], ...(full ? { level: "full" as const } : {}) },
      this.deps,
    );
    void this.freeFolder(runId, claim);
    if (r === null) return { stopReason: "cancelled" };
    if ("refusal" in r && before !== specSha256) await this.save({ approved_spec_sha256: before });
    if ("refusal" in r && r.refusal.startsWith("The seats changed")) return this.refused(r.refusal, "Reply `reject`, then `continue`, and approve again: the build then uses the AI tools your config names now.");
    if ("refusal" in r && r.refusal.startsWith("The spec_sha256 does not match")) return this.refused(r.refusal, "Undo the change in the spec files and reply `continue`, or start your message with `new:` to ask for something else.");
    if ("refusal" in r) return this.refused(r.refusal, RISKS_OPEN.test(r.refusal) ? `To accept every risky assumption, reply \`${withRisks}\`.` : "");
    this.offers.clear();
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

  /**
   * Claims the folder for the run about to start (see folder-claim.ts). A text says why not; null means the turn was stopped meanwhile. Looking at a claim
   * that a restart of the computer left behind takes half a minute, so the person is told that something happens.
   */
  private async claim(turn: Turn): Promise<FolderClaim | string | null> {
    if (isInterruptedRunEnding(this.cwd)) return STILL_ENDING;
    const signal = turn.abort.signal;
    const asked = claimFolder(this.cwd);
    const slow = setTimeout(() => void this.say(SLOW_LOOK), SLOW_LOOK_MS);
    const stopped = new Promise<"stopped">((resolve) => {
      if (signal.aborted) resolve("stopped");
      signal.addEventListener("abort", () => resolve("stopped"), { once: true });
    });
    try {
      const got = await Promise.race([asked, stopped]);
      if (got === "stopped") {
        void asked.then((c) => c?.release(), () => undefined);
        return null;
      }
      return got ?? "Another KStack chat is working in this folder, or is waiting there for its approval, so nothing was started. Finish or reject that one first, or use a separate folder (a git worktree). A KStack that is paused counts too: go back to it, or close it. Then send the same reply again.";
    } finally {
      clearTimeout(slow);
    }
  }

  /** Gives the folder back when the run no longer has a job in this process. */
  private async freeFolder(runId: string, claim: FolderClaim): Promise<void> {
    // Another chat took the folder while this process was paused: two runs must not work in it.
    claim.lost.addEventListener("abort", () => void interruptOsaRun(runId, CANCEL_WAIT_MS), { once: true });
    while (runningJobs().includes(runId)) await new Promise((r) => setTimeout(r, 200).unref());
    await claim.release();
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
    await this.sayEnd(status);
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
    // The stop came as the build ended by itself: its result counts, not the stop.
    if (!("refusal" in status) && status.state === "finished") {
      await this.sayEnd(status);
      return cancelled;
    }
    const canContinue = !("refusal" in status) && canCarryOn(status);
    const how = !stopped ? "The run had already ended." : `Cancelled. ${stopsInDoubt() > turn.doubt ? NOT_SURE : "The AI tools were stopped."} Work already committed stays in the folder.`;
    const told = await this.say(`${how} ${canContinue ? NEXT_AFTER_STOP : "This run cannot be carried on; send a new request to start again."}`);
    if (told) await this.save({ end_told: true });
    return cancelled;
  }

  /** Says how the run ended, and remembers that this chat was told. */
  private async sayEnd(status: StatusOutput): Promise<void> {
    if (await this.say(await this.endMessage(status))) await this.save({ end_told: true });
  }

  private async endMessage(status: StatusOutput): Promise<string> {
    const report = status.report as OsaRunReport | null;
    if (report === null || typeof report !== "object") return `The run has ended:\n\n${quote(forChat(status.message))}\n\n${await this.nextStep(status, status.message)}`;
    const tests = await readTestsState(`${osaDir(this.cwd)}/runs/${status.run_id}`);
    if (status.state === "finished") return finishedMessage(this.cwd, osaDir(this.cwd), status.run_id, report, tests);
    return `${await stoppedMessage(this.cwd, osaDir(this.cwd), status.run_id, report, tests)}\n\n${await this.nextStep(status, report.problems.join("\n"))}`;
  }

  /** What the person can do now, in this chat, about a run that did not finish. `why`: what KStack says stopped it. */
  private async nextStep(status: StatusOutput, why: string): Promise<string> {
    if (!canCarryOn(status)) return "This run cannot be carried on. Send a new request to start again.";
    const out = await wayOutOf(this.cwd, status.run_id, why);
    if (out !== null) return out;
    if ((await recordedRiskStop(this.cwd, status.run_id)) !== null) return "Reply `continue` to accept that phase and build the rest with KStack's full process, or start your message with `new:` to ask for something else.";
    if (why.includes("providers.maxRunTokens")) return "Raise or remove `providers.maxRunTokens` in every config that sets it (yours, `~/.osa/config.json`, and the project's: the lower one counts), then reply `continue` to carry this run on from where it stopped.";
    if (why.includes("the person approved changed since the approval")) return "Undo the change in the spec files, then reply `continue`. Or start your message with `new:` to ask for something else.";
    return "Reply `continue` to carry this build on from where it stopped.";
  }
}
