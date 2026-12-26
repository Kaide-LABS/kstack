# Trying to break the two-builders plan (2026-12-26)

Read: the plan at `c10009f`, the full git history, the main parts of seven specs with their code, two more cuts by code only, and the code the plan names. I ran one old version of KStack with a file removed and simulated the paid test. No model call, no product code.

## What broke

1. **The savings are too high.** The sums are right (308 of 1335 min, 23%; bad case 6%), but the expected case assumes that two builders never slow each other down. At 10% slower the 23% become 18%, at 25% 11%, at 40% 4%. With 10% and 3 min more per joined step: **15%, 11 of 17 faster by 5% or more**. Bad case (25%, 6 min): 4%, and 8 get slower.
2. **53% of the savings come from the 6 plans with filled-in times.** In `f1133892` 1 the second builder never built its part; its 40 minutes are invented. `f920b7d5` 4, the largest win, took 341 min by the clock and stands in the table with 104. `3e4f9eec` 2 is called clean although its reviewer broke off: 10 plans are clean, not 11.
3. **The headline counts work the first version cannot do:** that covers 237 min, not 308. Counted over whole jobs, with planning and final check, 23% is about 20%.
4. **Seven of the ten way 3 cuts need more than a contract.** One half loads code the other half makes: `3e4f9eec` 2 and 3, `1d2e8c4f` 3, `f920b7d5` 1 and 2, `e310d865` 2, `f1133892` 1 (the last by its spec only). I removed the file that the other builder would be writing in `f920b7d5` 1: **12 of 13 existing test files that name `pipeline.ts` no longer started.** Not one test waits, but nearly all.
5. **Most of item 4, the "hard one", exists.** After joining, KStack runs all tests, gives one repair turn and runs them again. "Still red stops the step" is also wrong: the work is still reviewed, then ends as not passed.
6. **The gap in carrying on is wider.** `startReviewAttempt` (`parallel-phase.ts`) refuses as soon as any commit lies on the join. The plan named only `run-loop.ts`.
7. **A hole the plan missed:** a project whose test command is "none" or "unknown" still counts as having a test gate, so waiting tests would never run.
8. **Shipping the safety record helps nobody yet and weakens the check.** There is no download; the README offers only a clone, and `dist/` is not in it. The record does not name provider, system or kind of cut, and the check has no case with a meeting. It lies outside every project today so that builders cannot easily write it.
9. **The paid test is decided by luck.** With 20% noise it passes 8% of the time with no gain and 41% with a true gain of 20%. If each hidden check fails once in 100 tries both ways, it blames two builders in 56% of cases. And its task's second half cannot start any test before joining.

## The cuts

Not a blind judgement: I had to open the plan to choose, so I had seen its table.

| Plan | Can both start with a contract? | Tests that wait | The plan's row |
|---|---|---|---|
| `f920b7d5` 4 (largest win) | Yes, the halves share only types. The recorded turns shared 5 files, so the work must be dealt out anew. | 1 end-to-end test | Holds; time filled in |
| `f920b7d5` 7 (way 1, third largest) | Yes, no shared file | 0 | Holds; the best evidence |
| `f920b7d5` 3 (code only) | Yes, types only | Up to 9 | Holds; time filled in |
| `a4537bc4` 1 | Yes | Pipeline tests; the recorded prompt file, whose change is *intended* | Holds, but "loosen no test" needs an exception |
| `f920b7d5` 1 (code only) | No, `pipeline.ts` loads the new `measurements.ts` | 5 new, most existing pipeline tests | Broke |
| `3e4f9eec` 3 | No, the second half only tests unseen code, and the spec leaves a name open | All 13 of `osa.test.ts` | Broke |
| `e310d865` 2 | No, `main.ts` loads `notify.ts` | About 4, and all that load `main.ts` | Broke; it says one |
| `f920b7d5` 5 (way 2) | Not with the plan's base: both halves load each other's code | 6 | Needs a larger base |

## What held

- The recorded times match the commits. Building is 71% of a step.
- "Today is two builders in a row" is right for full runs, as all 17 were. Light runs have one builder and gain nothing.
- 21% more tokens is the right average of the plan's guesses, but still a guess; one benchmark measured 14.5%.
- One provider does get only one place.
- One full review of the whole, no review in halves, no work ahead, small jobs with one builder.
- $2 and the $5 cap were sound prices for that test.

**Is one repair turn enough?** Unknown; no recorded run shows it. If not, the work is kept, but a person must carry on. Builders are told in general not to weaken tests; the repair note does not repeat it, and nobody lists what changed.

## What I changed

| Broken | Cheaper or safer |
|---|---|
| 5 hours; 11 / 4 / 2 | About 2 h from step 1 (5 plans), about 3 h in all |
| One half loads the other's code | A rule for the planner; in step 2 **starter files** in the plan, which KStack commits without a model. They replace the base turn and cover `package.json` in new projects. |
| A new meeting turn and record | The test run and repair turn that exist |
| Carrying on after a repair | Go back to the join and repeat |
| No test command | One builder after the other |
| A repair that bends a test | A stricter note; plain code lists every changed test for the reviewer |
| A shipped safety record | Run the check from the clone once per version ($0.14 last time), with a meeting case added |
| The $2 trial | The next five real steps: go on if 3 of 5 save 15% or more |

**Only items 1 and 2 first?** Too little: 2 of the 17. With the waiting line it is 5, and those hold half of the draft's savings.

**Not checked:** the other eight cuts beyond what their code loads (way 3) or not at all (the rest), Windows, and any real slowdown. My 10% and 3 min are guesses too. `TWO_BUILDERS_17.md` is unchanged; the corrected plan counts.

PLAN VERDICT: BUILD CHANGED
