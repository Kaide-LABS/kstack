// Ported from Harness Anything (https://github.com/AJ-505/harness-anything, MIT, Copyright its authors): the pre-mortem, from PR 7 (fix/premortem-safety,
// built on feat/premortem). Ported commits: 8ec36b8, 0014d3a, a0dd41f, 564082c, 315eb70, f72dada, 5332870, 789517f, 887b433. See NOTICE.
// Changed for Harnessify: provider lease, test queue and token cap, the per-run suite gate for closing findings, the build swarm, resume.

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { OsaConfig } from "../domain/osa-config.ts";
import type { ProviderId } from "../domain/run.ts";
import type { TextCall } from "../ports/text-provider.ts";
import type { EventSink } from "../osa/events.ts";
import type { Sandbox } from "../agents/application.ts";
import type { RunResult } from "../dispatch/run-loop.ts";
import type { PhaseHookContext, PhaseHookOutcome } from "../dispatch/driver-loop.ts";
import type { Scheduler } from "../dispatch/scheduler.ts";
import { codexRunWarnings } from "../dispatch/provider-isolation.ts";
import { nextPhaseSpecPath } from "../dispatch/artifacts.ts";
import { commitPaths, findCommitByMessage, unstagePaths } from "../verify/git.ts";
import { repoRelToAbs } from "../util/paths.ts";
import type { Finding, PremortemVerdict, PriorFindings, SuiteOutcome } from "./premortem.ts";
import { FINDING_WORDS, buildFixPhaseSpec, fixPhaseMessage, premortemContextBlock, readOpenFindings, runPremortem, suitePassesAtHead, withholdIfSecret, writePremortemReport } from "./premortem.ts";

export type PremortemProviderChoice = { readonly ok: true; readonly provider: ProviderId } | { readonly ok: false; readonly warning: string };

/** Who runs the pre-mortem: `premortem.provider` if set, else seat 1, else seat 0. A choice that cannot be made is a warning, never a throw. */
export function choosePremortemProvider(premortem: OsaConfig["premortem"], pair: readonly [ProviderId, ProviderId], canExecute: (p: ProviderId) => boolean): PremortemProviderChoice {
  if (premortem.provider !== undefined) {
    if (!canExecute(premortem.provider)) return { ok: false, warning: `premortem.provider is ${premortem.provider}, which cannot run commands in print mode, so the pre-mortem is skipped; choose a provider that can.` };
    return { ok: true, provider: premortem.provider };
  }
  const pick = [pair[1], pair[0]].find((p) => canExecute(p));
  if (pick === undefined) return { ok: false, warning: `Neither ${pair[0]} nor ${pair[1]} can run commands in print mode, so the pre-mortem is skipped and cannot prove anything. Pick a pair that includes Claude Code or Codex CLI, or set premortem.mode to "off".` };
  return { ok: true, provider: pick };
}

/** The pre-mortem state a resumed build starts from: the open findings of its last finished phase, or a refusal when they cannot be read. */
export function resumedPremortemState(prior: PriorFindings, fixPhasesUsed: number): Pick<PremortemStageInput, "earlier" | "fixPhasesUsed" | "refusal" | "repaired" | "noted" | "accepted"> {
  const { ok: _ok, open, ...rest } = prior.ok ? prior : { ok: false as const, open: [] };
  return prior.ok ? { earlier: open, fixPhasesUsed, ...rest } : { refusal: prior.reason };
}

export interface PremortemStageInput {
  readonly repoDir: string;
  readonly runId: string;
  readonly prdPath: string;
  readonly contextPath: string;
  readonly buildCompletePath: string;
  readonly premortem: OsaConfig["premortem"];
  readonly provider: ProviderId;
  readonly modelOverride: string | null;
  readonly textCall: TextCall;
  readonly events: EventSink;
  readonly sandboxFactory?: (repoDir: string) => Promise<Sandbox>;
  readonly earlier?: readonly Finding[];
  readonly fixPhasesUsed?: number;
  /** A resumed build also carries in what the last report said: which open findings were repaired, and what is not to be repaired. */
  readonly repaired?: readonly string[];
  readonly noted?: readonly Finding[];
  readonly accepted?: readonly Finding[];
  /** Set when a resumed build's findings cannot be read: the pre-mortem then runs nothing for the build. */
  readonly refusal?: string;
  /**
   * The run's dispatch scheduler. With it, the pre-mortem's provider call takes a lease of its provider, a suite run that is not the gate's goes through the
   * shared test queue, its usage is recorded against the token cap, and a call is not started once the cap is reached. Absent: none of that, as in the source.
   */
  readonly scheduler?: Pick<Scheduler, "acquire" | "runTests" | "recordUsage" | "capReached">;
  /** The run's token total so far (the accountant's); the difference across the pre-mortem's call is what is recorded against the cap. */
  readonly usageTotal?: () => number;
  /** How long a suite run waits for the test queue. */
  readonly testQueueWaitMs?: number;
  /**
   * The project's test-suite outcome for `ctx.phase` at the committed HEAD, from the run's suite gate (`suiteGate.verify`). Present only when the run has
   * a suite gate: a finding is then closed only when this says "passed". Absent: the project's own `test` script is run in a fresh copy of HEAD, as in the source.
   */
  /** The test scope a phase builds with (`build.testScope`, kept per phase); absent = "full". Used to word the fix phase's spec. */
  readonly testScopeFor?: (phase: number) => Promise<"touched" | "full">;
  readonly suiteOutcome?: (ctx: PhaseHookContext) => Promise<SuiteOutcome>;
}

export interface PremortemPhaseResult {
  readonly contextBlock: string;
  readonly outcome: PhaseHookOutcome | undefined;
  readonly verdict: PremortemVerdict | null;
}

export interface PremortemStage {
  afterPhase(ctx: PhaseHookContext, result: RunResult): Promise<PremortemPhaseResult>;
  open(): readonly Finding[];
  warnings(): readonly string[];
}

export function createPremortemStage(i: PremortemStageInput): PremortemStage {
  let open: readonly Finding[] = i.earlier ?? [];
  let fixPhasesUsed = i.fixPhasesUsed ?? 0;
  // Open findings the second AI saw repaired although KStack could not run the tests. A check that could not be made leaves this as it was.
  let repaired: ReadonlySet<string> = new Set(i.repaired ?? []);
  let noted: readonly Finding[] = i.noted ?? [];
  let accepted: readonly Finding[] = i.accepted ?? [];
  const merged = (kept: readonly Finding[], fresh: readonly Finding[]): Finding[] => [...kept, ...fresh.filter((f) => !kept.some((k) => k.claim === f.claim))];
  const warnings: string[] = [...codexRunWarnings([i.provider])];
  if (i.refusal !== undefined) {
    warnings.push(`The pre-mortem refused to run on this resumed build: ${withholdIfSecret(i.refusal)}. It is skipped for the rest of the build, and no finding is assumed.`);
  }

  const scheduleFixPhase = async (ctx: PhaseHookContext, findings: readonly Finding[]): Promise<PhaseHookOutcome> => {
    const fixPhase = ctx.phase + 1;
    const specPath = nextPhaseSpecPath(ctx.specPath, ctx.phase, false);
    const specAbs = repoRelToAbs(i.repoDir, specPath);
    const specBefore = await readFile(specAbs, "utf8").catch(() => null);
    await mkdir(dirname(specAbs), { recursive: true });
    await writeFile(specAbs, buildFixPhaseSpec(fixPhase, findings, i.testScopeFor !== undefined ? await i.testScopeFor(fixPhase) : "full"), "utf8");
    const markerAbs = repoRelToAbs(i.repoDir, i.buildCompletePath);
    const marker = await readFile(markerAbs, "utf8").catch(() => null);
    await rm(markerAbs, { force: true });
    const paths = marker !== null ? [specPath, i.buildCompletePath] : [specPath];
    try {
      await commitPaths(i.repoDir, fixPhaseMessage(i.runId, fixPhase), paths);
    } catch (err) {
      // No fix stage was committed, so the build must not look finished: unstage what this call staged, then put back the marker and the spec as they were.
      await unstagePaths(i.repoDir, paths).catch(() => undefined);
      if (marker !== null) await writeFile(markerAbs, marker, "utf8");
      if (specBefore === null) await rm(specAbs, { force: true });
      else await writeFile(specAbs, specBefore, "utf8");
      throw err;
    }
    fixPhasesUsed++;
    warnings.push(`The pre-mortem found ${String(findings.length)} proven problem(s) after the last stage, so KStack added fix stage ${String(fixPhase)}.`);
    await i.events.emit("premortem_fix_phase", { phase: fixPhase, findings: findings.map((f) => f.id) });
    return { extraPhases: 1 };
  };

  // The provider call takes a slot of its provider (the same slots the build's turns use), so the pre-mortem never runs beside a turn that holds the last one.
  const leasedCall: TextCall = async (provider, req, purpose) => {
    const lease = i.scheduler === undefined ? undefined : await i.scheduler.acquire(provider);
    try {
      return await i.textCall(provider, req, purpose);
    } finally {
      lease?.release();
    }
  };

  const suiteFor = (ctx: PhaseHookContext): ((repoDir: string) => Promise<SuiteOutcome>) | undefined => {
    if (i.suiteOutcome !== undefined) {
      const outcome = i.suiteOutcome;
      return async () => outcome(ctx);
    }
    const scheduler = i.scheduler;
    if (scheduler === undefined) return undefined;
    return async (repoDir) => {
      try {
        return await scheduler.runTests(() => suitePassesAtHead(repoDir), i.testQueueWaitMs ?? 1_800_000);
      } catch {
        return "could_not_run";
      }
    };
  };

  /** The build was stopped after this check had ended and had added its fix phase: its report says what it found, and nothing is asked or added again. */
  const fixPhaseAlreadyAdded = async (ctx: PhaseHookContext): Promise<PremortemPhaseResult | null> => {
    if (!ctx.isFinalPhase || (await findCommitByMessage(i.repoDir, fixPhaseMessage(i.runId, ctx.phase + 1))) === null) return null;
    const report = await readOpenFindings(i.repoDir, i.runId, ctx.phase);
    if (!report.ok) return null;
    open = report.open;
    repaired = new Set(report.repaired ?? []);
    noted = report.noted ?? [];
    accepted = report.accepted ?? [];
    fixPhasesUsed++;
    warnings.push(`The pre-mortem had found ${String(open.length)} proven problem(s) after the last stage before the build stopped, so KStack goes on with the fix stage ${String(ctx.phase + 1)} it had added.`);
    return { contextBlock: premortemContextBlock(open), outcome: { extraPhases: 1 }, verdict: null };
  };

  const check = async (ctx: PhaseHookContext): Promise<PremortemPhaseResult> => {
    const added = await fixPhaseAlreadyAdded(ctx);
    if (added !== null) return added;
    if (i.scheduler?.capReached() === true) {
      warnings.push(`The pre-mortem of stage ${String(ctx.phase)} was not run: the run's token cap (providers.maxRunTokens) was already reached. The build goes on without it.`);
      await i.events.emit("premortem_skipped", { phase: ctx.phase, reason: "token_cap" });
      return { contextBlock: premortemContextBlock(open), outcome: undefined, verdict: null };
    }
    const usageBefore = i.usageTotal?.() ?? 0;
    const suite = suiteFor(ctx);
    const verdict = await runPremortem({
      repoDir: i.repoDir,
      phase: ctx.phase,
      isFinalPhase: ctx.isFinalPhase,
      specPath: ctx.specPath,
      contextPath: i.contextPath,
      prdPath: i.prdPath,
      earlier: open,
      maxHypotheses: i.premortem.maxHypotheses,
      provider: i.provider,
      modelOverride: i.modelOverride,
      textCall: leasedCall,
      events: i.events,
      timeoutMs: i.premortem.timeoutMs,
      ...(i.sandboxFactory !== undefined ? { sandboxFactory: i.sandboxFactory } : {}),
      ...(suite !== undefined ? { runSuite: suite } : {}),
      ...(i.suiteOutcome !== undefined ? { suiteRunsInRepo: true } : {}),
    });
    if (i.scheduler !== undefined && i.usageTotal !== undefined) i.scheduler.recordUsage(Math.max(0, i.usageTotal() - usageBefore));
    open = verdict.open;
    if (verdict.couldNotRun === null) repaired = new Set(verdict.unconfirmed);
    noted = merged(noted, verdict.noted ?? []);
    accepted = merged(accepted, verdict.accepted ?? []);
    if (verdict.couldNotRun !== null) warnings.push(`The pre-mortem of stage ${String(ctx.phase)} could not be carried out (${verdict.couldNotRun}).`);
    if (verdict.suite === "could_not_run" && verdict.unconfirmed.length > 0) {
      warnings.push(`The pre-mortem could not run this project's tests, so ${String(verdict.unconfirmed.length)} repair(s) are checked only by the second AI. No extra fix stage is added for them.`);
    }
    // The report carries everything set aside so far, so a resumed build that reads the last one has it all.
    const dir = await writePremortemReport(i.repoDir, i.runId, { ...verdict, noted, accepted });
    await commitPaths(i.repoDir, `chore: pre-mortem for phase ${String(ctx.phase)} of OSA run ${i.runId}`, [dir]);
    const needsFix = open.filter((f) => !verdict.unconfirmed.includes(f.id));
    if (!ctx.isFinalPhase || needsFix.length === 0) return { contextBlock: premortemContextBlock(open), outcome: undefined, verdict };
    if (fixPhasesUsed >= i.premortem.fixPhases) {
      warnings.push(`${String(needsFix.length)} proven problem(s) are still open after ${String(fixPhasesUsed)} fix stage(s), the limit set by premortem.fixPhases.`);
      return { contextBlock: premortemContextBlock(open), outcome: undefined, verdict };
    }
    const outcome = await scheduleFixPhase(ctx, needsFix);
    return { contextBlock: premortemContextBlock(open), outcome, verdict };
  };

  return {
    open: () => open,
    warnings: () => [
      ...warnings,
      ...open.filter((f) => !repaired.has(f.id)).map((f) => `${FINDING_WORDS.open}: ${f.claim}`),
      ...open.filter((f) => repaired.has(f.id)).map((f) => `${FINDING_WORDS.repaired}: ${f.claim}`),
      ...noted.map((f) => `${FINDING_WORDS.noted}: ${f.claim}`),
      ...accepted.map((f) => `${FINDING_WORDS.accepted}: ${f.claim}`),
    ],
    async afterPhase(ctx, result) {
      const passThrough = (): PremortemPhaseResult => ({ contextBlock: premortemContextBlock(open), outcome: undefined, verdict: null });
      if (i.refusal !== undefined || !result.ok) return passThrough();
      try {
        return await check(ctx);
      } catch (err) {
        // Nothing the pre-mortem does may stop the build: a failure here is a warning and the build goes on.
        warnings.push(`The pre-mortem of stage ${String(ctx.phase)} could not finish (${withholdIfSecret(err instanceof Error ? err.message : String(err))}), so the build goes on without its result.`);
        return passThrough();
      }
    },
  };
}
