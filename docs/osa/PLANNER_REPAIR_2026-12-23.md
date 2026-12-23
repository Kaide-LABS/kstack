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

3538 tests, 3498 pass, 2 fail, 38 skipped. The 2 failures are the known unrelated ones: `watch-e2e` ("compiled dist/cli/main.js serves watch and status --json", needs a build) and `no-progress-stop` ("a spinning grandchild is killed ..."). An earlier full run had a third failure, `measuring-doc.test.ts` (my "Not yet measured" heading broke the Phase 3 entry format check); it was fixed by making it a `####` heading, and the final run above passes it. The branch on origin/main before had 3532 tests; 6 are new (2 planner, 3 intake net, 4 bench, minus the replaced ones).
