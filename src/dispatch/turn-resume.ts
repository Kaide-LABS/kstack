// The turn-level plan for carrying on an interrupted build phase, read from the build-turn ledger (`src/dispatch/turn-ledger.ts`).
//
// A phase is three slots (executor, executor, reviewer). Resuming runs only the first slot that did not finish: the slots before it are reused
// through their reconciled hand-over records, and the unfinished one reopens the provider conversation recorded for it when it can, or runs in
// a new session, each with a short fixed note saying it was cut off. A ledger `completed` entry alone does not make a slot finished: the record
// must still parse as completed, its commit must still be on the branch, and it must pass the continuity checks against the slot before it,
// because a non-CONTINUED verdict hard-resets that work away after the entry was written. When the unfinished turn already committed, the plan also
// says whether OSA can show those commits are the turn's own (`./cut-off-work.ts`). Everything here only reads.

import { readdir } from "node:fs/promises";
import { sessionSupportFor } from "../adapters/session-support.ts";
import type { HandoffRecord } from "../domain/relay.ts";
import { readHandoffRecord } from "../domain/relay.ts";
import type { TurnSession } from "../domain/session.ts";
import type { ProviderId } from "../domain/run.ts";
import { OSA_DIR_NAME, repoRelToAbs } from "../util/paths.ts";
import { verifyContinuation } from "../verify/continuity.ts";
import { isAncestor, revParse } from "../verify/git.ts";
import type { CutOffWork } from "./cut-off-work.ts";
import { assessCutOffWork } from "./cut-off-work.ts";
import type { TurnPlan } from "./plan.ts";
import type { TurnLedgerEntry } from "./turn-ledger.ts";
import { readTurnLedger } from "./turn-ledger.ts";

export type ResumeNoteKind = "cut_off_reopened" | "cut_off_new_session";

export interface UnfinishedTurn {
  readonly slotIndex: number;
  /** The latest non-completed attempt of the slot, or null when the slot was never started (OSA stopped between two turns). */
  readonly lastAttempt: TurnLedgerEntry | null;
  /** The session to reopen, or null when the turn runs in a new session. */
  readonly reopen: TurnSession | null; // mode is always "reopen" when present
  /** Why it was cut off, for the note. */
  readonly cutOffReason: string;
  /** `"fix"` or `"spec_fix"` when the unfinished attempt is a purpose attempt of this slot; its slot's ordinary record is the one before it. */
  readonly purpose?: "fix" | "spec_fix";
  /** When `reopen` is null and the slot had an attempt: why the conversation is not reopened. Null for a slot that was never started. */
  readonly notReopenedReason: string | null;
  /**
   * Every provider session id the ledger holds for this slot's attempts (the provider's own, oldest first), including one the provider refused
   * and one a later new session replaced. A person may give any of them again as `session_id`. Absent for a plan built from hand-over records.
   */
  readonly recordedSessionIds?: readonly string[];
}

export interface TurnResumeStart {
  readonly phase: number;
  /** The interrupted phase's `run_id`; the resumed dispatch reuses it so hand-over paths and ledger keys stay in one place. */
  readonly phaseRunId: string;
  /** Finished slots in plan order, each with its reconciled hand-over record (reused as `prevRecord`) and the attempt index it ran under. */
  readonly completed: readonly { readonly slotIndex: number; readonly turnIndex: number; readonly record: HandoffRecord }[];
  /** A joint review only: its finished repair turn, which has no slot of its own and lies between the joining and the first of `completed`. */
  readonly repair?: { readonly turnIndex: number; readonly record: HandoffRecord };
  /** `null` when every slot finished (OSA stopped after the last turn, before step 14): nothing is dispatched for this phase. */
  readonly unfinished: UnfinishedTurn | null;
  /** Greater than every `turn_index` already used by this phase run (ledger entries and hand-over file names). */
  readonly nextTurnIndex: number;
  /** HEAD before the phase's first slot first started (the reviewer's diff baseline). */
  readonly firstSlotHeadBefore: string;
  /**
   * Present only when the unfinished turn already has commits since it first started (HEAD is past the previous turn's `head_after`, or past the
   * phase's first `head_before` for slot 0). Absent = it made none, and the turn runs as an ordinary one. When its `unproven` list is not empty
   * and `acceptedByPerson` is false, the dispatch refuses to run it (see `./cut-off-work.ts`).
   */
  readonly cutOff?: CutOffWork;
}

/** The note kind the unfinished turn gets, or null for a slot that was never started (a normal turn). */
export function resumeNoteKindFor(turn: UnfinishedTurn): ResumeNoteKind | null {
  if (turn.reopen !== null) return "cut_off_reopened";
  return turn.notReopenedReason !== null ? "cut_off_new_session" : null;
}

export function buildResumeNote(kind: ResumeNoteKind, turn: UnfinishedTurn, reasonOverride?: string): string {
  if (kind === "cut_off_reopened") {
    return (
      `RESUME NOTICE: this turn was cut off before it finished (${turn.cutOffReason}). Your earlier conversation has been reopened. ` +
      "Everything you already wrote and committed is still in the repository; check it and carry on from where you stopped rather than starting again. " +
      "Write the hand-over record before you stop."
    );
  }
  const reason = reasonOverride ?? turn.notReopenedReason ?? "no session id was recorded for it";
  return (
    `RESUME NOTICE: this turn was cut off before it finished (${turn.cutOffReason}), and its earlier conversation could not be reopened (${reason}), so this is a new session. ` +
    "Everything the earlier attempt wrote and committed is still in the repository; check it and carry on from it rather than starting again. " +
    "Write the hand-over record before you stop."
  );
}

function cutOffReasonOf(entry: TurnLedgerEntry | null): string {
  if (entry === null) return "KStack stopped before the turn finished (for example a crash or a server restart)";
  if (entry.state === "stopped" && entry.failure_kind === "token_cap") return "the run's token cap was reached before it started";
  if (entry.state === "stopped") return entry.failure_kind === "ceiling" ? "it hit the hard ceiling" : "it stalled";
  if (entry.state === "failed" && (entry.failure_kind === "blocked" || entry.failure_kind === "halted")) return `it reported itself ${entry.failure_kind}`;
  if (entry.state === "failed") return `the provider failed (${entry.failure_kind ?? "unknown"})`;
  return "KStack stopped before the turn finished (for example a crash or a server restart)";
}

async function safeIsAncestor(repoDir: string, ancestor: string, descendant: string): Promise<boolean> {
  try {
    return await isAncestor(repoDir, ancestor, descendant);
  } catch {
    return false;
  }
}

/** The completed record of an attempt, or null when it is missing, a draft, not completed, or no longer on the branch. */
async function finishedRecordOf(repoDir: string, entry: TurnLedgerEntry, head: string): Promise<HandoffRecord | null> {
  if (entry.state !== "completed") return null;
  let record: HandoffRecord;
  try {
    record = await readHandoffRecord(repoRelToAbs(repoDir, entry.handoff_path));
  } catch {
    return null;
  }
  if (record.status !== "completed") return null;
  return (await safeIsAncestor(repoDir, record.repo.head_after, head)) ? record : null;
}

/** The record of an attempt that ended "blocked" (its entry failed with that record status), or null when it is missing or no longer on the branch. */
async function blockedRecordOf(repoDir: string, entry: TurnLedgerEntry, head: string): Promise<HandoffRecord | null> {
  if (entry.state !== "failed" || entry.failure_kind !== "blocked") return null;
  let record: HandoffRecord;
  try {
    record = await readHandoffRecord(repoRelToAbs(repoDir, entry.handoff_path));
  } catch {
    return null;
  }
  if (record.status !== "blocked") return null;
  return (await safeIsAncestor(repoDir, record.repo.head_after, head)) ? record : null;
}

/** The highest `NNN` prefix of the hand-over files of one phase run, or -1 when there are none. */
export async function highestHandoffIndex(repoDir: string, phaseRunId: string, phase: number): Promise<number> {
  let names: string[];
  try {
    names = await readdir(repoRelToAbs(repoDir, `${OSA_DIR_NAME}/runs/${phaseRunId}/handoff/${String(phase)}`));
  } catch {
    return -1;
  }
  let max = -1;
  for (const name of names) {
    const m = /^(\d+)-/.exec(name);
    if (m !== null) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/** The model a turn of `slot` runs on, as the run loop resolves it: the seat's model, else the run's per-provider override, else null (the default). */
export function resumingModelOf(slot: TurnPlan, modelOverrides: Partial<Record<ProviderId, string>> | undefined): string | null {
  return slot.model ?? modelOverrides?.[slot.provider] ?? null;
}

/**
 * Why a cut-off attempt cannot be carried on in its own conversation, or null when it can. It is refused only when the attempt ended by itself as
 * "blocked" or "halted" (not a cut-off), when it ran on another provider than the slot now uses, or when it ran on another model. An attempt whose
 * ledger entry was written before the model field existed records no model, and that is not treated as another model: only the provider is compared.
 */
export function reopenRefusedBecauseOf(entry: TurnLedgerEntry, slot: TurnPlan, modelOverrides: Partial<Record<ProviderId, string>> | undefined): string | null {
  if (entry.provider !== slot.provider) return `the slot now runs on ${slot.provider}, not ${entry.provider}`;
  if (entry.failure_kind === "blocked" || entry.failure_kind === "halted") return `its earlier attempt ended by itself, as ${entry.failure_kind}`;
  const resumingModel = resumingModelOf(slot, modelOverrides);
  if (entry.model !== undefined && entry.model !== resumingModel) return `it ran on model ${entry.model ?? "the default"}, not ${resumingModel ?? "the default"}`;
  return null;
}

function reopenFor(
  attempts: readonly TurnLedgerEntry[],
  latest: TurnLedgerEntry,
  slot: TurnPlan,
  modelOverrides: Partial<Record<ProviderId, string>> | undefined,
): { reopen: TurnSession | null; reason: string | null } {
  if (latest.provider !== slot.provider) {
    return { reopen: null, reason: `the slot now runs on ${slot.provider}, not ${latest.provider}` };
  }
  const support = sessionSupportFor(slot.provider);
  if (support.kind !== "caller-chosen") {
    return { reopen: null, reason: `${slot.provider} has no caller-chosen sessions` };
  }
  // A refused id is not offered again; the newest attempt that carried a usable id is the conversation to carry on.
  // Only the provider's own clear "conversation not found" (recorded as `session_rejected`) marks an id as refused; every other failure leaves it usable.
  const withId = [...attempts]
    .filter((e) => e.state !== "completed" && e.session.id !== null && e.failure_kind !== "session_rejected" && e.provider === slot.provider)
    .sort((a, b) => b.turn_index - a.turn_index)[0];
  if (withId === undefined || withId.session.id === null) {
    const refused = [...attempts].filter((e) => e.failure_kind === "session_rejected" && e.session.id !== null && e.provider === slot.provider).sort((a, b) => b.turn_index - a.turn_index)[0];
    return { reopen: null, reason: refused?.session.id != null ? `${reopenRefusedReason(refused.session.id)}; it is still recorded in the build-turn ledger` : "no session id was recorded for it" };
  }
  // A turn the attempt ended by itself, or one made on another model, starts a new session instead, with the same hand-over note.
  const refused = reopenRefusedBecauseOf(withId, slot, modelOverrides);
  if (refused !== null) return { reopen: null, reason: refused };
  return { reopen: { id: withId.session.id, mode: "reopen" }, reason: null };
}

/** Why a recorded conversation was not reopened when the provider said it could not find it; names the id so it is not lost. */
export function reopenRefusedReason(sessionId: string): string {
  return `the provider could not find the earlier conversation ${sessionId}`;
}

/** The distinct session ids the ledger holds for `slot`'s attempts, oldest first. */
function recordedIdsOf(attempts: readonly TurnLedgerEntry[], slot: TurnPlan): string[] {
  const ids: string[] = [];
  for (const e of [...attempts].sort((a, b) => a.turn_index - b.turn_index)) {
    if (e.provider === slot.provider && e.session.id !== null && !ids.includes(e.session.id)) ids.push(e.session.id);
  }
  return ids;
}

/** Why a turn of a run recorded before OSA kept turn sessions is run in a new session. */
const PRE_LEDGER_CUT_OFF = "the run was recorded before KStack kept turn sessions";

/**
 * Turn plan for a phase with no ledger entries, from its reconciled hand-over records (a run recorded before the turn ledger existed).
 * Returns null when no usable record is found. Read-only.
 *
 * A record is usable when it is a completed, non-draft record of this phase's spec whose turn started on top of the phase boundary and whose
 * work is still on the branch (a continuity-failed attempt was hard-reset away and drops out here). The phase run with the latest
 * `completed_at` is the interrupted one. Its records, in file order, fill the slots from the first as long as each one has the slot's role and
 * continues the one before it; the next slot is the unfinished one, which runs in a new session because no session id was recorded for it.
 */
export async function planTurnResumeFromRecords(input: {
  readonly repoDir: string;
  readonly phase: number;
  readonly specPath: string;
  readonly boundary: string;
  readonly plan: readonly TurnPlan[];
}): Promise<TurnResumeStart | null> {
  const { repoDir, phase, specPath, boundary, plan } = input;
  let runDirs: string[];
  try {
    runDirs = await readdir(repoRelToAbs(repoDir, `${OSA_DIR_NAME}/runs`));
  } catch {
    return null;
  }
  const head = await revParse(repoDir, "HEAD");
  const groups = new Map<string, { nnn: number; record: HandoffRecord }[]>();
  for (const dir of runDirs) {
    let names: string[];
    try {
      names = await readdir(repoRelToAbs(repoDir, `${OSA_DIR_NAME}/runs/${dir}/handoff/${String(phase)}`));
    } catch {
      continue;
    }
    for (const name of names) {
      const m = /^(\d+)-.*\.json$/.exec(name);
      if (m === null) continue;
      let record: HandoffRecord;
      try {
        record = await readHandoffRecord(repoRelToAbs(repoDir, `${OSA_DIR_NAME}/runs/${dir}/handoff/${String(phase)}/${name}`));
      } catch {
        continue;
      }
      if (record.run_id !== dir || record.phase !== phase || record.spec_ref.path !== specPath || record.status !== "completed") continue;
      if (!(await safeIsAncestor(repoDir, boundary, record.repo.head_before))) continue;
      if (!(await safeIsAncestor(repoDir, record.repo.head_after, head))) continue;
      groups.set(dir, [...(groups.get(dir) ?? []), { nnn: Number(m[1]), record }]);
    }
  }
  let phaseRunId: string | null = null;
  let latest = "";
  for (const [dir, found] of groups) {
    const at = found.reduce((max, f) => (f.record.completed_at > max ? f.record.completed_at : max), "");
    if (phaseRunId === null || at > latest) {
      phaseRunId = dir;
      latest = at;
    }
  }
  if (phaseRunId === null) return null;

  const ordered = (groups.get(phaseRunId) ?? []).sort((a, b) => a.nnn - b.nnn);
  const completed: { slotIndex: number; turnIndex: number; record: HandoffRecord }[] = [];
  for (const found of ordered) {
    const slot = plan[completed.length];
    if (slot === undefined || found.record.role !== slot.archetype) break;
    if (completed.length > 0) {
      try {
        if ((await verifyContinuation(repoDir, (completed.at(-1) as { record: HandoffRecord }).record, found.record)).verdict !== "CONTINUED") break;
      } catch {
        break;
      }
    }
    completed.push({ slotIndex: completed.length, turnIndex: found.nnn, record: found.record });
  }

  const unfinished: UnfinishedTurn | null =
    completed.length >= plan.length
      ? null
      : { slotIndex: completed.length, lastAttempt: null, reopen: null, cutOffReason: PRE_LEDGER_CUT_OFF, notReopenedReason: "no session id was recorded for it" };
  const firstSlotHeadBefore = completed[0]?.record.repo.head_before ?? boundary;
  const turnBase = completed.length === 0 ? firstSlotHeadBefore : (completed.at(-1) as { record: HandoffRecord }).record.repo.head_after;
  // No ledger entry exists for this run, so nothing can show that commits since the turn's base are the turn's.
  const cutOff = unfinished !== null ? await assessCutOffWork({ repoDir, base: turnBase, head, attempts: [] }) : null;
  return {
    phase,
    phaseRunId,
    completed,
    unfinished,
    nextTurnIndex: 1 + (await highestHandoffIndex(repoDir, phaseRunId, phase)),
    firstSlotHeadBefore,
    ...(cutOff !== null ? { cutOff } : {}),
  };
}

/** Builds the turn plan of the interrupted phase from the ledger. Returns null when the ledger has no entry for `phase`. Read-only. */
export async function planTurnResumeFromLedger(input: {
  readonly repoDir: string;
  readonly osaRunId: string;
  readonly phase: number;
  readonly plan: readonly TurnPlan[];
  /** The run's per-provider model overrides, so a turn's resuming model is compared the way `runTurn` would run it. */
  readonly modelOverrides?: Partial<Record<ProviderId, string>>;
}): Promise<TurnResumeStart | { readonly refused: string } | null> {
  const { repoDir, phase, plan } = input;
  const ledger = await readTurnLedger(repoDir, input.osaRunId);
  const ofPhase = (ledger?.entries ?? []).filter((e) => e.phase === phase);
  if (ofPhase.length === 0) return null;
  const tagged = ofPhase.find((e) => e.part !== undefined);
  if (tagged !== undefined) {
    return { refused: `The build-turn ledger has turn ${String(tagged.turn_index)} of phase ${String(phase)} that was built as a part (${String(tagged.part)}), so it cannot be carried on as one builder. Nothing was changed.` };
  }

  const newest = [...ofPhase].sort((a, b) => (a.started_at < b.started_at ? 1 : a.started_at > b.started_at ? -1 : b.turn_index - a.turn_index))[0] as TurnLedgerEntry;
  const phaseRunId = newest.phase_run_id;
  return planTurnResumeFromRunEntries({
    repoDir,
    phase,
    phaseRunId,
    entries: ofPhase.filter((e) => e.phase_run_id === phaseRunId),
    plan,
    ...(input.modelOverrides !== undefined ? { modelOverrides: input.modelOverrides } : {}),
  });
}

/**
 * The turn plan of one phase run, from that run's ledger entries (`entries`: every entry of `phaseRunId` in `phase`, and no other). The hand-over
 * records and the branch are read from `repoDir`. This is the planning `planTurnResumeFromLedger` does for the newest run; a part of a parallel phase
 * is planned with it against its own worktree. Read-only.
 */
export async function planTurnResumeFromRunEntries(input: {
  readonly repoDir: string;
  readonly phase: number;
  readonly phaseRunId: string;
  readonly entries: readonly TurnLedgerEntry[];
  readonly plan: readonly TurnPlan[];
  /** The run's per-provider model overrides, so a turn's resuming model is compared the way `runTurn` would run it. */
  readonly modelOverrides?: Partial<Record<ProviderId, string>>;
}): Promise<TurnResumeStart | { readonly refused: string }> {
  const { repoDir, phase, phaseRunId, entries, plan } = input;
  const bySlot = new Map<number, TurnLedgerEntry[]>();
  for (const e of entries) bySlot.set(e.slot_index, [...(bySlot.get(e.slot_index) ?? []), e]);
  for (const list of bySlot.values()) list.sort((a, b) => a.turn_index - b.turn_index);

  const head = await revParse(repoDir, "HEAD");
  const completed: { slotIndex: number; turnIndex: number; record: HandoffRecord }[] = [];
  let unfinishedSlot: number | null = null;
  let unfinishedPurpose: "fix" | "spec_fix" | null = null;
  for (let slotIndex = 0; slotIndex < plan.length; slotIndex++) {
    // A part's conditional second slot is nothing to run unless the record before it ended "blocked" (the run loop's own rule).
    if (plan[slotIndex]?.onlyWhenBlocked === true && completed.at(-1)?.record.status !== "blocked") continue;
    // The bounded fix turn after a failing test run (`purpose: "fix"`) is another attempt of the slot, checked against the slot's own accepted record
    // rather than the previous slot's, so it is set apart: the slot's accepted record is its newest ordinary attempt, and a finished fix turn
    // on top of it becomes the record the next slot carries on from.
    const slotEntries = bySlot.get(slotIndex) ?? [];
    let latest = slotEntries.filter((e) => e.purpose === undefined).at(-1);
    let record = latest !== undefined ? await finishedRecordOf(repoDir, latest, head) : null;
    // A first builder that ended "blocked" is finished for resume too: its unfinished items are the second builder's assignment.
    if (record === null && latest !== undefined && slotIndex === 0 && plan[1]?.archetype === "executor") {
      record = await blockedRecordOf(repoDir, latest, head);
    }
    let finished = record !== null;
    if (finished && completed.length > 0) {
      const previous = (completed.at(-1) as { record: HandoffRecord }).record;
      try {
        finished = (await verifyContinuation(repoDir, previous, record as HandoffRecord)).verdict === "CONTINUED";
      } catch {
        finished = false;
      }
    }
    if (!finished) {
      unfinishedSlot = slotIndex;
      break;
    }
    // A purpose attempt (`fix`, `spec_fix`) is another attempt of the slot, checked against the slot's own accepted record. A finished one on top
    // of it becomes the record the next slot carries on from; an unfinished one is the turn to resume exactly, with the slot's record as its base.
    for (const purpose of ["fix", "spec_fix"] as const) {
      const purposeEntry = slotEntries.find((e) => e.purpose === purpose);
      if (purposeEntry === undefined || record === null) continue;
      const purposeRecord = await finishedRecordOf(repoDir, purposeEntry, head);
      let accepted = false;
      if (purposeRecord !== null) {
        try {
          accepted = (await verifyContinuation(repoDir, record, purposeRecord)).verdict === "CONTINUED";
        } catch {
          accepted = false;
        }
      }
      if (accepted) {
        record = purposeRecord;
        latest = purposeEntry;
        continue;
      }
      if (purposeEntry.state !== "completed") {
        unfinishedPurpose = purpose;
        break;
      }
    }
    completed.push({ slotIndex, turnIndex: (latest as TurnLedgerEntry).turn_index, record: record as HandoffRecord });
    if (unfinishedPurpose !== null) {
      unfinishedSlot = slotIndex;
      break;
    }
  }

  // A conditional slot can have turns only on top of a "blocked" record: otherwise the ledger does not match how the plan runs.
  for (const [slotIndex, planned] of plan.entries()) {
    if (planned.onlyWhenBlocked !== true || !bySlot.has(slotIndex)) continue;
    if (completed.find((c) => c.slotIndex === slotIndex - 1)?.record.status === "blocked") continue;
    return {
      refused:
        `The build-turn ledger has turn ${String(slotIndex + 1)} of phase ${String(phase)}, which runs only after a "blocked" turn ${String(slotIndex)}, but no such blocked record is there, ` +
        "so KStack cannot tell where to carry on. Nothing was changed.",
    };
  }

  if (unfinishedSlot !== null) {
    for (let later = unfinishedSlot + 1; later < plan.length; later++) {
      if (bySlot.get(later)?.at(-1)?.state === "completed") {
        return {
          refused:
            `The build-turn ledger shows turn ${String(later + 1)} of phase ${String(phase)} as completed while turn ${String(unfinishedSlot + 1)} before it did not finish, ` +
            "so KStack cannot tell where to carry on. Nothing was changed.",
        };
      }
    }
  }

  // The slot's first ordinary entry: a fix turn written on the same slot (a light combined review's fix seat is its reviewer's slot) is not the slot's start.
  const slot0First = bySlot.get(0)?.find((e) => e.purpose === undefined);
  const firstSlotHeadBefore = slot0First?.head_before ?? (completed[0]?.record.repo.head_before ?? head);
  const maxLedgerIndex = Math.max(...entries.map((e) => e.turn_index));
  const nextTurnIndex = 1 + Math.max(maxLedgerIndex, await highestHandoffIndex(repoDir, phaseRunId, phase));

  let unfinished: UnfinishedTurn | null = null;
  if (unfinishedSlot !== null) {
    const slot = plan[unfinishedSlot] as TurnPlan;
    const attempts = bySlot.get(unfinishedSlot) ?? [];
    const lastAttempt =
      unfinishedPurpose !== null
        ? (attempts.filter((e) => e.purpose === unfinishedPurpose).at(-1) ?? null)
        : ([...attempts].reverse().find((e) => e.state !== "completed") ?? null);
    if (lastAttempt === null) {
      // Never started, or its only attempts finished but were not accepted (their work is no longer on the branch or failed continuity).
      const hadAttempt = attempts.length > 0;
      unfinished = {
        slotIndex: unfinishedSlot,
        lastAttempt: null,
        reopen: null,
        cutOffReason: hadAttempt ? "its earlier attempt finished but was not accepted by KStack's checks" : cutOffReasonOf(null),
        notReopenedReason: hadAttempt ? "its earlier attempt had already ended" : null,
      };
    } else {
      const { reopen, reason } = reopenFor(attempts, lastAttempt, slot, input.modelOverrides);
      unfinished = {
        slotIndex: unfinishedSlot,
        lastAttempt,
        reopen,
        cutOffReason: cutOffReasonOf(lastAttempt),
        notReopenedReason: reason,
        recordedSessionIds: recordedIdsOf(attempts, slot),
        ...(unfinishedPurpose !== null ? { purpose: unfinishedPurpose } : {}),
      };
    }
  }

  let cutOff: CutOffWork | null = null;
  if (unfinishedSlot !== null) {
    const turnBase = completed.length === 0 ? firstSlotHeadBefore : (completed.at(-1) as { record: HandoffRecord }).record.repo.head_after;
    cutOff = await assessCutOffWork({ repoDir, base: turnBase, head, attempts: bySlot.get(unfinishedSlot) ?? [] });
  }

  return { phase, phaseRunId, completed, unfinished, nextTurnIndex, firstSlotHeadBefore, ...(cutOff !== null ? { cutOff } : {}) };
}
