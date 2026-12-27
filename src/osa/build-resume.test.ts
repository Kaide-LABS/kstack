// Carrying on a build that was interrupted part-way: which phase is the last finished one, where the build restarts, and what is done to the repository.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { tempGitRepo } from "./fixtures.test.ts";
import { eventsPath } from "./events.ts";
import { lastFinishedPhase, phaseBoundaryMessage, planBuildResume, specCommitMessage } from "./build-resume.ts";
import type { TurnPlan } from "../dispatch/plan.ts";
import type { TurnLedgerEntry } from "../dispatch/turn-ledger.ts";
import { readTurnLedger, upsertTurnLedgerEntry } from "../dispatch/turn-ledger.ts";
import type { HandoffRecord } from "../domain/relay.ts";
import { writeHandoffRecord } from "../domain/relay.ts";
import { appendLine } from "../util/durable-write.ts";
import { buildTurnsPath, handoffPath, partsIndexPath } from "../util/paths.ts";
import { upsertPart } from "../dispatch/parts-index.ts";
import { BUILD_MARK } from "../util/git-switches.ts";

const RUN = "abcdabcd-abcd-4bcd-8bcd-abcdabcdabcd";
const SPEC1 = "runs/abcdabcd-abcd-4bcd-8bcd-abcdabcdabcd/spec/PHASE_1_SPEC.md";
const SPEC = (n: number): string => `runs/${RUN}/spec/PHASE_${String(n)}_SPEC.md`;

/** The commits stand for those of a build, so they carry its mark. */
const git = (repo: string, ...args: string[]): string => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, ...BUILD_MARK } }).trim();

async function commit(repo: string, file: string, text: string, message: string): Promise<string> {
  await mkdir(`${repo}/${file.split("/").slice(0, -1).join("/") || "."}`, { recursive: true });
  await writeFile(`${repo}/${file}`, text, "utf8");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

async function writeEvents(repo: string, lines: ReadonlyArray<{ phase: number; ok: boolean }>): Promise<void> {
  await mkdir(`${repo}/.osa/runs/${RUN}`, { recursive: true });
  const text = lines.map((l) => JSON.stringify({ schema_version: 1, at: "2026-01-01T00:00:00.000Z", run_id: RUN, event: "step14_done", data: { phase: l.phase, ok: l.ok } }) + "\n").join("");
  await writeFile(`${repo}/.osa/runs/${RUN}/events.jsonl`, text, "utf8");
}

/** A repository holding the setup commit and `done` closed phases (each: its own work, the next phase's spec, then the closing commit). */
async function buildUpTo(done: number, totalPhases = 4): Promise<{ repo: string; boundary: string }> {
  const repo = await tempGitRepo();
  // as in the pipeline: the spec is committed first, then the setup commit that closes everything before phase 1
  await commit(repo, SPEC1, "# phase 1\n", "chore: spec for the run");
  let boundary = await commit(repo, ".osa-fixture/context.md", "context\n", phaseBoundaryMessage(RUN, 0));
  const events: Array<{ phase: number; ok: boolean }> = [];
  for (let p = 1; p <= done; p++) {
    await commit(repo, `src/phase${String(p)}.txt`, `work of phase ${String(p)}\n`, `phase ${String(p)} work`);
    if (p < totalPhases) await commit(repo, SPEC(p + 1), `# phase ${String(p + 1)}\n`, `phase ${String(p)} wrote the next spec`);
    boundary = await commit(repo, `.osa-fixture/phase-${String(p)}.md`, `closed ${String(p)}\n`, phaseBoundaryMessage(RUN, p));
    events.push({ phase: p, ok: true });
  }
  await writeEvents(repo, events);
  return { repo, boundary };
}

const input = (repo: string, totalPhases = 4) => ({ repoDir: repo, runId: RUN, specPath: SPEC1, totalPhases });

test("lastFinishedPhase counts phases whose closing pass said ok, from 1 and without a gap; a failed or missing phase stops the count", async () => {
  const repo = await tempGitRepo();
  assert.equal(await lastFinishedPhase(repo, RUN), 0, "no events at all");
  await writeEvents(repo, [{ phase: 1, ok: true }, { phase: 2, ok: true }, { phase: 3, ok: false }]);
  assert.equal(await lastFinishedPhase(repo, RUN), 2, "phase 3 failed");
  await writeEvents(repo, [{ phase: 2, ok: true }, { phase: 3, ok: true }]);
  assert.equal(await lastFinishedPhase(repo, RUN), 0, "phase 1 is missing, so nothing after it counts");
  await writeEvents(repo, [{ phase: 1, ok: true }, { phase: 1, ok: true }, { phase: 2, ok: true }]);
  assert.equal(await lastFinishedPhase(repo, RUN), 2, "a phase closed twice is still one phase");
});

test("an interruption after phase 2: the build restarts at phase 3, its spec path is worked out, and the half-done phase is folded back (kept, staged), not thrown away", async () => {
  const { repo, boundary } = await buildUpTo(2);
  await commit(repo, "src/phase3-part.txt", "half of phase 3\n", "phase 3 turn 1");
  await commit(repo, "src/phase3-more.txt", "more of phase 3\n", "phase 3 turn 2");
  await writeFile(`${repo}/src/phase3-loose.txt`, "uncommitted\n", "utf8");

  const plan = await planBuildResume(input(repo));
  assert.deepEqual(plan, { kind: "drive", lastFinishedPhase: 2, startingPhase: 3, startingSpecPath: SPEC(3), foldedCommits: 2 });
  assert.equal(git(repo, "rev-parse", "HEAD"), boundary, "the repository is back at the commit that closed phase 2");
  assert.equal(await readFile(`${repo}/src/phase3-part.txt`, "utf8"), "half of phase 3\n", "the interrupted phase's work is still in the tree");
  assert.equal(await readFile(`${repo}/src/phase3-loose.txt`, "utf8"), "uncommitted\n", "including what was never committed");
  assert.match(git(repo, "status", "--porcelain"), /phase3-part\.txt/, "and it is staged for the retry's commit to cover");
});

test("a commit of a person after the last closed phase stays on the branch: nothing is folded back", async () => {
  const { repo } = await buildUpTo(2);
  await commit(repo, "src/phase3-part.txt", "half of phase 3\n", "phase 3 turn 1");
  await writeFile(`${repo}/mine.txt`, "mine\n", "utf8");
  execFileSync("git", ["add", "mine.txt"], { cwd: repo });
  execFileSync("git", ["commit", "-q", "-m", "the person's commit"], { cwd: repo });
  const head = git(repo, "rev-parse", "HEAD");
  assert.deepEqual(await planBuildResume(input(repo)), { kind: "drive", lastFinishedPhase: 2, startingPhase: 3, startingSpecPath: SPEC(3), foldedCommits: 0 });
  assert.equal(git(repo, "rev-parse", "HEAD"), head);
});

test("an interruption with nothing committed since the last closed phase changes nothing in git", async () => {
  const { repo, boundary } = await buildUpTo(1);
  const plan = await planBuildResume(input(repo));
  assert.deepEqual(plan, { kind: "drive", lastFinishedPhase: 1, startingPhase: 2, startingSpecPath: SPEC(2), foldedCommits: 0 });
  assert.equal(git(repo, "rev-parse", "HEAD"), boundary);
});

test("an interruption inside phase 1 restarts at phase 1 from the setup commit", async () => {
  const { repo } = await buildUpTo(0);
  await commit(repo, "src/phase1-part.txt", "half of phase 1\n", "phase 1 turn 1");
  const plan = await planBuildResume(input(repo));
  assert.deepEqual(plan, { kind: "drive", lastFinishedPhase: 0, startingPhase: 1, startingSpecPath: SPEC(1), foldedCommits: 1 });
  assert.equal(await readFile(`${repo}/src/phase1-part.txt`, "utf8"), "half of phase 1\n");
});

test("every phase finished and BUILD_COMPLETE.md present: only the final check and summary remain; finished but the marker missing is refused", async () => {
  const { repo } = await buildUpTo(4, 4);
  const missing = await planBuildResume(input(repo, 4));
  assert.equal(missing.kind, "refused");
  assert.match(missing.kind === "refused" ? missing.reason : "", /BUILD_COMPLETE\.md is missing/);
  await commit(repo, "BUILD_COMPLETE.md", "done\n", "build complete");
  assert.deepEqual(await planBuildResume(input(repo, 4)), { kind: "finished", lastFinishedPhase: 4 });
});

const PHASE2_RUN = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const TURN_PLAN: readonly TurnPlan[] = [
  { archetype: "executor", provider: "claude-code", reviewerReviewedOwnWork: false },
  { archetype: "executor", provider: "codex-cli", reviewerReviewedOwnWork: false },
  { archetype: "reviewer", provider: "claude-code", reviewerReviewedOwnWork: false },
];

/** Phase 1 closed; phase 2's first turn (claude-code) stopped on a stall after one commit and one uncommitted file. */
async function stalledInPhase2(): Promise<{ repo: string; boundary: string; head: string }> {
  const { repo, boundary } = await buildUpTo(1);
  const head = await commit(repo, "src/phase2-part.txt", "half of phase 2\n", "phase 2 turn 1");
  await writeFile(`${repo}/src/phase2-loose.txt`, "uncommitted\n", "utf8");
  await upsertTurnLedgerEntry(repo, RUN, {
    phase: 2,
    phase_run_id: PHASE2_RUN,
    turn_index: 0,
    slot_index: 0,
    archetype: "executor",
    provider: "claude-code",
    session: { support: "caller-chosen", id: "00000000-0000-4000-8000-000000000001", mode: "create" },
    state: "stopped",
    head_before: boundary,
    head_after: head,
    commits: [head],
    handoff_path: `.osa/runs/${PHASE2_RUN}/handoff/2/000-executor-claude-code.json`,
    failure_kind: "stalled",
    started_at: "2026-01-01T00:00:00.000Z",
    ended_at: "2026-01-01T00:10:00.000Z",
  });
  return { repo, boundary, head };
}

function repoState(repo: string): string {
  return [git(repo, "rev-parse", "HEAD"), git(repo, "rev-parse", "--all"), git(repo, "status", "--porcelain", "--untracked-files=all")].join("\n");
}

test("a ledger-backed interruption carries on at the unfinished turn: no reset, HEAD and the working tree unchanged", async () => {
  const { repo, head } = await stalledInPhase2();
  const before = repoState(repo);
  const plan = await planBuildResume({ ...input(repo), plan: TURN_PLAN });
  assert.equal(plan.kind, "drive");
  assert.ok(plan.kind === "drive");
  assert.equal(plan.foldedCommits, 0);
  assert.equal(plan.startingPhase, 2);
  assert.equal(plan.turnResume?.phaseRunId, PHASE2_RUN);
  assert.equal(plan.turnResume?.unfinished?.slotIndex, 0);
  assert.deepStrictEqual(plan.turnResume?.unfinished?.reopen, { id: "00000000-0000-4000-8000-000000000001", mode: "reopen" });
  assert.equal(git(repo, "rev-parse", "HEAD"), head, "the stopped turn's commit stays on the branch");
  assert.equal(repoState(repo), before, "refs, index and working tree are unchanged");
});

test("a ledger-backed interruption in an unsafe repository is refused and nothing changes", async () => {
  const { repo } = await stalledInPhase2();
  await writeFile(`${repo}/.git/index.lock`, "", "utf8");
  const before = repoState(repo);
  const plan = await planBuildResume({ ...input(repo), plan: TURN_PLAN });
  assert.equal(plan.kind, "refused");
  assert.match(plan.kind === "refused" ? plan.reason : "", /^The build cannot be resumed safely: .*index\.lock.*Nothing was changed\.$/);
  assert.equal(repoState(repo), before);
  await readFile(`${repo}/.git/index.lock`);
});

test("without a slot plan, a ledger-backed interruption still takes the phase-level path", async () => {
  const { repo, boundary } = await stalledInPhase2();
  const plan = await planBuildResume(input(repo));
  assert.deepEqual(plan, { kind: "drive", lastFinishedPhase: 1, startingPhase: 2, startingSpecPath: SPEC(2), foldedCommits: 1 });
  assert.equal(git(repo, "rev-parse", "HEAD"), boundary);
});

test("a refusal changes nothing: the closing commit is gone from history, or the next phase's spec is missing", async () => {
  const gone = await buildUpTo(2);
  await commit(gone.repo, "src/phase3-part.txt", "half\n", "phase 3 turn 1");
  git(gone.repo, "checkout", "-q", "--orphan", "other");
  git(gone.repo, "commit", "-q", "--allow-empty", "-m", "unrelated history");
  const headBefore = git(gone.repo, "rev-parse", "HEAD");
  const refusedGone = await planBuildResume(input(gone.repo));
  assert.equal(refusedGone.kind, "refused");
  assert.match(refusedGone.kind === "refused" ? refusedGone.reason : "", /no longer holds the commit that closed phase 2/);
  assert.equal(git(gone.repo, "rev-parse", "HEAD"), headBefore);

  const noSpec = await buildUpTo(2);
  git(noSpec.repo, "rm", "-q", SPEC(3));
  git(noSpec.repo, "commit", "-q", "-m", "someone removed the next spec");
  await commit(noSpec.repo, "src/phase3-part.txt", "half\n", "phase 3 turn 1");
  const headBeforeSpec = git(noSpec.repo, "rev-parse", "HEAD");
  const refusedSpec = await planBuildResume(input(noSpec.repo));
  assert.equal(refusedSpec.kind, "refused");
  assert.match(refusedSpec.kind === "refused" ? refusedSpec.reason : "", /spec for phase 3/);
  assert.equal(git(noSpec.repo, "rev-parse", "HEAD"), headBeforeSpec, "nothing was reset");
});

// ---- a run recorded before the ledger existed (hand-over records only), and an operator-supplied session id ----

const UUID_A = "00000000-0000-4000-8000-0000000000aa";
const UUID_B = "00000000-0000-4000-8000-0000000000bb";
const OPENCODE_ID = `ses_${"a".repeat(26)}`;
const slotOf = (archetype: "executor" | "reviewer", provider: "claude-code" | "codex-cli" | "opencode-cli"): TurnPlan => ({ archetype, provider, reviewerReviewedOwnWork: false });

/** Phase 1 closed; phase 2's first turn (an executor) finished and committed a.txt; no build-turn ledger exists. */
async function preChangePhase2(): Promise<{ repo: string; boundary: string; head: string }> {
  const { repo, boundary } = await buildUpTo(1);
  const head = await commit(repo, "src/phase2-a.txt", "a\n", "phase 2 turn 0");
  const spec = { path: SPEC(2), sha256: "0".repeat(64) };
  const rec: HandoffRecord = {
    schema_version: 1,
    run_id: PHASE2_RUN,
    phase: 2,
    turn_index: 0,
    role: "executor",
    provider: "claude-code",
    model_tier: "high-volume-low-effort",
    started_at: "2026-08-16T10:00:00Z",
    completed_at: "2026-08-16T10:05:00Z",
    repo: { branch: "master", head_before: boundary, head_after: head, commits: [head] },
    spec_ref: spec,
    artifacts_read: [spec],
    artifacts_written: [],
    status: "completed",
    work_done: "did work",
    next_steps: [],
    open_questions: [],
    halt: null,
  };
  await writeHandoffRecord(handoffPath(repo, PHASE2_RUN, 2, 0, "executor", "claude-code"), rec);
  await writeFile(`${repo}/src/phase2-loose.txt`, "uncommitted\n", "utf8");
  return { repo, boundary, head };
}

test("a run recorded without a ledger resumes at the first unfinished turn found from its hand-over records: no reset, the kept files untouched", async () => {
  const { repo, head } = await preChangePhase2();
  const before = repoState(repo);
  const plan = await planBuildResume({ ...input(repo), plan: TURN_PLAN });
  assert.ok(plan.kind === "drive", JSON.stringify(plan));
  assert.equal(plan.foldedCommits, 0);
  assert.equal(plan.startingPhase, 2);
  assert.equal(plan.turnResume?.phaseRunId, PHASE2_RUN);
  assert.deepStrictEqual(plan.turnResume?.completed.map((c) => c.slotIndex), [0]);
  assert.equal(plan.turnResume?.unfinished?.slotIndex, 1);
  assert.equal(plan.turnResume?.unfinished?.reopen, null);
  assert.equal(git(repo, "rev-parse", "HEAD"), head);
  assert.equal(repoState(repo), before);
});

test("a phase with neither ledger entries nor hand-over records takes the phase-level path, as before", async () => {
  const { repo, boundary } = await buildUpTo(1);
  await commit(repo, "src/phase2-part.txt", "half\n", "phase 2 turn 1");
  const plan = await planBuildResume({ ...input(repo), plan: TURN_PLAN });
  assert.deepEqual(plan, { kind: "drive", lastFinishedPhase: 1, startingPhase: 2, startingSpecPath: SPEC(2), foldedCommits: 1 });
  assert.equal(git(repo, "rev-parse", "HEAD"), boundary);
});

test("operator session id: a valid claude-code UUID for the unfinished turn of a pre-change run is reopened", async () => {
  const { repo } = await preChangePhase2();
  const claudeSlot1: readonly TurnPlan[] = [slotOf("executor", "codex-cli"), slotOf("executor", "claude-code"), slotOf("reviewer", "codex-cli")];
  const plan = await planBuildResume({ ...input(repo), plan: claudeSlot1, sessionId: UUID_A });
  assert.ok(plan.kind === "drive", JSON.stringify(plan));
  assert.deepStrictEqual(plan.turnResume?.unfinished?.reopen, { id: UUID_A, mode: "reopen" });
  assert.equal(plan.turnResume?.unfinished?.notReopenedReason, null);
});

test("operator session id: an id in the wrong format, or for a provider with no caller-chosen sessions, is refused and nothing changes", async () => {
  const { repo } = await preChangePhase2();
  const before = repoState(repo);
  const claudeSlot1: readonly TurnPlan[] = [slotOf("executor", "codex-cli"), slotOf("executor", "claude-code"), slotOf("reviewer", "codex-cli")];
  const wrong = await planBuildResume({ ...input(repo), plan: claudeSlot1, sessionId: "not-a-uuid" });
  assert.equal(wrong.kind, "refused");
  assert.match(wrong.kind === "refused" ? wrong.reason : "", /claude-code.*a UUID.*Nothing was changed/);
  const codex = await planBuildResume({ ...input(repo), plan: TURN_PLAN, sessionId: UUID_A });
  assert.equal(codex.kind, "refused");
  assert.match(codex.kind === "refused" ? codex.reason : "", /codex-cli.*does not reopen a conversation/);
  assert.equal(repoState(repo), before);
});

test("operator session id: an opencode-cli slot takes a ses_ id and refuses a UUID", async () => {
  const { repo } = await preChangePhase2();
  const opencodeSlot1: readonly TurnPlan[] = [slotOf("executor", "codex-cli"), slotOf("executor", "opencode-cli"), slotOf("reviewer", "codex-cli")];
  const ok = await planBuildResume({ ...input(repo), plan: opencodeSlot1, sessionId: OPENCODE_ID });
  assert.ok(ok.kind === "drive");
  assert.deepStrictEqual(ok.turnResume?.unfinished?.reopen, { id: OPENCODE_ID, mode: "reopen" });
  const bad = await planBuildResume({ ...input(repo), plan: opencodeSlot1, sessionId: UUID_A });
  assert.equal(bad.kind, "refused");
  assert.match(bad.kind === "refused" ? bad.reason : "", /ses_/);
});

test("operator session id: one that contradicts the id the ledger recorded for the turn is refused; the same id is accepted", async () => {
  const { repo, head } = await stalledInPhase2();
  const before = repoState(repo);
  const other = await planBuildResume({ ...input(repo), plan: TURN_PLAN, sessionId: UUID_B });
  assert.equal(other.kind, "refused");
  assert.match(other.kind === "refused" ? other.reason : "", /recorded session 00000000-0000-4000-8000-000000000001 for this turn; leave session_id out/);
  assert.equal(repoState(repo), before);
  const same = await planBuildResume({ ...input(repo), plan: TURN_PLAN, sessionId: "00000000-0000-4000-8000-000000000001" });
  assert.ok(same.kind === "drive");
  assert.equal(git(repo, "rev-parse", "HEAD"), head);
});

test("operator session id: an id the provider refused earlier is still in the ledger and can be given again; one the ledger never held is refused", async () => {
  const { repo, head } = await stalledInPhase2();
  const OLD = "00000000-0000-4000-8000-000000000001";
  const NEW = "00000000-0000-4000-8000-000000000002";
  const first = (await readTurnLedger(repo, RUN))?.entries[0] as TurnLedgerEntry;
  const later = { ...first, head_before: head, head_after: head, commits: [] as string[], ended_at: "2026-01-01T00:30:00.000Z" };
  await upsertTurnLedgerEntry(repo, RUN, { ...later, turn_index: 1, started_at: "2026-01-01T00:20:00.000Z", state: "failed", failure_kind: "session_rejected", session: { support: "caller-chosen", id: OLD, mode: "reopen" } });
  await upsertTurnLedgerEntry(repo, RUN, { ...later, turn_index: 2, started_at: "2026-01-01T00:21:00.000Z", state: "stopped", failure_kind: "stalled", session: { support: "caller-chosen", id: NEW, mode: "create" } });
  const before = repoState(repo);

  const plain = await planBuildResume({ ...input(repo), plan: TURN_PLAN });
  assert.ok(plain.kind === "drive", JSON.stringify(plain));
  assert.deepStrictEqual(plain.turnResume?.unfinished?.reopen, { id: NEW, mode: "reopen" });

  const again = await planBuildResume({ ...input(repo), plan: TURN_PLAN, sessionId: OLD });
  assert.ok(again.kind === "drive", JSON.stringify(again));
  assert.deepStrictEqual(again.turnResume?.unfinished?.reopen, { id: OLD, mode: "reopen" });

  const stranger = await planBuildResume({ ...input(repo), plan: TURN_PLAN, sessionId: UUID_B });
  assert.equal(stranger.kind, "refused");
  assert.match(stranger.kind === "refused" ? stranger.reason : "", new RegExp(`recorded session ${NEW} for this turn; leave session_id out`));
  assert.equal(repoState(repo), before, "planning changes nothing");
});

const STALLED_ID = "00000000-0000-4000-8000-000000000001";

/** Changes the stalled phase-2 turn's ledger entry, as a later write of that turn would. */
async function changeStalledEntry(repo: string, change: Partial<TurnLedgerEntry>): Promise<void> {
  await upsertTurnLedgerEntry(repo, RUN, { ...(await ledgerEntryOf(repo)), ...change });
}

test("operator session id: a turn that ended blocked or halted on its own is not reopened, even by an id the ledger holds", async () => {
  for (const failure_kind of ["blocked", "halted"] as const) {
    const { repo } = await stalledInPhase2();
    await changeStalledEntry(repo, { state: "failed", failure_kind });
    const before = repoState(repo);
    const plan = await planBuildResume({ ...input(repo), plan: TURN_PLAN, sessionId: STALLED_ID });
    assert.equal(plan.kind, "refused", JSON.stringify(plan));
    assert.match(plan.kind === "refused" ? plan.reason : "", new RegExp(`ended by itself, as ${failure_kind}`));
    assert.equal(repoState(repo), before, "nothing was changed");
  }
});

test("operator session id: a turn cut off on another provider is not reopened by an id given to it", async () => {
  const { repo } = await stalledInPhase2();
  const before = repoState(repo);
  const onOpencode: TurnPlan[] = [slotOf("executor", "opencode-cli"), slotOf("executor", "claude-code"), slotOf("reviewer", "codex-cli")];
  const plan = await planBuildResume({ ...input(repo), plan: onOpencode, sessionId: OPENCODE_ID });
  assert.equal(plan.kind, "refused", JSON.stringify(plan));
  assert.match(plan.kind === "refused" ? plan.reason : "", /the slot now runs on opencode-cli, not claude-code/);
  assert.equal(repoState(repo), before, "nothing was changed");
});

test("operator session id: a turn cut off on another model is not reopened by an id given to it; the same model is", async () => {
  const { repo } = await stalledInPhase2();
  await changeStalledEntry(repo, { model: "opus" });
  const before = repoState(repo);
  const onSonnet: TurnPlan[] = [{ archetype: "executor", provider: "claude-code", model: "sonnet", reviewerReviewedOwnWork: false }, slotOf("executor", "codex-cli"), slotOf("reviewer", "claude-code")];
  const other = await planBuildResume({ ...input(repo), plan: onSonnet, sessionId: STALLED_ID });
  assert.equal(other.kind, "refused", JSON.stringify(other));
  assert.match(other.kind === "refused" ? other.reason : "", /it ran on model opus, not sonnet/);
  assert.equal(repoState(repo), before, "nothing was changed");
  const onOpus: TurnPlan[] = [{ archetype: "executor", provider: "claude-code", model: "opus", reviewerReviewedOwnWork: false }, slotOf("executor", "codex-cli"), slotOf("reviewer", "claude-code")];
  const same = await planBuildResume({ ...input(repo), plan: onOpus, sessionId: STALLED_ID });
  assert.ok(same.kind === "drive", JSON.stringify(same));
  assert.deepStrictEqual(same.turnResume?.unfinished?.reopen, { id: STALLED_ID, mode: "reopen" });
});

// ---- commits the unfinished turn made since it first started ------------------------------------------------------------------------------

async function ledgerEntryOf(repo: string): Promise<TurnLedgerEntry> {
  return ((await readTurnLedger(repo, RUN))?.entries ?? [])[0] as TurnLedgerEntry;
}

/** What a crash leaves for the stalled turn: its entry as written before the spawn, with no recorded stop. */
async function crashedInPhase2(): Promise<{ repo: string; boundary: string; head: string }> {
  const s = await stalledInPhase2();
  const { head_after: _gone, ...rest } = await ledgerEntryOf(s.repo);
  await upsertTurnLedgerEntry(s.repo, RUN, { ...rest, state: "started", failure_kind: null, ended_at: null });
  return s;
}

/** The stalled turn's stop was recorded, and someone committed after it. */
async function movedInPhase2(): Promise<{ repo: string; boundary: string; head: string }> {
  const s = await stalledInPhase2();
  const head = await commit(s.repo, "src/by-hand.txt", "by hand\n", "fix typo by hand");
  return { ...s, head };
}

/** Slot 0 finished (a record on the branch); slot 1 committed after it; there is no ledger. */
async function preChangeWithCutOffCommit(): Promise<{ repo: string; boundary: string; head: string; slot0Head: string }> {
  const s = await preChangePhase2();
  const head = await commit(s.repo, "src/phase2-b.txt", "b\n", "phase 2 turn 1 part");
  return { ...s, slot0Head: s.head, head };
}

const unprovable = [
  ["a crash or restart with no recorded stop", crashedInPhase2, /never saw attempt 0 of this turn stop/],
  ["HEAD moved after the recorded stop", movedInPhase2, /HEAD moved after KStack recorded where the last attempt of this turn stopped/],
  ["a run recorded before the ledger existed", preChangeWithCutOffCommit, /no record of an attempt/],
] as const;

for (const [name, make, why] of unprovable) {
  test(`${name}: the resume is refused before anything runs, lists the commits and how to accept them, and changes nothing`, async () => {
    const s = await make();
    const slots = name.startsWith("a run recorded") ? [slotOf("executor", "codex-cli"), slotOf("executor", "claude-code"), slotOf("reviewer", "codex-cli")] : TURN_PLAN;
    const before = repoState(s.repo);
    const plan = await planBuildResume({ ...input(s.repo), plan: slots });
    assert.equal(plan.kind, "refused", JSON.stringify(plan));
    const reason = plan.kind === "refused" ? plan.reason : "";
    assert.match(reason, why);
    assert.match(reason, /cannot be shown to be its own work/);
    assert.match(reason, new RegExp(`- ${s.head.slice(0, 7)}[0-9a-f]* `), "the HEAD commit is listed by its short id");
    assert.match(reason, /- [0-9a-f]{7,} (phase 2 turn 1|fix typo by hand|phase 2 turn 1 part)/, "with its subject");
    assert.match(reason, new RegExp(`accept_cut_off_head set to the current HEAD commit id ${s.head}`));
    assert.match(reason, /nothing was run and nothing was changed/);
    assert.equal(repoState(s.repo), before, "HEAD, refs, index and working tree are as they were");
  });

  test(`${name}: naming the HEAD that was reviewed accepts the commits, and nothing is changed`, async () => {
    const s = await make();
    const slots = name.startsWith("a run recorded") ? [slotOf("executor", "codex-cli"), slotOf("executor", "claude-code"), slotOf("reviewer", "codex-cli")] : TURN_PLAN;
    const before = repoState(s.repo);
    const plan = await planBuildResume({ ...input(s.repo), plan: slots, acceptCutOffHead: s.head });
    assert.ok(plan.kind === "drive", JSON.stringify(plan));
    const work = plan.turnResume?.cutOff;
    assert.equal(work?.acceptedByPerson, true);
    assert.equal(work?.head, s.head);
    assert.ok((work?.unproven.length ?? 0) > 0);
    assert.equal(repoState(s.repo), before);
  });

  test(`${name}: a stale or wrong commit id is refused, listing the commits again`, async () => {
    const s = await make();
    const slots = name.startsWith("a run recorded") ? [slotOf("executor", "codex-cli"), slotOf("executor", "claude-code"), slotOf("reviewer", "codex-cli")] : TURN_PLAN;
    const stale = git(s.repo, "rev-parse", "HEAD~1");
    for (const given of [stale, "0".repeat(40)]) {
      const before = repoState(s.repo);
      const plan = await planBuildResume({ ...input(s.repo), plan: slots, acceptCutOffHead: given });
      assert.equal(plan.kind, "refused", JSON.stringify(plan));
      const reason = plan.kind === "refused" ? plan.reason : "";
      assert.ok(reason.includes(`The commit id you gave (${given}) was not accepted: it is not the current HEAD (${s.head})`), reason);
      assert.match(reason, /^The commit id you gave[\s\S]*- [0-9a-f]{7,} /);
      assert.equal(repoState(s.repo), before);
    }
  });
}

test("commits the ledger shows are the cut-off turn's need no acceptance, and an id given anyway changes nothing", async () => {
  const { repo, head } = await stalledInPhase2();
  const plain = await planBuildResume({ ...input(repo), plan: TURN_PLAN });
  assert.ok(plain.kind === "drive");
  assert.equal(plain.turnResume?.cutOff?.commits.length, 1);
  assert.deepStrictEqual(plain.turnResume?.cutOff?.unproven, []);
  assert.equal(plain.turnResume?.cutOff?.acceptedByPerson, false);
  const given = await planBuildResume({ ...input(repo), plan: TURN_PLAN, acceptCutOffHead: head });
  assert.ok(given.kind === "drive");
  assert.equal(given.turnResume?.cutOff?.acceptedByPerson, false, "nothing was unproven, so nothing was accepted");
});

test("a cut-off turn with no commits since it started needs nothing, whatever the ledger records", async () => {
  const { repo, boundary } = await buildUpTo(1);
  await upsertTurnLedgerEntry(repo, RUN, {
    phase: 2,
    phase_run_id: PHASE2_RUN,
    turn_index: 0,
    slot_index: 0,
    archetype: "executor",
    provider: "claude-code",
    session: { support: "none", id: null, mode: "none" },
    state: "started",
    head_before: boundary,
    commits: [],
    handoff_path: `.osa/runs/${PHASE2_RUN}/handoff/2/000-executor-claude-code.json`,
    failure_kind: null,
    started_at: "2026-01-01T00:00:00.000Z",
    ended_at: null,
  });
  const plan = await planBuildResume({ ...input(repo), plan: TURN_PLAN });
  assert.ok(plan.kind === "drive", JSON.stringify(plan));
  assert.equal(plan.turnResume?.cutOff, undefined);
});

// ---- parts (SW5 build plan, step 1): a phase built as parts is never carried on as one builder ----

const PART_RUN = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

test("parts.json holding a part of the phase to resume refuses before any reset: HEAD, working tree and ledger unchanged", async () => {
  const { repo, boundary } = await buildUpTo(1);
  await commit(repo, "src/phase2-part.txt", "half of phase 2\n", "phase 2 turn 1");
  await upsertPart(repo, RUN, { phase: 2, part: "A", name: "p2-a", phase_run_id: PART_RUN, state: "pending", updated_at: "2026-01-01T00:00:00.000Z" });
  const before = repoState(repo);
  const plan = await planBuildResume(input(repo));
  assert.equal(plan.kind, "refused");
  assert.match(plan.kind === "refused" ? plan.reason : "", /built as parts \(p2-a\).*Nothing was changed\.$/);
  assert.equal(repoState(repo), before, "the phase-level soft reset did not run");
  assert.notEqual(git(repo, "rev-parse", "HEAD"), boundary);
});

test("parts.json holding a part of the phase to resume refuses a ledger-backed interruption too, and the ledger is unchanged", async () => {
  const { repo } = await stalledInPhase2();
  await upsertPart(repo, RUN, { phase: 2, part: "A", name: "p2-a", phase_run_id: PART_RUN, state: "pending", updated_at: "2026-01-01T00:00:00.000Z" });
  const ledger = await readFile(buildTurnsPath(repo, RUN), "utf8");
  const before = repoState(repo);
  const plan = await planBuildResume({ ...input(repo), plan: TURN_PLAN });
  assert.equal(plan.kind, "refused");
  assert.match(plan.kind === "refused" ? plan.reason : "", /built as parts \(p2-a\)/);
  assert.equal(repoState(repo), before);
  assert.equal(await readFile(buildTurnsPath(repo, RUN), "utf8"), ledger);
});

test("a parts.json that cannot be read refuses before any reset, and is left as it is", async () => {
  const { repo } = await buildUpTo(1);
  await commit(repo, "src/phase2-part.txt", "half of phase 2\n", "phase 2 turn 1");
  await mkdir(`${repo}/.osa/runs/${RUN}`, { recursive: true });
  await writeFile(partsIndexPath(repo, RUN), "{ not json", "utf8");
  const before = repoState(repo);
  const plan = await planBuildResume(input(repo));
  assert.equal(plan.kind, "refused");
  assert.match(plan.kind === "refused" ? plan.reason : "", /parts index could not be read.*Nothing was changed\.$/);
  assert.equal(repoState(repo), before);
  assert.equal(await readFile(partsIndexPath(repo, RUN), "utf8"), "{ not json");
});

test("a ledger entry of the phase to resume tagged with a part refuses the sequential resume, and changes nothing", async () => {
  const { repo } = await stalledInPhase2();
  await changeStalledEntry(repo, { part: "p2-a" });
  const ledger = await readFile(buildTurnsPath(repo, RUN), "utf8");
  const before = repoState(repo);
  const plan = await planBuildResume({ ...input(repo), plan: TURN_PLAN });
  assert.equal(plan.kind, "refused");
  assert.match(plan.kind === "refused" ? plan.reason : "", /built as a part \(p2-a\).*Nothing was changed\.$/);
  assert.equal(repoState(repo), before);
  assert.equal(await readFile(buildTurnsPath(repo, RUN), "utf8"), ledger);
});

// Ported from Harness Anything (the pre-mortem's fix phase, a0dd41f).
test("an interruption inside a pre-mortem fix phase after the last planned phase: the build carries on with the fix phase, not a refusal", async () => {
  const { repo } = await buildUpTo(1, 2);
  await commit(repo, "src/phase2.txt", "work of phase 2\n", "phase 2 work");
  await commit(repo, "BUILD_COMPLETE.md", "done\n", "phase 2 marked the build complete");
  git(repo, "rm", "-q", "BUILD_COMPLETE.md");
  await commit(repo, SPEC(3), "# fix phase 3\n", "chore: pre-mortem fix phase 3");
  await commit(repo, ".osa-fixture/phase-2.md", "closed 2\n", phaseBoundaryMessage(RUN, 2));
  await writeEvents(repo, [{ phase: 1, ok: true }, { phase: 2, ok: true }]);
  await commit(repo, "src/fix.txt", "half-done fix\n", "fix phase work");
  assert.deepEqual(await planBuildResume(input(repo, 2)), { kind: "drive", lastFinishedPhase: 2, startingPhase: 3, startingSpecPath: SPEC(3), foldedCommits: 1 });
});

test("all planned phases finished, no completion marker and no fix-phase spec: still refused", async () => {
  const { repo } = await buildUpTo(2, 2);
  await writeEvents(repo, [{ phase: 1, ok: true }, { phase: 2, ok: true }]);
  const plan = await planBuildResume(input(repo, 2));
  assert.equal(plan.kind, "refused");
  assert.match(plan.kind === "refused" ? plan.reason : "", /BUILD_COMPLETE\.md is missing/);
});

test("a build stopped before its setup was committed has not begun; without its start on record, its spec, or with a turn begun, it is refused", async () => {
  const stopped = async (how: { readonly event?: string; readonly spec?: string }): Promise<string> => {
    const repo = await tempGitRepo();
    await commit(repo, SPEC1, "# phase 1\n", how.spec ?? specCommitMessage(RUN));
    await appendLine(eventsPath(repo, RUN), JSON.stringify({ event: how.event ?? "build_started" }));
    return repo;
  };
  const repo = await stopped({});
  assert.deepEqual(await planBuildResume(input(repo)), { kind: "not_begun" });
  const { repo: other } = await stalledInPhase2();
  await upsertTurnLedgerEntry(repo, RUN, { ...(await ledgerEntryOf(other)), phase: 1 });
  for (const r of [repo, await stopped({ event: "prd_locked" }), await stopped({ spec: "another commit" })]) {
    const plan = await planBuildResume(input(r));
    assert.match(plan.kind === "refused" ? plan.reason : plan.kind, /no longer holds the commit that closed the setup before phase 1/);
  }
});
