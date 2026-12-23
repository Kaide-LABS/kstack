# Planner repair, 2026-12-23 (branch `fix/planner-parts`)

Repairs to `fix/planner-parts` (tip before this work: 0a7784a) after the hostile review in `REVIEW_PLANNER.md` (branch `review/planner-parts-opus`). Owner decisions A to H were implemented as written; where the code limited a decision, the safer option was taken and is named below. No real model was run and no benchmark was run.

## What changed, per item

**A. Safety first, split second** (`src/dispatch/phase-shape.ts`, `manyPartsLines`).
- Before: "ONE PART PER UNIT" for units that "do not import each other", and the "fewest parts / when in doubt use fewer" wording removed. The review's example (store + add/list/remove commands) fitted the trigger.
- After: the old wording is back ("Use the fewest parts that stay correct; when in doubt use fewer. Two is the normal answer."). More than two parts only for units that import NOTHING from each other AND need NOTHING shared (no shared module, store, config, helper or types file, no index/integration file over several units). Units that all go through one shared module: write `Parts are not independent.` with a reason, or keep the shared module with its users. The prompt gives "three commands that all read and write through one store" as the example.
- Test: `parallel-many-planning.test.ts` ("a store plus add/list/remove commands ... keeps it sequential or grouped") and the rewritten wording test.
- **Code-level check in `planPartSplit`: NOT added.** A shared module that several parts import is not in any `Files:` line (the review's spec lists `src/store.js` only in Part A and the commands' files in B to D), so no check over file lists can see it, and a path-name guess (`store`, `shared`, `common`) is what the owner ruled out. The only reliable check would read the parts' prose for imports, which is neither reliable nor from file lists. The test records the gap: `planPartSplit` still accepts those file lists, so the prompt is the only guard.

**B. The index file.** The code has no way to mark one part as depending on the others (`planPartSplit` returns parallel for all parts or sequential for all), and the combine step does not build an index. Neither option (1) nor (2) is supported without a big change, so the third option was taken: the planner is told that a request with an index or integration file that imports several units is NOT split into parallel parts (`Parts are not independent.`), and the "index belongs to the LAST part" line is gone, which removes the contradiction between "independent" and "imports from several units". Also reworded the next-phase line (`nextPhasePartLines`) and the spec author's outline (`src/osa/spec.ts`) that said "one per independent unit". Consequence: the `fourmods` benchmark task, which has an `src/index.js` over all four modules, is now expected to come out sequential or grouped, so it is no longer a showcase of four parts. Nobody has run it with this wording.

**C. Intake prompt** (`src/osa/intake.ts`). Before: every intake prompt said "AT MOST 40 ... merge related criteria into one" and the JSON shape said "AT MOST 40 items". After: both are removed from the first prompt; the limit wording is only in the re-ask (`retryNoteFor`), when the rejected reply had more than 40 criteria. Test: `intake.test.ts` compares sha256 of the whole prompt with the hash of the prompt origin/main builds for the same input, with and without `quoteStatedRules`; it fails on 0a7784a.

**D. Visible cut.** A request over 16000 characters now emits a `request_cut` event (`dropped`, `kept`; new name in `src/osa/events.ts`) and adds a safe assumption to the plan the person reviews (`requestCutNotice`, only when the plan has fewer than 60 assumptions, the schema limit). It is still also in the PRD marker. A request within the limit gets neither. Test: `intake.test.ts` "a request cut at 16000 characters is reported at intake".

**E. Bench accounting** (`bench/lib/compare.ts`, `runner.ts`, `fake.ts`).
- A run is dead (`isDeadRun`) when it has an error, never overlapped builders, and: for a swarm row that records parts, `parts_made` is 0; otherwise it has no measured build time. Dead runs are shown as ERRORED (a line, and `ERRORED` in the parts cell when all swarm runs of a task died), are not "did not split", are not in the parts range, and their wall, tokens and checks are out of the medians and the defect count. The runner records no `parts_made` at all for a run with no measurement record.
- Verdict: INCONCLUSIVE when no swarm run finished, or when some swarm run died and fewer than 2 finished. **Choice:** the owner's text read "fewer than 2 swarm runs finished"; applied to every benchmark it would make a benchmark that planned a single run (several existing tests and CLI defaults use 1 repeat) always INCONCLUSIVE, so the 2-run rule applies only when a swarm run died. A run that errored after it built (it has a build time or made parts) is counted as before.
- Fake cost model (comment above `PART_SPEC_READ_MS` in `fake.ts`): each part beyond the second costs spec read 8 s + setup 4 s on its builder, 2.5 s in the combine, 6 s in the review, and 4% of the sequential tokens. The builder work is still split evenly. The fake still ignores `--seats` (not fixed).
- Tests in `bench/lib/manypart.test.ts` (four new ones).

**F. Config comment** (`src/domain/osa-config.ts`): reworded, no entry added. It now says the rule applies only when `enabled` is true, the level is full and `maxParts` is above 2. No test (a comment).

**G. Weak test.** The test "two replies over the limit still fail" now also asserts the retry note ("The rule that failed ... your reply had 60", "Merge related criteria into at most 40") in the second prompt and its absence from the first.

**H. Not yet measured.** `docs/osa/DEFAULT_CHANGES.md` has a "Not yet measured" section (over-splitting on requests not in the prompt's words, a 3+ file request that must stay at 1 to 2 parts, the exact bench commands to run later). The planner entry no longer says the five 4-part runs measure the current wording; they were made with an earlier one.

## Proof

- `npm run typecheck`: clean.
- `node scripts/test-tiers.mjs --check`: manifest ok, 327 test files (no new test files, so no `--update`; no entries changed).
- Fail before / pass now (previous code = 0a7784a, with only the missing exports stubbed where a test file could not load):
  - `parallel-many-planning.test.ts`: tests 3, 4 and 5 fail on 0a7784a, pass now (11 old tests pass on both).
  - `intake.test.ts` (stubs for `requestCutNotice`/`requestCutOf`): C (byte-for-byte prompt) and D (request cut) fail on 0a7784a. G ("two replies over the limit") fails on main's src with only the exports stubbed (it passed there before this change).
  - `bench/lib/manypart.test.ts`: the four new tests fail on 0a7784a (14 to 17), 13 old tests pass.
- Every changed test file, 20 runs each: node 22.24.0 and node 24.24.0: `parallel-many-planning.test.ts`, `intake.test.ts`, `bench/lib/manypart.test.ts`: 0 failures in 120 runs. (`bench.test.ts`/`resume.test.ts` were not edited; they pass in the full run.)
- Full `npm test` on node 22: see the end of this file.

## What is still not verified

- No real model was run: not the new planner wording, not the intake prompt, not the benchmark. Whether a model follows "stay sequential when units share a store" is untested; the prompt tests only show the wording is present.
- The shared-module case has no code guard (see A).
- Over-splitting on requests not in the prompt's words, and a 3+ file request that must stay at 1 to 2 parts, are open (see H in `DEFAULT_CHANGES.md`).
- `fourmods` was written to show four parts and is now expected to be sequential; the benchmark task for "must stay small" does not exist yet.
- The token-cost estimates in `DEFAULT_CHANGES.md` are still estimates.
- Fake mode ignores `--seats`; `partsMade` still counts parts built in parallel, not parts the planner wrote (review nits, not changed).

## Full test run (node 22.24.0, `npm test`, after the last code change)

3538 tests, 3498 pass, 2 fail, 38 skipped. The 2 failures are the known unrelated ones: `watch-e2e` ("compiled dist/cli/main.js serves watch and status --json", needs a build) and `no-progress-stop` ("a spinning grandchild is killed ..."). An earlier full run had a third failure, `measuring-doc.test.ts` (my "Not yet measured" heading broke the Phase 3 entry format check); it was fixed by making it a `####` heading, and the final run above passes it. The review counted 3532 tests on 0a7784a; this run has 6 more.

# Round 2 (after the second review, `REVIEW_PLANNER_2.md`)

Fixed on `fix/planner-parts`, tip before this round 1da2b52. No model was run; nothing was merged or rebased onto main. Each item has a test that fails on 1da2b52 and passes now (shown below).

## 1. DEFECT 1: `isDeadRun` (bench/lib/compare.ts)

- **Changed**: a run is dead only when it has an error AND no measured build wall time (`build_wall_ms` null). `parts_made` is no longer used: 0 also means "built in sequence". A run that built (any build wall time) and then failed keeps its wall, tokens and failed checks in the numbers.
- **Before/after**: the reviewer's rows (3 sequential at 1000 s; 2 swarm at 100 s with 40/40 checks; 1 swarm built in sequence, 3000 s, 30 of 40 checks failed, `error: "osa exited 1: phase 1 review failed"`). Before: that row was dead, `extra defects: 0`, OVERALL PASS. Now: `extra defects: 30`, FAIL, OVERALL FAIL. Test `round 2: a swarm run that built in sequence (parts_made 0) and then failed is NOT dead...` fails on 1da2b52, passes now. The old `dead()` helper in the tests had a build time; it now has none (a run that died before building).
- **Chose**: no new "build started" field; `build_wall_ms` is already null exactly when the build stage never ran (the runner test for a missing record shows it).
- **Not verified**: that a real failed sequential-built swarm run has `build_wall_ms` set exactly like that (derived from `measure.ts`, as the review said); no real run.

## 2. DEFECT 2: finished-run floor

- **Changed**: per task and per arm: a task with fewer than 2 finished swarm runs or fewer than 2 finished sequential runs is INCONCLUSIVE (`tooFewFinished` on the task, a `NOTE` line in the report); the overall verdict is INCONCLUSIVE if any task is. It applies when nothing died too, so a 1-repeat benchmark is INCONCLUSIVE (the default `--repeats` is still 1; the README now says a verdict needs 2).
- **Before/after**: tests for the reviewer's two-task case (fourmods 1 finished of 3, t2 2 finished: was PASS, now INCONCLUSIVE), a 1-run benchmark (was PASS), and 1 of 3 sequential finished (was PASS): all three fail on 1da2b52, pass now.
- **Cost**: eight existing tests assumed one run per arm gave PASS (`bench.test.ts`, `resume.test.ts`, `manypart.test.ts` CLI runs). They now use 2 repeats; none of their assertions was weakened.
- **Not verified**: whether a default of `--repeats 1` should itself be raised (left alone; the report says INCONCLUSIVE).

## 3. DEFECT 3: `manyPartsLines` (src/dispatch/phase-shape.ts)

- **Changed**: the wording now says a two-part split is judged by rules (a) and (b) exactly as before; "Otherwise do NOT split into parallel parts" is gone. The guard reads: write THREE or more parts only when the units import nothing from each other and share nothing (no module, store, config file or existing helper you would have to list in more than one part's `Files:` line, no index/integration file); otherwise "do NOT write three or more parts: write two parts (grouping the units that share something into the same part), or use (b)". The 'Parts are not independent.' route for an index/integration file is kept. "Use the fewest parts that stay correct; when in doubt use fewer. Two is the normal answer." is kept.
- **Evidence**: new test `maxParts 4 keeps the old two-part rules (a) and (b) ...` asserts on text. Tests 3, 4, 5 and 6 fail on the old file (old wording), pass now. The test says in a comment that it cannot prove model behaviour.
- **Not verified**: that any model writes a two-part split for two modules that share a helper at maxParts 4, or splits four independent modules four ways. Only a real-model run can show over- or under-splitting.

## 4. DEFECT 4: docs and task

- **Changed**: `bench/README.md`: fourmods (it has an index) is described as the control task the new rule expects NOT to be split many ways; the new `bench/tasks-large/fourindep` is the task meant to show the many-part speed-up (README commands now use it). `fourindep` is fourmods without `src/index.js`, its test and its 2 index checks; the goal says no index/barrel, no shared helper, no shared config. 38 checks (csv 9, markdown 10, recur 10, limits 9), same fixture and four reference modules. Test `fourindep: ...` checks: no file but the four modules and their tests, imports only `node:` or the module's own file, the reference passes 38/38 and its own tests, an empty repo fails 38/38, removing one module fails only that module's checks. The existing `larger tasks` self-check in `bench.test.ts` also covers it (25 to 40 checks).
- **Manifest**: `node scripts/test-tiers.mjs --update`: no entries changed (no new test file).
- **Not verified**: fake mode still makes as many parts as are allowed on either task (it cannot show the planner's decision); no real run of either task.

## 5. DEFECT 5: cut notice

- **Changed**: `runIntake` no longer adds the notice as an assumption (so the 60-assumption cap cannot drop it); `IntakeResult.requestCutNotice` carries it. The pipeline pushes it to the run report's `warnings` (the list the CLI prints and `osa_plan` tells the agent to show) and the event `request_cut` stays. When intake runs again after the person answers the recommended questions, `announceCut: false` stops the second event and the pipeline pushes the warning once.
- **Tests** (all fail on 1da2b52, pass now): pipeline: 15999/16000 no warning and no event, 16001 one warning and one event; 60 assumptions + 17000 characters: warning present; broad request with a nudge answer (intake ran twice): one warning, one event. `intake.test.ts`: the result carries the notice, no assumption, and `announceCut: false` emits no event.
- **Not verified**: the CLI/MCP printing of `warnings` was not re-run end to end here (taken from the review's reading of those code paths).

## 6. Nits

- Test 5 title: now "... both say two is the normal answer".
- Fake-mode test: `fakeBuild` has a new optional `workScale` (default 1, so no default constant changed). The test runs both 2 and 4 parts at 20% builder work and asserts 4 parts are NOT faster than 2 there, and that 4 parts are still faster at full size. Mutation check: with the extra-part costs removed from `fake.ts` the test fails.
- `osa-config.ts`: the `enabled` comment now matches `decideParallel`; the `maxParts` comment says three or more parts.
- `docs/osa/DEFAULT_CHANGES.md`: the many-parts entry reworded to the new guard.

## Round 2 proof

- `npm run typecheck`: clean. `node scripts/test-tiers.mjs --check`: manifest ok, 327 test files (264 fast, 63 slow).
- Full `npm test` on node 22.24.0: 3546 tests, 3506 pass, 2 fail, 38 skipped. The 2 failures are the known unrelated ones: `watch-e2e` ("compiled dist/cli/main.js serves watch and status --json", needs a build) and `no-progress-stop` ("a spinning grandchild is killed ...").
- Every changed or new test file (`intake.test.ts`, `pipeline.test.ts`, `parallel-many-planning.test.ts`, `bench/lib/manypart.test.ts`, `bench/lib/bench.test.ts`, `bench/lib/resume.test.ts`), 20 runs each: node 22.24.0 0 failures in 120 runs; node 24.24.0 0 failures in 120 runs. No test had to be rewritten.
- Before (1da2b52) the new round-2 tests failed: manypart 16, 17, 18 (compare); parallel-many-planning 3, 4, 5, 6; intake 18 and pipeline 52, 53, 54 (cut notice).
- Only a real-model run can show whether the planner now over-splits or under-splits; nothing here measures that.

## Round 3 (after the third review, REVIEW_PLANNER_3.md)

Only a real-model run can show whether the planner over- or under-splits. Nothing here measures model behaviour; items 3 and 5 change text a model reads, and no model was run.

1. **A run that started building is never dead** (`bench/lib/compare.ts`, `measure.ts`, `runner.ts`, `types.ts`). Rows now carry `build_started` (the measurement record has a build stage, closed or not). `isDeadRun` is "error and no build stage"; result files without the field keep the old rule (no build wall time). A timed-out or crashed swarm build (stage open, `build_wall_ms` null) now counts: its failed checks are extra defects, and if it ran no checks at all every passing check of its sequential pair counts as failed. Before: reviewer's case (3 seq, 2 good swarm, 1 timed out with 30/40 failed, 9M tokens) gave PASS, dead 1. After: FAIL, dead 0. Tests: manypart 22-24 fail on b640ecd, pass now. Not verified: a real bench timeout with the full `osa` binary (the record shape is the reviewer's, reproduced in a unit test of `measureRecord`).
2. **FAIL over INCONCLUSIVE over PASS** (`compareRuns`). A measured threshold FAIL is reported as OVERALL FAIL even when another task has too few finished runs; those tasks are named in `inconclusiveTasks` and a separate NOTE line. A threshold needs at least one finished run of each variant in every task, else NO DATA. Fewer than 2 finished runs per arm still can never give PASS. `node bench/run.ts --fake-profile defect --tasks wordcount` reports OVERALL FAIL again; a one-run no-defect benchmark stays INCONCLUSIVE (both tested, manypart 25-26). A one-run FAIL is a measurement of one run, not evidence of a rate; the README says so. README quick start updated.
3. **Cut notice in the gate text** (`pipeline.ts`). The notice is kept from intake and shown first in the gate block under `## Your request was cut`, before the person approves. It stays in `report.warnings` and the `request_cut` event (once each, also when intake runs twice) and is still not an assumption, so the 60-assumption cap cannot drop it. 15999 and 16000 characters show nothing. Test: pipeline 25 fails on b640ecd. Not verified: how the real terminal looks.
4. **fourindep goal** now only describes the four modules; the rule's words (never import each other, share nothing, no index, no shared helper, no shared config) are gone. Task files unchanged; acceptance 38/38 on the reference, 0/38 empty (test 4 of manypart, which now also fails if the rule words come back). README caveat added.
5. **Planner prompt** (`manyPartsLines`, maxParts 3 to 5 only; maxParts <= 2 is unchanged): the store example now has only answers that can be followed (sequential, or two parts with the store and all its commands together plus a genuinely separate unit; with no separate unit, sequential); "four such modules are four parts" became "one part per such unit, up to N parts"; "Two is the normal answer" now names the three-or-more rule as the only exception; the index rule says the answer is sequential. The test that asserted prompt text is retitled "prompt text only". Not verified: what any model does with this text.
6. **README** says the default `--repeats 1` can only give INCONCLUSIVE or FAIL, and gives `node bench/run.ts --repeats 3` for a verdict.

Numbers before the merge of main: `npm run typecheck` ok; tiers check ok (327 files); full `npm test` on node 22.24.0: 3552 tests, 3512 pass, 2 fail (the known `watch-e2e` needing a build, and `no-progress-stop` spinning grandchild), 38 skipped. The three changed test files (manypart, pipeline, parallel-many-planning) 20 runs each on node 22.24.0 and 24.24.0: 20/20 and 20/20.

After merging origin/main (one conflict, `scripts/test-tiers.json`: kept both `bench/lib/manypart.test.ts` and `bench/lib/results-atomic.test.ts`; `--check` passed with no `--update`): typecheck ok; tiers manifest ok, 332 files; full `npm test` on node 22.24.0: 3586 tests, 3546 pass, 2 fail (same two known ones), 38 skipped. Changed tests 20/20 on node 22 and node 24; the merged bench files (results-atomic, resume, bench) 20/20 on both. No loop failure occurred.

## Round 4 (after the fourth review, REVIEW_PLANNER_4.md)

1. **A measured defect FAIL is never hidden** (`compareRuns`). The extra-defects threshold is FAIL whenever the measured extra defects are above 0 and at least one task has a finished pair; NO DATA only when no task has one. Wall time and tokens stay NO DATA when any task lacks a pair. Both reviewer cases (2 tasks 1 repeat with 3 extra; 3 repeats with 90 extra, t2 all dead) now give OVERALL FAIL. Test: manypart 27 fails on a5176c1, passes now. The whole `bench/lib` set: 68/68. The README example still gives FAIL, and one run with no defect is still INCONCLUSIVE.
2. **Docs:** `DEFAULT_CHANGES.md` cut notice corrected (report warning plus gate block, no `request_cut` assumption); `fourindep` added to "Not yet measured"; `bench/README.md` lists the timeout-in-build wall-time limit and the corrected INCONCLUSIVE rule.
3. **Merge check:** `git merge-tree --write-tree origin/main` on the branch: no conflicts.

Numbers: typecheck ok; tiers manifest ok (332 files); full `npm test` on node 22.24.0: 3587 tests, 3547 pass, 2 fail (the known `watch-e2e` build one and the spinning grandchild), 38 skipped. The four bench test files 20/20 on node 22 and 20/20 on node 24.24.0. No loop failure occurred.
