# Fourth (final) review of `fix/planner-parts`: the round 3 repair (b640ecd..a5176c1), and whether it is safe to merge into `main`

This is a hostile, independent review. I did not trust `docs/osa/PLANNER_REPAIR_2026-12-23.md`. Every claim below was run in this session on tip a5176c1, on node 22.24.0 unless a line says otherwise. I ran the same scripts against `origin/main` (4032dd4) and b640ecd, each in its own worktree. The repro scripts were kept outside the repository and are not committed.

## Round 3 defects

| # | Round-3 defect | Status | Evidence |
|---|---|---|---|
| D1 | A swarm run killed by timeout or a crash during its build (build stage open, `build_wall_ms` null) was dead, so the result read PASS | FIXED | End to end: a child process opens the real `MeasurementRecorder`, ends intake and spec, starts build and flushes. It is then killed by `execFile({timeout})` (`killed true`, `SIGTERM`). `collectRun` gives `build_wall_ms null, build_started true`. The repro (3 seq, 2 good swarm runs, that run with 30/40 checks failed and 9M tokens) gives OVERALL FAIL, dead 0, defects 30. The same run with no checks gives FAIL, defects 40. A run with no record stays dead. An OLD row with no `build_started` falls back to the old rule (wall null = dead, wall set = counted). The remaining hole is in NEW finding 3. |
| D2 | A measured FAIL was hidden by INCONCLUSIVE | PARTLY | `node bench/run.ts --fake-profile defect --tasks wordcount` gives OVERALL FAIL plus a NOTE. Plain `--tasks wordcount` (1 run) gives INCONCLUSIVE. `--repeats 2` gives PASS, and with the defect profile FAIL. Through `compareRuns`, every round 3 case gives what it should: t1 swarm 1/3 + t2 3/3 INCONCLUSIVE; seq 1/3 INCONCLUSIVE; 1 run each INCONCLUSIVE; 2 each PASS; t1 3/3 + t2 2/2 PASS; t1 3/3 + t2 seq 2 / swarm 1 INCONCLUSIVE; no rows INCONCLUSIVE; case (b) FAIL. **But** if one task has NO finished run in one arm, every threshold becomes NO DATA and a measured FAIL elsewhere is hidden again (NEW finding 1). |
| D3 | The CLI gate did not show the cut notice before approval | FIXED | `runOsaCommand` was run with an interactive `gateIo` that logs show/confirm in order, `build: true`. At 15999 and 16000 chars: no notice in any block, 0 warnings, 0 events. At 16001, 16500, 16500 with 60 assumptions, and 40000 with 60 assumptions: the first gate block (`## Your request was cut`) holds the notice, and it is shown BEFORE `confirm`, with 1 warning and 1 `request_cut` event. With a nudge answer (2 intakes) the result is the same, once. `osa_plan` still returns `report.warnings` (`src/mcp/tools/osa.ts:634`). |
| D4 | The fourindep goal recited the rule's words | FIXED | The goal no longer has "never import each other", share, index, barrel, helper or config. Its only difference from fourmods' goal is the dropped index sentences. Acceptance: reference 38/38, empty fixture 0/38, stub (every name exported, no-op bodies) 0/38. The only non-`node:` imports are each test's own `../src/<m>.js`. |
| D5 | A prompt example could not be followed; the limit sentence was wrong | FIXED | At maxParts 3, 4 and 5 the store example now offers only answers that can be followed: sequential, or store + all its commands in one part plus a separate unit in the other, else sequential. "never invent a part". "one part per such unit, up to N parts" uses the real N. Across 72 configurations (level × parallel × maxParts none/1–5 × balanced none/false/true), `phaseShape`, `declarationRules`, `nextPhasePartLines`, `manyPartsLines` and `balanceLines` are identical to main in 63. The 9 that differ are exactly full + parallel on + maxParts 3/4/5. |

## New findings (most severe first)

DEFECT: bench/lib/compare.ts (compareRuns, `noPairs` / extra-defects verdict) | a measured FAIL must not be hidden by INCONCLUSIVE (round 3 D2; README line 105: "`FAIL` if any threshold fails, even when other tasks have too few finished runs") | two tasks, 1 repeat (the default): t1 sequential + swarm finished with 3 swarm-only failed checks; t2 swarm run died before building (provider error, no record). Also 3 repeats: t1 with 30 extra defects in every swarm run; t2 with all 3 swarm runs dead | expected: OVERALL FAIL (t1's defects are measured), as `origin/main` gives for both inputs (FAIL). Actual on a5176c1 (and b640ecd): `NO DATA extra defects: 3` / `NO DATA extra defects: 90`, OVERALL INCONCLUSIVE. `noPairs` is true when ANY task has 0 finished runs in an arm, and it turns all three thresholds (also the defect count, which needs no other task) into NO DATA, so `anyFail` is false. With the default `--repeats 1`, one swarm run per benchmark that dies at intake (a rate limit, say) hides every measured defect in the other tasks. This is a regression against main. Fix (one line): the defect threshold should be FAIL whenever the measured `extra > 0` (NO DATA only when no task has a pair), and wall/tokens can stay NO DATA. | BLOCKS-MERGE (it hides a measured failure, which is the exact thing D2 was about, and main does not do it)
DEFECT: docs/osa/DEFAULT_CHANGES.md:768 | the record of default changes must match the code | the 16000-char entry | expected: the notice is a warning in the run report plus a `## Your request was cut` block at the gate. Actual: it still says "a `request_cut` event … and a safe assumption in the plan they review", which is the round 1 design, removed in round 2. The "Not yet measured" list and its commands also do not mention fourindep, and they still say the only many-part evidence is a goal "in the prompt's own words". | KNOWN-LIMIT (doc only, fix with the line above)
DEFECT: bench/lib/compare.ts (median of `build_wall_ms`) | a swarm too slow to finish must not read PASS | 3 seq runs at 1000 s; swarm runs 500 s, 500 s, and one killed by the timeout during its build with all 40 checks passing (code written, the review loop still going) | expected: the timed-out run's wall time counts as at least the timeout, or the task is not PASS. Actual: its `build_wall_ms` null is dropped from the median: `PASS wall time 50.0%`, `OVERALL PASS (WITH ERRORED RUNS: sequential 0, swarm 1)`, plus a WARNING line. `origin/main` gives the same (pre-existing, not made worse), and the errored run is named in the overall line. | KNOWN-LIMIT (should be listed in bench/README.md)

## What I ran per attack item (beyond the table)

1. Repros D1–D5 as in the table. Row shapes, from `runner.ts` / `measure.ts` / `real.ts`:
   - no repoDir or no record: `build_started` false, dead;
   - a record with no build stage: dead;
   - a build stage, closed or open: counted;
   - error null: never dead;
   - old rows without the field: the old wall-time rule.
   A row with `build_started` false but a wall time cannot be produced: both come from the same build stage.
2. The merge e74593d (parents b759804, 4032dd4). `git diff origin/main...branch` and `git diff origin/main branch` have the same 55-file stat, and main is an ancestor of the tip. These are byte-identical to main: `src/verify/worktree.ts`, `src/util/exec.ts`, the worktree race/cancel/concurrent/add-race tests, `exec-activity.test.ts`, `results-atomic.test.ts`, `live-turn.test.ts`, `parts-limits.test.ts`, `parts-swarm.ts`, `turn-resume-e2e.test.ts` and `FLAKY_TESTS_2026-12-23.md`. `bench/lib/results.ts` differs from main only by the branch's own `max_parts` setting and the two-sided `settingsDifferences`; main's `renameWithRetry` / `writeAtomic(deps)` flaky fix is kept. `scripts/test-tiers.json` differs from main only by the added `bench/lib/manypart.test.ts` entry: no duplicate keys, no main entry lost. `node scripts/test-tiers.mjs --check` gives "manifest ok: 332 test files (269 fast, 63 slow)". `git merge-tree --write-tree origin/main origin/fix/planner-parts`: no conflicts (a fast-forward is possible).
3. Numbers: see VERIFIED CLAIMS.
4. Default path: see the next section. The intake prompt: `buildIntakePrompt` on the branch vs main for 84 inputs (7 requests of 23 to 16001 chars, including 7999/8001/15000/16001; quoteStatedRules none/false/true; with and without answers; retry note null or a plain problem) is identical in 84/84. Default bench: `node bench/run.ts` (fake, 1 repeat, 5 tasks) on main and the branch has identical per-task rows and thresholds. Only the overall verdict changes: main `OVERALL PASS`, exit 0; branch `OVERALL INCONCLUSIVE`, exit 1. Nothing in `package.json` or `.github/workflows` runs `bench/run.ts`.
5. Hygiene: no `console.log`, `debugger`, TODO, secret or committed repro file in the diff. `workScale` (fake executor, test-only) is not passed by `bench/run.ts` and is not reachable from `src/`. Real mode still refuses without `--confirm-spend`, and the default mode is fake.

## WHAT CHANGES FOR A DEFAULT USER

Someone who changes no setting (`build.parallel.enabled` false, `maxParts` 2) gets:

- **The planner prompt**: unchanged, byte for byte. It changes only with parallel on, the full level and `maxParts` 3 to 5.
- **The intake prompt**: unchanged, byte for byte, for every request length.
- **The intake re-ask**: changes only when a first reply was rejected AND had more than 40 acceptance criteria. Then it adds the rule and "merge related criteria". The repair report's summary leaves this out, but `DEFAULT_CHANGES.md` lists it.
- **The request limit (was 8000)**: a request of 8001 to 16000 characters is now kept whole in the PRD's request section. That means more prompt tokens in every stage that carries the PRD, at most about 2000 tokens per copy.
- **Requests over 16000 characters**: still cut. The last line now gives the count dropped. The person sees a `## Your request was cut` block before the build is approved, one warning in the report, and one new `request_cut` event.
- **The bench**: the numbers are the same as main. Only the verdict changes: a single-repeat benchmark (the default) can no longer give PASS, only INCONCLUSIVE or FAIL (exit 1). Runs that die before building are left out of the numbers, and a run that timed out in its build is counted.

So the request limit, the cut notice and the >40-criteria re-ask are the only changes on the default product path. Nothing in the diff runs a real model or spends money by default.

## VERIFIED CLAIMS

- `npm run typecheck`: exit 0.
- Full `npm test` on node 22.24.0: 3586 tests, 3546 pass, 2 fail, 38 skipped. The 2 failures are the known ones: `compiled dist/cli/main.js serves watch and status --json…` (needs a build) and `real processes: a spinning grandchild…`. This matches the report.
- 20 runs of the changed and merged test files together: manypart, pipeline, parallel-many-planning, intake, bench, resume and results-atomic; 146 tests per run, concurrency 4. Node 22.24.0: 20/20. Node 24.24.0 (`/opt/node24/bin/node`): 20/20.
- I copied the round's test files onto b640ecd. These fail there:
  - manypart 4, 22, 23, 24, 25, 26, 29 and 30;
  - pipeline 66 (the gate notice).

  So every new or changed assertion fails without the fix. Manypart 4 fails because of the task data.
- No new test depends on timing. The fake build is seeded, and the pipeline/intake tests use scripted models. Manypart 25 runs the fake bench (seeded).
- The fixes D1, D3, D4 and D5 behave as the repair report says (table above).

## NOT VERIFIED

- Everything about model behaviour. No real model was run, and the branch does not claim it. Open questions:
  - whether a model splits fourindep 4 ways;
  - whether it keeps fourmods (with its index file) and a store+commands request sequential;
  - whether plain two-part splits survive at maxParts 4;
  - whether four parts beat two on real wall time;
  - how the re-ask wording affects real intake replies;
  - the real token cost of the 16000-character request section.

  The branch says plainly that only a real-model run can show these.
- A real bench timeout with the full `osa` binary (needs a build and providers). The record shape was reproduced with the real recorder and `execFile` timeout.
- What a real terminal or an MCP client actually shows a person.

## NITS

- `src/osa/intake.ts:381-382`: `const tagged0 = …; const tagged = tagged0;` is a leftover alias.
- `bench/README.md:62` still says a task with too few finished runs makes "the whole benchmark" INCONCLUSIVE. That is false since FAIL takes precedence. It also says a timed-out run's "time … [is] counted", but its wall time is null and dropped.
- At maxParts 3 the heading line still names `'## Part D (fourth agent)'`, a part beyond the limit.
- "nothing below makes a two-part split harder" sits next to "When the request has an index … the answer is sequential". At maxParts 2 the same index request is judged only by rules (a)/(b). The rules are likely to agree, but the text claims more than it shows.
- `MIN_FINISHED_SWARM_RUNS` alias and the `finishedSwarm` (sum over tasks) field remain, unused by the verdict.
- `didNotSplit` can list a run killed by the timeout early in its build (not dead, `parts_made` possibly 0) as a planner decision.

MERGE VERDICT: YES-AFTER-FIXES, the branch is clean against main and its default product path changes only the request limit, the cut notice and the >40-criteria re-ask, but `compareRuns` still hides a measured defect FAIL as INCONCLUSIVE whenever one task has no finished run in one arm (main reports FAIL), which is a one-line fix plus the DEFAULT_CHANGES.md correction.
