# Phase 3: Exact-turn resume

## Goal
Resuming an interrupted or errored build carries on at the UNFINISHED TURN of the interrupted phase, not at the start of that phase. Turns that finished are not run again: their reconciled hand-over records are reused as `prevRecord`. The unfinished turn reopens the provider conversation recorded for it in the Phase 2 turn ledger (`.osa/runs/<osa-run-id>/build-turns.json`), with a short fixed note saying it was cut off and should carry on. When the session cannot be reopened (no recorded id, a provider without caller-chosen sessions, a different provider in that slot now, or the provider refusing the id), only that turn runs in a new session on the kept files, with a note saying so; later turns run normally. Runs recorded before the ledger existed resume at the unfinished turn found from their hand-over records, and the person may supply a `session_id` to `osa_build` to reopen. Before anything is planned, a read-only resume-safety check refuses, changing nothing, when the repository is in a state that cannot be resumed safely. The turn-resume path never runs `git reset`, `git clean` or `git checkout` against the unfinished turn's commits or files. A cancelled run stays final.

## Scope
- New: `src/osa/resume-safety.ts` (read-only safety check), `src/dispatch/turn-resume.ts` (turn-level plan from the ledger or, for pre-change runs, from the hand-over records; resume notes).
- Edits: `src/verify/git.ts` (read-only helpers), `src/dispatch/run-loop.ts` (resume mode of `runTurnLoop`, reopen-rejected fallback), `src/dispatch/driver-loop.ts` (`DriveDispatchDeps.turnResume`, phase run id override for the resumed phase), `src/osa/build-resume.ts` (`planBuildResume` returns a turn-level plan when it can, without a reset), `src/osa/pipeline.ts` (thread the plan and the operator session id), `src/mcp/tools/osa.ts` (`BuildInput.session_id`).
- Tests with fake provider CLIs / recording `runProcessFn`s, real temp git repos, short injected windows. README.
- Unchanged: `resume-state.json`'s schema (`src/osa/resume-state.ts`), `classifyErroredBuild` (`src/osa/errored-build.ts`; a cancelled run stays final), the ledger schema in `src/dispatch/turn-ledger.ts` (read only here; written only by `dispatchOneAttempt` as in Phase 2), the adapters' argv (reopen argv was unit-tested in Phase 2), the continuity, hash, attestation and independence logic, and every non-resume code path (a fresh build, a resume with no ledger entries and no hand-over records for the interrupted phase).

## Phase 2 review (inputs to this phase)
Phase 2 (commits efa15f4, 1209cf8, c766191, 79652e8) was checked against `PHASE_2_SPEC.md` by diff and by running: `tsc` clean; the session, session-support, claude/opencode adapter, turn-ledger, activity, session-ledger, turn-limits and failure-kind tests (88 tests, 87 pass, 1 skipped); the run-loop, run-loop-monitor, turn-monitor, exec-activity-edge and driver tests (94 tests, 93 pass, 1 skipped); `doctor --boundary` 163 files, 0 violations; `package.json` unchanged; no new non-test import of `node:child_process`. The ledger is written durably before the spawn, the argv carries the recorded id, codex/copilot/antigravity take the fallback, and the README table matches `SESSION_SUPPORT`. Findings this phase must take into account (flags, not overrulings):
- **R1. A ledger `completed` entry is not the same as an accepted slot.** `dispatchOneAttempt` marks an attempt `completed` as soon as its reconciled record says completed, before `verifyContinuation` runs. A non-CONTINUED verdict then hard-resets and retries, so the earlier `completed` entry describes work that is no longer on the branch. §A.3 therefore re-verifies every candidate finished slot.
- **R2.** `runTurnLoop` passes `...(slotNoSession ? { noSession: true } : {})` to the first `dispatchOneAttempt` call of each slot, where `slotNoSession` is always `false`. Harmless; remove it when this phase edits that call.
- **R3.** `npm run check` was not run as a single command in Phase 2 (three chunks at `--test-concurrency=2`, all green); `src/osa/step14.test.ts` and `src/osa/summary.test.ts` failed once under load in one full run and passed alone. The POSIX-only S4 SIGTERM test has never run (Windows machine).
- **R4.** The OpenCode rejected-create retry requires an unchanged working tree (`workingTreeChanges(...).hasAny === false`). On resume the working tree normally already holds the cut-off turn's uncommitted files, so that predicate would never hold; §A.5 compares against a fingerprint taken at the attempt's start instead.

## Part A (first agent)

The safety check, the ledger-based turn plan, the resume mode of the turn loop, the threading through driver and pipeline, and their unit and integration tests. Finish with at least one commit, e.g. `feat: resume a build at its unfinished turn`. Run the typecheck and the tests of the files you touched before committing; run `npm run check` if the machine allows.

### A.1 `src/verify/git.ts` (edit; read-only helpers)
All new helpers pass `--no-optional-locks` and never write to the repository.
```ts
/** Absolute paths of git's in-progress sentinels, resolved with `git rev-parse --git-path <name>` (works in linked worktrees). */
export async function gitPathOf(repoDir: string, name: string): Promise<string>;
/** True when `git ls-files -u -z` lists any unmerged index entry. */
export async function hasUnmergedEntries(repoDir: string): Promise<boolean>;
/** True when `git rev-parse --is-inside-work-tree` prints "true" (false for a bare repo, a missing directory, or no repository). Never throws. */
export async function isInsideWorkTree(repoDir: string): Promise<boolean>;
/**
 * A sha256 over the uncommitted state outside `excludeDirs`: `git diff --no-ext-diff --binary HEAD -- :(top) :(exclude,top)<dir>...`
 * stdout, then each untracked non-ignored path (sorted) with its size and mtimeMs. Equal fingerprints = nothing changed in between.
 */
export async function workingTreeFingerprint(repoDir: string, excludeDirs?: readonly string[]): Promise<string>;
```

### A.2 `src/osa/resume-safety.ts` (new)
```ts
export interface ResumeSafetyInput {
  readonly repoDir: string;
  /** Commits HEAD must contain: the phase boundary commit and every reused completed turn's `repo.head_after`. */
  readonly requiredAncestors: readonly string[];
}
export type ResumeSafety = { readonly ok: true } | { readonly ok: false; readonly reasons: readonly string[] };
/** Read-only. Collects every failing condition (not only the first), each as one plain sentence. Never throws for a modelled condition. */
export async function checkResumeSafety(input: ResumeSafetyInput): Promise<ResumeSafety>;
```
Conditions (each one a reason when it holds):
1. The working tree is missing or not a git work tree (`isInsideWorkTree` false). When this holds, the other checks are skipped.
2. A git operation is in progress: any of `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `BISECT_LOG`, `rebase-merge`, `rebase-apply` exists at `gitPathOf(...)`. The reason names the operation ("a merge is in progress", "a rebase is in progress", ...).
3. `index.lock` exists at `gitPathOf(repoDir, "index.lock")`: "another git process is running, or a stale .git/index.lock was left behind (for example by a stopped turn); delete it yourself if no git process is running". OSA never deletes it.
4. `hasUnmergedEntries` is true.
5. HEAD is unborn or detached (`git symbolic-ref -q HEAD` fails).
6. Any `requiredAncestors` oid is not an ancestor of (or equal to) HEAD (`isAncestor`; an unknown object is a failure too). The reason names the short oid and says the branch was reset or switched.
The module header says that it is read-only and that a refusal leaves the repository exactly as it was (HEAD, refs, index, working tree).

### A.3 `src/dispatch/turn-resume.ts` (new)
```ts
export type ResumeNoteKind = "cut_off_reopened" | "cut_off_new_session";
export interface UnfinishedTurn {
  readonly slotIndex: number;
  /** The latest non-completed attempt of the slot, or null when the slot was never started (OSA stopped between two turns). */
  readonly lastAttempt: TurnLedgerEntry | null;
  /** The session to reopen, or null when the turn runs in a new session. */
  readonly reopen: TurnSession | null;          // mode is always "reopen" when present
  /** Why it was cut off, for the note: "stalled", "hit the hard ceiling", "the provider failed (<failure_kind>)", or "OSA stopped before the turn finished". */
  readonly cutOffReason: string;
  /** When `reopen` is null and the slot had an attempt: why the conversation is not reopened (no recorded id, provider has no caller-chosen sessions, slot now on another provider). */
  readonly notReopenedReason: string | null;
}
export interface TurnResumeStart {
  readonly phase: number;
  /** The interrupted phase's `run_id`; the resumed dispatch reuses it so hand-over paths and ledger keys stay in one place. */
  readonly phaseRunId: string;
  /** Finished slots in plan order, each with its reconciled hand-over record (reused as `prevRecord`). */
  readonly completed: readonly { readonly slotIndex: number; readonly record: HandoffRecord }[];
  /** `null` when every slot finished (OSA stopped after the last turn, before step 14): nothing is dispatched for this phase. */
  readonly unfinished: UnfinishedTurn | null;
  /** Greater than every `turn_index` already used by this phase run (ledger entries and hand-over file names). */
  readonly nextTurnIndex: number;
  /** HEAD before the phase's first slot first started (the reviewer's diff baseline). */
  readonly firstSlotHeadBefore: string;
}
/** Builds the turn plan of the interrupted phase from the ledger. Returns null when the ledger has no entry for `phase`. Read-only. */
export async function planTurnResumeFromLedger(input: {
  readonly repoDir: string; readonly osaRunId: string; readonly phase: number; readonly plan: readonly TurnPlan[];
}): Promise<TurnResumeStart | { readonly refused: string } | null>;
export function buildResumeNote(kind: ResumeNoteKind, turn: UnfinishedTurn): string;
```
Rules for `planTurnResumeFromLedger`:
- Entries of `phase`; `phaseRunId` is the `phase_run_id` of the entry with the latest `started_at` among them; only that phase run's entries are used.
- Per slot (`slot_index`), the latest attempt is the entry with the highest `turn_index`.
- A slot is **finished** iff its latest attempt is `completed`, `readHandoffRecord(<repo>/<handoff_path>)` (non-draft) parses with `status: "completed"`, its `repo.head_after` is an ancestor of or equal to HEAD, and, for a slot after the first, `verifyContinuation(repoDir, <previous finished record>, record).verdict === "CONTINUED"` (finding R1).
- The unfinished slot is the first slot that is not finished. If any later slot has a `completed` latest attempt, return `{ refused }` naming the inconsistency (nothing is changed).
- `firstSlotHeadBefore` = `head_before` of slot 0's lowest-`turn_index` entry.
- `nextTurnIndex` = 1 + max(`turn_index` over this phase run's entries, the `NNN` prefix of every file under `.osa/runs/<phaseRunId>/handoff/<phase>/`).
- `reopen` = `{ id, mode: "reopen" }` from the latest attempt that has a non-null `session.id` among the slot's non-completed attempts, provided that attempt's `provider` equals the plan's provider for the slot now and `sessionSupportFor(provider).kind === "caller-chosen"`; otherwise null with `notReopenedReason` set.
- `cutOffReason` from the latest attempt: `stopped` + `stalled` → "it stalled"; `stopped` + `ceiling` → "it hit the hard ceiling"; `failed` → "the provider failed (<failure_kind>)"; `started` → "OSA stopped before the turn finished (for example a crash or a server restart)".
- Notes (fixed texts; only the bracketed parts vary), appended through the existing `retryNote` mechanism, not by rewriting the prompt:
  - `cut_off_reopened`: `RESUME NOTICE: this turn was cut off before it finished (<cutOffReason>). Your earlier conversation has been reopened. Everything you already wrote and committed is still in the repository; check it and carry on from where you stopped rather than starting again. Write the hand-over record before you stop.`
  - `cut_off_new_session`: `RESUME NOTICE: this turn was cut off before it finished (<cutOffReason>), and its earlier conversation could not be reopened (<reason>), so this is a new session. Everything the earlier attempt wrote and committed is still in the repository; check it and carry on from it rather than starting again. Write the hand-over record before you stop.`
  - A slot that was never started (`lastAttempt === null`) gets no note and a normal create session.

### A.4 `src/osa/build-resume.ts` (edit)
- `BuildResumeInput` gains `readonly plan: readonly TurnPlan[]` (the phase's slot plan, from `planTurnSequence` of the run's provider config) and `readonly sessionId?: string` (used from Part B).
- `BuildResumePlan`'s `drive` variant gains `readonly turnResume?: TurnResumeStart`.
- After `k`, the boundary commit and `startingSpecPath` are found (unchanged), and before any reset: call `planTurnResumeFromLedger({ repoDir, osaRunId: runId, phase: k + 1, plan })`.
  - `{ refused }` → `{ kind: "refused", reason }`.
  - A plan → `checkResumeSafety({ repoDir, requiredAncestors: [boundary, ...completed.map((c) => c.record.repo.head_after)] })`; not ok → `{ kind: "refused", reason: "The build cannot be resumed safely: <reasons joined>. Nothing was changed." }`; ok → `{ kind: "drive", lastFinishedPhase: k, startingPhase: k + 1, startingSpecPath, foldedCommits: 0, turnResume }` with **no reset of any kind**.
  - null (no ledger entry for the phase) → the existing phase-level path, byte-for-byte as today (Part B adds the pre-change discovery in front of it).
- The header comment gains a paragraph: the turn-level path keeps every commit and file of the interrupted phase on the branch and in the working tree; the phase-level soft reset remains only for a phase with no ledger entries and no hand-over records.

### A.5 `src/dispatch/run-loop.ts` (edit)
- `RunDispatchDeps` gains `readonly turnResume?: TurnResumeStart;`. Absent = today's behaviour exactly.
- `runTurnLoop` with `turnResume` (assert `turnResume.phase === config.phase` and `turnResume.phaseRunId === config.run_id`, else throw `InternalError`):
  1. `attemptCounter = turnResume.nextTurnIndex`; `firstTurnHeadBefore = turnResume.firstSlotHeadBefore`; `prevRecord` = the last completed record (or null).
  2. Slots in `turnResume.completed` are not dispatched; each is reported as `{ turnIndex: <its record's attempt index from the ledger>, status: "completed", continuityVerdict: <"CONTINUED" or null for slot 0>, retried: false }` so `RunResult.turns` still lists the phase's three slots.
  3. When `turnResume.unfinished` is null the loop dispatches nothing and returns `ok: true`.
  4. For the unfinished slot (when it had an attempt): the first `dispatchOneAttempt` gets `reopenSession: unfinished.reopen` (new optional input) and `retryNote: buildResumeNote(...)`. In `dispatchOneAttempt`, a present `reopenSession` replaces the generated session (`mode: "reopen"`) and the ledger entry records `session: { support, id, mode: "reopen" }`.
  5. **Reopen refused (AC14).** When that attempt's failure has `details.sessionRejected === true` and the attempt changed nothing (HEAD equals its `head_before` and `workingTreeFingerprint(repo, [OSA_DIR_NAME])` equals the fingerprint taken just before the spawn; finding R4), its ledger entry is `failed` / `session_rejected`, and the slot is dispatched once more in a new session (a fresh `create` id for a caller-chosen provider, none otherwise) with the `cut_off_new_session` note and reason "the provider could not find the earlier conversation". A refusal after work is not retried. Apply the same fingerprint predicate to the Phase 2 OpenCode rejected-create retry (the existing tests must keep passing).
  6. **No reset discards the cut-off turn's work (AC17).** `resumeBaseline = HEAD` read once before the unfinished slot's first attempt. For the unfinished slot only: the network-outage and missing-hand-over retries soft-rewind to `resumeBaseline` (never to the slot's original start), and a non-CONTINUED continuity verdict hard-resets to `resumeBaseline` (never to `prevRecord.repo.head_after`), with a retry note variant saying the repository was reset to where the resumed turn started and that the work from before the interruption is kept. Every later slot behaves exactly as today.
  7. Later slots run normally (fresh sessions, no notes).
- Remove the dead `slotNoSession` spread on the first dispatch of each slot (finding R2).

### A.6 `src/dispatch/driver-loop.ts` and `src/osa/pipeline.ts` (edit)
- `DriveDispatchDeps` gains `readonly turnResume?: TurnResumeStart;`. In `runDrive`, when a phase is dispatched and `deps.turnResume?.phase === phase`, `buildPhaseRunConfig` is called with a new optional `runIdOverride` (`turnResume.phaseRunId`) and `runDispatchFn(runConfig, { ...deps, turnResume })`; every other phase gets deps without `turnResume` and a fresh `randomUUID()` run id, as today.
- `pipeline.ts`: build the slot plan with `planTurnSequence` from the same provider settings that `DriveConfig` gets, pass it to `planBuildResume`, and when the result carries `turnResume`, pass it to `runDrive` in the deps. The warning text for a turn-level resume says: `The build was carried on at turn <slotIndex + 1> of phase <k + 1>: phases 1 to <k> and <n> finished turn(s) of phase <k + 1> were kept, and nothing was reset.` plus, when a session was reopened, `The unfinished turn reopened its earlier conversation.` or, otherwise, `The unfinished turn ran in a new session: <reason>.`. Emit an event `build_turn_resumed` with `{ phase, slot_index, reopened: boolean, reason }` (add it to the event-name list in `src/osa/events.ts`).

### A.7 Part A tests
- `src/osa/resume-safety.test.ts`: real temp repos. Each condition alone gives exactly its reason and leaves HEAD, `git rev-parse --all`, the index file's sha256 and the working tree (fingerprint) unchanged: `MERGE_HEAD` written by a real conflicted `git merge`; a real `git rebase` stopped on a conflict; `CHERRY_PICK_HEAD`; `.git/index.lock` created by the test; unmerged entries; detached HEAD; a required ancestor no longer on the branch (after a `git reset --hard` done by the test itself); a missing directory. A clean repo passes. Two conditions at once give two reasons.
- `src/dispatch/turn-resume.test.ts`: ledgers written with `upsertTurnLedgerEntry` plus real hand-over records written with `writeHandoffRecord` in a real repo. Cases: slot 1 `stopped/stalled` with a claude-code session → unfinished slot 1, reopen with the recorded id, `cut_off_reopened` note containing "stalled"; slot 0 `started` only → unfinished slot 0, reason "OSA stopped before the turn finished"; slot 1 latest attempt codex-cli (`none`) → reopen null, `cut_off_new_session` note; slot provider differs from the current plan → reopen null; slot 1 `completed` but its record's `head_after` no longer on the branch → slot 1 unfinished (R1); slot 1 completed with a non-CONTINUED verdict → unfinished; all three completed → `unfinished: null`; slot 2 completed while slot 1 is not → refused; `nextTurnIndex` exceeds both ledger indices and hand-over file prefixes; two phase runs of the same phase → the later one is used; no entries for the phase → null.
- `src/osa/build-resume.test.ts` (extend; existing cases unchanged): a ledger-backed interruption returns `drive` with `turnResume` and `foldedCommits: 0`, HEAD and the working tree unchanged; a safety failure returns `refused` with HEAD, refs, index and working tree unchanged.
- `src/dispatch/run-loop-resume.test.ts` (new) through `runDispatch` with a recording `runProcessFn`, real repo, fake adapters (the real `ClaudeCodeAdapter` for argv), `monitorOverride` short windows:
  - (AC12) A three-slot phase whose ledger shows slot 0 completed and slot 1 stopped: the first `runProcessFn` call on resume is for slot 1 (`archetype` executor, seat 1 provider, `turnIndex === nextTurnIndex`); slot 0 is never dispatched; the reviewer runs after it with the diff from `firstSlotHeadBefore`.
  - (AC13) The slot-1 provider is claude-code with a recorded uuid: argv contains `--resume <uuid>` adjacent and no `--session-id`; the prompt (stdin) contains `RESUME NOTICE: this turn was cut off` and the cut-off reason; the new ledger entry has `mode: "reopen"` and the same id.
  - (AC14) The fake returns `No conversation found with session ID: <uuid>` on the reopen attempt: that entry is `failed/session_rejected`, the next call carries `--session-id <new uuid>` and the `could not be reopened` note, the reviewer then runs normally with no note.
  - (AC17) The stopped turn's commit and an uncommitted file it left are present after the resume begins and at the end; no `reset`, `clean` or `checkout` git call is made during the resume (wrap `runProcessFn` to record every git argv and assert none of them); a continuity failure of the resumed attempt hard-resets only to `resumeBaseline`, so the stopped turn's commit stays an ancestor of HEAD.
  - `unfinished: null` dispatches nothing and returns `ok: true` with three completed turns listed.
- `src/dispatch/driver-loop.test.ts` (extend): `turnResume` reaches only the matching phase, which runs with `run_id === turnResume.phaseRunId`; the next phase gets a fresh run id and no `turnResume`.

## Part B (second agent)

Builds on Part A's commits: pre-change runs, the operator-supplied session id, end-to-end resume tests through the OSA pipeline / `osa_build`, docs, and the carried findings. Finish with at least one commit, e.g. `test: exact-turn resume end to end; docs for resuming at the unfinished turn`. If a test shows a defect in Part A's code, fix it in the same files and keep Part A's tests green.

### B.1 Pre-change runs (AC15) in `src/dispatch/turn-resume.ts`
```ts
/** Turn plan for a phase with no ledger entries, from its reconciled hand-over records. Returns null when none is found. Read-only. */
export async function planTurnResumeFromRecords(input: {
  readonly repoDir: string; readonly phase: number; readonly specPath: string; readonly boundary: string; readonly plan: readonly TurnPlan[];
}): Promise<TurnResumeStart | null>;
```
- Scan `.osa/runs/*/handoff/<phase>/*.json`; keep records that parse (non-draft) with `phase === phase`, `spec_ref.path === specPath`, `status === "completed"`, `repo.head_before` a descendant of or equal to `boundary`, and `repo.head_after` an ancestor of or equal to HEAD (a continuity-failed attempt was hard-reset away and drops out here). Group by `run_id`; use the group with the latest `completed_at`. Order by the file name's `NNN` prefix.
- Map records to slots in order: the k-th kept record fills slot k when its `role` equals that slot's archetype and (k > 0) `verifyContinuation(previous, record)` is CONTINUED; stop at the first mismatch. The unfinished slot is the next one; `lastAttempt` is null, `reopen` null, `cutOffReason` "the run was recorded before OSA kept turn sessions", `notReopenedReason` "no session id was recorded for it".
- `firstSlotHeadBefore` = slot 0 record's `repo.head_before`, or `boundary` when no record was kept. `nextTurnIndex` = 1 + the highest `NNN` of that phase run's files.
- For a pre-change run the unfinished turn gets the `cut_off_new_session` note even when it is slot 0 (it was cut off, its session is unknown).
- `planBuildResume`: when the ledger gives null, try `planTurnResumeFromRecords` before the phase-level path; a result goes through the same safety check and the same no-reset return as §A.4. When it also gives null (no record at all for the phase), the existing phase-level path runs unchanged.

### B.2 Operator-supplied session id (AC16)
- `src/mcp/tools/osa.ts`: `BuildInput` gains `session_id: z.string().trim().min(1).max(200).optional()` with the doc comment "Reopen this provider session for the unfinished build turn when resuming a run recorded without one. Only used when the build is resumed at a turn; ignored otherwise." Thread it through `launchRunJob` to a new `OsaCommandOptions.resumeSessionId`, then to `planBuildResume`'s `sessionId`.
- In `planBuildResume` (both the ledger and the records plan), with `sessionId` set and an unfinished slot:
  - the slot's provider must be `caller-chosen` and `isValidSessionId(idFormat, sessionId)` must hold, else `{ kind: "refused", reason }` naming the provider and the expected id format; nothing is changed;
  - if the unfinished turn already has a recorded id and it differs, refuse ("the run recorded session <id> for this turn; leave session_id out to reopen it");
  - otherwise `reopen = { id: sessionId, mode: "reopen" }` and the note kind is `cut_off_reopened`.
- `session_id` given to `osa_build` for a run that is not resumed at a turn: the build proceeds and the tool's message says it was not used (no refusal; it is optional data).
- Update the tool description (`BUILD_TOOL_DESCRIPTION`) in one sentence.

### B.3 End-to-end tests
- `src/osa/turn-resume-e2e.test.ts` (new) through the pipeline's resume path (`resumeBuild: true` with injected drive deps, the same way the existing build-resume pipeline tests do it), fake adapters and a recording `runProcessFn`:
  - (AC12, AC17) A two-phase build whose phase 1 finished and whose phase 2 stalled at slot 1 (first run with a silent fake and short `monitorOverride`): resuming dispatches phase 2 slot 1 first, never phase 1 or phase 2 slot 0; the stalled turn's commit and files survive; `build_turn_resumed` is emitted.
  - (simulated crash) A ledger with slot 1 `started` and a dead PID in the run lock: resume reclaims the lock and continues at slot 1 with the "OSA stopped before the turn finished" note.
  - (AC15) A pre-change run (hand-over records, no `build-turns.json`): resumes at the first unfinished slot on the kept files without error; no `--resume`/`--session` flag.
  - (AC16) The same with `session_id` = a valid uuid and a claude-code slot: the first call carries `--resume <that uuid>`. An invalid id, or an id for a codex slot, is refused with HEAD unchanged.
  - (AC18) Each unsafe state from §A.2 (at least a merge in progress, `index.lock`, and HEAD no longer containing a completed turn's commit) refuses with an explanatory message, no provider call, and HEAD, refs, index and working tree unchanged.
  - (AC19) A cancelled run is still refused by `osa_build`, as today (existing test kept; add the case where a ledger exists for it).
- `src/mcp/tools/osa.test.ts` (extend): `BuildInput` accepts and validates `session_id`; it reaches the pipeline options.

### B.4 README.md
Extend "Build-turn sessions" (or add "Resuming a build at the unfinished turn" right after it):
- Resuming an interrupted or errored build (a stall, the ceiling, a provider failure, a crash or a server restart; not a cancelled run) restarts at the turn that did not finish; finished turns are not run again; nothing is reset, cleaned or checked out.
- The unfinished turn reopens its recorded conversation with a cut-off note; when it cannot (provider marked `none`, no recorded id, a different provider in that seat now, or the provider refuses the id) only that turn runs in a new session with a note saying so.
- The safety check: what makes OSA refuse (merge/rebase/cherry-pick/revert/bisect in progress, `.git/index.lock`, unmerged files, detached HEAD, a finished turn's commit no longer on the branch, a missing working tree), that it changes nothing, and what the person should do (finish or abort the git operation, delete a stale lock only when no git process runs, switch back to the build branch).
- Runs recorded before this change resume at the unfinished turn found from their hand-over records; `osa_build`'s optional `session_id` reopens a conversation for that turn (claude-code: a UUID; opencode-cli: a `ses_` id).

### B.5 Carried findings and checks
- R2 removed (if Part A did not).
- Run `npm run check` as one foreground command with an explicit timeout. If the machine is saturated, run `node --test --test-concurrency=2 "src/**/*.test.ts"`, the typecheck and `node src/cli/main.ts doctor --boundary`, and report exactly what ran and what passed (R3). If `step14.test.ts` / `summary.test.ts` fail again under load, find the timing dependency and fix it without weakening an assertion or raising a timeout above 20000 ms.
- State in the handoff that the POSIX-only S4 test (`exec-activity-edge.test.ts`) still has not run, unless a POSIX machine was available.

### B.6 Part B verification
- Typecheck, all tests and the boundary scan pass (`npm run check`, or the lowered-concurrency equivalent with the result stated).
- `git diff package.json` shows no new dependencies.
- No new non-test file imports `node:child_process`; every git call added in this phase goes through `src/verify/git.ts` and `runProcess`.
- `grep` shows no `resetHard`/`resetSoft`/`clean`/`checkout` call on the turn-resume path other than the `resumeBaseline` rewinds of §A.5 step 6.
- Every spawning test sets `{ timeout ≤ 20000 }` and uses injected short windows.

## Acceptance-criteria mapping
| AC | Phase | Concrete check |
|---|---|---|
| 1–8 | 1 | Phase 1 tests keep passing |
| 9–11 | 2 | Phase 2 tests keep passing (session-ledger, session-support, adapter argv) |
| 12 | 3 | §A.7 run-loop-resume AC12 (first `runProcessFn` call is slot N); §B.3 pipeline case |
| 13 | 3 | §A.7 AC13: `--resume <recorded uuid>` and the cut-off note in the prompt |
| 14 | 3 | §A.7 AC14: refused reopen → only that turn re-runs in a new session with the "could not be reopened" note; reviewer normal |
| 15 | 3 | §B.1 `planTurnResumeFromRecords`; §B.3 pre-change case |
| 16 | 3 | §B.2 `session_id`; §B.3 AC16 case |
| 17 | 3 | §A.5 step 6, §A.7 AC17 (no reset/clean/checkout argv recorded; commit and uncommitted file survive); §B.3 stall and crash cases |
| 18 | 3 | §A.2 `checkResumeSafety`; §A.7 resume-safety tests; §B.3 AC18 cases (repository unchanged) |
| 19 | 3 | `classifyErroredBuild` unchanged; §B.3 AC19 case |
| 20 | 1, 2, 3 | Existing independence, `verify/git`, continuity/hash and attestation tests pass unchanged; resumed turns go through the same `runTurn` reconciliation and `verifyContinuation` |
| 21 | 1 | Phase 1 tree-kill tests keep passing |
| 22 | 1, 2, 3 | `npm run check` passes; `package.json` dependencies unchanged |
| 23 | 1, 2, 3 | All windows injected; every spawning test sets `{ timeout ≤ 20000 }` |

## Documentation sources
- https://git-scm.com/docs/git-rev-parse (`--git-path`, `--is-inside-work-tree`, `--verify`)
- https://git-scm.com/docs/git-merge-base (`--is-ancestor` exit codes)
- https://git-scm.com/docs/git-ls-files (`-u`, `--others --exclude-standard -z`)
- https://git-scm.com/docs/git-symbolic-ref (`-q HEAD` on a detached HEAD)
- https://git-scm.com/docs/git-diff (`--no-ext-diff --binary`)
- https://git-scm.com/docs/git#Documentation/git.txt---no-optional-locks
- https://code.claude.com/docs/en/sessions
- https://code.claude.com/docs/en/headless
- https://opencode.ai/docs/cli/
- https://nodejs.org/api/fs.html
- https://zod.dev/api

## Out of scope for this phase
- Capturing a provider-assigned session id after spawn (codex `thread_id`, antigravity `conversation_id`, copilot) and enabling caller-chosen sessions for those providers.
- Automatic re-dispatch of a stalled or ceiling-stopped turn within the same run (stall and ceiling stops stay failures of that run; they are resumed only through `osa_build`).
- Making a cancelled run resumable; any change to `classifyErroredBuild`'s rules.
- Changing `resume-state.json`'s schema or the ledger's schema; deleting or rewriting ledger entries.
- Removing a stale `.git/index.lock` or finishing/aborting a git operation on the person's behalf.
- A CLI flag for the session id (the resume entry point is `osa_build`).
- Any change to non-build timeouts, text calls, or any new dependency; running a provider CLI with a prompt.

## Spec assumptions
- The resumed phase reuses the interrupted phase's `run_id` (`phaseRunId`), so its new hand-over records and ledger entries sit next to the earlier attempts' ones; turn indices continue after the highest one used, so no path or ledger key is reused.
- A slot counts as finished only when its latest attempt's record is completed, still on the branch, and passes continuity against the previous finished slot (Phase 2 finding R1); everything else in the slot is unfinished.
- The safety check runs only on the turn-level path, where it guards against acting on a repository OSA cannot prove safe; the phase-level path (no ledger entries and no hand-over records for the phase) keeps today's behaviour and tests.
- An operator `session_id` that contradicts a recorded id is refused rather than preferred, so OSA never attaches a turn to a conversation other than the one it recorded without the person removing the conflict.
- Phase 2's two accepted Phase 1 deviations (Windows `conhost.exe` excluded from descendants; no stall decided on a baseline round) stay accepted.
