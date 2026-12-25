# Phase 3: B1b, one test-suite run per code state, before the reviewer, and acceptance on the exact commit

## Goal
OSA runs the approved test command itself, once per code state, after a phase's executor turns and before its reviewer turn. It gives the reviewer the result and the commit tested, and accepts a phase only on a `passed` result for the code state being accepted.
- A result belongs to one code state. Any later code change (fix turn, continuity retry, reviewer change, resume) makes it stale, and the suite runs again. A commit that changes only files under `runs/` is not a code change.
- Every attempt is kept in `.osa/runs/<osa-run-id>/suite-runs.json` (Phase 2's store, the only authority) and mirrored into `measurements.json`.
- A failing, timed-out, cancelled or not-started run is never a pass. It gets at most one bounded fix turn through the existing retry budget. After that the run stops as unverified, all work is kept, and `resumeBuild` can carry it on.
- A missing or unknown command, or a run that predates the pin, is reported as "tests unverified" in the phase record and the final summary, never as passed. Such runs continue on the reviewer's verdict.
- The baseline from Phase 2 labels a failure as pre-existing, or "cannot tell".
- The spec-author prompt, the protocol instructions and the initial executor context tell agents to run only tests relevant to the files they touched (and their dependents where that can be determined), and stop asking for repeated full runs.

## Scope
- `src/dispatch/run-loop.ts`: one OSA-owned suite step between the last executor slot and the reviewer slot, one acceptance check after the reviewer slot, and the bounded fix turn. The step is reached only through an injected callback; `run-loop.ts` imports nothing from `src/osa/` except types (current layering).
- `src/dispatch/driver-loop.ts`: forward the callback to every phase's `runDispatch` (like `runProcessFn`).
- `src/dispatch/prompt.ts`: the reviewer's suite-result paragraph; the targeted-testing sentence in the protocol instructions.
- `src/dispatch/turn-ledger.ts`: an optional `purpose` field on ledger entries.
- New `src/osa/suite-gate.ts`: the callback's implementation (code-state equality, reuse, staleness, running through `runTestSuite`).
- `src/osa/pipeline.ts`: build the gate from the approved pin, the phase "tests" line, the summary line, the warnings for changed paths.
- `src/osa/step14.ts`, `src/osa/summary.ts`: deterministic "Tests:" lines.
- `src/osa/spec.ts` and `initialExecutorContext` in `src/osa/step14.ts`: targeted-testing instructions.
- `src/domain/errors.ts`: one new exit code.
- Docs: `docs/osa/DEFAULT_CHANGES.md` (Phase 3), `docs/osa/MEASURING.md`, README (one paragraph).

Must not change: continuity verdicts and their checks, the existing one continuity retry per slot, the missing-handoff and network retries, attestation and hashing, the stall monitor, exact-turn resume of agent turns, provider adapters, and every existing test. A run without a gate callback (every existing caller and every legacy run) behaves byte-for-byte as today.

## Interfaces and contracts (shared by both parts)

**Code state.** `sameCodeState(repoDir, a, b): Promise<boolean>` in `src/osa/suite-gate.ts`: true when `a === b`, or when every path in `changedPaths(repoDir, a, b)` (`src/verify/git.ts`) starts with `runs/`. Any git error returns false (that forces a run, never a reuse). `.osa/` is never committed, so it needs no rule. `BUILD_COMPLETE.md` at the root counts as a change (the PRD exempts only `runs/`).

**The callback** (type declared in `src/dispatch/`, for example in a new `src/dispatch/suite-gate-types.ts`, so dispatch keeps importing only types):
```
interface PhaseSuiteGate {
  verify(input: { phase: number; phaseRunId: string; point: "before_review" | "acceptance" }): Promise<SuiteVerdict>;
}
type SuiteVerdict =
  | { kind: "passed"; testedCommit: string; reused: boolean; entryId: string; durationMs: number | null }
  | { kind: "not_passed"; testedCommit: string | null; result: "failed" | "timed_out" | "cancelled" | "could_not_start"; entryId: string; logPath: string | null; baseline: BaselineLabel }
  | { kind: "unverified"; reason: "no_command" | "unknown_command" | "not_approved" | "store_unreadable" };
type BaselineLabel = "pre_existing" | "new" | "cannot_tell";
```
`RunDispatchDeps.suiteGate?: PhaseSuiteGate` and `DriveDispatchDeps.suiteGate?` (forwarded unchanged to every phase). Absent means today's behaviour exactly.

**`verify` behaviour** (`createSuiteGate({ repoDir, osaRunId, pin, measurements, events, runTestSuiteFn? })`):
1. Read HEAD. Read the store with `readSuiteRuns`; an unreadable store gives `unverified/store_unreadable` (never a pass, never overwrites the file).
2. Pin without argv: `unverified` (`no_command` for `none`, `unknown_command` for `unknown`); nothing is spawned. Unapproved pin: `unverified/not_approved` (should not happen; Phase 2's runner also refuses).
3. Reuse: if a `phase` entry for this phase with `result: "passed"` exists whose `tested_commit` has the same code state as HEAD, return it with `reused: true` and spawn nothing. A non-pass entry is reused only within the same OSA session (the gate keeps an in-memory set of commits it ran); after a resume, the first `verify` for a code state with only non-pass entries runs again, once.
4. Otherwise call `runTestSuite(kind: "phase", phase, phaseRunId)`, mirror the entry with `recordSuiteRun`, emit `test_suite_run` `{ kind: "phase", phase, result, duration_ms }`.
5. Staleness: after every `verify`, each earlier entry of this phase whose code state differs from HEAD is mirrored with `stale: true` (only the stale flag changes; Phase 1 rule R4). `suite-runs.json` stays append-only: staleness there is computed, never stored.
6. Baseline label for a non-pass, from the run's baseline entry with the same `command_sha256`: `pre_existing` when it `failed`; `new` when it `passed`; `cannot_tell` when there is no such entry or its result is anything else.
7. `changedPaths > 0` from `runTestSuite` adds one warning per run: "The test command changed <n> file(s) outside .osa/ while it ran; they were left in place." (no names, no contents). Also wire this for Phase 2's baseline run (carried over).
8. `verify` never throws for a test outcome. A store write failure becomes `unverified/store_unreadable` plus one warning.

**Run-loop placement.**
- `before_review`: after the last executor slot has a `CONTINUED` (or first-slot) record, and before the reviewer slot's diff and prompt are built. Also when a resumed phase starts at the reviewer slot (`turnResume` with the reviewer slot unfinished) or with every turn finished.
- `acceptance`: after the reviewer slot's record is `CONTINUED` (including after its continuity retry), before `runDispatch` returns `ok: true`. Usually a reuse (the reviewer commits only under `runs/`).

**Outcomes in the run loop.**
- `passed`: continue. The reviewer prompt gets the paragraph below.
- `unverified`: continue on the reviewer's verdict. The reviewer prompt states tests are unverified and why. `RunResult` gains `tests: { state: "passed" | "unverified" | "not_passed"; commit: string | null; reason: string | null }` (optional field, so existing consumers are untouched).
- `not_passed` at `before_review`: one fix turn if the budget allows (below), then `verify` again. If still not passed, or no budget: return `ok: false`, `exitCode: ExitCode.TESTS_NOT_PASSED` (new value 26), problem "Phase <n>: the test command did not pass at <sha12> (<result>, <baseline label>). The run stopped as unverified; all work is kept and it can be carried on." No reviewer turn is dispatched.
- `not_passed` at `acceptance`: no fix turn (the reviewer's verdict must cover the accepted code). Return `ok: false` with `TESTS_NOT_PASSED` and the same kind of problem.
- A cancellation during `verify` propagates exactly as a cancelled turn does today.

**Fix turn.**
- Allowed only when the last executor slot has not used its bounded continuity retry in this phase, and the ledger has no `purpose: "fix"` entry for this phase (so a resume never grants a second one). It counts against the existing retry budget, not a new one.
- Dispatched as another attempt of the last executor slot: same slot index and provider, next turn index, `prevRecord` = that slot's accepted record, with a retry note: "FIX NOTICE: OSA ran the project's test command at commit <sha> and it <result>. The last 16 KiB of its output is in <repo-relative log path>. Fix the cause, run the relevant tests, and commit. Do not change the test command or package.json scripts.test." No output text is copied into the prompt.
- Its ledger entry has `purpose: "fix"` (new optional field; absent on every existing entry and on every other attempt). Its record goes through `verifyContinuation` against the executor's record. A non-`CONTINUED` verdict ends the phase with `CONTINUITY_FAILED`, as a failed retry does today; there is no further retry.
- The reviewer's diff still starts at the first slot's `head_before`, so it includes the fix.

**Reviewer prompt paragraph** (`BuildReviewerPromptParams.suiteResult?`, omitted when absent so existing prompt tests stay byte-identical). Plain sentences built by OSA from the verdict only:
- passed: "OSA ran the project's test command on commit <full sha>: passed (<duration>)."
- unverified: "OSA did not run the project's tests for this phase: <reason sentence>. Treat the tests as unverified."
- It never contains argv, output or model text.

**Exit code.** `TESTS_NOT_PASSED: 26` in `ExitCode`, with a doc comment. The driver treats it like any failed phase (stops), and `resumeBuild` carries the phase on: `planBuildResume` already resumes a phase whose turns all finished; the next `verify` runs again (rule 3).

**Phase record and summary.**
- `runStep14` input gains `tests` from `RunResult.tests`; the phase note gets one deterministic line, not model text: "Tests: passed at <sha12>." / "Tests: unverified (<reason>)." / "Tests: did not pass at <sha12> (<result>, <baseline label>)."
- `RunSummaryInput` gains per-phase test lines and the summary shows them. A run with no command, an unknown command, or a legacy run without a pin says "tests unverified" for every phase and never "passed". The legacy wording: "tests unverified: this run started before OSA ran test commands".
- `PhaseRecord` (memory) is unchanged.

**Measurements.** `osa_process.per_phase_full_suite` is `true` when a gate is in use, else `false`. Stage spans are unchanged; suite durations are in `osa_suite_runs`.

**Suite output stays local.** Before the first log is written, `runTestSuite` ensures `.osa/runs/<osa-run-id>/suite-output/.gitignore` contains `*`, so an agent's `git add -A` cannot commit test output. Write it only when absent; never overwrite or delete a file OSA did not write. This is scoped to the directory OSA owns and is not the general "keep OSA files out of history" feature, which the PRD lists as out of scope.

## Part A (first agent)

### Files
- `src/dispatch/suite-gate-types.ts` (new, types only), `RunDispatchDeps.suiteGate`, `DriveDispatchDeps.suiteGate` and forwarding in `driver-loop.ts`.
- `src/osa/suite-gate.ts` (new): `sameCodeState`, `createSuiteGate`, the baseline label.
- `src/osa/test-runner.ts`: the suite-output `.gitignore`.
- `src/dispatch/turn-ledger.ts`: `purpose: z.enum(["fix"]).optional()`.
- `src/dispatch/run-loop.ts`: the `before_review` and `acceptance` calls, the fix turn, `RunResult.tests`.
- `src/dispatch/prompt.ts`: `suiteResult` paragraph.
- `src/domain/errors.ts`: `TESTS_NOT_PASSED`.

### Tests (Part A)
Fake test commands are small Node scripts run as `[process.execPath, script, ...]`, as in Phase 2. A fake script that reads a file in the repo to decide its exit code lets one test make the suite fail first and pass after a fix commit. Windows short: scale with `loadScale()`.
1. `sameCodeState`: same commit; a commit touching only `runs/x.md`; a commit touching `src/a.ts`; a commit touching both; an unknown oid gives false.
2. `verify` unit tests with an injected `runTestSuiteFn` spy: pin `none` gives `unverified/no_command` and no call; a passed entry for the same code state is reused with no call; a `runs/`-only commit after a pass is reused (AC9); a code commit after a pass runs again and the earlier entry is mirrored stale (AC8); a corrupt store gives `store_unreadable` and the bytes are unchanged; a non-pass entry is re-run by a fresh gate (resume) but not by the same gate.
3. Baseline label: baseline failed gives `pre_existing`; baseline passed gives `new`; no baseline or a baseline `timed_out` gives `cannot_tell` (AC12).
4. Run-loop (fake provider, as in `src/dispatch/run-loop*.test.ts` fixtures) with a gate that passes: the gate is called exactly once with `before_review`, then the reviewer prompt contains the full SHA and "passed"; `acceptance` reuses it (the fake reviewer commits only under `runs/`), so the fake command runs exactly once per phase (AC7).
5. Reviewer that commits a code file: `acceptance` runs the suite again on the new commit, and the first entry is stale (AC8).
6. Failing suite then fix: the fix turn is dispatched once, with the FIX NOTICE and the log path and no output text, its ledger entry has `purpose: "fix"`, the suite runs again on the new commit, passes, and the reviewer runs. Two entries are kept (AC10).
7. Always failing, timed out (timeout ~1.5 s), cancelled, and a nonexistent program: each is recorded with its own result, never `passed`; after at most one fix turn `runDispatch` returns `ok: false`, `TESTS_NOT_PASSED`, no reviewer turn; every commit and an uncommitted file left by the fix turn are still present (AC11).
8. Budget: when the last executor slot already used its continuity retry, a failing suite gets no fix turn.
9. No gate (`suiteGate` absent): the existing run-loop tests pass unchanged, and a new spy test shows no suite call and an unchanged reviewer prompt.
10. The suite-output `.gitignore` exists after a run and `git status --porcelain` lists no `suite-output` path.

## Part B (second agent)

### Files
- `src/osa/pipeline.ts`: create the gate when the pin is approved and has an argv, or when the pin is `none`/`unknown` (gate returns `unverified`); pass it through `deps.drive`; no gate for a legacy run (no pin) or an unreadable pin. Add the changed-paths warning for the baseline. Feed `RunResult.tests` into step 14 and the summary.
- `src/osa/step14.ts`, `src/osa/summary.ts`: the "Tests:" lines.
- `src/osa/spec.ts`, `initialExecutorContext`, `src/dispatch/prompt.ts` protocol text: targeted testing (wording below).
- `src/osa/phase3-e2e.test.ts` (new): fake-provider pipeline tests patterned on `src/osa/test-command-e2e.test.ts`.
- Docs.

### Targeted-testing wording (AC6)
- Spec-author hard rule: "Tell agents to run the tests relevant to the files they change, and the tests of code that depends on those files where that can be determined. Do not tell agents to run the whole test suite repeatedly: OSA runs it once per code state and gives the reviewer the result."
- Protocol instructions: replace the parenthetical "(a whole test suite, a long build)" sentence so it tells agents to run the tests relevant to the files they changed and their dependents, and states that OSA runs the full suite itself before the review. Keep the two-minute foreground rule.
- `initialExecutorContext`: one short "Testing" paragraph with the same rule.
- A test asserts the three texts contain the targeted rule and none contains an instruction to run the full suite repeatedly (search for "full test suite" / "whole test suite" next to "run" outside the "OSA runs" sentence).

### Tests (Part B)
1. AC7 end to end: approved fake command, two-phase fake run. The marker file has 1 (baseline) + 1 per phase lines; each reviewer prompt contains its phase's tested SHA; `suite-runs.json` has one `phase` entry per phase whose `tested_commit` equals HEAD before the reviewer turn; `measurements.json` mirrors them and `osa_process.per_phase_full_suite` is true.
2. AC9: step 14 and reviewer commits under `runs/` never trigger a second run in the same phase.
3. AC11/AC34 resume: a suite that fails until a file exists. First run stops with `TESTS_NOT_PASSED` after one fix turn (the fake fix does not fix it). The test then creates and commits the file, runs `resumeBuild`, and the run completes; the store keeps every attempt, and no second fix turn is dispatched.
4. AC12 reporting: baseline failed and phase failed gives "pre-existing" in the phase note and the problem; baseline passed gives "new".
5. AC19: no markers (`none`) and an `unknown` repository both finish on the reviewer's verdict, and the phase note and the summary say "tests unverified" and never "passed"; nothing executes.
6. AC34 legacy: a `fromSpec` run with the pin deleted (Phase 2's pattern) runs with no gate: no suite runs, the reviewer prompt has no suite paragraph, the summary says the run started before OSA ran test commands.
7. AC3: marker strings in the fake command's output never appear in `measurements.json`, `suite-runs.json`, events, warnings, the reviewer prompt or the summary.
8. Changed paths: a fake command that writes a file gives one warning with a count and no file name, for both the baseline and a phase run.
9. AC6 template test (above).

Finally: `npm run typecheck`, the full suite once (`npm test`, foreground with a timeout, or in chunks), and `node src/cli/main.ts doctor --boundary`. The adapter tests must pass unchanged.

### Docs
- `docs/osa/DEFAULT_CHANGES.md` `## Phase 3`, each with previous behaviour, new behaviour, justification, opt-out:
  1. OSA runs the approved test command once per code state before each review, and accepts a phase only on a pass for that code state. Opt-out: none for runs with an approved command (`tests.detect: false` without `tests.command` turns tests off, reported as unverified).
  2. A failing suite gets at most one fix turn from the existing retry budget, then the run stops as unverified (`TESTS_NOT_PASSED`, exit code 26) and is resumable.
  3. The reviewer prompt includes the suite result and commit.
  4. Phase notes and the summary carry a "Tests:" line.
  5. Agents are told to run targeted tests, not the whole suite repeatedly.
  6. `suite-output/.gitignore` is written.
  7. Legacy runs keep the old process.
- `docs/osa/MEASURING.md`: `per_phase_full_suite`, `kind: "phase"` entries, staleness, and that defect measure 3 counts only non-baseline, non-stale failures.
- README: one paragraph on the per-phase run and `TESTS_NOT_PASSED`.

## Carried over from the Phase 2 review
- The baseline's `changedPaths` is returned by `runTestSuite` but the pipeline ignores it; Phase 2's edge case required a warning. Part B test 8.
- Phase 2 test 13 (`killTree` off by default keeps `spawnOnce`'s current spawn options) has no test. Part A adds a spy or option-capture test in `src/util/exec*.test.ts`.
- The S3 `git status` half is not met because `.osa/` is untracked and not ignored in target repositories. Phase 3 does not decide that (PRD out of scope: keeping OSA's files out of the target's history); it only ignores `suite-output/`, which holds test output. The broader decision stays an open question for the person.
- `writePin` throws on a write failure at spec time and is not fail-soft. Keep it a hard error (an unpinned run would be silently unverified), but give it a plain message: "OSA could not save the test command for this run (<path>); nothing was built." Part B adds a test with an injected unwritable `.osa/runs/<id>` (a file in place of the directory).
- R2's test checks one warning but not the time bound. Part B adds an elapsed-time assertion (flush bound plus a generous margin, scaled with `loadScale()`).

## Acceptance-criteria mapping (this phase)
| AC | Check |
|---|---|
| 1 (suite part) | Part B test 1 (`osa_suite_runs` per phase with result, duration, tested commit). |
| 3 | Part B test 7. |
| 6 | Part B template test. |
| 7 | Part A test 4; Part B test 1. |
| 8 | Part A tests 2 and 5; Part B test 3 (resume). |
| 9 | Part A test 2; Part B test 2. |
| 10 | Part A test 6; acceptance requires a passed entry for the code state (Part A tests 4 to 7). |
| 11 | Part A test 7; Part B test 3. |
| 12 | Part A test 3; Part B test 4. |
| 19 | Part B test 5. |
| 34 | Part B tests 3 and 6; ledger `purpose` optional. |
| 35 | `DEFAULT_CHANGES.md` Phase 3 and a doc test. |
| 36, 37, 38 | Adapter tests unchanged; typecheck, full suite, boundary scan; no new dependency. |

## Edge cases
- The reviewer's continuity retry resets to the executor's head: `acceptance` then reuses the `before_review` result if the code state matches.
- A fix turn that commits nothing: `verify` reuses the in-session non-pass result for the same commit, so the run stops without a second spawn.
- A fix turn that edits `package.json` `scripts.test`: drift is reported (Phase 2), the pinned command keeps running.
- HEAD cannot be read: `could_not_start` with `tested_commit: null`, treated as `not_passed`.
- A suite that passes only because it changed files: changed-paths warning; the tested commit is still HEAD before the run.
- Parallel parts (Phases 6 and 7) will call the same gate on the integrated commit; keep `verify` free of slot assumptions.

## Out of scope for this phase
- Shorter specs and the criterion mapping check (Phase 4), process levels (Phase 5), parallel parts (Phases 6 and 7).
- Ignoring `.osa/` as a whole in target repositories; stopping project memory from committing `.osa/memory`.
- The fixed post-run defect check (MEASURING.md measure 5) stays "not yet defined".
- Changes to continuity checks, retry budgets other than the fix turn's use of the existing one, the stall monitor, attestation.

## Spec assumptions
- A failure found after the reviewer turn gets no fix turn, because a fix would change code the reviewer did not review; the run stops as unverified and is resumable.
- A non-pass result is re-run once when a resumed session first reaches it, because the person may have fixed the environment or code; within one session a code state runs at most once.
- `BUILD_COMPLETE.md` counts as a code change, so a final phase whose reviewer writes it reruns the suite once. The PRD exempts only `runs/`.
- The fix turn is allowed only when the last executor slot has not used its continuity retry, which is how it "counts against the existing retry budget" (PRD safe assumption).
- Runs with `none` or `unknown` get a gate that only reports `unverified`, so the reviewer and the summary say so; legacy runs get no gate at all, which keeps their original process.
