// One ACP chat session. It holds no pipeline of its own: a prompt is answered by calling the functions behind the MCP tools (planOsaRun, startOsaSpec,
// startOsaBuild, cancelOsaRun, osaRunStatus), so every rule of that flow (spec hash, risky assumptions, one run per folder, carry-on) applies unchanged.
//
// The conversation has two stops, and at each the prompt turn ENDS and KStack waits for the person's next message:
//   1. the plan   `go` starts research and the spec (this spends money, so it is never started unasked); answers and changes make a new plan.
//   2. the spec   `approve` starts the build; `reject` ends it.
// An app may hold back a message typed before the text it answers was shown, and send it the moment the turn ends. So a plain `go` or `approve` counts only
// when it arrives {@link PLAN_WAIT_MS} or {@link SPEC_WAIT_MS} after the whole text was sent and after this chat's last turn ended. Nothing else tells such
// a message apart: ACP gives no time and no id with a prompt. A reply that repeats the code of the plan or the spec (`go 4c1e`, `approve 7f3a`) needs no
// wait: the code is made from what was shown.
//
// Who does what can be said in the chat ("haiku builds"): see role-words.ts and src/osa/chosen-roles.ts.
//
// Approval is deliberately NOT asked with session/request_permission: a client may answer that by itself (T3 Code does in Auto and Full access), and the
// answer does not say who gave it. A message in the chat is the only thing taken as a person's decision. See docs/osa/ACP.md.
//
// Stopping: many clients turn a message typed while a run works into "cancel, then this message" (T3 Code does by default). So a cancel never ends a run for
// good: a build is interrupted, as when the client goes away, and the next message is answered with a question instead of starting a new, paid plan.
// Other clients hold such messages back and send them when the build has ended, in their own time. No clock can tell those from a new request, so once a
// chat has had a build, every message that is not a reply is answered with a code, and only `new 4c1e` makes a plan of it.

import { usageLimitTold } from "../dispatch/usage-limit.ts";
import { finalCheckOpen } from "../osa/errored-build.ts";
import { randomUUID } from "node:crypto";
import { rename } from "node:fs/promises";
import type { PromptResponse, StopReason } from "@agentclientprotocol/sdk";
import { hasEvent } from "../cli/harnessify/run-store.ts";
import type { OsaToolDeps, PlanOutput, RolesAhead, StatusOutput } from "../mcp/tools/osa.ts";
import { UnclearedPartError } from "../osa/unstarted-parts.ts";
import { cancelOsaRun, chooseDiscussion, discussionOfRun, interruptOsaRun, isInterruptedRunEnding, isWaitingAtGate, osaRunStatus, planOsaRun, PlanInput, readGateFile, readResolvedSeats, releaseUnstartedBuild, riskyOfPlan, rolesAhead, runningJobs, startOsaBuild, startOsaSpec } from "../mcp/tools/osa.ts";
import { finishedMessage, stoppedMessage } from "./end-message.ts";
import { pastMending } from "./past-mending.ts";
import type { OsaRunReport } from "../osa/pipeline.ts";
import { recordedRiskStop } from "../osa/light-risk-check.ts";
import { checkParallelGate, runningBuildStamp } from "../osa/parallel-gate.ts";
import { readProcessLevel } from "../osa/process-level.ts";
import { finishedDebateCalls, setAsideWrittenSpec } from "../osa/spec-discussion-store.ts";
import type { DiscussionChoice } from "../osa/process-level.ts";
import { buildSpecManifest } from "../osa/spec-gate.ts";
import { loadOsaConfig } from "../util/config-file.ts";
import { runCancelScope, stopsInDoubt } from "../util/exec.ts";
import { sha256String } from "../util/hash.ts";
import { withoutMarks } from "../util/hidden-meaning.ts";
import { tellingLockWaits } from "../util/lock.ts";
import { osaDir } from "../util/paths.ts";
import { redactText } from "../util/redact.ts";
import { runPreflight } from "../verify/preflight.ts";
import { healthyProviders, liveProbe } from "../osa/seats.ts";
import { classifyModel } from "../adapters/model-classes.ts";
import { describeIndependence, independenceOf } from "../domain/independence.ts";
import { hasChoice, writeChosenRoles } from "../osa/chosen-roles.ts";
import type { ChosenRoles } from "../osa/chosen-roles.ts";
import { checkClaudeSettings } from "../util/claude-settings.ts";
import { EXAMPLE_MODELS } from "../adapters/model-words.ts";
import { CHAT_ROLES, namesNotKnown, readRoleWords } from "./role-words.ts";
import type { ChatRole, ChatRoles, RoleWords } from "./role-words.ts";
import { forChat, wayOutOf } from "./chat-text.ts";
import { claimFolder } from "./folder-claim.ts";
import type { FolderClaim } from "./folder-claim.ts";
import { CODE_LENGTH, EXAMPLE_CORRECTION, isRemark, isReplyWord, isRewrite, parseContinue, parseGateReply, parseNewCode, parsePlanReply, PromptProblem, speaksOfApproval } from "./prompt.ts";
import type { ParsedPrompt, PlanReply } from "./prompt.ts";
import { hidesText, inline, quote, quoteList, quoteSummary } from "./quote.ts";
import { planUpdate, RunFollower, STAGE, textUpdate } from "./progress.ts";
import type { AcpUsage, SendUpdate } from "./progress.ts";
import { writeSessionRecord } from "./session-store.ts";
import type { SessionRecord } from "./session-store.ts";

/** Starts a message that leaves an unfinished run behind. */
const NEW = /^new:\s*/i;
const POLL_MS = 400;
/** How long the end of the plan's entries may take to be told. */
const LAST_WORD_MS = 2_000;
/** How long after the whole plan, or spec, was sent a plain `go`, or `approve`, counts. */
export const PLAN_WAIT_MS = 5_000;
export const SPEC_WAIT_MS = 10_000;
/** A reply longer than this is a change, however it speaks of models. */
const SHORT_REPLY_WORDS = 14;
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

const howPlan = (startable: boolean): string =>
  startable
    ? "Say `go` to start research and write the spec, `cancel` to drop it, or say what to change. Nothing is built yet: you approve the spec first."
    : "Reply `cancel` to drop this plan, or say what to change.";
/** Said instead of a code when anything was taken out of a text the person must judge. */
const HIDDEN_TEXT = "Part of the text above looks like a password or a key, so KStack took it out (`[redacted: ...]`). You cannot see all of what you would agree to, and an AI tool can hide a risk that way.";
/** The mark of the redactor, as quote.ts shows it. */
const MARK = /&#91;redacted:/;
/** Said when only harmless words were taken out (src/util/hidden-meaning.ts): the person sees a mark there and must know what it stands for. */
const HARMLESS_TEXT = "Where it says `[redacted: ...]` above, KStack took out a short ordinary word or a placeholder, such as `stored` or `your-key-here`, because it stands where a password can stand. KStack checked only that every hidden word is on its list of everyday words, not what they mean together: it can still be a weak choice, such as the password `changeme`.";
const howToApprove = (risky: boolean): string =>
  `**To build this, say \`approve${risky ? " with risks" : ""}\`. To stop here, say \`reject\`.** Only a message from you in this chat counts; nothing is built until then.`;
const tooEarly = (what: "plan" | "spec", again: string): string => `Nothing was started: that came at the same moment as the ${what}. Saying \`${again}\` again in a few seconds is enough.`;
const UNCLEAR_MODELS = "Which model should do which job? Say it like `haiku builds, opus reviews`, or `sonnet 5.5 for planning`. Nothing was started, and nothing changed.";
const ROLE_VERBS: Readonly<Record<ChatRole, string>> = { planner: "plans and writes the spec", builder: "builds", reviewer: "reviews", researcher: "researches", crossChecker: "checks the research" };
const ROLE_NOUNS: Readonly<Record<ChatRole, string>> = { planner: "a planner", builder: "a builder", reviewer: "a reviewer", researcher: "a researcher", crossChecker: "a cross-checker" };
const NOT_TYPED = "Nothing was started: that was not typed by you in this chat (T3 Code marked it as sent for someone else). Please type it yourself.";
const CHANGED_SPEC = "The spec files are not the ones KStack wrote and summarised: they were changed, or cannot be read. So this spec cannot be approved, and nothing was built. Undo the change in the files and reply `continue` to see the summary again, or reply `reject`. After `reject`, `continue` writes the spec again (this uses your AI tools), and `new: ...` asks for something else.";
const NEXT_AFTER_STOP = "Reply `continue` to carry this run on, or start your message with `new:` to leave it and ask for something else.";
/** A build whose plan has risky assumptions asks for them each time it is carried on: then the reply that works is named at once. */
const sayWithRisks = (text: string): string => {
  const out = text.replace(/\b(reply |say )`continue`/gi, "$1`continue with risks`");
  return out === text ? text : `${out}\n\nIt has to be \`with risks\` because the plan has risky assumptions: with it you accept them again.`;
};
const NOT_SURE = "KStack told the AI tools to stop, but could not check that every program they had started has ended. One may still run and use credits: look at your computer's list of running programs.";
/** The refusals of startOsaBuild that a decision about the risks answers. */
const RISKS_OPEN = /risky assumption\(s\) that remain unaccepted|^Some of the assumption decisions cannot be applied/;
/** How long the look for another process in the folder may take before the person is told. */
const SLOW_LOOK_MS = 3_000;
/** Said once for a message of the person, however many locks were left. */
const LOCK_WAIT = "KStack was cut off here before and left a lock behind, which keeps two builds from working in one folder. It is checking that no other build still uses it. This can take half a minute, or a little longer if two builders were at work. Then it goes on by itself; you do not have to do anything.";
const SLOW_LOOK = "Checking whether another KStack process still works here. This can take up to a minute.";
const STILL_ENDING = "The run that was stopped in this folder is still ending, so nothing was started. Send the same reply again in a moment.";

const seatName = (s: { readonly provider: string; readonly model: string | null }): string => (s.model === null ? `${inline(s.provider)} (its default model)` : `${inline(s.provider)} (${inline(s.model)})`);
const bullets = (items: readonly string[]): string => items.map((i) => `- ${i}`).join("\n");

/** A question a bare "yes" answers. */
const YES_OR_NO = /^\s*(?:is|are|am|was|were|do|does|did|may|might|can|could|should|shall|will|would|must|has|have|had)\b/i;
/** A go-ahead at the end of a change or an answer. */
const AND_GO = /(?:\s*[,.;!]|\s+and|\s+then)\s*(?:(?:ok|okay|yes)[, ]+)?(?:go|go ahead|start|let'?s go)[.!\s]*$/i;

/** What stands between the line on who does what and the sentence after it: a space, or what must be told, in a paragraph of its own. */
const between = (told: string): string => (told === "" ? " " : `\n\n${told}\n\n`);

/** Whether a message says go, approve, continue or rewrite, alone or with who does what: what only a person may say. */
function decides(text: string): boolean {
  const rest = readRoleWords(text).rest.trim();
  if (rest === "") return false;
  const gate = parseGateReply(rest).kind;
  return gate === "approve" || gate === "example" || ["go", "too_early", "debate"].includes(parsePlanReply(rest, []).kind) || parseContinue(rest) !== null || readCarryOn(rest).kind === "debate";
}

/** A reply about a run that can be carried on before its spec is written: `continue without debate` is there what `go without debate` is at the plan. */
const readCarryOn = (text: string): PlanReply => parsePlanReply(text.trim().replace(/^continue\b/i, "go"), []);

/**
 * "**Who does what:** ...", from the roles the work will use (rolesAhead, or the plan's own). `specDone`: the plan, the research and the spec are written, so only
 * the jobs of the build are listed. `named`: the roles said in the chat, which decide whether the research's two jobs are listed. `light`: a light run has one
 * builder turn, the builder's; a full one may begin with another's.
 */
function whoLine(roles: Readonly<Record<string, string | null>> | null, named: ChosenRoles, specDone: boolean, light: boolean): string {
  if (roles === null) return "**Who does what** is decided when the work starts.";
  const shown: ChatRole[] = ["planner", "builder", "reviewer", ...(specDone ? [] : (["researcher", "crossChecker"] as const).filter((r) => named[r] !== undefined))];
  const parts = shown.flatMap((r) => {
    const who = roles[r] ?? null;
    if (who === null) return [];
    const shownAs = (k: string): string => inline(k.replace(/^([^(]+)$/, "$1 (its default model)"));
    const first = r === "builder" && !light ? (roles["firstBuilder"] ?? null) : null;
    if (first !== null) return [`${shownAs(first)} and then ${shownAs(who)} build`];
    return [`${shownAs(who)} ${specDone && r === "planner" ? "writes the build's summaries" : ROLE_VERBS[r]}`];
  });
  return specDone ? `**Who does what from here:** ${parts.join(" · ")}. The plan, the research and the spec are already done.` : `**Who does what:** ${parts.join(" · ")}.`;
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
  private readonly now: () => number;
  /** When the prompt that is being answered arrived, and when the turn before it ended (null: this process has had none). */
  private arrived = 0;
  private endedAt: number | null = null;
  /** Messages that were not planned unasked, by the code that makes a plan of them. */
  private readonly offers = new Map<string, ParsedPrompt>();

  constructor(input: { readonly cwd: string; readonly record: SessionRecord; readonly send: SendUpdate; readonly deps: OsaToolDeps; readonly now?: () => number }) {
    this.now = input.now ?? Date.now;
    this.cwd = input.cwd;
    this.record = input.record;
    this.send = input.send;
    // A person can stop a run here at any moment, only by typing, and must be able to carry it on from there.
    this.deps = { ...input.deps, onSlowLook: () => void this.say(SLOW_LOOK), pipeline: { ...input.deps.pipeline, stoppedAnywhere: true, firstBuilderInRoles: true } };
  }

  /** Answers one prompt. Null when another prompt of this session is still being answered. */
  async prompt(read: () => Promise<ParsedPrompt>): Promise<Reply | null> {
    const arrived = this.now();
    // A client may cancel and send the next message at once: wait for the cancelled turn to end instead of refusing the message.
    if (this.turn !== null && this.turn.abort.signal.aborted) await this.turn.done;
    if (this.turn !== null) return null;
    let finished: () => void = () => undefined;
    const turn: Turn = { abort: new AbortController(), done: new Promise<void>((r) => { finished = r; }), why: "cancel", waitMs: CANCEL_WAIT_MS, run: null, halting: null, doubt: 0 };
    this.turn = turn;
    this.arrived = arrived;
    try {
      let told = false;
      const tell = (): void => {
        if (told || turn.abort.signal.aborted) return;
        told = true;
        void this.say(LOCK_WAIT);
      };
      return await tellingLockWaits(tell, async () => this.answer(turn, await read()));
    } catch (err) {
      if (turn.abort.signal.aborted) return { stopReason: "cancelled" };
      await this.say(err instanceof PromptProblem ? err.message : `KStack stopped. The reason:\n\n${quote(err instanceof Error ? err.message : String(err))}`);
      return { stopReason: "end_turn" };
    } finally {
      this.endedAt = this.now();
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
    // However late it comes: a message the app marked as not typed can ask for a plan, and decides nothing.
    if (!p.typed && decides(p.text)) return this.note(NOT_TYPED);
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
    const built = await hasEvent(`${osaDir(this.cwd)}/runs/${runId}`, "build_started");
    // "continue, haiku builds": who does what can change while nothing is built.
    const w = canCarryOn(status) ? readRoleWords(p.text) : null;
    let carryOn = parseContinue(p.text);
    if (w !== null && w.taken.length > 0 && (w.rest === "" || parseContinue(w.rest) !== null)) {
      if (built) return this.note(await this.howToContinue(status, "Nothing was started: this build has begun, and it keeps who does what. Say `continue` alone to carry it on."));
      const problem = await this.modelProblem(turn, w);
      if (problem !== null) return this.note(problem);
      const specDone = status.spec_sha256 !== null;
      const debateBefore = specDone ? null : await this.debateLine(runId);
      const rolesTold = await this.choose(w.roles, specDone, false);
      const debateNow = specDone ? null : await this.debateLine(runId);
      const told = [rolesTold, ...(debateNow !== null && debateNow !== debateBefore ? [debateNow] : [])].filter((t) => t !== "").join("\n\n");
      carryOn = parseContinue(w.rest);
      if (carryOn === null) return this.note(`${await this.whoNow(specDone)}${between(told)}Say \`continue\` to carry the run on.`);
      await this.say(`${await this.whoNow(specDone)}${between(told)}`.trim());
    }
    const hadBuild = built || this.record.approved_spec_sha256 !== null;
    const code = parseNewCode(p.text);
    if (code !== null) return this.newByCode(turn, code, p.files);
    // Before the spec is written `continue` pays for the rest of the debate, so the debate can be switched here as it can at the plan.
    const debatable = canCarryOn(status) && !built && status.spec_sha256 === null;
    const word = debatable ? await this.debateReply(readCarryOn(p.text)) : null;
    if (typeof word === "string") return this.note(`${word} Say \`continue\` to carry the run on.`);
    if (word?.kind === "go" && carryOn === null && /debate/i.test(p.text)) carryOn = { acceptRisks: false };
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
        const debate = debatable ? await this.debateLine(runId) : null;
        const ended = status.report as Partial<OsaRunReport> | null;
        const instead = await pastMending(this.cwd, runId, (ended?.problems ?? []).join("\n"), ended?.exit_code ?? null);
        if (instead !== null) return this.note(`This chat has an unfinished run. Nothing was started. ${await this.howToContinue(status, instead)}\n\n${quote(forChat(status.message))}`);
        const how = await this.howToContinue(status, `Reply \`continue\` to carry it on${built ? "" : " (you will be asked before anything is built)"}, or ${leave}.`);
        return this.note(`${debate === null ? "" : `${debate}\n\n`}This chat has an unfinished run. Nothing was started. ${how}\n\n${quote(forChat(status.message))}`);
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
    if (!hadBuild) return this.request(turn, p.text, p.files);
    const code = this.offer(p);
    const shown = p.text.length > OFFER_SHOWN ? `${p.text.slice(0, OFFER_SHOWN)}...` : p.text;
    return this.note(`Nothing was started. This chat has had a build, and you may have typed this while it was still running. If it is a new request, reply \`new ${code}\`, and KStack makes a plan from it:\n${quote(shown)}`);
  }

  /** Keeps a message that is not planned unasked; returns the code that makes a plan of it. */
  private offer(p: ParsedPrompt): string {
    let code: string;
    do code = randomUUID().slice(0, CODE_LENGTH);
    while (this.offers.has(code));
    this.offers.set(code, { text: p.text.replace(NEW, ""), files: p.files, typed: p.typed });
    const [oldest] = this.offers.keys();
    if (this.offers.size > MAX_OFFERS && oldest !== undefined) this.offers.delete(oldest);
    return code;
  }

  private newByCode(turn: Turn, code: string, files: readonly string[]): Promise<Reply> {
    const p = this.offers.get(code);
    if (p === undefined) return this.note("Nothing was started: KStack has no message with that code here (it forgets them when it is restarted). Send your request itself, and KStack shows its code.");
    if (files.length > 0) return this.unusedFile(files, `\`new ${code}\``);
    return this.request(turn, p.text, p.files);
  }

  /** A new request: who does what is taken out of it, and tried, before anything is paid for. */
  private async request(turn: Turn, text: string, files: readonly string[]): Promise<Reply> {
    const w = readRoleWords(text);
    const problem = await this.modelProblem(turn, w);
    if (problem !== null) return this.note(problem);
    // Said before there was a request: it holds for this one.
    const chosen: ChosenRoles = { ...(this.record.run_id === null ? this.record.chosen_roles : {}), ...w.roles };
    if (w.rest === "" || isReplyWord(w.rest) || isRemark(w.rest)) {
      await this.save({ run_id: null, plan_sha256: null, chosen_roles: chosen });
      return this.note("Noted who does what for the next run. Nothing was started: tell KStack what you want built.");
    }
    return this.plan(turn, w.rest, files, {}, chosen, w);
  }

  // ---- who does what ----

  /** Why the models a message names cannot be used, in words for the person, or null. A named model is tried with one tiny call. */
  private async modelProblem(turn: Turn, w: RoleWords): Promise<string | null> {
    if (w.unknown.length > 0) return `Nothing was started: KStack does not know what to make of ${w.unknown.map((n) => `\`${inline(n)}\``).join(" and ")}. Which model should do that job? For example ${EXAMPLE_MODELS}. If those words belong to what you want built, put them in quotes.`;
    const named = CHAT_ROLES.flatMap((r) => (w.roles[r] === undefined ? [] : [w.roles[r]]));
    if (named.length === 0) return null;
    // Refuses a config that may not be used, before any tool is started in this folder.
    const config = this.deps.pipeline?.config ?? (await loadOsaConfig(this.cwd)).config;
    const healthy = healthyProviders(await (this.deps.pipeline?.preflightFn ?? (() => runPreflight(this.cwd)))());
    const missing = [...new Set(named.map((n) => n.provider))].filter((p) => !healthy.includes(p));
    if (missing.length > 0) return `Nothing was started: ${missing.join(" and ")} is not installed or not signed in here. Name another model, or none, and KStack uses what is there.`;
    for (const n of new Map(named.filter((c) => c.model !== null).map((c) => [`${c.provider} ${c.model as string}`, c])).values()) {
      if (n.provider === "claude-code") checkClaudeSettings(this.cwd);
      const call = this.deps.pipeline?.textCall;
      const probe = liveProbe({ cwd: this.cwd, modelOverrides: { ...config.providers.modelOverrides, [n.provider]: n.model as string }, ...(call !== undefined ? { textCall: call } : {}) });
      const why = await runCancelScope(turn.abort.signal, () => probe(n.provider));
      if (why !== null) return `Nothing was started: ${n.provider} did not answer as \`${n.model as string}\`. Which model should do that job instead? The reason:\n\n${quote(why)}`;
    }
    return null;
  }

  /**
   * Keeps what was said about who does what, for the jobs still to be done, and returns what the person must be told about the others. `specDone`: the plan, the
   * research and the spec are written. `rewritable`: `rewrite` can have the spec written, and the research checked, once more.
   */
  private async choose(roles: ChatRoles, specDone: boolean, rewritable: boolean): Promise<string> {
    const named = CHAT_ROLES.filter((r) => roles[r] !== undefined);
    const done = specDone ? named.filter((r) => r === "researcher" || (r === "crossChecker" && !rewritable)) : [];
    const chosen: ChosenRoles = { ...this.record.chosen_roles };
    for (const r of named) if (!done.includes(r)) chosen[r] = roles[r];
    await this.save({ chosen_roles: chosen });
    const runId = this.record.run_id;
    if (runId !== null) await writeChosenRoles(this.cwd, runId, chosen);
    const told: string[] = [];
    if (done.length > 0) told.push(`The plan, the research and the spec are already done, so naming ${done.map((r) => ROLE_NOUNS[r]).join(" and ")} has no effect on this run.`);
    if (specDone && named.includes("planner")) told.push(rewritable ? "The planner you named writes the new spec if you reply `rewrite`, and the build's summaries." : "The plan and the spec are already written: the planner you named writes only the build's summaries.");
    if (specDone && named.includes("crossChecker") && rewritable) told.push("The cross-checker you named is used if you reply `rewrite`.");
    if (specDone && (done.length > 0 || (named.includes("planner") && !rewritable))) told.push("To have finished jobs done again, send your request again, starting with `new:` and naming every model you want.");
    if (!specDone) {
      if (named.includes("planner")) told.push("The plan above is already written: the planner you named writes the spec.");
      // A role with no seat is a job this setup does not do.
      const ahead = runId === null ? null : await this.ahead();
      const config = this.deps.pipeline?.config ?? (await loadOsaConfig(this.cwd)).config;
      const idle = named.filter((r) => (r === "researcher" || r === "crossChecker") && ((ahead !== null && ahead.roles[r] === null) || (r === "crossChecker" && !config.research.crossProviderCheck)));
      if (idle.length > 0) told.push(`This setup has no such job, so naming ${idle.map((r) => ROLE_NOUNS[r]).join(" and ")} has no effect.`);
    }
    return told.join(" ");
  }

  private ahead(): Promise<RolesAhead | null> {
    return rolesAhead(this.cwd, this.record.run_id as string, this.deps);
  }

  /** One line with who does what from here on. */
  private async whoNow(specDone: boolean): Promise<string> {
    return whoLine((await this.ahead())?.roles ?? null, this.record.chosen_roles, specDone, await this.lightRun());
  }

  private async lightRun(): Promise<boolean> {
    const read = await readProcessLevel(this.cwd, this.record.run_id as string);
    return read.kind === "ok" && read.record.level === "light";
  }

  /** A file came with a reply that starts work. That work would not read it, so the person decides again, knowing that. */
  private unusedFile(files: readonly string[], reply: string): Promise<Reply> {
    return this.note(`Nothing was started, because a file came with your reply and would not be used:\n${quoteList(files)}\n\nKStack reads files only with a request or a change to a plan. Send ${reply} again without a file to go on without it.`);
  }

  // ---- stop 1: the plan ----

  private async plan(turn: Turn, request: string, files: readonly string[], answers: Readonly<Record<string, string>>, chosen: ChosenRoles, words: RoleWords | null, discussion?: DiscussionChoice): Promise<Reply> {
    const input = PlanInput.safeParse({ repo_dir: this.cwd, prompt: request, files, answers, ...(discussion !== undefined ? { discussion } : {}) });
    if (!input.success) throw new PromptProblem("That message is too long, or has too many files, for one request (40,000 characters and 20 files at most). Nothing was started.");
    await this.send(planUpdate(STAGE.plan));
    await this.say("Reading your request and writing a plan. This takes about a minute.");
    const runId = this.deps.pipeline?.runId ?? randomUUID();
    const plan = await this.followPlan(turn, runId, runCancelScope(turn.abort.signal, () => planOsaRun(input.data, { ...this.deps, pipeline: { ...this.deps.pipeline, chosenRoles: chosen, runId } })));
    if (turn.abort.signal.aborted) return { stopReason: "cancelled" };
    await this.save({ run_id: plan.run_id, plan_sha256: plan.plan_sha256, request, files: [...files], questions: plan.recommended_questions.map((q) => q.question), answers: { ...answers }, plan_code: null, plan_shown_at: null, spec_shown_at: null, chosen_roles: chosen, roles_changed: false, shown_spec_sha256: null, approved_spec_sha256: null, rejected: false, end_told: true });
    this.offers.clear();
    const code = sha256String(JSON.stringify([plan.run_id, plan.plan_sha256])).slice(0, CODE_LENGTH);
    const texts = [plan.tldr, ...(plan.light_risk?.reasons ?? []), ...plan.research, ...plan.risky_assumptions, ...plan.safe_assumptions, ...plan.warnings, ...plan.recommended_questions.flatMap((q) => [q.question, q.default])];
    const whole = await this.planMessage(plan, true, words);
    const canGo = !hidesText(texts) && redactText(whole) === whole;
    if ((await this.say(canGo ? whole : await this.planMessage(plan, false, words))) && canGo) await this.save({ plan_code: code, plan_shown_at: this.now() });
    return { stopReason: "end_turn" };
  }

  private async planReply(turn: Turn, p: ParsedPrompt): Promise<Reply> {
    const startable = this.record.plan_code !== null;
    if (parseNewCode(p.text) !== null) return this.note(`Nothing was started: a plan is waiting for your reply already. ${howPlan(startable)}`);
    const w = readRoleWords(p.text);
    if (w.taken.length === 0 && w.unclear.length > 0 && p.text.split(/\s+/).length <= SHORT_REPLY_WORDS) return this.note(UNCLEAR_MODELS);
    const problem = await this.modelProblem(turn, { ...w, unknown: [...w.unknown, ...namesNotKnown(w.rest)] });
    if (problem !== null) return this.note(problem);
    const named = w.taken.length > 0;
    const debateBefore = named ? await this.debateLine(this.record.run_id as string) : null;
    const rolesTold = named ? await this.choose(w.roles, false, false) : "";
    // Other models can mean other debaters, or none: the line shown with the plan no longer holds then.
    const debateNow = named ? await this.debateLine(this.record.run_id as string) : null;
    const told = [rolesTold, ...(debateNow !== null && debateNow !== debateBefore ? [`${debateNow}`] : [])].filter((t) => t !== "").join("\n\n");
    const text = w.rest;
    if (named && text === "") return p.files.length > 0 ? this.unusedFile(p.files, "who does what") : this.note(`${await this.whoNow(false)}${between(told)}Nothing was started yet. ${howPlan(startable)}`);
    const reply = await this.debateReply(parsePlanReply(text, this.record.questions));
    if (typeof reply === "string") return this.note(`${named ? `${await this.whoNow(false)}${between(told).trimEnd()}\n\n` : ""}${reply} ${howPlan(startable)}`);
    const files = [...new Set([...this.record.files, ...p.files])];
    const who = named ? `${await this.whoNow(false)}${between(told).trimEnd()}\n\n` : "";
    switch (reply.kind) {
      case "go": {
        if (this.record.plan_code === null) return this.note(`Nothing was started: this plan was not shown whole. ${howPlan(false)}`);
        if (reply.code !== null && reply.code !== this.record.plan_code) return this.note(`Nothing was started: that code belongs to another plan. ${howPlan(true)}`);
        // "yes" can be the answer to the one question that waits, when it asks for a yes or a no.
        const [question] = this.record.questions;
        if (reply.bareYes && this.record.questions.length === 1 && YES_OR_NO.test(question as string)) return this.note(`Nothing was started: is that \`yes\` your answer to the question? Then reply \`1: yes\`. Say \`go\` to start with the suggested answer.`);
        if (reply.code === null) {
          if (this.record.plan_shown_at === null) return this.note(`Nothing was started: KStack has no note of when you were shown this plan. Reply \`go ${this.record.plan_code}\` to start it.`);
          if (!(await this.waited("plan_shown_at", PLAN_WAIT_MS))) return this.note(`${who}${tooEarly("plan", "go")}`);
        }
        if (p.files.length > 0) return this.unusedFile(p.files, "`go`");
        if (named) await this.say(who.trim());
        return this.startSpec(turn);
      }
      case "remark":
        if (named) return this.note(`${who}Nothing was started yet. ${howPlan(startable)}`);
        return this.note(`Nothing was started, and no new plan was made: that reply is neither a change nor a go-ahead. ${this.record.questions.length > 0 ? "To answer a question, start the line with its number, like `1: your answer`. " : ""}${howPlan(startable)}`);
      case "too_early":
        return this.note(`${who}This is only the plan: there is no spec to approve yet, and nothing was started. ${howPlan(startable)}`);
      case "cancel": {
        await startOsaSpec({ repo_dir: this.cwd, run_id: this.record.run_id as string, plan_sha256: this.record.plan_sha256 as string, decision: "cancel" }, this.deps);
        await this.save({ run_id: null, plan_sha256: null, chosen_roles: {} });
        return this.note("The plan was dropped. Nothing was built.");
      }
      // A go-ahead said with a change is not taken: the new plan is shown first, and ends with "say go".
      case "answers": {
        const answers = Object.fromEntries(Object.entries(reply.answers).map(([q, a]) => [q, a.replace(AND_GO, "")]));
        return this.plan(turn, this.record.request, files, { ...this.record.answers, ...answers }, this.record.chosen_roles, w, await this.saidOnDebate());
      }
      case "change":
        return this.plan(turn, `${this.record.request}\n\nChange asked for after seeing the first plan:\n${reply.text.replace(AND_GO, "")}`, files, this.record.answers, this.record.chosen_roles, w, await this.saidOnDebate());
    }
  }

  /**
   * Takes the person's word on the debate and keeps it with the run. `go without debate` goes on as a `go`; a word on the debate alone comes back as the text
   * that answers it, and starts nothing.
   */
  private async debateReply(reply: PlanReply): Promise<Exclude<PlanReply, { kind: "debate" }> | string> {
    if (reply.kind !== "debate") return reply;
    const now = await chooseDiscussion(this.cwd, this.record.run_id as string, reply.choice, this.deps);
    if (now === null) return "Nothing was started, and nothing was changed: KStack cannot read what it noted about the size of this task. Say what to change to have a new plan made.";
    const line = now.line === null ? "" : `${now.line}\n\n`;
    if (!reply.go) return `${line}Nothing was started yet.`;
    if (line !== "") await this.say(line.trim());
    return { kind: "go", code: null, bareYes: false };
  }

  /** What the person said about the debate for the plan that waits, so that a plan made again keeps it. */
  private async saidOnDebate(): Promise<DiscussionChoice | undefined> {
    const read = this.record.run_id === null ? null : await readProcessLevel(this.cwd, this.record.run_id);
    return read?.kind === "ok" ? read.record.discussion_choice : undefined;
  }

  /** The line about the size of the task and the debate, with the words that change it, or null. */
  private async debateLine(runId: string): Promise<string | null> {
    const now = await discussionOfRun(this.cwd, runId, this.deps);
    if (now === null || now.line === null) return null;
    return `${now.line}${now.change === null ? "" : now.change === "off" ? " Say `no debate` to skip it." : " Say `debate` to have one."}`;
  }

  /** Whether the message being answered came late enough to be an answer to what was shown at `shown`. */
  private async waited(shown: "plan_shown_at" | "spec_shown_at", wait: number): Promise<boolean> {
    const at = this.record[shown] as number;
    // The clock was set back: count from now on, so that saying it again works.
    if (this.arrived < at) {
      this.endedAt = null;
      await this.save({ [shown]: this.arrived });
      return false;
    }
    return this.arrived - Math.max(at, this.endedAt ?? at) >= wait;
  }

  /** The plan. `startable`: false when something that can matter is hidden in it. `words`: what the message said about who does what. */
  private async planMessage(plan: PlanOutput, startable: boolean, words: RoleWords | null): Promise<string> {
    const L = ["## The plan", quote(plan.tldr)];
    if (plan.light_risk !== undefined) L.push(`**Light process:**\n${quote([plan.light_risk.message, ...plan.light_risk.reasons.map((t) => `- ${t}`)].join("\n"))}`);
    L.push(`**Looked up before the spec is written:**\n${quoteList(plan.research)}`);
    if (plan.risky_assumptions.length > 0) L.push(`**Risky assumptions (wrong ones would change the result, the cost or your data):**\n${quoteList(plan.risky_assumptions)}`);
    // None of these needs a decision: they share one paragraph, each of them whole.
    const safe = plan.safe_assumptions.filter((a) => !plan.research.includes(a));
    if (safe.length > 0) L.push(`**Other assumptions:**\n${quote(safe.map((a) => a.replace(/\s+/g, " ").trim()).join(" · "))}`);
    if (plan.warnings.length > 0) L.push(`**Warnings:**\n${quoteList(plan.warnings)}`);
    const debate = await this.debateLine(plan.run_id);
    if (debate !== null) L.push(debate);
    L.push(await this.costNotes(whoLine(plan.seats?.roles ?? null, this.record.chosen_roles, false, await this.lightRun()), "Research and the spec usually take 15 to 20 minutes."));
    if (words !== null && words.taken.length > 0) L.push(`Read as who does what, so not part of what is built: ${words.taken.map((t) => `\`${inline(t)}\``).join(", ")}. If it belongs to what you want built, put it in quotes.`);
    const doubted = words === null ? [] : [...words.unclear, ...words.kept];
    if (doubted.length > 0) L.push(`You may have meant to name a model in ${doubted.map((t) => `\`${inline(t)}\``).join(", ")}. KStack changed nothing for it; who does what is in the line above. To change it, say for example \`haiku builds\`.`);
    if (plan.recommended_questions.length > 0) {
      L.push(`## Questions\nAnswering now avoids paying for research and a spec that go the wrong way.\n${quoteList(plan.recommended_questions.map((q) => `${q.question}\nSuggested answer: ${q.default}`), true)}`);
      L.push(`${plan.recommended_questions.length === 1 ? "Reply with your answer" : "Reply with one line per answer, like `1: your answer`"}; what you leave out keeps its suggested answer. ${howPlan(startable)}`);
    } else L.push(howPlan(startable));
    if (startable && MARK.test(L.join())) L.push(HARMLESS_TEXT);
    if (!startable) L.push(`**This plan cannot be started.** ${HIDDEN_TEXT} If there is a password or key in your request, reply \`cancel\` and send the request again without it. If you wrote none, reply that this point must be written out in plain words: KStack then makes a new plan.`);
    return L.join("\n\n");
  }

  private async costNotes(who: string, time: string): Promise<string> {
    const cap = (this.deps.pipeline?.config ?? (await loadOsaConfig(this.cwd)).config).providers.maxRunTokens;
    const limit = cap === undefined ? "No token limit is set (`providers.maxRunTokens` sets one)." : `The run stops at ${String(cap)} tokens (\`providers.maxRunTokens\`).`;
    return `${who}\n${time} Your own AI subscriptions or credits pay; KStack cannot tell the price in advance. ${limit}`;
  }

  /** What the debate has cost on top, said once more in numbers with the other costs before the approval. Empty when the run has had none. */
  private async debateTaken(runId: string): Promise<string> {
    const calls = await finishedDebateCalls(this.cwd, runId);
    return calls === 0 ? "" : `\nThe debate about the plan has already taken ${String(calls)} more AI call${calls === 1 ? "" : "s"}, not counting repeated ones.`;
  }

  /** What `build.parallel` means for this build, said before it is approved: whether it will be used, and what it can cost. Empty when it is off. */
  private async twoBuildersNote(): Promise<string> {
    const config = this.deps.pipeline?.config ?? (await loadOsaConfig(this.cwd)).config;
    if (!config.build.parallel.enabled || (await this.lightRun())) return "";
    const not = (why: string): string => `\nTwo builders at the same time (\`build.parallel\`) are switched on, but this build will not use them, because ${why}.`;
    if (config.providers.maxRunTokens !== undefined) return not("a token limit is set");
    const stamp = this.deps.pipeline?.buildStamp;
    const gate = await checkParallelGate(undefined, stamp !== undefined ? stamp : runningBuildStamp());
    if (!gate.allowed) return not(`${gate.reason} (the part "The build swarm" of KStack's README says how to pass this check)`);
    return (
      "\n**Two builders at the same time** (`build.parallel`) are switched on: where the plan allows it, several parts are built at once, each in a copy of your project. That normally takes as many AI turns as one after the other. " +
      "A builder that fails is started once more, also while another one works, so a build that goes wrong can use up to four times as many builder turns. With a token limit the parts are built one after the other."
    );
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
    const whole = await this.gateMessage(status, true);
    // The last thing done to every message is taking out secrets. If that, or an earlier check, hides something that can matter, it cannot be approved.
    if (this.gateHides(status) || redactText(whole) !== whole) return this.note(await this.gateMessage(status, false));
    // Only what reached the client counts as shown: an approval is bound to it.
    if (await this.say(whole)) await this.save({ shown_spec_sha256: fingerprintOf(status), spec_shown_at: this.now() });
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
   * use the old spec again; the file is only moved aside, and so is what a debate's writer wrote, which would be used again as well.
   */
  private async rewriteSpec(turn: Turn, status: StatusOutput): Promise<Reply> {
    await this.reject(status.run_id, status);
    const saved = `${osaDir(this.cwd)}/runs/${status.run_id}/resume-state.json`;
    const refused = `${saved}.refused-${randomUUID().slice(0, 8)}`;
    await rename(saved, refused);
    await setAsideWrittenSpec(this.cwd, status.run_id, `${refused}-spec`);
    return this.startSpec(turn);
  }

  /** The spec to approve. `startable`: false when it must not be approved. */
  private async gateMessage(status: StatusOutput, startable: boolean): Promise<string> {
    const summary = status.tldr ?? [];
    // The message is KStack's notes around the summary. The notes lose their sentences about MCP tools; the summary is shown whole.
    const text = summary.join("\n");
    const at = status.message.indexOf(text);
    const notes = (at < 0 ? [status.message] : [status.message.slice(0, at), status.message.slice(at + text.length)]).map(forChat).filter((t) => t !== "");
    const title = "## Ready to build?";
    const risky = status.risky_assumptions.length > 0;
    const ahead = await this.ahead();
    const review = ahead?.review ?? null;
    // The summary's line about the review was written with the spec. After roles were named since, it says what the build will do now.
    const current = review === null || !hasChoice(this.record.chosen_roles) ? summary : summary.map((l) => (l.startsWith("**Review:** ") ? `**Review:** ${describeIndependence(independenceOf(review.author, review.reviewer, classifyModel), review.author, review.reviewer)}` : l));
    // Stopping at the approval adds to the project's memory, which the debaters read, so a spec written again after that comes with a new debate.
    const debate = startable ? null : await discussionOfRun(this.cwd, status.run_id, this.deps);
    const rewriteCalls = debate?.answer === "held" ? `${String(6 + debate.calls)} calls: the debate again, the spec` : "six calls: the spec";
    const L = [title, "This is the whole summary of the spec. What is in a quote bar comes from the plan and the spec, which AI tools wrote; KStack itself speaks only outside of it.", quoteSummary(current[0] === title ? current.slice(current[1] === "" ? 2 : 1) : current)];
    if (notes.length > 0) L.push(`**Notes:**\n${quote(notes.join("\n\n"))}`);
    if (risky) {
      L.push(`**Risky assumptions to decide:**\n${quoteList(status.risky_assumptions, true)}`);
      if (startable) L.push(`To build, each one needs your decision: say \`approve with risks\` to accept all of them, or decide one by one in one message, for example with your own words instead of \`<...>\`:\n\`\`\`\naccept 1\ncorrect 2: ${EXAMPLE_CORRECTION}\napprove\n\`\`\``);
    }
    if (startable && MARK.test(L.join())) L.push(HARMLESS_TEXT);
    L.push(await this.costNotes(whoLine(ahead?.roles ?? null, this.record.chosen_roles, true, await this.lightRun()), "A build usually takes 30 to 60 minutes.") + (await this.debateTaken(status.run_id)) + (await this.twoBuildersNote()));
    L.push(`The full spec is in \`runs/${status.run_id}/spec/\`.`, startable ? howToApprove(risky) : `**This spec cannot be approved, and nothing was built.** ${HIDDEN_TEXT} Reply \`rewrite\` to have only the spec written again. This uses your AI tools, usually for about ${rewriteCalls} and its reviews, and two that check and sum up the research again. The research itself is kept. The new one may say the same, or there may be a password or key in your request. Reply \`reject\` then, and send the request again without it.`);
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
    const w = readRoleWords(p.text);
    // A spec that cannot be approved is never "shown", so who does what is taken here: it is used by `rewrite`.
    if (w.taken.length > 0 && this.gateHides(status)) return this.namedForRewrite(turn, status, w, p.files);
    // An approval holds for what this chat showed. When that is not what is there now, it is shown (again) first.
    const shown = fingerprintOf(status);
    if (shown !== this.record.shown_spec_sha256 || parseContinue(p.text) !== null) {
      if (w.taken.length > 0) await this.say("What you said about who does what was not used.");
      return this.showGate(status);
    }
    const expected = shown.slice(0, CODE_LENGTH);
    const risky = status.risky_assumptions.length > 0;
    const how = howToApprove(risky);
    // Who does what changes nothing of the spec; it never goes together with the approval, so that the person approves what they then see.
    if (w.taken.length > 0) {
      const problem = await this.modelProblem(turn, w);
      if (problem !== null) return this.note(problem);
      const told = await this.choose(w.roles, true, this.gateHides(status));
      await this.save({ roles_changed: true });
      const rest = w.rest === "" || isRemark(w.rest) ? "" : parseGateReply(w.rest).kind === "approve" ? " A message that changes something does not approve at the same time." : " The rest of your message was not acted on; to change what is built, reply `reject` and send your request again with the change.";
      return this.note(`${await this.whoNow(true)}${between(told)}Nothing was started.${rest} ${how}`);
    }
    if (reply.kind === "example") return this.note(`Nothing was started: that is the example as KStack wrote it. Put your own words in place of \`<...>\`, and leave out the lines you do not need. ${how}`);
    if (reply.kind === "unclear" && speaksOfApproval(p.text)) return this.note(`Nothing was started: that message approves and also says something else. To build the spec as it is, say \`approve${risky ? " with risks" : ""}\` alone. To change what is built, reply \`reject\` and then send your request again with the change.`);
    if (reply.kind === "unclear" && w.unclear.length > 0) return this.note(`${UNCLEAR_MODELS} ${how}`);
    if (reply.kind === "unclear") return this.note(`That was not taken as an approval, and nothing was started. ${how}\n\nTo change the plan, reply \`reject\` and then send your request again with the change.`);
    if (reply.code !== null && reply.code !== expected) return this.note(`That was not taken as an approval, and nothing was started: its code belongs to another spec. ${how}`);
    if (reply.code === null) {
      // No note of when it was shown: show it now, and count from here.
      if (this.record.spec_shown_at === null) return this.showGate(status);
      if (!(await this.waited("spec_shown_at", SPEC_WAIT_MS))) return this.note(tooEarly("spec", reply.acceptRisks ? "approve with risks" : "approve"));
    }
    if (p.files.length > 0) return this.unusedFile(p.files, "your approval");
    return this.startBuild(turn, status.spec_sha256 as string, "approve with risks", reply, status);
  }

  private async namedForRewrite(turn: Turn, status: StatusOutput, w: RoleWords, files: readonly string[]): Promise<Reply> {
    const problem = await this.modelProblem(turn, w);
    if (problem !== null) return this.note(problem);
    const told = await this.choose(w.roles, true, true);
    await this.save({ roles_changed: true });
    const who = `${await this.whoNow(true)}${between(told)}`;
    if (isRewrite(w.rest)) {
      if (files.length > 0) return this.unusedFile(files, "`rewrite`");
      await this.say(who.trim());
      return this.rewriteSpec(turn, status);
    }
    const rest = w.rest === "" || isRemark(w.rest) ? "" : " The rest of your message was not acted on.";
    return this.note(`${who}Nothing was started.${rest} This spec cannot be approved: reply \`rewrite\` to have it written again, with what you named for the jobs still to be done, or \`reject\`.`);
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
    // The models named for the run go with it.
    await this.save({ run_id: null, plan_sha256: null, chosen_roles: {} });
    return "The run's files could not be read, so this chat has left it. Send a new request to start again.";
  }

  /** `withRisks`: the reply that does the same and accepts every risk, for the answer to a refusal. */
  private async startBuild(turn: Turn, specSha256: string, withRisks: string, d: { readonly acceptRisks: boolean; readonly accepted: readonly number[]; readonly corrections: readonly { readonly target: number; readonly correction: string }[] }, waiting: StatusOutput | null = null): Promise<Reply> {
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
    let uncleared: string | null = null;
    if (!turn.abort.signal.aborted) {
      try {
        await releaseUnstartedBuild(this.cwd, runId);
      } catch (err) {
        if (!(err instanceof UnclearedPartError)) throw err;
        uncleared = err.message;
      }
    }
    const build = (): ReturnType<typeof startOsaBuild> => startOsaBuild(
      { repo_dir: this.cwd, run_id: runId, spec_sha256: specSha256, decision: "lock", accept_risky_assumptions: d.acceptRisks, accepted_assumptions: [...d.accepted], assumption_corrections: [...d.corrections], ...(full ? { level: "full" as const } : {}) },
      this.deps,
    );
    let r = turn.abort.signal.aborted ? null : uncleared !== null ? { refusal: uncleared } : await build();
    // The person changed who does what while the run waited, and everything else about the approval is in order: the run stops waiting, and the build is
    // set up anew from the saved spec, with the seats as they are now. Nothing of research or spec is paid for again.
    if (r !== null && "refusal" in r && r.refusal.startsWith("The seats changed") && this.record.roles_changed && waiting !== null) {
      await this.reject(runId, waiting);
      r = turn.abort.signal.aborted ? null : await build();
    }
    void this.freeFolder(runId, claim);
    if (r === null) return { stopReason: "cancelled" };
    if ("refusal" in r && before !== specSha256) await this.save({ approved_spec_sha256: before });
    if ("refusal" in r && r.refusal.startsWith("The seats changed")) return this.refused(r.refusal, "Reply `reject`, then `continue`, and approve again: the build then uses the AI tools your config names now.");
    if ("refusal" in r && r.refusal.startsWith("The spec_sha256 does not match")) return this.refused(r.refusal, "Undo the change in the spec files and reply `continue`, or start your message with `new:` to ask for something else.");
    if (uncleared !== null) return this.refused(uncleared, `Reply \`${d.acceptRisks ? "continue with risks" : "continue"}\` to try again.`);
    if ("refusal" in r) return this.refused(r.refusal, RISKS_OPEN.test(r.refusal) ? `To accept every risky assumption, reply \`${withRisks}\`.` : "");
    this.offers.clear();
    await this.save({ roles_changed: false, rejected: false });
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

  /** Shows what the AI does while it makes the plan; resolves and rejects as `plan` does. */
  private async followPlan(turn: Turn, runId: string, plan: Promise<PlanOutput>): Promise<PlanOutput> {
    const f = new RunFollower({ repoDir: this.cwd, runId, stage: STAGE.plan, send: this.send, planning: true });
    let over = false;
    const settled = plan.then(() => undefined, () => undefined).then(() => void (over = true));
    try {
      while (!over) {
        // An app that no longer reads keeps a message waiting; the plan, and a stop, do not wait for it.
        await Promise.race([settled, f.poll().then(() => new Promise((r) => setTimeout(r, POLL_MS)))]);
      }
      const made = await plan.then(() => true, () => false);
      await Promise.race([f.finish(made ? "done" : "stopped", turn.abort.signal.aborted ? "Cancelled." : "This did not work."), new Promise((r) => setTimeout(r, LAST_WORD_MS))]);
    } catch {
      // Showing progress is a courtesy.
    }
    return plan;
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
    const debate = canContinue && !turn.run?.building && status.spec_sha256 === null && (await discussionOfRun(this.cwd, f.runId, this.deps))?.answer === "held";
    const told = await this.say(`${how} ${canContinue ? `${await this.howToContinue(status, NEXT_AFTER_STOP)}${debate ? " To carry it on without the debate of the AIs, reply `continue without debate`." : ""}` : "This run cannot be carried on; send a new request to start again."}`);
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
    if (status.state === "finished") return finishedMessage(this.cwd, osaDir(this.cwd), status.run_id, report);
    return `${await stoppedMessage(this.cwd, osaDir(this.cwd), status.run_id, report)}\n\n${await this.nextStep(status, report.problems.join("\n"))}`;
  }

  /** `text`, which tells the person to reply `continue`, with the word that is not refused for this run. */
  private async howToContinue(status: StatusOutput, text: string): Promise<string> {
    // Before the build has begun `continue` goes back to the approval, which asks for the risks itself.
    if (status.spec_sha256 === null || !(await hasEvent(`${osaDir(this.cwd)}/runs/${status.run_id}`, "build_started"))) return text;
    return (await riskyOfPlan(this.cwd, status.run_id).catch(() => [])).length > 0 ? sayWithRisks(text) : text;
  }

  private async nextStep(status: StatusOutput, why: string): Promise<string> {
    return this.howToContinue(status, await this.wayOn(status, why));
  }

  /** What the person can do now, in this chat, about a run that did not finish. `why`: what KStack says stopped it. */
  private async wayOn(status: StatusOutput, why: string): Promise<string> {
    if (!canCarryOn(status)) return "This run cannot be carried on. Send a new request to start again.";
    const out = await wayOutOf(this.cwd, status.run_id, why);
    if (out !== null) return out;
    if ((await recordedRiskStop(this.cwd, status.run_id)) !== null) return "Reply `continue` to accept that phase and build the rest with KStack's full process, or start your message with `new:` to ask for something else.";
    const limit = usageLimitTold(why);
    if (limit !== null) return `When the limit has lifted${limit.resets === null ? "" : ` (the provider says ${limit.resets})`}, reply \`continue\` to carry this run on from where it stopped.`;
    if (why.includes("providers.maxRunTokens")) return "Raise or remove `providers.maxRunTokens` in every config that sets it (yours, `~/.osa/config.json`, and the project's: the lower one counts), then reply `continue` to carry this run on from where it stopped.";
    if (why.includes("the person approved changed since the approval")) return "Undo the change in the spec files, then reply `continue`. Or start your message with `new:` to ask for something else.";
    const report = status.report as Partial<OsaRunReport> | null;
    const instead = await pastMending(this.cwd, status.run_id, why, report?.exit_code ?? null);
    if (instead !== null) return instead;
    if (finalCheckOpen(report)) return "Reply `continue` to make only the final check again. It asks only for what has no answer yet, as long as the project is as this build left it.";
    const built = await hasEvent(`${osaDir(this.cwd)}/runs/${status.run_id}`, "build_started");
    return `Reply \`continue\` to carry this ${built ? "build" : "run"} on from where it stopped.`;
  }
}
