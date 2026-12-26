// The combine-time safety net for a part's hand-over record (SW5): when a part's record cannot be read for a schema reason once the parts are
// merged, the part's executor is asked ONCE, in the part's kept worktree, to write the record again. The note is the same as the in-turn repair's
// (`buildInvalidHandoffNote`), names the field the validator named, and shows the shape of `halt`. Nothing is filled in here: the executor writes
// the missing field, or the repair fails and says why. The turn runs through `runTurn`, so the record it writes is validated by exactly the same
// schema as at turn time (draft first, then the full schema after reconciliation against git).

import { readFile } from "node:fs/promises";
import { RunCancelledError } from "../domain/errors.ts";
import { ADAPTER_REGISTRY } from "../adapters/registry.ts";
import { ProviderIdSchema, type ProviderId, type RunConfig, type TurnRequest } from "../domain/run.ts";
import { getRole } from "../domain/roles.ts";
import { sha256File } from "../util/hash.ts";
import { handoffPath } from "../util/paths.ts";
import { isAncestor, revParse } from "../verify/git.ts";
import { noProgressSettings, resolveTurnLimits } from "../domain/turn-limits.ts";
import { buildExecutorPrompt } from "./prompt.ts";
import { buildInvalidHandoffNote, type RunDispatchDeps } from "./run-loop.ts";
import { runTurn } from "./turn.ts";
import { readTurnLedger } from "./turn-ledger.ts";
import { runProcess } from "../util/exec.ts";
import type { UnreadablePartRecord } from "./combine-record.ts";

export interface RepairPartRecordInput {
  /** The part's worktree. */
  readonly worktreePath: string;
  /** The part's own phase run id (the folder its records are in). */
  readonly phaseRunId: string;
  readonly osaRunId: string;
  /** The phase's RunConfig template; the part's own repo_dir and run_id replace the two that differ. */
  readonly config: RunConfig;
  readonly phase: number;
  /** The files the spec declares for the part. */
  readonly files: readonly string[];
  readonly unreadable: UnreadablePartRecord;
}

export type RepairPartRecordResult = { readonly ok: true; readonly provider: ProviderId } | { readonly ok: false; readonly reason: string };

/** What the validator named, reduced to the field path (`halt`), or the whole message when it names none. */
export function missingFieldOf(problem: string): string {
  const m = /→ at ([A-Za-z0-9_.[\]]+)/.exec(problem);
  return m?.[1] ?? "the record";
}

/** The re-ask for a record found unreadable at combine time: the in-turn note, plus the shape of `halt` from the documented example. */
export function buildCombineRepairNote(problem: string): string {
  return [
    buildInvalidHandoffNote(problem),
    'The shape of halt: `"halt": null` when status is "completed" or "blocked"; ' +
      '`"halt": {"code": "SPEC_UNCLEAR", "message": "why you stopped"}` (an UPPER_SNAKE_CASE code and a non-empty message) only when status is "halted". ' +
      "You write the value; nothing will fill it in for you. Do not change any code: only rewrite the record at the path above.",
  ].join("\n");
}

/** The model the turn that wrote the record ran on, from the part's ledger; from the settings when the ledger does not say. */
async function modelOfTurn(input: RepairPartRecordInput, turnIndex: number, provider: ProviderId): Promise<string | null> {
  const { config } = input;
  const ledger = await readTurnLedger(input.worktreePath, input.osaRunId).catch(() => null);
  const ran = ledger?.entries.find((e) => e.phase_run_id === input.phaseRunId && e.turn_index === turnIndex && e.provider === provider);
  if (ran?.model !== undefined) return ran.model;
  return config.builder_model ?? config.seat_models?.[config.executor_providers.indexOf(provider)] ?? config.model_overrides?.[provider] ?? null;
}

export async function repairPartRecord(input: RepairPartRecordInput, deps: RunDispatchDeps = {}): Promise<RepairPartRecordResult> {
  const { unreadable, worktreePath, config } = input;
  const m = /^(\d+)-(executor)-(.+)\.json$/.exec(unreadable.name);
  const providerParsed = ProviderIdSchema.safeParse(m?.[3]);
  if (m === null || !providerParsed.success) return { ok: false, reason: `${unreadable.name} is not a builder record file name, so it was not asked for again.` };
  const turnIndex = Number(m[1]);
  const provider = providerParsed.data;
  const adapter = deps.adapters?.[provider] ?? ADAPTER_REGISTRY[provider];

  const head = await revParse(worktreePath, "HEAD");
  // The turn is reconciled from where it started, read from the unreadable file itself when it names a commit in the part's history.
  let from: string | undefined;
  try {
    const raw = JSON.parse((await readFile(unreadable.path, "utf8")).replace(/^﻿/, "")) as { repo?: { head_before?: unknown } };
    const claimed = raw.repo?.head_before;
    if (typeof claimed === "string" && /^[0-9a-f]{40}$/.test(claimed) && (claimed === head || (await isAncestor(worktreePath, claimed, head)))) from = claimed;
  } catch {
    // an unparseable file: handled just below
  }
  if (from === undefined) return { ok: false, reason: `${unreadable.name} does not say which commit its turn started from, so the turn cannot be reconciled against git for a second ask.` };

  const specRef = { path: config.spec_path, sha256: await sha256File(`${worktreePath}/${config.spec_path}`) };
  const abs = handoffPath(worktreePath, input.phaseRunId, input.phase, turnIndex, "executor", provider);
  if (abs !== unreadable.path) return { ok: false, reason: `${unreadable.name} is not at the path its turn writes to, so it was not asked for again.` };
  const limits = resolveTurnLimits({ timeoutMs: config.turn_timeout_ms, stallMs: config.turn_stall_ms });
  const prompt = buildExecutorPrompt({
    role: "executor",
    specRepoRelPath: config.spec_path,
    handoffAbsPath: abs,
    babyPrdRepoRelPath: config.baby_prd_path,
    contextRepoRelPath: config.context_path,
    priorRecord: null,
    retryNote: buildCombineRepairNote(unreadable.problem),
    builder: { position: turnIndex === 0 ? "first" : "second", partSplit: true, part: { letter: unreadable.letter, files: input.files } },
    runId: input.phaseRunId,
  });
  const req: TurnRequest = {
    runId: input.phaseRunId,
    phase: input.phase,
    turnIndex,
    archetype: "executor",
    provider,
    tier: getRole("executor").tier,
    modelOverride: await modelOfTurn(input, turnIndex, provider),
    repoDir: worktreePath,
    specRef,
    priorRecord: null,
    prompt,
    timeoutMs: deps.monitorOverride?.ceilingMs ?? limits.ceilingMs,
    monitor: { stallMs: deps.monitorOverride?.stallMs ?? limits.stallMs, pollMs: deps.monitorOverride?.pollMs ?? limits.pollMs, ...noProgressSettings(config, deps.monitorOverride) },
    babyPrdPath: config.baby_prd_path,
    contextPath: config.context_path,
    expectedArtifactPath: null,
    chatLogId: config.chat_log_id ?? config.run_id,
    chatLogGitignored: config.chat_log_gitignored,
    reconcileFrom: from,
  };
  let result: Awaited<ReturnType<typeof runTurn>>;
  try {
    result = await runTurn(req, { adapter, runProcessFn: deps.runProcessFn ?? runProcess });
  } catch (err) {
    // A refusal of the second turn (a record that references no spec, a leaked transcript) is a failed repair, reported with its first line.
    if (err instanceof RunCancelledError) throw err;
    return { ok: false, reason: `the second ask of the ${provider} executor for ${unreadable.name} was refused: ${(err instanceof Error ? err.message : String(err)).split("\n")[0]}` };
  }
  if (!result.outcome.ok || result.record === null) {
    const why = result.outcome.ok ? "no record came back" : result.outcome.failure instanceof Error ? result.outcome.failure.message.split("\n")[0] : "the turn failed";
    return { ok: false, reason: `the second ask of the ${provider} executor for ${unreadable.name} failed: ${why}` };
  }
  if ((await revParse(worktreePath, "HEAD")) !== head) {
    return { ok: false, reason: `the second ask of the ${provider} executor for ${unreadable.name} changed the part's commits, which would no longer be what was merged` };
  }
  return { ok: true, provider };
}
