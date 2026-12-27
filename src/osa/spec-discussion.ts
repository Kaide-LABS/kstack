// The spec discussion (docs/osa/spec-discussion-v2.md, slices B and C): instead of one agent writing the spec in one call, 2 to 4 debaters each think about
// the plan alone, each attacks the NEXT debater's plan (a fixed ring, so the cost grows with the number of debaters and not with its square), each answers
// the attack on its own plan, code settles what is still open, and ONE writer writes the spec through the existing spec stage (`runSpecStage`, with its
// own `seat` input). Every check and agent after the spec stage stays as it is.
//
// What this module guarantees:
//   - every model call takes a scheduler lease on its provider and checks the run was not cancelled first; a cancel is never turned into "a debater failed";
//   - every call goes through the run's own TextCall, which is the one that counts tokens toward `providers.maxRunTokens` (src/osa/text-cap.ts), so this
//     module does not record usage a second time; it keeps a budget of its own (`spec.discussion.maxTokens`) from the run's token total at the end of each step;
//   - every finished call is written to `runs/<id>/spec-discussion/` keyed by a hash of its prompt, and a rerun with the same run id replays it with no model call;
//   - every debater reply is redacted before it is used again or written;
//   - if the discussion cannot give a spec (fewer than two usable debaters, a refused seat set, a writer that fails), it says so and the caller runs the one-agent
//     spec: the same code path as with the setting off. The tokens spent are reported.

import { usageLimitMessage, type UsageLimitGate } from "../dispatch/usage-limit.ts";
import { RunCancelledError, StageError } from "../domain/errors.ts";
import type { Seat } from "../domain/independence.ts";
import type { ProviderId } from "../domain/run.ts";
import type { TextCall, TextCallResult } from "../ports/text-provider.ts";
import { currentRunCancelled } from "../util/exec.ts";
import { repoRelToAbs } from "../util/paths.ts";
import { redactJson, redactText } from "../util/redact.ts";
import { readFile, writeFile } from "node:fs/promises";
import { debaterSeatsFor, seatWithModel } from "./debater-seats.ts";
import { plannerSeatOf, seatKey } from "./seats.ts";
import { findSpecDirectives } from "./untrusted.ts";
import type { SurplusBrace } from "./surplus-brace.ts";
import { MARKERS, TEST_COMMAND_MARKER, appendSpecAssumptions, runSpecStage } from "./spec.ts";
import type { SpecStageInput, SpecStageResult } from "./spec.ts";
import type { SwarmScheduler } from "./spec-swarm.ts";
import { mergeAssumptionLists, splitAssumption, standardAssumption, stripAssumptionsSections } from "./spec-risky.ts";
import {
  AttackSchema,
  BrainstormSchema,
  DefendSchema,
  POINTS,
  POINT_TITLES,
  defenceProblem,
  parseReply,
  type IgnoredField,
  type ParsedReply,
  type AttackReply,
  type Brainstorm,
  type DefendReply,
  type PointId,
  type Proposal,
} from "./spec-discussion-schemas.ts";
import {
  applyDefence,
  attackId,
  attackTarget,
  capDiscussionAssumptions,
  checkWrittenSpec,
  countDifferentModels,
  debaterLabel,
  describeChecks,
  discussionCriteria,
  estimateDiscussionTokens,
  mergeDebaterAssumptions,
  renderDiscussionCriteria,
  settleAll,
  settledForChecks,
  type AttackRecord,
  type DebaterBoard,
  type DebaterSeats,
  type PointSettlement,
} from "./spec-discussion-rules.ts";
import { buildAttackPrompt, buildBrainstormPrompt, buildDebatePrefix, buildDefendPrompt, buildWriterSections, retryNote, type DebateContext } from "./spec-discussion-prompts.ts";
import { DiscussionStore, promptHash, specDiscussionDirRel, researchOfDebate } from "./spec-discussion-store.ts";
import type { DebateResearch } from "./spec-discussion-store.ts";
import { compareMoves, parsePushedBrainstorm, storedPushedBrainstorm, type PushedBrainstorm } from "./spec-discussion-push-reply.ts";

/** Paper figure for what the ambition push's fields add to one brainstorm reply, in tokens. Not measured. */
const PUSH_REPLY_TOKENS = 800;

/** The purposes the debater calls carry in `text_call` events and the token accounting (one per step, so a stage's cost can be summed by purpose). */
export const DEBATE_PURPOSES = { brainstorm: "spec-debate:brainstorm", attack: "spec-debate:attack", defend: "spec-debate:defend" } as const;

/** What the discussion needs beyond what the one-agent spec stage is given. */
export interface SpecDiscussionInput extends SpecStageInput {
  /** The run's usage-limit gate: once it has a limit, the debate stops instead of dropping debaters. Absent = every failed call is the debater's own. */
  readonly limitGate?: UsageLimitGate;
  /** The run's scheduler: one lease per call, and the token cap check. */
  readonly scheduler: SwarmScheduler;
  /** The run's token total so far (`acct.breakdown(null).total` in the pipeline), read at the start and end of each step. */
  readonly usageTotal: () => number;
  /** The slot limit of each provider, as the scheduler was built with it (`schedulerLimitsFor`). Only used to report how many calls can overlap. Absent = one per provider. */
  readonly limits?: Partial<Record<ProviderId, number>>;
  /** Stands for the research findings (see researchOfDebate): a debate that is carried on keeps the research it began with while this is the same. Absent = always the research given here. */
  readonly researchKey?: string;
  /** Test seam: the clock. Default `Date.now`. */
  readonly now?: () => number;
  /** Test seam: how long after a call's own timeout the discussion stops waiting for it. Default 5000 ms. */
  readonly hardGraceMs?: number;
}

/** The discussion wrote the spec. `spec` is what `runSpecStage` returns, with the debaters' assumptions added to its list. */
export interface DiscussionWritten {
  readonly kind: "written";
  readonly spec: SpecStageResult;
  /** Repo-relative notes folder, to commit with the spec. */
  readonly notesDir: string;
  readonly warnings: readonly string[];
  /** The `S<n>.` lines to append once the agents after the spec stage have run ({@link appendDiscussionFindings}). */
  readonly criteriaLines: readonly string[];
}

/** The discussion could not give a spec; the caller writes the one-agent spec. */
export interface DiscussionFallback {
  readonly kind: "fallback";
  readonly reason: string;
  /** The notes folder when the discussion got as far as writing notes, else null. */
  readonly notesDir: string | null;
  readonly warnings: readonly string[];
  /** Tokens the discussion spent before it gave up (the run's token total, so tool use is included where it is counted). */
  readonly wastedTokens: number;
}

export type SpecDiscussionOutcome = DiscussionWritten | DiscussionFallback;

type StepName = "brainstorm" | "attack" | "defend";
const STEP_NUMBER: Record<StepName, number> = { brainstorm: 1, attack: 2, defend: 3 };

/** A call that came back: its parsed reply, or why there is none. */
type Called<T> = { readonly ok: true; readonly value: T; readonly replayed: boolean; readonly ignored: readonly IgnoredField[] } | { readonly ok: false; readonly reason: string };

/**
 * The reasons a reply was refused, one line each, for the ledger: every distinct "✖" line of the error with the place it names ("→ at ..."), each cut to
 * 300 characters. A reply with several faults used to be reported by its first line only, which hid the others. Pure.
 */
export function refusalReasons(error: string): string[] {
  const lines = error.split("\n");
  const out: string[] = [];
  for (let n = 0; n < lines.length; n++) {
    const line = (lines[n] as string).trim();
    if (!line.startsWith("✖")) continue;
    const next = (lines[n + 1] ?? "").trim();
    const where = next.startsWith("→") ? ` ${next}` : "";
    const entry = `${line}${where}`.slice(0, 300);
    if (!out.includes(entry)) out.push(entry);
  }
  return out.length === 0 ? [(lines[0] ?? error).trim().slice(0, 300)] : out;
}

/** The refusal reasons in short, for a dropped debater's one-line reason (the event and the warning): at most 8 of them and 700 characters in all. Pure. */
function refusalSummary(error: string): string {
  let total = 0;
  const kept = refusalReasons(error).slice(0, 8).filter((r, n) => ((total += r.length), n === 0 || total <= 700));
  return kept.join("; ");
}

/** Why a debater has no usable reply, for the ledger and the event. */
function whyNot<T>(r: Called<T> | undefined): string | null {
  if (r === undefined) return "no result";
  return r.ok ? null : r.reason;
}

/**
 * Takes out of the writer's reply every section whose marker is not one of the four the spec stage reads. `parseSpecReply` already ignores such a marker,
 * but the text under it would then run on into the last section and be written into the approved spec. Pure.
 */
export function cutUnknownSections(reply: string): { readonly text: string; readonly cut: readonly string[] } {
  const marker = /^=== ([A-Z0-9_.]+) ===[^\n]*$/;
  const known = MARKERS as readonly string[];
  const kept: string[] = [];
  const cut: string[] = [];
  let skipping = false;
  for (const line of reply.split("\n")) {
    const m = marker.exec(line.replace(/\r$/, ""));
    if (m !== null) {
      const name = m[1] as string;
      if (known.includes(name) || name === TEST_COMMAND_MARKER) skipping = false;
      else {
        skipping = true;
        cut.push(name);
        continue;
      }
    }
    if (!skipping) kept.push(line);
  }
  return { text: kept.join("\n"), cut };
}

/**
 * Adds the discussion's criteria to the spec file, before its "Spec assumptions" section, which stays last. Called once the agents after the spec stage
 * have run, so a final writer that rewrites the spec cannot drop the lines. Returns how many criteria were added.
 */
export async function appendDiscussionFindings(repoDir: string, specPath: string, criteriaLines: readonly string[]): Promise<number> {
  const section = renderDiscussionCriteria(criteriaLines);
  if (section === null) return 0;
  const abs = repoRelToAbs(repoDir, specPath);
  const specMd = await readFile(abs, "utf8");
  if (criteriaLines.every((l) => specMd.includes(l))) return 0;
  const stripped = stripAssumptionsSections(specMd);
  await writeFile(abs, appendSpecAssumptions(`${stripped.specMd.trimEnd()}\n\n${section}\n`, stripped.items), "utf8");
  return criteriaLines.length;
}

function boardOf(debater: number, reply: Brainstorm): DebaterBoard {
  const byPoint = new Map<PointId, Proposal>(reply.proposals.map((p) => [p.point, p]));
  return { debater, proposals: { P1: byPoint.get("P1") as Proposal, P2: byPoint.get("P2") as Proposal, P3: byPoint.get("P3") as Proposal }, assumptions: reply.assumptions };
}

/**
 * Runs the discussion and the writer. Never throws for a modelled failure (a failed call, a refused reply, a failed writer): it returns `fallback` and the
 * caller writes the one-agent spec. It throws a {@link StageError} when the account's usage limit stopped the run, and {@link RunCancelledError} when the run was cancelled, and nothing is turned into a dropped debater first.
 */
export async function runSpecDiscussion(i: SpecDiscussionInput): Promise<SpecDiscussionOutcome> {
  const cfg = i.config.spec?.discussion;
  const now = i.now ?? Date.now;
  const startedAt = now();
  const startTokens = i.usageTotal();
  const warnings: string[] = [];
  const store = new DiscussionStore(i.repoDir, i.runId);
  const stats = { calls: 0, replayed: 0, meter: 0, lastStepMs: 0, lastStepTokens: 0 };
  const dropped: { debater: string; step: string; reason: string }[] = [];
  /** What each accepted reply had thrown out of it (extra fields and the like), and every refused attempt with all its reasons, for the ledger. */
  const ignoredLog: { debater: string; step: string; count: number; fields: readonly IgnoredField[] }[] = [];
  const refusalLog: { debater: string; step: string; attempt: number; reasons: readonly string[] }[] = [];
  const noteIgnored = (job: { readonly step: StepName; readonly debater: number }, ignored: readonly IgnoredField[]): void => {
    if (ignored.length > 0) ignoredLog.push({ debater: debaterLabel(job.debater), step: job.step, count: ignored.length, fields: ignored });
  };
  const stepLog: { step: string; calls: number; replayed: number; tokens: number; ms: number }[] = [];
  let stoppedEarly: string | null = null;
  // Which models debated, for the ledger: set once the seats are chosen.
  let chosen: DebaterSeats = { seats: [], providers: 0, models: 0, picked: null, pickedDearer: null, refusal: null, warnings: [] };
  let pickedKey: string | null = null;
  let active: number[] = [];
  /** Each debater with the model it was asked for; null = the provider's own default, which nobody named. */
  const debaterRecord = (): Record<string, unknown>[] => chosen.seats.map((s, n) => ({ debater: debaterLabel(n), seat: seatKey(s), model: s.model, active: active.includes(n) }));

  const fallbackWith = async (reason: string, ledger: Record<string, unknown> = {}): Promise<DiscussionFallback> => {
    const wasted = Math.max(0, i.usageTotal() - startTokens);
    await i.events.emit("spec_discussion_fallback", { reason, wastedTokens: wasted, calls: stats.calls, replayed: stats.replayed });
    warnings.push(`The spec discussion could not give a spec (${reason}), so the one-agent spec was written instead. The discussion spent about ${String(wasted)} tokens.`);
    if (store.started || stats.calls > 0) await store.writeJson("ledger.json", { outcome: "fallback", reason, debaters: debaterRecord(), models: chosen.models, chosenByKStack: pickedKey, wastedTokens: wasted, dropped, refusals: refusalLog, ignoredFields: ignoredLog, steps: stepLog, calls: stats.calls, ...ledger });
    return { kind: "fallback", reason, notesDir: store.started ? store.dirRel : null, warnings, wastedTokens: wasted };
  };

  if (cfg === undefined || !cfg.enabled) return fallbackWith("the spec discussion is not enabled");

  // ---- seats and the start-up check ----
  chosen = debaterSeatsFor(i.config, cfg);
  if (chosen.refusal !== null) return fallbackWith(chosen.refusal);
  const modelFor = (s: Seat): string | null => seatWithModel(i.config, s).model;
  const { seats, picked } = chosen;
  pickedKey = picked === null ? null : seatKey(picked);
  // Kept back when KStack chose a model: if the provider refuses that model there was no discussion, and the fallback's one line says all of it.
  if (picked === null) warnings.push(...chosen.warnings);
  const given: DebateResearch = { reportMarkdown: i.reportMarkdown, flaggedClaims: i.flaggedClaims, docs: i.docs };
  const researched = i.researchKey === undefined ? given : await researchOfDebate(i.repoDir, i.runId, i.researchKey, given);
  const ctx: DebateContext = {
    runId: i.runId,
    prdMarkdown: i.prdMarkdown,
    acceptanceCriteria: i.acceptanceCriteria,
    ...researched,
    extraSections: i.extraSections ?? [],
    shape: i.shape ?? { builderTurns: 2, parts: 2, requireFiles: false },
  };
  const prefix = buildDebatePrefix(ctx);
  const push = cfg.push === true;
  // The paper estimate counts the longer text: the push's words in every brainstorm prompt, and about 800 tokens of fields in every reply.
  const pushExtra = push ? Math.ceil((buildBrainstormPrompt(prefix, 0, true).length - buildBrainstormPrompt(prefix, 0).length) / 4) + PUSH_REPLY_TOKENS : 0;
  const estimate = estimateDiscussionTokens(Math.ceil(prefix.length / 4), seats.length, pushExtra);
  const cap = i.config.providers.maxRunTokens;
  if (cap !== undefined && cap - i.usageTotal() < estimate.total) {
    return fallbackWith(`the run's token cap (providers.maxRunTokens ${String(cap)}) leaves less than the discussion's paper estimate of about ${String(estimate.total)} tokens`);
  }
  const perProvider = new Map<ProviderId, number>();
  for (const s of seats) perProvider.set(s.provider, (perProvider.get(s.provider) ?? 0) + 1);
  const concurrency = [...perProvider].reduce((n, [provider, count]) => n + Math.min(count, i.limits?.[provider] ?? 1), 0);
  await i.events.emit("spec_discussion_started", {
    debaters: seats.length,
    seats: seats.map(seatKey),
    providers: chosen.providers,
    models: chosen.models,
    ...(pickedKey !== null ? { chosen_by_kstack: pickedKey } : {}),
    concurrency,
    estimate_tokens: estimate.total,
    estimate_per_extra_debater: estimate.perExtraDebater,
    max_tokens: cfg.maxTokens,
    max_stage_ms: cfg.maxStageMs,
    call_timeout_ms: cfg.callTimeoutMs,
    ...(push ? { push: true } : {}),
  });

  // ---- one model call, with a lease, a cancel check and a hard time limit ----
  /** The account's usage limit is no fault of a debater: nobody is dropped and no other spec is written. What was answered is kept and used again when the run goes on. */
  const stopAtLimit = (): void => {
    if (i.limitGate !== undefined && i.limitGate.hit !== null) throw new StageError(`The debate stopped: ${usageLimitMessage(i.limitGate.hit)}`);
  };
  const cancelled = (): RunCancelledError => new RunCancelledError("The run was cancelled; the spec discussion made no further call.");
  const modelCall = async (seat: Seat, prompt: string, purpose: string, about: string): Promise<{ readonly ok: true; readonly text: string; readonly durationMs: number } | { readonly ok: false; readonly reason: string }> => {
    if (currentRunCancelled()) throw cancelled();
    const lease = await i.scheduler.acquire(seat.provider);
    try {
      if (currentRunCancelled()) throw cancelled();
      stats.calls += 1;
      const pending = i.textCall(seat.provider, { prompt, cwd: i.repoDir, timeoutMs: cfg.callTimeoutMs, tier: "research-grade", webSearch: false, modelOverride: modelFor(seat), about }, purpose);
      pending.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), cfg.callTimeoutMs + (i.hardGraceMs ?? 5000));
      });
      const raced = await Promise.race([pending, limit]).finally(() => clearTimeout(timer));
      // A call that was running when the run was cancelled comes back as a failed result (its process was killed), not as a thrown error: it is the cancel, not a failed debater.
      if (currentRunCancelled()) throw cancelled();
      if (raced === "timeout") return { ok: false, reason: `no answer within ${String(cfg.callTimeoutMs)} ms (it timed out)` };
      if (!raced.outcome.ok || raced.outcome.text === null) return { ok: false, reason: raced.outcome.failure?.message ?? "the provider returned no text" };
      return { ok: true, text: raced.outcome.text, durationMs: raced.durationMs };
    } catch (err) {
      if (err instanceof RunCancelledError) throw err;
      return { ok: false, reason: `could not run: ${err instanceof Error ? err.message : String(err)}` };
    } finally {
      lease.release();
    }
  };

  /** One debater's call for one step: replay it if its file is there, else ask (one retry on a refused reply), redact, and write the file. */
  const debaterCall = async <T>(job: { readonly step: StepName; readonly debater: number; readonly prompt: string; readonly parse: (text: string) => ParsedReply<T> & { readonly fallback?: { readonly value: T; readonly ignored: readonly IgnoredField[] } }; readonly validate: (value: unknown) => T | null; readonly check?: (value: T) => string | null }): Promise<Called<T>> => {
    const file = `step-${String(STEP_NUMBER[job.step])}-${job.step}.d${String(job.debater)}.json`;
    const hash = promptHash(job.prompt);
    const stored = await store.read(file, hash);
    if (stored !== null) {
      const again = job.validate(stored.reply);
      if (again !== null && (job.check?.(again) ?? null) === null) {
        stats.replayed += 1;
        const ignored = stored.ignored ?? [];
        noteIgnored(job, ignored);
        return { ok: true, value: again, replayed: true, ignored };
      }
    }
    const seat = seats[job.debater] as Seat;
    let note: string | null = null;
    let surplus: SurplusBrace | undefined;
    let last = "no attempt was made";
    const keep = async (value: T, ignored: readonly IgnoredField[], sent: string, got: string, durationMs: number): Promise<Called<T>> => {
      const clean = redactJson(value);
      await store.write(file, { inputHash: hash, reply: clean, tokens: Math.ceil(sent.length / 4) + Math.ceil(got.length / 4), durationMs, ...(ignored.length > 0 ? { ignored } : {}) });
      noteIgnored(job, ignored);
      return { ok: true, value: clean, replayed: false, ignored };
    };
    // A refused reply that is still usable without what it got wrong (the ambition push only), kept in case the retry brings nothing better.
    let salvage: (() => Promise<Called<T>>) | null = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const prompt = note === null ? job.prompt : `${job.prompt}\n\n${retryNote(note, surplus === undefined ? undefined : { runId: i.runId, surplus })}`;
      const r = await modelCall(seat, prompt, DEBATE_PURPOSES[job.step], debaterLabel(job.debater));
      if (!r.ok) return salvage !== null ? salvage() : { ok: false, reason: r.reason };
      const parsed = job.parse(r.text);
      if (!parsed.ok) {
        note = parsed.error;
        surplus = parsed.surplus;
        last = parsed.error;
        refusalLog.push({ debater: debaterLabel(job.debater), step: job.step, attempt, reasons: refusalReasons(parsed.error) });
        const usable = parsed.fallback;
        if (usable !== undefined) salvage = () => keep(usable.value, usable.ignored, prompt, r.text, r.durationMs);
        continue;
      }
      const problem = job.check?.(parsed.value) ?? null;
      if (problem !== null) {
        note = problem;
        last = problem;
        refusalLog.push({ debater: debaterLabel(job.debater), step: job.step, attempt, reasons: refusalReasons(problem) });
        continue;
      }
      return keep(parsed.value, parsed.ignored, prompt, r.text, r.durationMs);
    }
    if (salvage !== null) return salvage();
    return { ok: false, reason: `the reply was refused twice: ${refusalSummary(last)}` };
  };

  /** Runs the calls of one step at the same time (as far as the scheduler's slots allow) and logs the step. A cancel in any call ends the step with the cancel. */
  const runStep = async <T>(step: StepName, jobs: readonly { readonly debater: number; readonly call: () => Promise<Called<T>> }[]): Promise<Map<number, Called<T>>> => {
    const tokensBefore = i.usageTotal();
    const t0 = now();
    const callsBefore = stats.calls;
    const replayedBefore = stats.replayed;
    const settled = await Promise.allSettled(jobs.map((j) => j.call()));
    if (currentRunCancelled()) throw cancelled();
    stopAtLimit();
    const out = new Map<number, Called<T>>();
    settled.forEach((s, n) => {
      const debater = (jobs[n] as { debater: number }).debater;
      if (s.status === "rejected") {
        if (s.reason instanceof RunCancelledError) return;
        out.set(debater, { ok: false, reason: `could not run: ${s.reason instanceof Error ? s.reason.message : String(s.reason)}` });
        return;
      }
      out.set(debater, s.value);
    });
    const cancel = settled.find((s): s is PromiseRejectedResult => s.status === "rejected" && s.reason instanceof RunCancelledError);
    if (cancel !== undefined) throw cancel.reason;
    const tokens = Math.max(0, i.usageTotal() - tokensBefore);
    stats.meter += tokens;
    stats.lastStepTokens = tokens;
    stats.lastStepMs = now() - t0;
    const entry = { step, calls: stats.calls - callsBefore, replayed: stats.replayed - replayedBefore, tokens, ms: stats.lastStepMs };
    stepLog.push(entry);
    await i.events.emit("spec_discussion_progress", { ...entry, meter_tokens: stats.meter, elapsed_ms: now() - startedAt });
    return out;
  };

  const boards = new Map<number, DebaterBoard>();
  active = seats.map((_, n) => n);
  const drop = async (step: StepName, debater: number, reason: string): Promise<void> => {
    active = active.filter((d) => d !== debater);
    boards.delete(debater);
    dropped.push({ debater: debaterLabel(debater), step, reason });
    await i.events.emit("spec_discussion_debater_dropped", { debater: debaterLabel(debater), step, reason });
  };

  /** Why no further step may start, or null. The writer is never skipped by this. */
  const forwardStop = (): string | null => {
    if (i.scheduler.capReached()) return "the run's token cap was reached";
    if (stats.meter + stats.lastStepTokens > cfg.maxTokens) return `the discussion's own token budget (spec.discussion.maxTokens ${String(cfg.maxTokens)}) would be passed by another step`;
    if (now() - startedAt + 2 * stats.lastStepMs > cfg.maxStageMs) return `another step could pass the time limit (spec.discussion.maxStageMs ${String(cfg.maxStageMs)})`;
    return null;
  };
  const stopForward = async (reason: string): Promise<void> => {
    stoppedEarly = reason;
    warnings.push(`The spec discussion stopped before all its steps: ${reason}. The spec was written from the plans as they stood.`);
    await i.events.emit("spec_discussion_budget_stop", { reason, meter_tokens: stats.meter, elapsed_ms: now() - startedAt });
  };
  const needTwo = (): string | null => (active.length < 2 ? `fewer than two debaters are left (${dropped.map((d) => `${d.debater} dropped at ${d.step}: ${d.reason}`).join("; ")})` : null);

  // ---- step 1: brainstorm, each debater alone ----
  const first = await runStep<Brainstorm>(
    "brainstorm",
    active.map((d) => ({
      debater: d,
      call: () =>
        debaterCall<Brainstorm>({
          step: "brainstorm",
          debater: d,
          prompt: buildBrainstormPrompt(prefix, d, push),
          parse: (text) => (push ? parsePushedBrainstorm(text, { trustedText: i.prdMarkdown }) : parseReply(text, BrainstormSchema, { trustedText: i.prdMarkdown })),
          validate: (v) => {
            if (push) return storedPushedBrainstorm(v);
            const r = BrainstormSchema.safeParse(v);
            return r.success ? r.data : null;
          },
        }),
    })),
  );
  for (const d of [...active]) {
    const r = first.get(d);
    const why = whyNot(r);
    if (why !== null || r === undefined || !r.ok) await drop("brainstorm", d, why ?? "no result");
    else boards.set(d, boardOf(d, r.value));
  }
  // The push arm: what each debater's main move was, and where they landed on the same one. Written before anything can end the discussion.
  if (push && boards.size > 0) {
    const pushed = [...boards.keys()].map((d) => ({ d, reply: (first.get(d) as Extract<Called<Brainstorm>, { ok: true }>).value as PushedBrainstorm }));
    for (const { d, reply } of pushed) {
      if (reply.push !== null) continue;
      const reason = refusalSummary(reply.pushDropped ?? "");
      await i.events.emit("spec_discussion_push_dropped", { debater: debaterLabel(d), reason });
      warnings.push(`The ambition push's fields of ${debaterLabel(d)} were dropped after one retry (${reason}); its plan is used without them.`);
    }
    const kept = pushed.flatMap(({ d, reply }) => (reply.push === null ? [] : [{ debater: debaterLabel(d), push: reply.push }]));
    const compare = compareMoves(kept);
    await store.writeJson("moves.json", {
      debaters: pushed.map(({ d, reply }) => ({ debater: debaterLabel(d), seat: seatKey(seats[d] as Seat), ...(reply.push === null ? { dropped: refusalSummary(reply.pushDropped ?? "") } : { moves: reply.push }) })),
      compare,
    });
    await i.events.emit("spec_discussion_moves", { debaters: kept.map((k) => k.debater), points: compare });
  }
  // On one provider a model that cannot be had leaves the other one talking to itself: no debate. With two providers the discussion goes on, as it always did.
  const oneModelLeft = (): string | null => {
    const left = active.map((d) => seats[d] as Seat);
    if (chosen.providers > 1 || cfg.allowSingleProvider || countDifferentModels(left) > 1) return null;
    return `the debaters that are left are all the same model, ${seatKey(left[0] as Seat)} (${dropped.map((d) => `${d.debater} dropped at ${d.step}: ${d.reason}`).join("; ")})`;
  };
  const noPair1 = needTwo() ?? oneModelLeft();
  if (noPair1 !== null) {
    const pickedLost = picked !== null && !active.some((d) => seats[d] === picked);
    return fallbackWith(pickedLost ? `KStack chose ${seatKey(picked)} as the second model by itself, and it gave no usable plan; ${noPair1}`.replace(/\s+/g, " ") : noPair1);
  }
  if (picked !== null) warnings.push(...chosen.warnings);

  const attacks: AttackRecord[] = [];

  // ---- step 2: attack, each debater attacks the next one's plan ----
  const stop1 = forwardStop();
  if (stop1 !== null) await stopForward(stop1);
  else {
    const ring = [...active];
    const second = await runStep<AttackReply>(
      "attack",
      ring.map((d) => ({
        debater: d,
        call: () =>
          debaterCall<AttackReply>({
            step: "attack",
            debater: d,
            prompt: buildAttackPrompt(prefix, i.runId, boards.get(d) as DebaterBoard, boards.get(attackTarget(ring, d) as number) as DebaterBoard),
            parse: (text) => parseReply(text, AttackSchema, { trustedText: i.prdMarkdown }),
            validate: (v) => {
              const r = AttackSchema.safeParse(v);
              return r.success ? r.data : null;
            },
          }),
      })),
    );
    for (const d of ring) {
      const r = second.get(d);
      if (r === undefined || !r.ok) {
        await drop("attack", d, whyNot(r) ?? "no result");
        continue;
      }
      const to = attackTarget(ring, d) as number;
      r.value.attacks.forEach((a, n) => attacks.push({ id: attackId(d, n + 1), from: d, to, point: a.point, severity: a.severity, scenario: a.scenario, test: a.test, answer: null }));
    }
    const noPair2 = needTwo();
    if (noPair2 !== null) return fallbackWith(noPair2, { attacks });
  }

  // ---- step 3: defend, each debater answers the attacks on its plan ----
  const stop2 = stoppedEarly !== null ? null : forwardStop();
  if (stop2 !== null) await stopForward(stop2);
  const targets = stoppedEarly !== null ? [] : active.filter((d) => attacks.some((a) => a.to === d));
  if (targets.length > 0) {
    const third = await runStep<DefendReply>(
      "defend",
      targets.map((d) => {
        const onMe = attacks.filter((a) => a.to === d);
        return {
          debater: d,
          call: () =>
            debaterCall<DefendReply>({
              step: "defend",
              debater: d,
              prompt: buildDefendPrompt(prefix, i.runId, boards.get(d) as DebaterBoard, onMe),
              parse: (text) => parseReply(text, DefendSchema, { trustedText: i.prdMarkdown }),
              validate: (v) => {
                const r = DefendSchema.safeParse(v);
                return r.success ? r.data : null;
              },
              check: (reply) => defenceProblem(reply, onMe),
            }),
        };
      }),
    );
    for (const d of targets) {
      const r = third.get(d);
      if (r === undefined || !r.ok) {
        await drop("defend", d, whyNot(r) ?? "no result");
        continue;
      }
      boards.set(d, applyDefence(boards.get(d) as DebaterBoard, r.value));
      for (const a of r.value.answers) {
        const at = attacks.findIndex((x) => x.id === a.attack);
        if (at >= 0) attacks[at] = { ...(attacks[at] as AttackRecord), answer: { kind: a.answer, evidence: a.evidence } };
      }
    }
    const noPair3 = needTwo();
    if (noPair3 !== null) return fallbackWith(noPair3, { attacks });
  }

  // ---- settle, by code ----
  const finalBoards = active.map((d) => boards.get(d) as DebaterBoard);
  const settlements = settleAll(finalBoards, attacks);
  await i.events.emit("spec_discussion_settled", {
    debaters: active.map(debaterLabel),
    points: Object.fromEntries(POINTS.map((p) => [p, { winner: settlements[p].winner === null ? null : debaterLabel(settlements[p].winner), tied: settlements[p].tied.map(debaterLabel), rule: settlements[p].rule, not_independent: settlements[p].notIndependent !== null }])),
  });
  // What code puts into the spec on its own (the debaters' assumptions, below) is not covered by the spec stage's directive scan, which only reads the writer's reply: scan it here.
  const mergedAll = mergeDebaterAssumptions(finalBoards);
  const merged = mergedAll.filter((m) => findSpecDirectives(m.text, i.prdMarkdown).length === 0);
  const refusedAssumptions = mergedAll.filter((m) => !merged.includes(m)).map((m) => m.text);
  if (refusedAssumptions.length > 0) warnings.push(`${String(refusedAssumptions.length)} assumption(s) from the debaters held a directive that no legitimate spec holds, so they were left out of the spec.`);
  const sections = buildWriterSections({ runId: i.runId, boards: finalBoards, settlements, assumptions: merged, shape: ctx.shape });

  // ---- the writer: one call through the existing spec stage ----
  const writerRef = cfg.writer ?? null;
  const writerSeat: Seat = writerRef === null ? plannerSeatOf(i.config) : { provider: writerRef.provider, model: writerRef.model ?? null };
  const writerSeatFull: Seat = { provider: writerSeat.provider, model: modelFor(writerSeat) };
  const writerCall: TextCall = async (provider, req, purpose): Promise<TextCallResult> => {
    if (currentRunCancelled()) throw cancelled();
    const hash = promptHash(req.prompt);
    const file = `step-4-write.${hash.slice(0, 12)}.json`;
    const stored = await store.read(file, hash);
    if (stored !== null && typeof stored.reply === "string") {
      stats.replayed += 1;
      return { provider, outcome: { ok: true, text: stored.reply, failure: null }, durationMs: 0 };
    }
    const lease = await i.scheduler.acquire(provider);
    let result: TextCallResult;
    try {
      if (currentRunCancelled()) throw cancelled();
      stats.calls += 1;
      result = await i.textCall(provider, req, purpose);
    } finally {
      lease.release();
    }
    if (currentRunCancelled()) throw cancelled();
    if (!result.outcome.ok || result.outcome.text === null) return result;
    const { text, cut } = cutUnknownSections(result.outcome.text);
    if (cut.length > 0) warnings.push(`The spec writer added section(s) the spec stage does not read (${cut.join(", ")}); they were removed and are not in the spec.`);
    await store.write(file, { inputHash: hash, reply: redactText(text), tokens: Math.ceil(req.prompt.length / 4) + Math.ceil(text.length / 4), durationMs: result.durationMs });
    return { ...result, outcome: { ...result.outcome, text } };
  };

  const tokensBeforeWriter = i.usageTotal();
  let spec: SpecStageResult;
  try {
    spec = await runSpecStage({ ...i, ...researched, seat: writerSeatFull, extraSections: [...(i.extraSections ?? []), ...sections], textCall: writerCall });
  } catch (err) {
    if (err instanceof RunCancelledError) throw err;
    if (!(err instanceof StageError)) throw err;
    stopAtLimit();
    return fallbackWith(`the writer could not write a valid spec (${err.message})`, { settlements, attacks });
  }
  stats.meter += Math.max(0, i.usageTotal() - tokensBeforeWriter);
  stepLog.push({ step: "write", calls: 0, replayed: 0, tokens: Math.max(0, i.usageTotal() - tokensBeforeWriter), ms: 0 });

  // ---- code after the writer: checks, the debaters' assumptions (capped), the criteria, the ledger ----
  const specAbs = repoRelToAbs(i.repoDir, spec.specPath);
  const writtenSpec = await readFile(specAbs, "utf8");
  const checks = checkWrittenSpec(writtenSpec, settledForChecks(settlements, finalBoards), { requireFiles: ctx.shape.requireFiles });
  await i.events.emit("spec_discussion_checks", { checks: checks.map((c) => ({ id: c.id, ok: c.ok, advisory: c.advisory, problems: c.problems })) });
  for (const c of checks) {
    if (!c.ok && !c.advisory) warnings.push(`The written spec does not match what the debaters settled (${c.id}): ${c.problems.join("; ")}. The parts are built at the same time only if the spec's own declaration passes the existing checks.`);
  }

  const capped = capDiscussionAssumptions(merged, spec.specAssumptions);
  const tieItems = POINTS.filter((p) => settlements[p].winner === null).map((p) => standardAssumption("defaulted", `The debaters tied on ${POINT_TITLES[p].split(":")[0] ?? p} (${settlements[p].tied.map(debaterLabel).join(", ")}); the spec writer chose between their proposals.`));
  const finalItems = mergeAssumptionLists(spec.specAssumptions, [...capped.items, ...tieItems]);
  const added = finalItems.filter((a) => !spec.specAssumptions.includes(a));
  if (added.length > 0) {
    await writeFile(specAbs, appendSpecAssumptions(writtenSpec, finalItems), "utf8");
    for (const a of added) await i.events.emit("spec_assumption", { text: a });
  }
  if (capped.downgraded.length > 0) warnings.push(`${String(capped.downgraded.length)} risky assumption(s) from the debaters were listed as [defaulted] because the spec already has the most risky assumptions allowed (each keeps its sentence).`);

  const criteria = discussionCriteria(attacks, i.prdMarkdown);
  const final: SpecStageResult = { ...spec, specAssumptions: finalItems.map((a) => standardAssumption(splitAssumption(a).tag, splitAssumption(a).text)) };
  const tokensTotal = Math.max(0, i.usageTotal() - startTokens);
  await store.writeJson("ledger.json", {
    outcome: "written",
    debaters: debaterRecord(),
    models: chosen.models,
    chosenByKStack: pickedKey,
    writer: seatKey(writerSeatFull),
    dropped,
    refusals: refusalLog,
    ignoredFields: ignoredLog,
    stoppedEarly,
    points: Object.fromEntries(POINTS.map((p) => [p, ledgerPoint(settlements[p])])),
    attacks,
    criteria: { lines: criteria.lines, risks: criteria.risks.map((r) => ({ id: r.attack.id, point: r.attack.point, severity: r.attack.severity, why: r.why, scenario: r.attack.scenario, test: r.attack.test })) },
    assumptions: { fromDebaters: merged, refused: refusedAssumptions, added, downgraded: capped.downgraded },
    checks,
    tokens: { total: tokensTotal, steps: stepLog, estimate },
    calls: stats.calls,
    replayedCalls: stats.replayed,
  });
  await i.events.emit("spec_discussion_done", { debaters: active.length, seats: active.map((d) => seatKey(seats[d] as Seat)), calls: stats.calls, replayed_calls: stats.replayed, tokens: tokensTotal, elapsed_ms: now() - startedAt, criteria: criteria.lines.length, stopped_early: stoppedEarly });
  return { kind: "written", spec: final, notesDir: specDiscussionDirRel(i.runId), warnings, criteriaLines: criteria.lines };
}

function ledgerPoint(s: PointSettlement): Record<string, unknown> {
  return {
    winner: s.winner === null ? null : debaterLabel(s.winner),
    tied: s.tied.map(debaterLabel),
    rule: s.rule,
    eliminated: s.eliminated.map((e) => ({ debater: debaterLabel(e.debater), reason: e.reason })),
    notIndependent: s.notIndependent === null ? null : { by: debaterLabel(s.notIndependent.by), reason: s.notIndependent.reason },
    alsoRaised: s.alsoRaised,
    notes: s.notes,
  };
}
