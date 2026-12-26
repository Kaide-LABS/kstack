# Plan: two builders on every project (2026-12-26, corrected after a second reading)

Plan only, nothing built or run. What was wrong and why: `TWO_BUILDERS_CRITIQUE.md`. Where this page and `TWO_BUILDERS_17.md` differ, this page counts. Branch `plan/two-builders-everywhere`, from `feat/better-cut` at `d6b7907`. The 17 real plans one by one, with sources: `TWO_BUILDERS_17.md`. Exactly two builders; more only after two has been used for real.

## 1. The answer

- **Two builders are worth building, in a smaller first version.** Expected over the 17: about 15% of the time once both steps exist, bad case 4%. The first step alone: 9%, bad case 5%.
- **The missing piece is permission, not a new turn.** Today a cut counts only if each half can run *all* its tests alone; 15 of the 17 fail that. After joining, KStack already runs the whole test suite, gives one repair turn and runs it again (`run-loop.ts`, `fixAfterNotPassed`). A few tests may simply wait for that run.
- **"Can start at once" needs one more rule: neither half may load code that the other half makes.** In 7 of the 10 way 3 cuts one half does. Then even the *existing* tests of that half do not start. Those need starter files (step 2).
- **Building is the larger share of a step:** 71% over the 17, about 65% over the clean ones. With planning and the final check (about 4 h more by the commits) it is about 60% of a whole job.
- **"Today" is two builders one after the other only on full runs.** A light run has one builder (`phaseShape`) and gains nothing here.

| Of the 17 | Won, expected | Won, bad case | 5% or more faster (expected / bad) | Slower (expected / bad) |
|---|---|---|---|---|
| Step 1: `f920b7d5` 3, 4, 6, 7 and `a4537bc4` 1 | 121 min, 9% | 70 min, 5% | 5 / 4 | 0 / 0 |
| Steps 1 and 2: all 17 | 198 min, 15% | 56 min, 4% | 11 / 7 | 2 / 8 |
| The first draft, all 17 | 308 min, 23% | 77 min, 6% | 16 / not given | 0 / 6 |

*Expected* = the draft's "building with two" times, 10% slower because two sessions share a machine and an account, plus 3 min per joined step. *Bad* = 25% slower plus 6 min. All guesses. A half built again costs 28 min on average and up to 76, and is in neither column. Only 2 of the 5 plans of step 1 have clean times.

## 2. How a step runs

Plain code reads the plan's declarations and picks the way. No model call is added for this.

| Way | When | What happens | Of the 17 |
|---|---|---|---|
| 1 Side by side | No shared file, no test needs both | As today | 2 |
| 2 Starter files first (step 2) | One half needs code of the other, or a shared file such as `package.json` must change | The plan holds the small shared files in full; KStack commits them without a model; then as way 3 | 12: the 5 of the draft and 7 of its 10 in way 3 |
| 3 Side by side, then meet | The halves meet at names the contract describes, **and neither loads code the other makes** | Both start at once; tests that need both wait for the normal test run after joining | 3 |
| 0 One after the other | Small work, or no way fits | As today, with the reason in one sentence | 0 (2 should be) |

**The meeting is the test run that exists.** The plan marks waiting tests with one line in a part: `After joining: <test files>`. Their owner writes them but is told not to run them. After the join comes the full suite. Green: no model turn. Red: the one repair turn that exists, then the suite again. Still red: the reviewer reads the work, is told which tests fail, and the step ends as *not passed* with all work kept. A second repair turn of a new kind is not built until real use shows that one is not enough. It would mainly save time where the suite is slow.

**No approved test command: way 3 is refused.** `decideParallel` only asks whether a test gate object exists, and that is also true when the command is "none" or "unknown". The waiting tests would then never run.

**Where one builder is better, decided without a model.** (a) A light run, as today. (b) The plan names fewer than 6 files. (c) The smaller half owns less than a quarter of the files. 6 and a quarter are guesses, so this line waits for real times and is not in step 1. This line is weak: size says little about time, since recorded turns ranged from 5 to over 70 minutes for similar amounts of code. It would not have caught `e310d865` 1 or `3e4f9eec` 2. The cost of such a miss is a few minutes and about 20% more tokens, and KStack records both halves' times afterwards (`parts_balance`), so the line can be corrected with facts.

## 3. The four ideas, weighed

1. **Shared base first: yes, as the second step, but without a turn.** A model turn for the base costs minutes and a new kind of resume. Starter files written in the plan cost neither, and they also cover `package.json` in new projects: 10 of 13 refused benchmark plans had to create it. Reading plans with `Needs:` exists (`part-waves.ts`); running them stays a later option for a base too large to write down.
2. **Second builder writes tests or documentation: yes, inside way 3.** But a second builder that *only* writes tests for unseen code is a poor cut: in `3e4f9eec` 3 all 13 tests of `osa.test.ts` would wait. *Preparing the next step: no.* Its plan is written after the review of this one, so the work would stand on unreviewed code and an unwritten plan.
3. **Splitting the review: no.** With a reviewer per part and `seamCheck` made in code, nobody reads the whole any more; the last turn "does not review" (`osa-config.ts`). That is below the bar of one full review. It also gave only 13% less time for 14.5% more tokens in the one benchmark (`swarm-more-parts.md`). *Early review of the first finished half* (`overlapReview`) keeps the full review and therefore saves no time. Both stay off.
4. **Small jobs stay with one builder: yes**, as above.

**Added:**
- **5. Tests beside the review of joined work.** `reviewDuringSuite` does this for ordinary steps, but not for joined ones. It saves the shorter of the two: about 4 to 6 min in the two `e310d865` steps (a guess), nothing where tests are quick.
- **6. The next step's plan written beside the review.** One reviewer does both jobs today. A second turn could draft the plan while the reviewer reads *all* the code; the reviewer's findings are then added to the draft. Perhaps 40 min over the 17 (3%; assumes a third of the review time is plan writing). Later, and only if measured.

## 4. What can go wrong

| Risk | Guard |
|---|---|
| Both change one file | Exists: files are compared before the start, and each half's real changes against its list before joining. Otherwise nothing is joined and both halves are kept. |
| A starter file is wrong | Only small files, shown to the person with the plan, inside the project, one owner each. A fault found later is repaired after joining or in the review. |
| Tests written before the code hold a misreading | Tests and code do drift apart: in `3e4f9eec` 3 three tests failed after the first half; two showed a wrong text in the product, the third could have been either. The repair note today says only "fix the cause". Added: say for each red test which side was wrong and quote the plan's check; never delete, skip or loosen a test. KStack lists every test file the repair changed for the reviewer, with the difference. A recorded-output file that must be made anew (`a4537bc4` 1) is named in the `After joining` line; then its change is expected, and the reviewer reads it. |
| The halves agree on names but not on meaning | The full test run after joining, with the waiting tests, then one review of the *whole* change by one reviewer. No review in halves. |
| One builder fails | Exists: the other finishes and is kept; one repeat; then the step stops and can be carried on. |
| A usage limit | Two at once reach it sooner. Exists: the stopped half carries on at its own turn. New: if one provider refuses two sessions at once, the second waits and the person is told; the step does not fail. |
| Stop and carry on | Exists per half. **Gap, in two places:** once anything is committed on top of the join, `startReviewAttempt` (`parallel-phase.ts`) refuses a new review, and `run-loop.ts` refuses one cut off after its repair turn. With waiting tests that is more common. Step 1: if only the repair turn's own commits lie on the join, keep them on a side branch, go back to the join and repeat test run, repair and review. It costs at most one repeated turn and needs no new record. |
| Two builders run tests on one computer | Unknown cost. KStack's own suite took about 28 min on a laptop. Builders run only their own tests; the full suite runs once, after joining. |
| A half has no installed packages | Each builder works in a fresh copy, and KStack installs there only if the person set `installCommand`. New: show the install command that fits the lock file at approval, beside the test command. If packages are needed and no command is approved: one after the other. |
| The planner makes a bad cut to please | The "honest cuts" rule stays. The recorded times of both halves show it afterwards. |

**The quality bar:** the last code always gets the full test run and one full review by a reviewer that sees both halves. No setting of this plan removes that.

## 5. What exists, what is new

**Reused:** separate copies, joining and its checks (`parts-swarm.ts`, `parts-combine.ts`), carrying on a half (`turn-resume-parts.ts`), one repair turn after joining (`run-loop.ts`), plans with `Needs:` (`part-waves.ts`), true clock times (`parts_balance`), the look for a second cut (`phase-shape.ts`).

**Step 1: the smallest thing that can be used for real.** 5 of the 17.

| # | New | Files |
|---|---|---|
| 1 | **One provider is enough.** Two places when two builders are on and no pool is set. A limit the person set is kept. Not by setting a pool: that would also switch on the research and spec swarms (`research/stage.ts`, `pipeline.ts`), with more AI use. | `osa-config.ts`, `pipeline.ts` |
| 2 | **The `After joining:` line** and the rule "neither half loads code the other makes", for planner and builders. Refused without an approved test command. | `part-split.ts`, `phase-shape.ts`, `prompt.ts`, `parallel-decision.ts` |
| 3 | **A stricter repair note** after joining and the list of changed tests for the reviewer | `run-loop.ts`, `prompt.ts` |
| 4 | **Carry on after the repair turn** by going back to the join | `parallel-phase.ts` |
| 5 | **The safety check learns the meeting:** one more case in which a test must wait and the first join is red | `evals/sw5` |

Everything stays behind `build.parallel.enabled`; with it off, prompts and records stay byte for byte the same (`parallel-off-baseline.test.ts`).

**No shipped safety record in step 1.** There is no download yet: the README offers only a clone, and a clone holds the check (`node evals/sw5/gate.ts --real --yes-spend --install-gate`). Run it once per version of KStack. A record inside `dist/` would not help a clone, because `dist/` is not in the repository. When a package exists, ship the record only if it also says: a real run, with which provider, model, system and kinds of cut. Read it only from an installed package outside the project being built, since a builder can write into its own project. Tell a person on another system or provider that the check was not made there.

**Then, in this order:** (6) five real steps with step 1, see section 6; (7) **step 2, starter files**: the plan's contract may hold a few small files in full, each with one owner; KStack commits them before the two copies are made; (8) the line for small work, with real times; (9) tests beside the review of joined work; (10) an extra repair turn for the waiting tests, a base made by a turn, a package with a record, the next plan beside the review: each only if the real steps ask for it.

**Left out:** more than two builders, reviews in halves, guessing which provider is faster, work on the next step in advance. **Not yet possible with two:** runs with a token limit and projects with submodules; they go one after the other and say why.

**Any provider.** Nothing depends on one tool: plan lines are text, joining is git. Reopening a session is a bonus; a tool without it starts a fresh one. With one provider the reviewer is as independent as today, no more. Test files are named in the plan, so any language works for which KStack can run the approved test command; if it cannot run single files, it runs the whole suite at the meeting.

## 6. How we will know it works

**Free, with fake tools and real git:**
- Two halves with a waiting test: green gives no repair turn, red exactly one, still red is reviewed and ends as not passed with all work kept.
- A planted fault between the halves (each half's own tests green) reaches the repair turn; the reviewer gets both halves and the list of changed tests.
- A repair turn that deletes or skips a test is reported to the reviewer by plain code. Refusing it outright could stop honest repairs.
- A kill in each half, after joining, during the repair and before the review: each carried on.
- One provider without a pool: both builders overlap by KStack's own clock, and the research and spec swarms stay off. A provider that refuses a second session: one after the other, no failure.
- No approved test command: one after the other, with the reason.
- With the setting off: nothing changed.

**The safety check with a real model,** with the new case: $0.14 last time, allow up to $1.

**Then five real steps instead of a paid trial.** KStack records when each builder started and ended, so each step shows its own saving: both builders' times added up, against the time they really took. No second build is needed. Slower builders make that sum look too good, hence 15%. *Go on to step 2 if* at least 3 of 5 steps save 15% or more of building plus review, at most one half had to be repeated, and no fault from the joining got past the review.

**Why not the $2 trial of the first draft.** The price was about right and $5 a sound cap. The result would mean little:
- Three pairs are too few. In a simple simulation with 20% noise between runs, the rule passes 8% of the time with no gain at all, and only 41% of the time when two builders really are 20% faster.
- "No hidden check may fail" fails by luck: if each of the 29 checks goes wrong once in 100 tries in *both* ways, the trial blames two builders in 56% of cases.
- `tightlycoupled` is the benchmark's control against splitting too much. Its second half loads `money.js` of the first, so none of that half's tests can start before joining. It would test the case that step 1 refuses.

If a paid trial is wanted after step 2: five pairs, a task that has a sound cut, pass if the middle pair is at 85% or less and four of five are faster, and count a check only if it fails in two runs. About $3 (a guess), cap $5. Even that is weak proof of speed.

## 7. Not known

- Whether a planner writes good `After joining:` lines and keeps the rule about loading code. The benefit rests on that. The five real steps show it.
- How much two sessions of one account or one computer slow each other down. At 25% slower, the draft's 308 min become 146; at 40%, 49.
- How often one repair turn is not enough. No recorded run answers that.
- Whether other projects look like the 17, which all build KStack itself. New projects mostly need step 2.
