# Third review of `fix/planner-parts`: the round 2 repair (1da2b52..b640ecd)

This is a hostile, independent review. I did not trust `docs/osa/PLANNER_REPAIR_2026-12-23.md`. I ran every claim below in this session on tip b640ecd. Unless a line says otherwise, I used node 22.24.0. I ran the same scripts against 1da2b52 and `origin/main` (4032dd4), each in its own worktree. The repro scripts were kept outside the repository and are not committed.

## Old defects (round 2)

| # | Round-2 defect | Status | Evidence |
|---|---|---|---|
| 1 | A swarm run that built and then failed dropped out as dead (PASS by construction) | PARTLY | My old repro (built in sequence, `parts_made` 0, 3000 s, 30 of 40 failed, an error) now gives `extra defects=FAIL`, OVERALL FAIL. So do `build_wall_ms` 0 and a review-step failure (`parts_made` 0, 2000 s). A run that died before the build (no record) is still dead, which is correct. **But** a run killed by the bench timeout during the build has `build_wall_ms` null. It is therefore dead, and the result is PASS (new DEFECT 1). |
| 2 | The finished-run floor was summed over all tasks and only applied when something died | FIXED | Each case was run through `compareRuns`. Two tasks, fourmods 1/3 swarm finished, t2 3/3: INCONCLUSIVE. Sequential 1 of 3 finished: INCONCLUSIVE. 1 run each, nothing died: INCONCLUSIVE. 2 runs each, all finished: PASS. t1 3/3 + t2 2/2: PASS. t1 3/3 + t2 seq 2 / swarm 1: INCONCLUSIVE. No rows: INCONCLUSIVE. The new precedence over FAIL is a regression (new DEFECT 2). |
| 3 | "Otherwise do NOT split" made maxParts 4 split less than maxParts 2 | FIXED (as prompt text) | `declarationRules({requireFiles:true,maxParts:2,balanced:true})` is byte-identical (md5 a6318df9…) to main's. At maxParts 3, 4 and 5 the guard now says "do NOT write three or more parts". It also says "A split into TWO parts is judged by rules (a) and (b) above, exactly as before". An existing helper that is only read is not "shared", because it is never listed in a `Files:` line. A conforming fourindep 4-part reply (contract + 4 × `Files: src/<m>.js, test/<m>.test.js`) gives `planPartSplit` → `parallel:true`, 4 parts, and `assertPartCount(maxParts 4)` accepts it. The conforming fourmods-with-index reply is `Parts are not independent.` + Reason, which gives `parallel:false`. A two-part split with the index in Part B is still accepted by the code (prompt-only guard, documented). Remaining wording problems: new DEFECT 5 and NITS. |
| 4 | The README and the fake disagreed with the rule, and no task existed where >2 parts is expected | FIXED | `bench/README.md` now calls fourmods the control (over-splitting) task and points the many-part commands at the new `fourindep`. It also says fake mode cannot show the planner's decision. Fake fourmods at max-parts 4 still makes 4 parts and reads PASS (65.8 % wall, 2 repeats), but that is documented. A validity problem with fourindep's goal is new DEFECT 4. |
| 5 | The cut notice was dropped at 60 assumptions and never reached the CLI or MCP | PARTLY | Via `runOsaCommand`: 15999 and 16000 give no warning and no event, and 16001 gives 1 warning + 1 event. With 17000 chars and 60 assumptions the warning is present. When intake runs twice (nudge answer) there is 1 warning and 1 event. `osa_plan` returns `report.warnings` (`src/mcp/tools/osa.ts:634`). `renderOsaRunReport` prints them (`pipeline.ts`, "Warnings:"), and `stopAfterPlan` gives 1 warning at stage intake. **But** the CLI gate text no longer contains the notice: 1da2b52 showed it at the gate (as a plan assumption), b640ecd does not. In a terminal run the person approves the build first and sees the notice only in the final report (new DEFECT 3). |
| nits | fake 4-vs-2 test could not fail; test-5 title; second `request_cut`; notice tagged safe; `enabled` comment; `partsMade` 0 meaning | FIXED | At workScale 0.2, 2/3/4 parts take 62.5 / 78.7 / 85.5 s, so the "small task" assert has a real margin. The build is seeded, so the test does not depend on timing, and zeroing the PART_* costs makes it fail. Test 5 is retitled. `announceCut:false` emits no second event. The notice is now a warning, not an assumption. The `enabled` comment matches `decideParallel`. `isDeadRun` no longer reads `parts_made`. |

## New findings

DEFECT: bench/lib/compare.ts (isDeadRun) + bench/lib/real.ts (sh) | a run that built and then failed must count; only a run that died BEFORE any build may be dead | the bench `--timeout-min` kills a swarm run during its build. `execFile` timeout sends SIGTERM. OSA has no SIGTERM handler of its own: the `exec.ts` hook re-raises the signal, so `closeMeasurements` never runs. The record keeps `{stage:"build", ended_at:null, wall_ms:null}`. Reproduced end to end: a child process opens a `MeasurementRecorder`, ends intake and spec, starts build and flushes, then is killed by `execFile({timeout})`. The result is `killed true signal SIGTERM`, the runner sees exit code 1, `collectRun` gives `build_wall_ms null`, and `isDeadRun` is true. In `compareRuns`, 3 sequential runs + 2 good swarm runs + that timed-out swarm run (30 of 40 checks failed, 9M tokens) give `OVERALL PASS`, dead 1 | expected: the run that started building and timed out counts (its failed checks make it FAIL, or at least it is not a dead run). The dividing line should be "a build stage exists in the record" (`stages.some(s => s.stage === "build")`), not "build wall time". Actual: it is ERRORED/dead, its checks and tokens are dropped, and a swarm too slow to finish is erased, so a swarm that times out 1 run in 3 reads PASS. The repair report's claim "`build_wall_ms` is already null exactly when the build stage never ran" is false. A crash (uncaught error, OOM) during the build that bypasses `closeMeasurements` gives the same row shape.
DEFECT: bench/lib/compare.ts (compareRuns, `overall`) | a measured FAIL must not be hidden (owner decision E says fewer than 2 finished runs is "never PASS", not "never FAIL") | (a) `node bench/run.ts --fake-profile defect --tasks wordcount` (1 repeat, the README's own example); (b) two tasks, where t1 has 3/3 runs per arm and 30 failed checks in every swarm run, and t2 has 1 swarm run finished + 2 dead | expected: (a) OVERALL FAIL as on 1da2b52 (`extra defects: 3`); (b) OVERALL FAIL, because t1 is fully measured. Actual: (a) `FAIL extra defects: 3`, then `OVERALL INCONCLUSIVE`; (b) `extra defects=FAIL`, then `OVERALL INCONCLUSIVE`. `tooFewFinished` is tested before `anyFail`. Since the default `--repeats` is 1 and `--proof` is hard-wired to 1 run, no default or proof benchmark can ever report FAIL now.
DEFECT: src/osa/pipeline.ts (intakeWith) + src/osa/intake.ts | decision D: the person is told about the cut at intake, before approving | a CLI run (no `--stop-after-plan`) with a 16500-char request and an interactive `gateIo` that records what it shows | expected: the notice appears in what the person sees before approving the build, as it did on 1da2b52 (same harness there: `GATE_SHOWN_HAS_NOTICE true`). Actual on b640ecd: `GATE_SHOWN_HAS_NOTICE false` (2 gate blocks shown, neither has it). The notice is now only in `report.warnings`, which the CLI prints after the run ends (after the build, if approved). The MCP `osa_plan` and `--stop-after-plan` paths do show it. The fix moved the notice out of the plan without adding it to the gate, so the terminal flow regressed.
DEFECT: bench/tasks-large/fourindep/task.json (goal) | the evidence must not be phrased in the prompt's own words (the same flaw as round 1 defect 3) | the goal says "four modules that never import each other and share nothing: no index or barrel file, no shared helper and no shared config", which is nearly the guard's own text ("import NOTHING from each other AND share nothing: no module, store, config file or existing helper … no index, barrel") | expected: a goal that only describes the four modules (as fourmods' does), so that a real run shows whether the planner *detects* independence. Actual: a 4-part split on fourindep would show only that a model obeys a goal that recites the rule. The README presents fourindep as "the task that should show the many-part speed-up" without this caveat.
DEFECT: src/dispatch/phase-shape.ts (manyPartsLines) | no sentence may be impossible to follow | maxParts 3 to 5, the prompt's own example: "(for example three commands that all read and write through one store), write two parts with the store in the same part as the commands that use it, or 'Parts are not independent.'" | expected: an option that can be followed for the example. Actual: when all three commands use the store, putting the store "in the same part as the commands that use it" puts everything in one part, so the "two parts" option has nothing left for Part B. The only conforming answer is sequential, and a model that takes the first option has to invent a part, which the next sentence forbids. Low severity, prompt text only.

What I ran per attack item, beyond the findings above:
- (1) Row shapes from `runner.ts`/`measure.ts`, all checked:
  - no repoDir or no record: `collected` null, `build_wall_ms` null, error set, so dead. Correct.
  - a record without a build stage (intake, spec or gate failure): dead. Correct.
  - a build stage ended normally or by an exception (`closeMeasurements` runs in `runOsaCommand`'s catch): counted. Correct.
  - a build stage open (SIGTERM or timeout, crash): dead. Wrong, DEFECT 1.
  - error null and no build time: not dead, counted with nulls (as before).
- (2) The prompt was read at maxParts 2, 3, 4 and 5 and diffed against main; `planPartSplit` and `assertPartCount` were run on conforming replies (table row 3).
- (3) fourindep:
  - the reference's own tests pass 14/14, and acceptance on the reference passes 38/38;
  - an EMPTY solution (fixture only) passes 0/38;
  - a stub that exports every name (`CsvError` with name and line, `parseCsv` → [], `markdownToHtml` → "", `nextOccurrences` → [], LruCache/TokenBucket no-ops) passes 0/38;
  - removing one module fails only that module's checks (csv 9, markdown 10, recur 10, limits 9);
  - the only imports are `node:test`, `node:assert/strict` and the module's own `../src/<m>.js`; there is no index, helper or shared config;
  - the four sources and four tests are byte-identical to fourmods'. The fixture `package.json` differs only in its name, and `parts`/`modules` in `task.json` are identical. fourmods' `modules` likewise omits `src/index.js`;
  - fake mode gives PASS at max-parts 2 (69.8 %) and 4 (66.4 %).
- (4) Checked in code and offline through `runOsaCommand` (table row 5 and DEFECT 3). The `request_cut` event is emitted exactly once, and so is the warning, also when intake runs twice.
- (7) `git merge-tree --write-tree HEAD origin/main` gives one conflict: `scripts/test-tiers.json`. It is trivial: the branch's `bench/lib/manypart.test.ts` entry sits next to main's `bench/lib/results-atomic.test.ts` entry. Resolved in a scratch worktree by keeping both (not committed), the tiers check reports "manifest ok: 332 test files", typecheck exits 0, and the bench results/resume/manypart tests pass 39/39. The round diff has no `console.log`, `debugger`, TODO, secret or `process.env`. `workScale` is a test-only option of the fake executor; `bench/run.ts` never passes it, and it is not reachable from `src/`. I compared 72 configurations (level × parallel × maxParts none/1-5 × balanced): `phaseShape`, `declarationRules`, `nextPhasePartLines`, `manyPartsLines` and `balanceLines` are identical to main in 63. The 9 that differ are all full + parallel on + maxParts 3, 4 or 5.

## VERIFIED CLAIMS

- `npm run typecheck`: exit 0.
- `node scripts/test-tiers.mjs --check`: "manifest ok: 327 test files (264 fast, 63 slow, threshold 5s)".
- Full `npm test` on node 22.24.0: 3546 tests, 3506 pass, 2 fail, 38 skipped. The 2 failures are the known ones: `compiled dist/cli/main.js serves watch and status --json…` (needs a build) and `real processes: a spinning grandchild…`. This matches the repair report.
- Changed test files (`bench/lib/bench.test.ts`, `manypart.test.ts`, `resume.test.ts`, `src/osa/intake.test.ts`, `parallel-many-planning.test.ts`, `pipeline.test.ts`; 137 tests per run), 20 runs: node 22.24.0 20/20 exit 0; node 24.24.0 (`/opt/node24/bin/node`) 20/20 exit 0.
- The new tests fail on 1da2b52 (the new test files copied onto it):
  - manypart: 17, 18, 19 and 21;
  - intake: 18;
  - parallel-many-planning: 3, 4, 5 and 6;
  - pipeline: 22, 23 and 24.

  The changes to `bench.test.ts` and `resume.test.ts` pass on 1da2b52: they only add a second repeat for the floor, and I found no weakened assertion. So they prove nothing new, by design.
- Tests that assert prompt text only and cannot prove model behaviour: parallel-many-planning 3, 4, 5 and 6. Test 5 says so in a comment, but test 4's title ("the planner prompt keeps it sequential or grouped") reads like a behaviour claim.
- No test depends on timing: the fake build is seeded, and the cut and pipeline tests use scripted models.
- The fake-mode test can fail: it fails with the PART_* costs zeroed, and the small-task margin is 85.5 s vs 62.5 s.
- maxParts ≤ 2, or parallel off: the prompts are unchanged from main, byte for byte.

## NOT VERIFIED

- Everything about model behaviour. No real model was run, and the branch now says so plainly ("Only a real-model run can show…", "No model was run"). Open questions:
  - whether a model splits fourindep 4 ways;
  - whether it keeps fourmods-with-index and store+commands sequential;
  - whether it still writes plain two-part splits at maxParts 4;
  - whether four parts beat two on wall time in a real run (the fake says 66.4 % vs 69.8 %, which is synthetic);
  - how the re-ask wording affects real intake replies.

  The branch claims none of this as measured.
- A real bench timeout producing exactly the record shape of DEFECT 1. I reproduced it with the real `MeasurementRecorder` and `execFile({timeout})`, but not with a full `osa` binary (that needs `npm run build` and providers).
- What the MCP client's agent actually shows a person. The code only tells it to show `warnings`.

## NITS

- At maxParts 3 the prompt says "Then four such modules are four parts, not two" although the limit is 3 (the next sentence about grouping covers it, but the sentence is literally impossible).
- "Use the fewest parts that stay correct; when in doubt use fewer. Two is the normal answer." still comes immediately before "four such modules are four parts, not two". Two parts are also "correct" for four independent modules, so the tension is softened but not gone.
- "The same applies when the request has an index…" follows a sentence that offers two routes ("two parts … or 'Parts are not independent.'"), and then names only the second.
- `--repeats` still defaults to 1 and `--proof` is hard-wired to 1 run. So the README quick start (`node bench/run.ts`, exit 1, OVERALL INCONCLUSIVE, with a NOTE for each of the 5 tasks) and `--proof` can never give a verdict. Documented in the options line only.
- `MIN_FINISHED_SWARM_RUNS` is kept as an alias of `MIN_FINISHED_RUNS`. The name now misdescribes the rule, and the comment on `Comparison.finishedSwarm` still describes an over-all-tasks count that no longer drives the verdict.
- `scripts/test-tiers.json` conflicts with current main (trivial, see attack 7).
- `fakeBuild`'s `workScale` exists only for one test.

MERGE VERDICT: YES-AFTER-FIXES, the planner prompt, the per-task floor and the warnings path hold, but a swarm run killed by the bench timeout during its build is still dropped as "dead" (PASS by construction), the floor now turns a measured FAIL into INCONCLUSIVE, and the CLI gate lost the cut notice that 1da2b52 showed; fix those three (and de-echo fourindep's goal) first.
