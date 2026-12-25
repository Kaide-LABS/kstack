// Resume planning for a phase built as parts (SW5 build plan, step 3): each part is planned from its own ledger entries, in its own worktree, on its
// own branch. A finished part is reused, a cut-off part reopens at its exact turn, and a part whose position cannot be proven refuses the whole run.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import { writeHandoffRecord } from "../domain/relay.ts";
import type { ProviderId } from "../domain/run.ts";
import { sha256File } from "../util/hash.ts";
import { buildTurnsPath, handoffPath, partsIndexPath, toRepoRelPosix } from "../util/paths.ts";
import { initConfiguredRepo, repoTemplate } from "../util/repo-template.test.ts";
import type { PartLetter, PartsIndexEntry, PartState } from "./parts-index.ts";
import { PART_LETTERS, partName, upsertPart } from "./parts-index.ts";
import type { TurnPlan } from "./plan.ts";
import type { TurnLedgerEntry } from "./turn-ledger.ts";
import { readTurnLedger, upsertTurnLedgerEntry } from "./turn-ledger.ts";
import type { PartResume, PartsResumePlan, PartsResumeInput } from "./turn-resume-parts.ts";
import { planPartsResume } from "./turn-resume-parts.ts";
import { planTurnResumeFromLedger } from "./turn-resume.ts";

const OSA_RUN = "9b2f1c3e-0a4d-4f6e-8c11-5d7a2e9b3f40";
const SEQ_RUN = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const PART_RUNS = [
  "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "1d4e5f60-7a8b-4c9d-8e0f-123456789abc",
  "2e5f6071-8b9c-4dae-9f01-23456789abcd",
  "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d",
];
const UUID = "00000000-0000-4000-8000-000000000001";
const SPEC = "PHASE_1_SPEC.md";
const REOPENABLE = { support: "caller-chosen" as const, id: UUID, mode: "create" as const };

/** Two builder slots, both on claude-code (a session can be reopened there). A part has builder slots only. */
const PLAN: readonly TurnPlan[] = [
  { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
  { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
];

const git = (dir: string, ...args: string[]): string => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

interface Fixture {
  readonly repo: string;
  readonly root: string;
  readonly base: string;
  readonly specRef: FileRef;
}

/** A lane is one builder's line of turns: the main folder for a sequential phase, or a part's worktree. */
interface Lane {
  readonly dir: string;
  readonly runId: string;
  readonly name?: string;
  readonly branch?: string;
}

interface Done {
  readonly head: string;
  readonly ref: FileRef;
}

let preparedBase: { readonly base: string; readonly specRef: FileRef } | undefined;
const specRepo = repoTemplate(async (dir) => {
  await initConfiguredRepo(dir, { email: "osa-test@example.com", name: "osa-test", readme: "# fixture\n" });
  await writeFile(join(dir, SPEC), "# phase 1\n", "utf8");
  git(dir, "add", "--", SPEC);
  git(dir, "commit", "-q", "-m", "spec");
  preparedBase = { base: git(dir, "rev-parse", "HEAD"), specRef: { path: SPEC, sha256: await sha256File(join(dir, SPEC)) } };
});

async function fixture(): Promise<Fixture> {
  const repo = await specRepo.copyToTemp("osa-turn-resume-parts-");
  const root = await mkdtemp(join(tmpdir(), "osa-parts-wt-"));
  return { repo, root, ...(preparedBase as NonNullable<typeof preparedBase>) };
}

/** Adds part `index` (0 = A) as a worktree on its own branch, from the phase boundary, without recording it in parts.json. */
async function addLane(f: Fixture, index: number): Promise<Lane> {
  const name = partName(1, PART_LETTERS[index] as PartLetter);
  const dir = join(f.root, name);
  const branch = `osa/9b2f1c3e/part-${name}`;
  git(f.repo, "worktree", "add", "-q", "-b", branch, dir, f.base);
  return { dir, runId: PART_RUNS[index] as string, name, branch };
}

function partEntry(lane: Lane, state: PartState): PartsIndexEntry {
  const name = lane.name as string;
  return { phase: 1, part: name.slice(-1).toUpperCase() as PartLetter, name, phase_run_id: lane.runId, state, updated_at: "2026-08-16T10:00:00.000Z" };
}

/** Adds part `index` and records it in parts.json as pending, as the run does before the part starts. */
async function addPart(f: Fixture, index: number): Promise<Lane> {
  const lane = await addLane(f, index);
  await upsertPart(f.repo, OSA_RUN, partEntry(lane, "pending"));
  return lane;
}

/** A part's turns are written to its own worktree's ledger; its first write marks it running in parts.json, as the run does. */
async function writeEntry(f: Fixture, lane: Lane, entry: TurnLedgerEntry): Promise<void> {
  await upsertTurnLedgerEntry(lane.dir, OSA_RUN, entry);
  if (lane.name !== undefined) await upsertPart(f.repo, OSA_RUN, partEntry(lane, "running"));
}

async function commitIn(dir: string, file: string): Promise<string> {
  await writeFile(join(dir, file), `${file}\n`, "utf8");
  git(dir, "add", "--", file);
  git(dir, "commit", "-q", "-m", `write ${file}`);
  return git(dir, "rev-parse", "HEAD");
}

function recordOf(
  f: Fixture,
  lane: Lane,
  o: { readonly turn: number; readonly provider: ProviderId; readonly headBefore: string; readonly headAfter: string; readonly read: readonly FileRef[]; readonly written: readonly FileRef[] },
): HandoffRecord {
  return {
    schema_version: 1,
    run_id: lane.runId,
    phase: 1,
    turn_index: o.turn,
    role: "executor",
    provider: o.provider,
    model_tier: "high-volume-low-effort",
    started_at: "2026-08-16T10:00:00Z",
    completed_at: "2026-08-16T10:05:00Z",
    repo: { branch: lane.branch ?? "master", head_before: o.headBefore, head_after: o.headAfter, commits: [o.headAfter] },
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

interface TurnOpts {
  readonly turn: number;
  readonly slot: number;
  readonly provider?: ProviderId;
  readonly headBefore: string;
  readonly state: TurnLedgerEntry["state"];
  readonly headAfter?: string;
  readonly commits?: readonly string[];
  readonly failureKind?: string;
  readonly session?: TurnLedgerEntry["session"];
}

function entryOf(lane: Lane, o: TurnOpts): TurnLedgerEntry {
  const provider = o.provider ?? "claude-code";
  return {
    phase: 1,
    phase_run_id: lane.runId,
    ...(lane.name !== undefined ? { part: lane.name } : {}),
    turn_index: o.turn,
    slot_index: o.slot,
    archetype: "executor",
    provider,
    session: o.session ?? { support: "none", id: null, mode: "none" },
    state: o.state,
    head_before: o.headBefore,
    ...(o.headAfter !== undefined ? { head_after: o.headAfter } : {}),
    commits: [...(o.commits ?? [])],
    handoff_path: toRepoRelPosix(lane.dir, handoffPath(lane.dir, lane.runId, 1, o.turn, "executor", provider)),
    failure_kind: o.failureKind ?? null,
    started_at: "2026-08-16T10:00:00.000Z",
    ended_at: o.state === "started" ? null : "2026-08-16T10:06:00.000Z",
  };
}

/** A turn that finished: its work is committed, its record written and its ledger entry completed. */
async function finishTurn(f: Fixture, lane: Lane, o: { turn: number; slot: number; headBefore: string; file: string; read?: readonly FileRef[] }): Promise<Done> {
  const head = await commitIn(lane.dir, o.file);
  const ref: FileRef = { path: o.file, sha256: await sha256File(join(lane.dir, o.file)) };
  await writeHandoffRecord(
    handoffPath(lane.dir, lane.runId, 1, o.turn, "executor", "claude-code"),
    recordOf(f, lane, { turn: o.turn, provider: "claude-code", headBefore: o.headBefore, headAfter: head, read: o.read ?? [], written: [ref] }),
  );
  await writeEntry(f, lane, entryOf(lane, { ...o, state: "completed", headAfter: head, commits: [head] }));
  return { head, ref };
}

/** A turn OSA stopped (a stall) after it committed `file`, or with no commit when `file` is absent. */
async function stallTurn(f: Fixture, lane: Lane, o: { turn: number; slot: number; headBefore: string; file?: string }): Promise<string> {
  const head = o.file !== undefined ? await commitIn(lane.dir, o.file) : o.headBefore;
  await writeEntry(f, lane, entryOf(lane, { ...o, state: "stopped", failureKind: "stalled", headAfter: head, commits: o.file !== undefined ? [head] : [], session: REOPENABLE }));
  return head;
}

/** A turn OSA never saw end: only its `started` entry exists (a crash or a restart). */
async function startTurn(f: Fixture, lane: Lane, o: { turn: number; slot: number; headBefore: string }): Promise<void> {
  await writeEntry(f, lane, entryOf(lane, { ...o, state: "started", session: REOPENABLE }));
}

function planParts(f: Fixture, lanes: readonly Lane[]): Promise<PartsResumePlan> {
  const input: PartsResumeInput = {
    repoDir: f.repo,
    osaRunId: OSA_RUN,
    phase: 1,
    parts: lanes.map((lane) => ({ name: lane.name as string, phaseRunId: lane.runId, branch: lane.branch as string, worktreeDir: lane.dir, boundary: f.base, plan: PLAN })),
  };
  return planPartsResume(input);
}

function asParts(result: PartsResumePlan): readonly PartResume[] {
  assert.ok(!("refused" in result), `expected a plan, got a refusal: ${"refused" in result ? result.refused : ""}`);
  return result.parts;
}

function refusedBy(result: PartsResumePlan): string {
  assert.ok("refused" in result, `expected a refusal, got ${JSON.stringify(result)}`);
  return result.refused;
}

async function fileOrAbsent(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "absent";
  }
}

/** What a refused run must leave exactly as it was: every folder's ledger, parts.json, and the HEAD and branch of every folder. */
async function snapshot(f: Fixture, lanes: readonly Lane[]): Promise<string> {
  const dirs = [f.repo, ...lanes.map((l) => l.dir)];
  const ledgers = await Promise.all(dirs.map((dir) => fileOrAbsent(buildTurnsPath(dir, OSA_RUN))));
  const heads = dirs.map((dir) => `${dir}=${git(dir, "rev-parse", "HEAD")}@${git(dir, "rev-parse", "--abbrev-ref", "HEAD")}`);
  return JSON.stringify({ ledgers, index: await fileOrAbsent(partsIndexPath(f.repo, OSA_RUN)), heads });
}

test("the ledger takes an optional part field: a part name is kept, a name that is not p<phase>-<letter> is refused", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entryOf(a, { turn: 0, slot: 0, headBefore: f.base, state: "started" }));
  const ledger = await readTurnLedger(f.repo, OSA_RUN);
  assert.equal(ledger?.entries[0]?.part, "p1-a");
  await assert.rejects(upsertTurnLedgerEntry(f.repo, OSA_RUN, { ...entryOf(a, { turn: 1, slot: 0, headBefore: f.base, state: "started" }), part: "A" }));
});

test("old ledger (no part field) reads and plans exactly as before", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const lane: Lane = { dir: f.repo, runId: SEQ_RUN };
  const done = await finishTurn(f, lane, { turn: 0, slot: 0, headBefore: f.base, file: "a.txt" });
  await stallTurn(f, lane, { turn: 1, slot: 1, headBefore: done.head });
  const text = await readFile(buildTurnsPath(f.repo, OSA_RUN), "utf8");
  assert.ok(!text.includes('"part"'), "a sequential entry is written without the field");
  const ledger = await readTurnLedger(f.repo, OSA_RUN);
  assert.ok(ledger?.entries.every((e) => e.part === undefined));
  const plan = await planTurnResumeFromLedger({ repoDir: f.repo, osaRunId: OSA_RUN, phase: 1, plan: PLAN });
  assert.ok(plan !== null && !("refused" in plan));
  assert.equal(plan.phaseRunId, SEQ_RUN);
  assert.deepStrictEqual(plan.completed.map((c) => [c.slotIndex, c.turnIndex]), [[0, 0]]);
  assert.equal(plan.unfinished?.slotIndex, 1);
  assert.deepStrictEqual(plan.unfinished?.reopen, { id: UUID, mode: "reopen" });
  assert.equal(plan.unfinished?.cutOffReason, "it stalled");
  assert.equal(plan.nextTurnIndex, 2);
});

test("two parts, one finished and one cut off: the finished part is reused, only the cut-off part reopens at its exact turn", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  const a0 = await finishTurn(f, a, { turn: 0, slot: 0, headBefore: f.base, file: "a0.txt" });
  await finishTurn(f, a, { turn: 1, slot: 1, headBefore: a0.head, file: "a1.txt", read: [a0.ref] });
  const b0 = await finishTurn(f, b, { turn: 0, slot: 0, headBefore: f.base, file: "b0.txt" });
  await stallTurn(f, b, { turn: 1, slot: 1, headBefore: b0.head });

  const [pa, pb] = asParts(await planParts(f, [a, b]));
  assert.equal(pa?.name, "p1-a");
  assert.equal(pa?.plan.unfinished, null, "A is finished: nothing to run");
  assert.deepStrictEqual(pa?.plan.completed.map((c) => [c.slotIndex, c.turnIndex]), [[0, 0], [1, 1]]);
  assert.equal(pb?.name, "p1-b");
  assert.equal(pb?.plan.unfinished?.slotIndex, 1);
  assert.equal(pb?.plan.unfinished?.lastAttempt?.turn_index, 1);
  assert.deepStrictEqual(pb?.plan.unfinished?.reopen, { id: UUID, mode: "reopen" });
  assert.deepStrictEqual(pb?.plan.completed.map((c) => [c.slotIndex, c.turnIndex]), [[0, 0]]);
  assert.equal(pb?.plan.nextTurnIndex, 2);
  assert.equal(pb?.plan.phaseRunId, b.runId, "each part is planned under its own phase run id");
  assert.equal(pb?.branch, b.branch);
  assert.equal(pb?.worktreeDir, b.dir);
  assert.equal(pa?.plan.firstSlotHeadBefore, f.base);
  assert.equal(pb?.plan.firstSlotHeadBefore, f.base);
});

test("both parts cut off: each reopens at its own turn; a part that committed proves its commits, one that did not has none", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  const a0 = await finishTurn(f, a, { turn: 0, slot: 0, headBefore: f.base, file: "a0.txt" });
  await stallTurn(f, a, { turn: 1, slot: 1, headBefore: a0.head, file: "a1.txt" });
  await startTurn(f, b, { turn: 0, slot: 0, headBefore: f.base });

  const [pa, pb] = asParts(await planParts(f, [a, b]));
  assert.equal(pa?.plan.unfinished?.slotIndex, 1);
  assert.equal(pa?.plan.unfinished?.lastAttempt?.turn_index, 1);
  assert.deepStrictEqual(pa?.plan.unfinished?.reopen, { id: UUID, mode: "reopen" });
  assert.deepStrictEqual(pa?.plan.cutOff?.unproven, [], "the commit is proven by the stop that recorded it");
  assert.equal(pb?.plan.unfinished?.slotIndex, 0);
  assert.equal(pb?.plan.unfinished?.lastAttempt?.state, "started");
  assert.deepStrictEqual(pb?.plan.unfinished?.reopen, { id: UUID, mode: "reopen" });
  assert.equal(pb?.plan.cutOff, undefined, "B made no commit");
  assert.equal(pb?.plan.nextTurnIndex, 1);
});

test("a part on another branch than its own refuses the whole run and changes nothing", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  const a0 = await finishTurn(f, a, { turn: 0, slot: 0, headBefore: f.base, file: "a0.txt" });
  await finishTurn(f, a, { turn: 1, slot: 1, headBefore: a0.head, file: "a1.txt", read: [a0.ref] });
  const b0 = await finishTurn(f, b, { turn: 0, slot: 0, headBefore: f.base, file: "b0.txt" });
  await stallTurn(f, b, { turn: 1, slot: 1, headBefore: b0.head });
  git(b.dir, "checkout", "-q", "-b", "elsewhere");
  const before = await snapshot(f, [a, b]);

  const reason = refusedBy(await planParts(f, [a, b]));
  assert.match(reason, /Part p1-b .*elsewhere/);
  assert.equal(await snapshot(f, [a, b]), before, "nothing was changed");
});

test("a part whose first turn did not start at the phase boundary refuses the whole run", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  const a0 = await finishTurn(f, a, { turn: 0, slot: 0, headBefore: f.base, file: "a0.txt" });
  await finishTurn(f, a, { turn: 1, slot: 1, headBefore: a0.head, file: "a1.txt", read: [a0.ref] });
  await startTurn(f, b, { turn: 0, slot: 0, headBefore: a0.head });
  const before = await snapshot(f, [a, b]);

  assert.match(refusedBy(await planParts(f, [a, b])), /Part p1-b .*phase boundary/);
  assert.equal(await snapshot(f, [a, b]), before, "nothing was changed");
});

test("a part with commits the ledger does not account for refuses the whole run, whether it is cut off or finished", { timeout: 60_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  const a0 = await finishTurn(f, a, { turn: 0, slot: 0, headBefore: f.base, file: "a0.txt" });
  await finishTurn(f, a, { turn: 1, slot: 1, headBefore: a0.head, file: "a1.txt", read: [a0.ref] });
  await finishTurn(f, b, { turn: 0, slot: 0, headBefore: f.base, file: "b0.txt" });
  await commitIn(b.dir, "by-hand.txt");
  const before = await snapshot(f, [a, b]);
  assert.match(refusedBy(await planParts(f, [a, b])), /p1-b.*not in the ledger/);
  assert.equal(await snapshot(f, [a, b]), before, "nothing was changed");

  const g = await fixture();
  const c = await addPart(g, 0);
  const c0 = await finishTurn(g, c, { turn: 0, slot: 0, headBefore: g.base, file: "c0.txt" });
  await finishTurn(g, c, { turn: 1, slot: 1, headBefore: c0.head, file: "c1.txt", read: [c0.ref] });
  await commitIn(c.dir, "later-by-hand.txt");
  assert.match(refusedBy(await planParts(g, [c])), /p1-a.*not in the ledger/);
});

test("a ledger that cannot be read refuses every part", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  await mkdir(dirname(buildTurnsPath(f.repo, OSA_RUN)), { recursive: true });
  await writeFile(buildTurnsPath(f.repo, OSA_RUN), "{ not json", "utf8");
  assert.match(refusedBy(await planParts(f, [a])), /ledger/);
});

test("parts do not see each other's entries: a part with none is planned from its own base, and another part's finished turns are not used", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  const a0 = await finishTurn(f, a, { turn: 0, slot: 0, headBefore: f.base, file: "a0.txt" });
  await finishTurn(f, a, { turn: 1, slot: 1, headBefore: a0.head, file: "a1.txt", read: [a0.ref] });

  const [pa, pb] = asParts(await planParts(f, [a, b]));
  assert.equal(pa?.plan.unfinished, null);
  assert.deepStrictEqual(pb?.plan.completed, [], "A's records are not B's");
  assert.equal(pb?.plan.unfinished?.slotIndex, 0);
  assert.equal(pb?.plan.unfinished?.lastAttempt, null);
  assert.equal(pb?.plan.unfinished?.reopen, null);
  assert.equal(pb?.plan.unfinished?.notReopenedReason, null, "a part never started is a normal turn, with no cut-off note");
  assert.equal(pb?.plan.nextTurnIndex, 0);
});

test("an entry of one part recorded under another part's name refuses the whole run", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  await finishTurn(f, a, { turn: 0, slot: 0, headBefore: f.base, file: "a0.txt" });
  await upsertTurnLedgerEntry(b.dir, OSA_RUN, { ...entryOf(b, { turn: 0, slot: 0, headBefore: f.base, state: "started" }), part: "p1-a" });
  const before = await snapshot(f, [a, b]);
  assert.match(refusedBy(await planParts(f, [a, b])), /does not match the parts being resumed \(run .*part p1-a\)/);
  assert.equal(await snapshot(f, [a, b]), before, "nothing was changed");
});

test("three parts: one finished, one cut off, one never started", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const [a, b, c] = [await addPart(f, 0), await addPart(f, 1), await addPart(f, 2)];
  const a0 = await finishTurn(f, a, { turn: 0, slot: 0, headBefore: f.base, file: "a0.txt" });
  await finishTurn(f, a, { turn: 1, slot: 1, headBefore: a0.head, file: "a1.txt", read: [a0.ref] });
  const b0 = await finishTurn(f, b, { turn: 0, slot: 0, headBefore: f.base, file: "b0.txt" });
  await stallTurn(f, b, { turn: 1, slot: 1, headBefore: b0.head, file: "b1.txt" });

  const [pa, pb, pc] = asParts(await planParts(f, [a, b, c]));
  assert.equal(pa?.plan.unfinished, null);
  assert.equal(pb?.plan.unfinished?.slotIndex, 1);
  assert.deepStrictEqual(pb?.plan.cutOff?.unproven, []);
  assert.equal(pc?.name, "p1-c");
  assert.equal(pc?.plan.unfinished?.slotIndex, 0);
  assert.equal(pc?.plan.unfinished?.lastAttempt, null);
});

// About 100 git calls one after the other, each a process start: 5 to 7 s on a Windows runner, and past 20 s once a start takes 0.2 s (a loaded one).
test("four parts: two finished, two cut off at different turns", { timeout: 60_000 }, async () => {
  const f = await fixture();
  const lanes = [await addPart(f, 0), await addPart(f, 1), await addPart(f, 2), await addPart(f, 3)];
  const [a, b, c, d] = lanes as [Lane, Lane, Lane, Lane];
  const a0 = await finishTurn(f, a, { turn: 0, slot: 0, headBefore: f.base, file: "a0.txt" });
  await finishTurn(f, a, { turn: 1, slot: 1, headBefore: a0.head, file: "a1.txt", read: [a0.ref] });
  await startTurn(f, b, { turn: 0, slot: 0, headBefore: f.base });
  const c0 = await finishTurn(f, c, { turn: 0, slot: 0, headBefore: f.base, file: "c0.txt" });
  await finishTurn(f, c, { turn: 1, slot: 1, headBefore: c0.head, file: "c1.txt", read: [c0.ref] });
  const d0 = await finishTurn(f, d, { turn: 0, slot: 0, headBefore: f.base, file: "d0.txt" });
  await stallTurn(f, d, { turn: 1, slot: 1, headBefore: d0.head, file: "d1.txt" });

  const parts = asParts(await planParts(f, lanes));
  assert.deepStrictEqual(parts.map((p) => p.name), ["p1-a", "p1-b", "p1-c", "p1-d"]);
  assert.deepStrictEqual(parts.map((p) => p.plan.unfinished?.slotIndex ?? null), [null, 0, null, 1]);
  assert.deepStrictEqual(new Set(parts.map((p) => p.plan.phaseRunId)).size, 4, "four distinct phase run ids");
});

// ---- where each part's ledger lives, what parts.json says, and the shape of the request ----

const OTHER_RUN = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";

test("the main ledger holding a part's turn refuses the whole run: a part's turns are recorded in its worktree", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  await finishTurn(f, a, { turn: 0, slot: 0, headBefore: f.base, file: "a0.txt" });
  await upsertTurnLedgerEntry(f.repo, OSA_RUN, entryOf(b, { turn: 0, slot: 0, headBefore: f.base, state: "started" }));
  const before = await snapshot(f, [a, b]);
  assert.match(refusedBy(await planParts(f, [a, b])), /main folder/);
  assert.equal(await snapshot(f, [a, b]), before, "nothing was changed");
});

test("a part started in its worktree, with the main ledger empty, resumes at that turn and no ledger is overwritten", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  await startTurn(f, b, { turn: 0, slot: 0, headBefore: f.base });
  const bLedger = await readFile(buildTurnsPath(b.dir, OSA_RUN), "utf8");
  const [, pb] = asParts(await planParts(f, [a, b]));
  assert.equal(pb?.plan.unfinished?.slotIndex, 0);
  assert.equal(pb?.plan.unfinished?.lastAttempt?.turn_index, 0);
  assert.equal(pb?.plan.unfinished?.lastAttempt?.state, "started");
  assert.deepStrictEqual(pb?.plan.unfinished?.reopen, { id: UUID, mode: "reopen" });
  assert.equal(pb?.plan.nextTurnIndex, 1);
  assert.equal(await readFile(buildTurnsPath(b.dir, OSA_RUN), "utf8"), bLedger, "the worktree ledger is not rewritten");
  assert.equal(await fileOrAbsent(buildTurnsPath(f.repo, OSA_RUN)), "absent", "the main ledger is still empty");
});

test("parts.json says a part has started but its worktree has no ledger: refused, nothing changed", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  await upsertPart(f.repo, OSA_RUN, partEntry(b, "running"));
  const before = await snapshot(f, [a, b]);
  assert.match(refusedBy(await planParts(f, [a, b])), /Part p1-b .*missing, but parts\.json says it has started/);
  assert.equal(await snapshot(f, [a, b]), before, "nothing was changed");
});

test("parts.json says a part has started but its worktree ledger is for another run: refused, nothing changed", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  await mkdir(dirname(buildTurnsPath(b.dir, OSA_RUN)), { recursive: true });
  await writeFile(buildTurnsPath(b.dir, OSA_RUN), JSON.stringify({ schema_version: 1, osa_run_id: OTHER_RUN, entries: [] }), "utf8");
  await upsertPart(f.repo, OSA_RUN, partEntry(b, "running"));
  const before = await snapshot(f, [a, b]);
  assert.match(refusedBy(await planParts(f, [a, b])), /Part p1-b .*for another run \(6f1c2d3e/);
  assert.equal(await snapshot(f, [a, b]), before, "nothing was changed");
});

test("parts.json says a part has not started, but its worktree ledger has its turns: refused, nothing changed", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  await upsertTurnLedgerEntry(b.dir, OSA_RUN, entryOf(b, { turn: 0, slot: 0, headBefore: f.base, state: "started" }));
  const before = await snapshot(f, [a, b]);
  assert.match(refusedBy(await planParts(f, [a, b])), /Part p1-b .*parts\.json says it has not started/);
  assert.equal(await snapshot(f, [a, b]), before, "nothing was changed");
});

test("a part that parts.json does not list refuses the whole run", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addLane(f, 1);
  assert.match(refusedBy(await planParts(f, [a, b])), /Part p1-b .*parts\.json has no entry for it/);
});

test("parts.json records a part under another phase run than the one given: refused", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addLane(f, 0);
  const b = await addLane(f, 1);
  await upsertPart(f.repo, OSA_RUN, partEntry(a, "pending"));
  await upsertPart(f.repo, OSA_RUN, { ...partEntry(b, "pending"), phase_run_id: OTHER_RUN });
  assert.match(refusedBy(await planParts(f, [a, b])), /Part p1-b .*records it under phase run 6f1c2d3e/);
});

test("a part whose worktree was reset after its turns refuses the whole run: its turns are not run again from the start", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  await finishTurn(f, b, { turn: 0, slot: 0, headBefore: f.base, file: "b0.txt" });
  git(b.dir, "reset", "-q", "--hard", f.base);
  const before = await snapshot(f, [a, b]);
  assert.match(refusedBy(await planParts(f, [a, b])), /Part p1-b .*no longer on its branch/);
  assert.equal(await snapshot(f, [a, b]), before, "nothing was changed");
});

test("a turn in a part's own worktree that carries no part name refuses the whole run", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addPart(f, 1);
  const bare: Lane = { dir: b.dir, runId: b.runId };
  await upsertTurnLedgerEntry(b.dir, OSA_RUN, entryOf(bare, { turn: 0, slot: 0, headBefore: f.base, state: "started" }));
  const before = await snapshot(f, [a, b]);
  assert.match(refusedBy(await planParts(f, [a, b])), /does not match the parts being resumed \(run .*part none\)/);
  assert.equal(await snapshot(f, [a, b]), before, "nothing was changed");
});

test("a part pointing at the main folder refuses the whole run", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const main: Lane = { dir: f.repo, runId: PART_RUNS[1] as string, name: "p1-b", branch: "osa/9b2f1c3e/part-p1-b" };
  const before = await snapshot(f, [a]);
  assert.match(refusedBy(await planParts(f, [a, main])), /main folder/);
  assert.equal(await snapshot(f, [a]), before, "nothing was changed");
});

test("two parts on the same branch, whatever the case, refuse the whole run", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addLane(f, 1);
  assert.match(refusedBy(await planParts(f, [a, { ...b, branch: (a.branch as string).toUpperCase() }])), /shares its branch with another part/);
});

test("two parts in the same folder, whatever the case, refuse the whole run", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const b = await addLane(f, 1);
  const upper = join(dirname(a.dir), basename(a.dir).toUpperCase());
  assert.match(refusedBy(await planParts(f, [a, { ...b, dir: upper }])), /shares its worktree folder with another part/);
});

test("a sixth part of a phase is refused, whichever part it would be", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const [a, b, c, d] = [await addLane(f, 0), await addLane(f, 1), await addLane(f, 2), await addLane(f, 3)] as const;
  assert.match(refusedBy(await planParts(f, [a, b, c, d, { ...a, name: "p1-e", runId: OTHER_RUN }, { ...a, name: "p1-f", runId: OTHER_RUN }])), /1 to 5 parts; 6 were given/);
});

// ---- one planned turn, and a second one only after "blocked" ----

const ONE_TURN: readonly TurnPlan[] = [{ archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false }];
const WHEN_BLOCKED: readonly TurnPlan[] = [...ONE_TURN, { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false, onlyWhenBlocked: true }];

function planWith(f: Fixture, lanes: readonly Lane[], plan: readonly TurnPlan[]): Promise<PartsResumePlan> {
  return planPartsResume({
    repoDir: f.repo,
    osaRunId: OSA_RUN,
    phase: 1,
    parts: lanes.map((lane) => ({ name: lane.name as string, phaseRunId: lane.runId, branch: lane.branch as string, worktreeDir: lane.dir, boundary: f.base, plan })),
  });
}

/** A first turn that ended "blocked" after committing `file`: a failed entry with a blocked record. */
async function blockTurn(f: Fixture, lane: Lane, file: string): Promise<string> {
  const head = await commitIn(lane.dir, file);
  const ref: FileRef = { path: file, sha256: await sha256File(join(lane.dir, file)) };
  const record = recordOf(f, lane, { turn: 0, provider: "claude-code", headBefore: f.base, headAfter: head, read: [], written: [ref] });
  await writeHandoffRecord(handoffPath(lane.dir, lane.runId, 1, 0, "executor", "claude-code"), { ...record, status: "blocked" });
  await writeEntry(f, lane, entryOf(lane, { turn: 0, slot: 0, headBefore: f.base, state: "failed", failureKind: "blocked", headAfter: head, commits: [head] }));
  return head;
}

for (const plan of [ONE_TURN, WHEN_BLOCKED]) {
  test(`a part's one turn, interrupted before or after a commit, reopens at slot 0 (${String(plan.length)} slot plan)`, { timeout: 20_000 }, async () => {
    const f = await fixture();
    const a = await addPart(f, 0);
    const b = await addPart(f, 1);
    await startTurn(f, a, { turn: 0, slot: 0, headBefore: f.base });
    await stallTurn(f, b, { turn: 0, slot: 0, headBefore: f.base, file: "b0.txt" });
    const [pa, pb] = asParts(await planWith(f, [a, b], plan));
    for (const part of [pa, pb]) {
      assert.equal(part?.plan.unfinished?.slotIndex, 0);
      assert.deepStrictEqual(part?.plan.unfinished?.reopen, { id: UUID, mode: "reopen" });
      assert.deepStrictEqual(part?.plan.completed, []);
    }
    assert.equal(pa?.plan.cutOff, undefined);
    assert.deepStrictEqual(pb?.plan.cutOff?.unproven, []);
  });

  test(`a part whose first turn completed has nothing left to run (${String(plan.length)} slot plan)`, { timeout: 20_000 }, async () => {
    const f = await fixture();
    const a = await addPart(f, 0);
    await finishTurn(f, a, { turn: 0, slot: 0, headBefore: f.base, file: "a0.txt" });
    const [pa] = asParts(await planWith(f, [a], plan));
    assert.equal(pa?.plan.unfinished, null);
    assert.deepStrictEqual(pa?.plan.completed.map((c) => c.slotIndex), [0]);
  });
}

test("blocked, then stopped before the second turn: the second slot is the unfinished one", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  await blockTurn(f, a, "a0.txt");
  const [pa] = asParts(await planWith(f, [a], WHEN_BLOCKED));
  assert.equal(pa?.plan.unfinished?.slotIndex, 1);
  assert.equal(pa?.plan.unfinished?.lastAttempt, null);
  assert.equal(pa?.plan.completed[0]?.record.status, "blocked");
});

test("an interrupted second turn reopens at slot 1", { timeout: 20_000 }, async () => {
  const f = await fixture();
  const a = await addPart(f, 0);
  const head = await blockTurn(f, a, "a0.txt");
  await startTurn(f, a, { turn: 1, slot: 1, headBefore: head });
  const [pa] = asParts(await planWith(f, [a], WHEN_BLOCKED));
  assert.equal(pa?.plan.unfinished?.slotIndex, 1);
  assert.equal(pa?.plan.unfinished?.lastAttempt?.turn_index, 1);
});

test("second-slot turns without a blocked first record are refused, and nothing is changed", { timeout: 20_000 }, async () => {
  for (const firstCompleted of [true, false]) {
    const f = await fixture();
    const a = await addPart(f, 0);
    let head = f.base;
    if (firstCompleted) head = (await finishTurn(f, a, { turn: 0, slot: 0, headBefore: f.base, file: "a0.txt" })).head;
    else await startTurn(f, a, { turn: 0, slot: 0, headBefore: f.base });
    await startTurn(f, a, { turn: 1, slot: 1, headBefore: head });
    const before = await snapshot(f, [a]);
    assert.match(refusedBy(await planWith(f, [a], WHEN_BLOCKED)), /runs only after a "blocked" turn 1/);
    assert.equal(await snapshot(f, [a]), before, "nothing was changed");
  }
});
