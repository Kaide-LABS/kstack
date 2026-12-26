// The turn-level resume plan read from the build-turn ledger: which slots finished (record completed, still on the branch, continuity
// CONTINUED), which slot is unfinished, whether its conversation can be reopened, and the fixed resume notes.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import { writeHandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RunConfig } from "../domain/run.ts";
import { InternalError } from "../domain/errors.ts";
import { handoffPath, toRepoRelPosix } from "../util/paths.ts";
import { sha256File } from "../util/hash.ts";
import { initConfiguredRepo, repoTemplate } from "../util/repo-template.test.ts";
import type { TurnPlan } from "./plan.ts";
import type { TurnLedgerEntry } from "./turn-ledger.ts";
import { upsertTurnLedgerEntry } from "./turn-ledger.ts";
import { runDispatch } from "./run-loop.ts";
import type { TurnResumeStart } from "./turn-resume.ts";
import { buildResumeNote, planTurnResumeFromLedger, planTurnResumeFromRecords, resumeNoteKindFor } from "./turn-resume.ts";

const OSA_RUN = "9b2f1c3e-0a4d-4f6e-8c11-5d7a2e9b3f40";
const PRUN = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const PRUN_OLD = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const UUID = "00000000-0000-4000-8000-000000000001";
const SPEC = "PHASE_1_SPEC.md";

const git = (repo: string, ...args: string[]): string => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();

function slot(archetype: "executor" | "reviewer", provider: ProviderId): TurnPlan {
  return { archetype, provider, reviewerReviewedOwnWork: false };
}

const PLAN_CLAUDE: readonly TurnPlan[] = [slot("executor", "codex-cli"), slot("executor", "claude-code"), slot("reviewer", "codex-cli")];

async function commit(repo: string, file: string, text: string): Promise<string> {
  await writeFile(join(repo, file), text, "utf8");
  git(repo, "add", "--", file);
  git(repo, "commit", "-q", "-m", `write ${file}`);
  return git(repo, "rev-parse", "HEAD");
}

interface Fixture {
  readonly repo: string;
  readonly base: string;
  readonly specRef: FileRef;
}

// The starting repository (one initial commit, then the phase spec committed): built with git once, copied for each test.
let preparedBase: { readonly base: string; readonly specRef: FileRef } | undefined;
const specRepo = repoTemplate(async (dir) => {
  await initConfiguredRepo(dir, { email: "osa-test@example.com", name: "osa-test", readme: "# fixture\n" });
  const base = await commit(dir, SPEC, "# phase 1\n");
  preparedBase = { base, specRef: { path: SPEC, sha256: await sha256File(join(dir, SPEC)) } };
});

async function fixture(): Promise<Fixture> {
  const repo = await specRepo.copyToTemp("osa-turn-resume-");
  return { repo, ...(preparedBase as NonNullable<typeof preparedBase>) };
}

function record(f: Fixture, o: { turnIndex: number; role: "executor" | "reviewer"; provider: ProviderId; headBefore: string; headAfter: string; read: readonly FileRef[]; written: readonly FileRef[] }): HandoffRecord {
  return {
    schema_version: 1,
    run_id: PRUN,
    phase: 1,
    turn_index: o.turnIndex,
    role: o.role,
    provider: o.provider,
    model_tier: "high-volume-low-effort",
    started_at: "2026-08-16T10:00:00Z",
    completed_at: "2026-08-16T10:05:00Z",
    repo: { branch: "master", head_before: o.headBefore, head_after: o.headAfter, commits: [o.headAfter] },
    spec_ref: f.specRef,
    artifacts_read: [f.specRef, ...o.read],
    artifacts_written: [...o.written],
    status: "completed",
    work_done: "did work",
    next_steps: [],
    open_questions: [],
    halt: null,
  };
}

let clock = 0;
function entry(f: Fixture, o: Partial<TurnLedgerEntry> & { turn_index: number; slot_index: number; provider: ProviderId }): TurnLedgerEntry {
  clock += 1;
  const archetype = o.archetype ?? (o.slot_index === 2 ? "executor" : "executor");
  return {
    phase: 1,
    phase_run_id: PRUN,
    archetype: o.slot_index === 2 ? "reviewer" : archetype,
    session: { support: "none", id: null, mode: "none" },
    state: "started",
    head_before: f.base,
    commits: [],
    handoff_path: toRepoRelPosix(f.repo, handoffPath(f.repo, o.phase_run_id ?? PRUN, 1, o.turn_index, o.slot_index === 2 ? "reviewer" : "executor", o.provider)),
    failure_kind: null,
    started_at: `2026-08-16T10:${String(clock).padStart(2, "0")}:00.000Z`,
    ended_at: null,
    ...o,
  };
}

/** Slot 0 finished on codex-cli: a.txt committed, its completed record written and its ledger entry completed. */
async function slot0Done(f: Fixture): Promise<{ record: HandoffRecord; head: string; aRef: FileRef }> {
  const head = await commit(f.repo, "a.txt", "a\n");
  const aRef = { path: "a.txt", sha256: await sha256File(join(f.repo, "a.txt")) };
  const rec = record(f, { turnIndex: 0, role: "executor", provider: "codex-cli", headBefore: f.base, headAfter: head, read: [], written: [aRef] });
  await writeHandoffRecord(handoffPath(f.repo, PRUN, 1, 0, "executor", "codex-cli"), rec);
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 0, slot_index: 0, provider: "codex-cli", state: "completed", commits: [head], ended_at: "x" }));
  return { record: rec, head, aRef };
}

/** Slot 1 finished on claude-code after slot 0: b.txt committed; `readA` false makes its record fail the continuity check (C5). */
async function slot1Done(f: Fixture, s0: { head: string; aRef: FileRef }, readA = true): Promise<{ head: string; bRef: FileRef }> {
  const head = await commit(f.repo, "b.txt", "b\n");
  const bRef = { path: "b.txt", sha256: await sha256File(join(f.repo, "b.txt")) };
  const rec = record(f, { turnIndex: 1, role: "executor", provider: "claude-code", headBefore: s0.head, headAfter: head, read: readA ? [s0.aRef] : [], written: [bRef] });
  await writeHandoffRecord(handoffPath(f.repo, PRUN, 1, 1, "executor", "claude-code"), rec);
  await upsertTurnLedgerEntry(
    f.repo,
    OSA_RUN,
    entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "completed", commits: [head], session: { support: "caller-chosen", id: UUID, mode: "create" }, ended_at: "x" }),
  );
  return { head, bRef };
}

function asPlan(result: Awaited<ReturnType<typeof planTurnResumeFromLedger>>): TurnResumeStart {
  assert.ok(result !== null && !("refused" in result), `expected a plan, got ${JSON.stringify(result)}`);
  return result;
}

test("slot 1 stalled with a claude-code session: carry on at slot 1, reopen the recorded id, a cut_off_reopened note naming the stall", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await upsertTurnLedgerEntry(
    f.repo,
    OSA_RUN,
    entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "stopped", failure_kind: "stalled", session: { support: "caller-chosen", id: UUID, mode: "create" }, ended_at: "x" }),
  );
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.equal(plan.phaseRunId, PRUN);
  assert.deepStrictEqual(plan.completed.map((c) => [c.slotIndex, c.turnIndex]), [[0, 0]]);
  assert.deepStrictEqual(plan.completed[0]?.record, s0.record);
  const u = plan.unfinished;
  assert.ok(u !== null);
  assert.equal(u.slotIndex, 1);
  assert.equal(u.lastAttempt?.turn_index, 1);
  assert.deepStrictEqual(u.reopen, { id: UUID, mode: "reopen" });
  assert.equal(u.notReopenedReason, null);
  assert.equal(resumeNoteKindFor(u), "cut_off_reopened");
  const note = buildResumeNote("cut_off_reopened", u);
  assert.match(note, /^RESUME NOTICE: this turn was cut off before it finished \(it stalled\)\. Your earlier conversation has been reopened\./);
  assert.equal(plan.firstSlotHeadBefore, f.base);
  assert.equal(plan.nextTurnIndex, 2);
});

test("slot 0 left started only (a crash): carry on at slot 0 with the 'KStack stopped before the turn finished' reason", { timeout: 20_000 }, async () => {
  const f = await fixture();
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 0, slot_index: 0, provider: "claude-code", session: { support: "caller-chosen", id: UUID, mode: "create" } }));
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: [slot("executor", "claude-code"), slot("executor", "codex-cli"), slot("reviewer", "claude-code")] }));
  assert.deepStrictEqual(plan.completed, []);
  assert.equal(plan.unfinished?.slotIndex, 0);
  assert.equal(plan.unfinished?.lastAttempt?.state, "started");
  assert.match(plan.unfinished?.cutOffReason ?? "", /^KStack stopped before the turn finished/);
  assert.deepStrictEqual(plan.unfinished?.reopen, { id: UUID, mode: "reopen" });
});

test("slot 1 on codex-cli (no caller-chosen sessions): no reopen, a cut_off_new_session note saying why", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 1, slot_index: 1, provider: "codex-cli", head_before: s0.head, state: "failed", failure_kind: "network", ended_at: "x" }));
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: [slot("executor", "codex-cli"), slot("executor", "codex-cli"), slot("reviewer", "codex-cli")] }));
  const u = plan.unfinished;
  assert.ok(u !== null);
  assert.equal(u.reopen, null);
  assert.match(u.notReopenedReason ?? "", /codex-cli has no caller-chosen sessions/);
  assert.equal(u.cutOffReason, "the provider failed (network)");
  assert.equal(resumeNoteKindFor(u), "cut_off_new_session");
  assert.match(buildResumeNote("cut_off_new_session", u), /could not be reopened \(codex-cli has no caller-chosen sessions\), so this is a new session/);
});

test("the slot now runs on a different provider: no reopen", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await upsertTurnLedgerEntry(
    f.repo,
    OSA_RUN,
    entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "stopped", failure_kind: "ceiling", session: { support: "caller-chosen", id: UUID, mode: "create" }, ended_at: "x" }),
  );
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: [slot("executor", "codex-cli"), slot("executor", "opencode-cli"), slot("reviewer", "codex-cli")] }));
  assert.equal(plan.unfinished?.reopen, null);
  assert.match(plan.unfinished?.notReopenedReason ?? "", /now runs on opencode-cli, not claude-code/);
  assert.equal(plan.unfinished?.cutOffReason, "it hit the hard ceiling");
});

test("a refused session id is not offered again", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await upsertTurnLedgerEntry(
    f.repo,
    OSA_RUN,
    entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "failed", failure_kind: "session_rejected", session: { support: "caller-chosen", id: UUID, mode: "reopen" }, ended_at: "x" }),
  );
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.equal(plan.unfinished?.reopen, null);
  assert.match(plan.unfinished?.notReopenedReason ?? "", new RegExp(`the provider could not find the earlier conversation ${UUID}`), "the refused id is named, not lost");
  assert.deepStrictEqual(plan.unfinished?.recordedSessionIds, [UUID], "and it is still held for the turn, so a person can give it again");
});

test("a refused id stays among the turn's recorded ids after the turn fell back to a new session; the new one is what is reopened", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  const NEW = "00000000-0000-4000-8000-000000000002";
  const base = { slot_index: 1, provider: "claude-code" as const, head_before: s0.head, ended_at: "x" };
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { ...base, turn_index: 1, state: "stopped", failure_kind: "stalled", session: { support: "caller-chosen", id: UUID, mode: "create" } }));
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { ...base, turn_index: 2, state: "failed", failure_kind: "session_rejected", session: { support: "caller-chosen", id: UUID, mode: "reopen" } }));
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { ...base, turn_index: 3, state: "stopped", failure_kind: "stalled", session: { support: "caller-chosen", id: NEW, mode: "create" } }));
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.deepStrictEqual(plan.unfinished?.reopen, { id: NEW, mode: "reopen" });
  assert.deepStrictEqual([...(plan.unfinished?.recordedSessionIds ?? [])].sort(), [UUID, NEW].sort());
});

test("only a clear 'conversation not found' marks an id as refused: any other failure leaves it to be reopened", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  for (const failureKind of ["nonzero_exit", "network", "rate_limit", "auth", "stalled", "ceiling", "malformed_output", "cli_missing"]) {
    await upsertTurnLedgerEntry(
      f.repo,
      OSA_RUN,
      entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: failureKind === "stalled" || failureKind === "ceiling" ? "stopped" : "failed", failure_kind: failureKind, session: { support: "caller-chosen", id: UUID, mode: "reopen" }, ended_at: "x" }),
    );
    const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
    assert.deepStrictEqual(plan.unfinished?.reopen, { id: UUID, mode: "reopen" }, failureKind);
  }
});

test("R1: slot 1's completed record is no longer on the branch, so slot 1 is unfinished", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await slot1Done(f, s0);
  git(f.repo, "reset", "-q", "--hard", s0.head);
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.deepStrictEqual(plan.completed.map((c) => c.slotIndex), [0]);
  assert.equal(plan.unfinished?.slotIndex, 1);
  assert.equal(plan.unfinished?.lastAttempt, null);
  assert.equal(plan.unfinished?.reopen, null);
  assert.equal(resumeNoteKindFor(plan.unfinished as NonNullable<TurnResumeStart["unfinished"]>), "cut_off_new_session");
});

test("R1: slot 1 completed but its record fails continuity against slot 0, so slot 1 is unfinished", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await slot1Done(f, s0, false);
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.deepStrictEqual(plan.completed.map((c) => c.slotIndex), [0]);
  assert.equal(plan.unfinished?.slotIndex, 1);
});

test("all three slots completed: nothing unfinished", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  const s1 = await slot1Done(f, s0);
  const head = await commit(f.repo, "PHASE_2_SPEC.md", "# phase 2\n");
  const next = { path: "PHASE_2_SPEC.md", sha256: await sha256File(join(f.repo, "PHASE_2_SPEC.md")) };
  await writeHandoffRecord(handoffPath(f.repo, PRUN, 1, 2, "reviewer", "codex-cli"), record(f, { turnIndex: 2, role: "reviewer", provider: "codex-cli", headBefore: s1.head, headAfter: head, read: [s1.bRef], written: [next] }));
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 2, slot_index: 2, provider: "codex-cli", head_before: s1.head, state: "completed", commits: [head], ended_at: "x" }));
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.equal(plan.unfinished, null);
  assert.deepStrictEqual(plan.completed.map((c) => [c.slotIndex, c.turnIndex]), [[0, 0], [1, 1], [2, 2]]);
  assert.equal(plan.nextTurnIndex, 3);
});

test("slot 2 completed while slot 1 did not finish: refused, naming the inconsistency", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "stopped", failure_kind: "stalled", ended_at: "x" }));
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 2, slot_index: 2, provider: "codex-cli", head_before: s0.head, state: "completed", commits: [s0.head], ended_at: "x" }));
  const result = await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE });
  assert.ok(result !== null && "refused" in result);
  assert.match(result.refused, /turn 3 of phase 1 as completed while turn 2/);
});

test("nextTurnIndex is past both the ledger's indices and the hand-over file prefixes", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "stopped", failure_kind: "stalled", ended_at: "x" }));
  const dir = join(f.repo, ".osa", "runs", PRUN, "handoff", "1");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "004-executor-claude-code.json"), "{}", "utf8");
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.equal(plan.nextTurnIndex, 5);

  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 9, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "stopped", failure_kind: "stalled", ended_at: "x" }));
  const later = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.equal(later.nextTurnIndex, 10);
  assert.equal(later.unfinished?.lastAttempt?.turn_index, 9, "the latest attempt is the one with the highest turn index");
});

test("two phase runs of the same phase: the later one is used", { timeout: 20_000 }, async () => {
  const f = await fixture();
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { phase_run_id: PRUN_OLD, turn_index: 0, slot_index: 0, provider: "codex-cli", state: "failed", failure_kind: "auth", ended_at: "x" }));
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { phase_run_id: PRUN_OLD, turn_index: 7, slot_index: 0, provider: "codex-cli", state: "failed", failure_kind: "auth", ended_at: "x" }));
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 0, slot_index: 0, provider: "codex-cli", state: "stopped", failure_kind: "stalled", ended_at: "x" }));
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.equal(plan.phaseRunId, PRUN);
  assert.equal(plan.nextTurnIndex, 1, "the older run's indices do not count");
  assert.equal(plan.unfinished?.cutOffReason, "it stalled");
});

test("no ledger, or no entry for the phase: null", { timeout: 20_000 }, async () => {
  const f = await fixture();
  assert.equal(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }), null);
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, { ...entry(f, { turn_index: 0, slot_index: 0, provider: "codex-cli" }), phase: 2 });
  assert.equal(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }), null);
});

// ---- runs recorded before the ledger existed: the turn plan is read from the hand-over records alone ----

function asRecordsPlan(result: Awaited<ReturnType<typeof planTurnResumeFromRecords>>): TurnResumeStart {
  assert.ok(result !== null, "expected a plan from the records");
  return result;
}

test("records: slot 0 finished and nothing else: carry on at slot 1 in a new session, with the 'recorded before KStack kept turn sessions' reason", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  const plan = asRecordsPlan(await planTurnResumeFromRecords({ repoDir: f.repo, phase: 1, specPath: SPEC, boundary: f.base, plan: PLAN_CLAUDE }));
  assert.equal(plan.phaseRunId, PRUN);
  assert.deepStrictEqual(plan.completed.map((c) => [c.slotIndex, c.turnIndex]), [[0, 0]]);
  assert.deepStrictEqual(plan.completed[0]?.record, s0.record);
  const u = plan.unfinished;
  assert.ok(u !== null);
  assert.equal(u.slotIndex, 1);
  assert.equal(u.lastAttempt, null);
  assert.equal(u.reopen, null);
  assert.equal(u.cutOffReason, "the run was recorded before KStack kept turn sessions");
  assert.equal(u.notReopenedReason, "no session id was recorded for it");
  assert.equal(resumeNoteKindFor(u), "cut_off_new_session");
  assert.match(buildResumeNote("cut_off_new_session", u), /could not be reopened \(no session id was recorded for it\), so this is a new session/);
  assert.equal(plan.firstSlotHeadBefore, f.base);
  assert.equal(plan.nextTurnIndex, 1);
});

test("records: no usable record for the phase: null (the phase-level path then runs)", { timeout: 20_000 }, async () => {
  const f = await fixture();
  assert.equal(await planTurnResumeFromRecords({ repoDir: f.repo, phase: 1, specPath: SPEC, boundary: f.base, plan: PLAN_CLAUDE }), null);
  const s0 = await slot0Done(f);
  git(f.repo, "reset", "-q", "--hard", f.base);
  assert.equal(
    await planTurnResumeFromRecords({ repoDir: f.repo, phase: 1, specPath: SPEC, boundary: f.base, plan: PLAN_CLAUDE }),
    null,
    `a record whose work (${s0.head.slice(0, 7)}) is no longer on the branch is not used`,
  );
});

test("records: a record of another spec, or one that began before the phase boundary, is not used", { timeout: 20_000 }, async () => {
  const f = await fixture();
  await slot0Done(f);
  assert.equal(await planTurnResumeFromRecords({ repoDir: f.repo, phase: 1, specPath: "other/PHASE_1_SPEC.md", boundary: f.base, plan: PLAN_CLAUDE }), null);
  const later = git(f.repo, "rev-parse", "HEAD");
  assert.equal(await planTurnResumeFromRecords({ repoDir: f.repo, phase: 1, specPath: SPEC, boundary: later, plan: PLAN_CLAUDE }), null, "the record's turn began before this boundary");
});

test("records: the second record must have its slot's role and continue the first; the first mismatch ends the finished turns", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await slot1Done(f, s0, false);
  const plan = asRecordsPlan(await planTurnResumeFromRecords({ repoDir: f.repo, phase: 1, specPath: SPEC, boundary: f.base, plan: PLAN_CLAUDE }));
  assert.deepStrictEqual(plan.completed.map((c) => c.slotIndex), [0], "slot 1's record fails continuity (C5), so slot 1 is unfinished");
  assert.equal(plan.unfinished?.slotIndex, 1);
  assert.equal(plan.nextTurnIndex, 2, "past the hand-over file that was not accepted");
});

test("records: every slot finished: nothing unfinished; two phase runs: the one that finished last is used", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  const s1 = await slot1Done(f, s0);
  const head = await commit(f.repo, "PHASE_2_SPEC.md", "# phase 2\n");
  const next = { path: "PHASE_2_SPEC.md", sha256: await sha256File(join(f.repo, "PHASE_2_SPEC.md")) };
  await writeHandoffRecord(handoffPath(f.repo, PRUN, 1, 2, "reviewer", "codex-cli"), record(f, { turnIndex: 2, role: "reviewer", provider: "codex-cli", headBefore: s1.head, headAfter: head, read: [s1.bRef], written: [next] }));
  const all = asRecordsPlan(await planTurnResumeFromRecords({ repoDir: f.repo, phase: 1, specPath: SPEC, boundary: f.base, plan: PLAN_CLAUDE }));
  assert.equal(all.unfinished, null);
  assert.deepStrictEqual(all.completed.map((c) => c.slotIndex), [0, 1, 2]);
  assert.equal(all.nextTurnIndex, 3);

  // An earlier run of the same phase (its record completed before) loses to the later one.
  const old = { ...(all.completed[0]?.record as HandoffRecord), run_id: PRUN_OLD, completed_at: "2026-08-15T10:00:00Z" };
  await writeHandoffRecord(handoffPath(f.repo, PRUN_OLD, 1, 0, "executor", "codex-cli"), old);
  const again = asRecordsPlan(await planTurnResumeFromRecords({ repoDir: f.repo, phase: 1, specPath: SPEC, boundary: f.base, plan: PLAN_CLAUDE }));
  assert.equal(again.phaseRunId, PRUN);
});

test("a stopped fix attempt on slot 1: slot 1 is the unfinished turn, resumed as the fix with its base at slot 1's record", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  const s1 = await slot1Done(f, s0);
  const fixHead = await commit(f.repo, "fix.txt", "fixed\n");
  await upsertTurnLedgerEntry(
    f.repo,
    OSA_RUN,
    entry(f, { turn_index: 2, slot_index: 1, provider: "claude-code", head_before: s1.head, head_after: fixHead, state: "stopped", failure_kind: "stalled", commits: [fixHead], purpose: "fix", ended_at: "x" }),
  );
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.deepStrictEqual(plan.completed.map((c) => c.slotIndex), [0, 1]);
  assert.equal(plan.unfinished?.slotIndex, 1);
  assert.equal(plan.unfinished?.purpose, "fix");
  assert.equal(plan.unfinished?.lastAttempt?.turn_index, 2);
  assert.equal(plan.cutOff?.base, s1.head);
  assert.deepStrictEqual(plan.cutOff?.unproven, []);
  assert.equal(plan.nextTurnIndex, 3);
});

test("a finished spec_fix attempt on the reviewer slot is the record the reviewer slot carries on from", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  const s1 = await slot1Done(f, s0);
  const reviewHead = await commit(f.repo, "PHASE_2_SPEC.md", "# phase 2 v1\n");
  const oldRef = { path: "PHASE_2_SPEC.md", sha256: await sha256File(join(f.repo, "PHASE_2_SPEC.md")) };
  await writeHandoffRecord(handoffPath(f.repo, PRUN, 1, 2, "reviewer", "codex-cli"), record(f, { turnIndex: 2, role: "reviewer", provider: "codex-cli", headBefore: s1.head, headAfter: reviewHead, read: [s1.bRef], written: [oldRef] }));
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 2, slot_index: 2, provider: "codex-cli", head_before: s1.head, head_after: reviewHead, state: "completed", commits: [reviewHead], ended_at: "x" }));
  const fixHead = await commit(f.repo, "PHASE_2_SPEC.md", "# phase 2 v2\n");
  const newRef = { path: "PHASE_2_SPEC.md", sha256: await sha256File(join(f.repo, "PHASE_2_SPEC.md")) };
  await writeHandoffRecord(handoffPath(f.repo, PRUN, 1, 3, "reviewer", "codex-cli"), record(f, { turnIndex: 3, role: "reviewer", provider: "codex-cli", headBefore: reviewHead, headAfter: fixHead, read: [oldRef], written: [newRef] }));
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 3, slot_index: 2, provider: "codex-cli", head_before: reviewHead, head_after: fixHead, state: "completed", commits: [fixHead], purpose: "spec_fix", ended_at: "x" }));
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.equal(plan.unfinished, null);
  assert.deepStrictEqual(plan.completed.map((c) => [c.slotIndex, c.turnIndex]), [[0, 0], [1, 1], [2, 3]]);
});

test("a stopped spec_fix attempt on the reviewer slot: the reviewer slot is unfinished as that attempt, based at the reviewer's record", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  const s1 = await slot1Done(f, s0);
  const reviewHead = await commit(f.repo, "PHASE_2_SPEC.md", "# phase 2 v1\n");
  const oldRef = { path: "PHASE_2_SPEC.md", sha256: await sha256File(join(f.repo, "PHASE_2_SPEC.md")) };
  await writeHandoffRecord(handoffPath(f.repo, PRUN, 1, 2, "reviewer", "codex-cli"), record(f, { turnIndex: 2, role: "reviewer", provider: "codex-cli", headBefore: s1.head, headAfter: reviewHead, read: [s1.bRef], written: [oldRef] }));
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 2, slot_index: 2, provider: "codex-cli", head_before: s1.head, head_after: reviewHead, state: "completed", commits: [reviewHead], ended_at: "x" }));
  const fixHead = await commit(f.repo, "PHASE_2_SPEC.md", "# phase 2 v2\n");
  await upsertTurnLedgerEntry(
    f.repo,
    OSA_RUN,
    entry(f, { turn_index: 3, slot_index: 2, provider: "codex-cli", head_before: reviewHead, head_after: fixHead, state: "stopped", failure_kind: "stalled", commits: [fixHead], purpose: "spec_fix", ended_at: "x" }),
  );
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.equal(plan.unfinished?.slotIndex, 2);
  assert.equal(plan.unfinished?.purpose, "spec_fix");
  assert.deepStrictEqual(plan.completed.map((c) => [c.slotIndex, c.turnIndex]), [[0, 0], [1, 1], [2, 2]]);
  assert.equal(plan.cutOff?.base, reviewHead);
  assert.deepStrictEqual(plan.cutOff?.unproven, []);
});

test("J1: a turn that ended blocked on its own is not reopened: a new session, with the same hand-over note", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await upsertTurnLedgerEntry(
    f.repo,
    OSA_RUN,
    entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "failed", failure_kind: "blocked", model: null, session: { support: "caller-chosen", id: UUID, mode: "create" }, ended_at: "x" }),
  );
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  const u = plan.unfinished;
  assert.ok(u !== null);
  assert.equal(u.reopen, null);
  assert.match(u.notReopenedReason ?? "", /ended by itself, as blocked/);
  assert.equal(resumeNoteKindFor(u), "cut_off_new_session");
});

test("J1: a turn that ended halted on its own is not reopened either", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await upsertTurnLedgerEntry(
    f.repo,
    OSA_RUN,
    entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "failed", failure_kind: "halted", model: null, session: { support: "caller-chosen", id: UUID, mode: "create" }, ended_at: "x" }),
  );
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.equal(plan.unfinished?.reopen, null);
  assert.match(plan.unfinished?.notReopenedReason ?? "", /ended by itself, as halted/);
});

test("J1: a conversation made on another model than the one now resuming it is not reopened", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await upsertTurnLedgerEntry(
    f.repo,
    OSA_RUN,
    entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "stopped", failure_kind: "stalled", model: "opus", session: { support: "caller-chosen", id: UUID, mode: "create" }, ended_at: "x" }),
  );
  const planOnSonnet: TurnPlan[] = [slot("executor", "codex-cli"), { archetype: "executor", provider: "claude-code", model: "sonnet", reviewerReviewedOwnWork: false }, slot("reviewer", "codex-cli")];
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: planOnSonnet }));
  assert.equal(plan.unfinished?.reopen, null);
  assert.match(plan.unfinished?.notReopenedReason ?? "", /it ran on model opus, not sonnet/);
});

test("J1: a true cut-off on the same provider and model is reopened: no context size is recorded, so none is refused for it", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await upsertTurnLedgerEntry(
    f.repo,
    OSA_RUN,
    entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "stopped", failure_kind: "stalled", model: null, session: { support: "caller-chosen", id: UUID, mode: "create" }, ended_at: "x" }),
  );
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.deepStrictEqual(plan.unfinished?.reopen, { id: UUID, mode: "reopen" });
  assert.equal(plan.unfinished?.notReopenedReason, null);
});

test("J1: a same-model cut-off is reopened when the resuming slot names that model", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await upsertTurnLedgerEntry(
    f.repo,
    OSA_RUN,
    entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "stopped", failure_kind: "stalled", model: "sonnet", session: { support: "caller-chosen", id: UUID, mode: "create" }, ended_at: "x" }),
  );
  const planOnSonnet: TurnPlan[] = [slot("executor", "codex-cli"), { archetype: "executor", provider: "claude-code", model: "sonnet", reviewerReviewedOwnWork: false }, slot("reviewer", "codex-cli")];
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: planOnSonnet }));
  assert.deepStrictEqual(plan.unfinished?.reopen, { id: UUID, mode: "reopen" });
});

test("J1: a cut-off entry written before the model field existed is not treated as another model: it is reopened on the same provider", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await upsertTurnLedgerEntry(
    f.repo,
    OSA_RUN,
    entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "stopped", failure_kind: "stalled", session: { support: "caller-chosen", id: UUID, mode: "create" }, ended_at: "x" }),
  );
  const planOnSonnet: TurnPlan[] = [slot("executor", "codex-cli"), { archetype: "executor", provider: "claude-code", model: "sonnet", reviewerReviewedOwnWork: false }, slot("reviewer", "codex-cli")];
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: planOnSonnet }));
  assert.deepStrictEqual(plan.unfinished?.reopen, { id: UUID, mode: "reopen" });
});

test("J2: a first builder that ended blocked is finished for resume: the second builder is the unfinished turn, and nothing is refused", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const head = await commit(f.repo, "a.txt", "a\n");
  const aRef = { path: "a.txt", sha256: await sha256File(join(f.repo, "a.txt")) };
  const blocked = { ...record(f, { turnIndex: 0, role: "executor", provider: "codex-cli", headBefore: f.base, headAfter: head, read: [], written: [aRef] }), status: "blocked" as const, next_steps: ["finish the carried-over fix"] };
  await writeHandoffRecord(handoffPath(f.repo, PRUN, 1, 0, "executor", "codex-cli"), blocked);
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 0, slot_index: 0, provider: "codex-cli", state: "failed", failure_kind: "blocked", commits: [head], head_after: head, ended_at: "x" }));
  const plan = asPlan(await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE }));
  assert.deepStrictEqual(plan.completed.map((c) => [c.slotIndex, c.record.status]), [[0, "blocked"]]);
  assert.equal(plan.unfinished?.slotIndex, 1);
  assert.equal(plan.unfinished?.lastAttempt, null);
  assert.equal(plan.unfinished?.reopen, null);
  assert.equal(resumeNoteKindFor(plan.unfinished as NonNullable<TurnResumeStart["unfinished"]>), null);
});

test("an entry of the phase tagged with a part refuses the sequential plan, so a part's turn is never resumed as one builder's", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const s0 = await slot0Done(f);
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, { ...entry(f, { turn_index: 1, slot_index: 1, provider: "claude-code", head_before: s0.head, state: "stopped", failure_kind: "stalled", ended_at: "x" }), part: "p1-a" });
  const result = await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN_CLAUDE });
  assert.ok(result !== null && "refused" in result);
  assert.match(result.refused, /built as a part \(p1-a\), so it cannot be carried on as one builder\. Nothing was changed\.$/);
});

test("resuming a reviewer_only run without a combine seed is refused before any turn runs", { timeout: 20_000 }, async () => {
  const f = await fixture();
  let calls = 0;
  const config: RunConfig = {
    run_id: PRUN,
    repo_dir: f.repo,
    executor_providers: ["claude-code", "codex-cli"],
    reviewer_provider: null,
    turn_timeout_ms: 60_000,
    phase: 1,
    spec_path: SPEC,
    baby_prd_path: "baby_prd.md",
    context_path: "context.md",
    is_final_phase: false,
    chat_log_gitignored: true,
    reviewer_only: true,
  };
  const resume: TurnResumeStart = {
    phase: 1,
    phaseRunId: PRUN,
    completed: [],
    unfinished: { slotIndex: 0, lastAttempt: null, reopen: null, cutOffReason: "the run stopped", notReopenedReason: null },
    nextTurnIndex: 0,
    firstSlotHeadBefore: "0".repeat(40),
  };
  await assert.rejects(
    runDispatch(config, {
      turnResume: resume,
      preflightFn: async () => ({
        node: { found: true, version: "24.15.0", inRange: true },
        git: { found: true, version: "2.54.0", inRange: true },
        providers: [],
        ok: true,
        problems: [],
      }),
      runProcessFn: async () => {
        calls += 1;
        return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
      },
    }),
    InternalError,
  );
  assert.equal(calls, 0);
});

test("light combined review: a fix entry written before the reviewer's first attempt is not taken as the reviewer's first entry", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const reviewed = await commit(f.repo, "c.txt", "c\n");
  await upsertTurnLedgerEntry(
    f.repo,
    OSA_RUN,
    entry(f, { turn_index: 0, slot_index: 0, provider: "codex-cli", purpose: "fix", state: "completed", commits: [reviewed], ended_at: "x" }),
  );
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entry(f, { turn_index: 1, slot_index: 0, provider: "claude-code", archetype: "reviewer", head_before: reviewed }));
  const result = await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: [slot("reviewer", "claude-code")] });
  if (result === null || "refused" in result) throw new Error(`expected a plan, got ${JSON.stringify(result)}`);
  assert.equal(result.firstSlotHeadBefore, reviewed, "the reviewer's own first entry starts at the merge, not at the fix's base");
  assert.equal(result.unfinished?.slotIndex, 0);
});
