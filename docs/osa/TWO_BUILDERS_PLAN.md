# Plan: two builders on every project (2026-12-26)

Plan only, nothing built or run. Branch `plan/two-builders-everywhere`, from `feat/better-cut` at `d6b7907`. The 17 real plans one by one, with sources: `TWO_BUILDERS_17.md`. Exactly two builders; more only after two has been used for real.

## 1. The answer

- **Two builders can start on nearly every step, but not every step gets faster.** Of the 17: 11 are faster even if things go badly, 4 only if things go well, 2 are not worth it. Expected 23% of the time, bad case 6% (guesses built on recorded times).
- **The missing piece is a meeting step.** Today a cut counts only if each half can run *all* its tests alone. 15 of the 17 fail that. If the few tests that need both halves may wait until the halves are joined, 10 of them can start side by side; the other 5 need a small shared piece first.
- **In real work building is the larger share, not the review:** 71% over the 17 plans, 65% over the 11 with clean times. The "review takes 70%" came from a job with 17 seconds of building. So the full review stays exactly as it is, and the time is won in building.
- **An ordinary download cannot use two builders at all today**, whatever the plan says (section 5). That comes first.
- **Today is already two builders, one after the other.** So a second builder's tokens are mostly paid already; the extra is about 21% (a guess).

## 2. How a step runs

Plain code reads the plan's declarations and picks the way. No model call is added for this.

| Way | When | What happens | Of the 17 |
|---|---|---|---|
| 1 Side by side | No shared file, no test needs both | As today | 2 |
| 2 Base first | A small shared piece must exist first, or a shared file such as `package.json` must change | One short turn makes the base; two builders go on from it; then as way 3 | 5 |
| 3 Side by side, then meet | The halves meet at names the contract describes | Both start at once; tests that need both run after joining; one short turn repairs what they show | 10 |
| 0 One after the other | Small work, or no way fits | As today, with the reason in one sentence | 0 (2 should be) |

**The meeting.** The plan marks such tests with one line in a part: `After joining: <test files>`. Their owner writes them but is told not to run them. After the join, KStack runs them. Green: no model turn. Red: one meeting turn on the joined code, which may change both halves' files. Then the full test run and the full review, as today.

**Where one builder is better, decided without a model.** (a) A light run, as today. (b) The plan names fewer than 6 files. (c) The smaller half owns less than a quarter of the files. 6 and a quarter are guesses. This line is weak: size says little about time, since recorded turns ranged from 5 to over 70 minutes for similar amounts of code. It would not have caught `e310d865` 1 or `3e4f9eec` 2. The cost of such a miss is a few minutes and about 20% more tokens, and KStack records both halves' times afterwards (`parts_balance`), so the line can be corrected with facts.

## 3. The four ideas, weighed

1. **Shared base first: yes, as the second step.** Reading such a plan already exists (`part-waves.ts`), running it does not. It costs one more turn. In new projects it matters more than here: 10 of 13 refused benchmark plans had to create `package.json`.
2. **Second builder writes tests or documentation: yes, inside way 3.** In the recorded runs the second builder's work was largely that. *Preparing the next step: no.* Its plan is written after the review of this one, so the work would stand on unreviewed code and an unwritten plan.
3. **Splitting the review: no.** With a reviewer per part and `seamCheck` made in code, nobody reads the whole any more; the last turn "does not review" (`osa-config.ts`). That is below the bar of one full review. It also gave only 13% less time for 14.5% more tokens in the one benchmark (`swarm-more-parts.md`). *Early review of the first finished half* (`overlapReview`) keeps the full review and therefore saves no time. Both stay off.
4. **Small jobs stay with one builder: yes**, as above.

**Added:**
- **5. Tests beside the review of joined work.** `reviewDuringSuite` does this for ordinary steps, but not for joined ones. It saves the shorter of the two: about 4 to 6 min in the two `e310d865` steps (a guess), nothing where tests are quick.
- **6. The next step's plan written beside the review.** One reviewer does both jobs today. A second turn could draft the plan while the reviewer reads *all* the code; the reviewer's findings are then added to the draft. Perhaps 40 min over the 17 (3%; assumes a third of the review time is plan writing). Later, and only if measured.

## 4. What can go wrong

| Risk | Guard |
|---|---|
| Both change one file | Exists: files are compared before the start, and each half's real changes against its list before joining. Otherwise nothing is joined and both halves are kept. |
| The base is wrong | Way 2 only for a small base; its own tests and the type check must pass before the two start. If they fail, no second builder starts. A fault found later is repaired in the meeting turn, the test run or the review. |
| Tests written before the code hold a misreading | Tests and code do drift apart: in `3e4f9eec` 3 three tests failed after the first half; two showed a wrong text in the product, the third could have been either. The meeting turn must say for each red test which side was wrong and quote the plan's check. It may not delete, skip or loosen a test. KStack lists every expectation changed there for the reviewer. |
| The halves agree on names but not on meaning | The `After joining` tests, the full test run, then one review of the *whole* change by one reviewer. No review in halves. |
| One builder fails | Exists: the other finishes and is kept; one repeat; then the step stops and can be carried on. |
| A usage limit | Two at once reach it sooner. Exists: the stopped half carries on at its own turn. New: if one provider refuses two sessions at once, the second waits and the person is told; the step does not fail. |
| Stop and carry on | Exists per half. **Gap:** a joined review cut off *after its repair turn* cannot be carried on (`run-loop.ts`). With meetings that would be common, so the meeting gets its own record: join recorded, meeting recorded, then review. |
| A half has no installed packages | Each builder works in a fresh copy, and KStack installs there only if the person set `installCommand`. New: show the install command that fits the lock file at approval, beside the test command. If packages are needed and no command is approved: one after the other. |
| The planner makes a bad cut to please | The "honest cuts" rule stays. The recorded times of both halves show it afterwards. |

**The quality bar:** the last code always gets the full test run and one full review by a reviewer that sees both halves. No setting of this plan removes that.

## 5. What exists, what is new

**Reused:** separate copies, joining and its checks (`parts-swarm.ts`, `parts-combine.ts`), carrying on a half (`turn-resume-parts.ts`), one repair turn after joining (`run-loop.ts`), plans with `Needs:` (`part-waves.ts`), true clock times (`parts_balance`), the look for a second cut (`phase-shape.ts`).

**First version (ways 1 and 3).** Covers 12 of the 17; 8 of them faster even in the bad case.

| # | New | Files |
|---|---|---|
| 1 | **Usable in a download.** Two builders need a passed safety check for the exact build, but its command is not in the package (`files` in `package.json`). The release passes the check once and ships the record inside `dist/`; a record of another build still does not count. | `parallel-gate.ts`, `package.json`, release script |
| 2 | **One provider is enough.** Without a pool entry a provider gets one place, so two halves on one provider run one after the other. New: two places when two builders are on. A limit the person set is kept. | `osa-config.ts`, `pipeline.ts` |
| 3 | The `After joining:` line: read, checked, explained to planner and builders | `part-split.ts`, `phase-shape.ts`, `prompt.ts` |
| 4 | The meeting: run those tests, at most one turn of its own kind (the repair turn for the full test run stays), its record, carrying on | `parallel-phase.ts`, `parts-review.ts`, `run-loop.ts`, `turn-ledger.ts`, `turn-resume.ts` |
| 5 | The line for small work, and the install command at approval | `parallel-decision.ts`, `test-command.ts`, `tldr.ts` |

Items 1 and 2 are small and help alone. Item 4 is the hard one: stop and carry on. Everything stays behind `build.parallel.enabled`; with it off, prompts and records stay byte for byte the same (`parallel-off-baseline.test.ts`).

**Then, in this order:** (6) the paid test of section 6; (7) way 2, running `Needs:` plans, 5 more of the 17 (`parallel-phase.ts`, `combine-record.ts`; `maxParts` must then count builders at once, not parts); (8) tests beside the review of joined work; (9) switching it on for everybody, if the owner decides so; (10) the next plan beside the review, only if measured useful.

**Left out:** more than two builders, reviews in halves, guessing which provider is faster, work on the next step in advance. **Not yet possible with two:** runs with a token limit and projects with submodules; they go one after the other and say why.

**Any provider.** Nothing depends on one tool: plan lines are text, joining is git. Reopening a session is a bonus; a tool without it starts a fresh one. With one provider the reviewer is as independent as today, no more. Test files are named in the plan, so any language works for which KStack can run the approved test command; if it cannot run single files, it runs the whole suite at the meeting.

## 6. How we will know it works

**Free, with fake tools and real git:**
- Two halves with a waiting test: green gives no meeting turn, red exactly one, still red stops the step with all work kept.
- A planted fault between the halves (each half's own tests green) reaches the meeting; the reviewer gets both halves and the list of changed expectations.
- A meeting turn that deletes or skips a test is refused.
- A kill in each half, after joining, during the meeting and before the review: each carried on, no finished turn repeated.
- One provider without a pool: both builders overlap by KStack's own clock. A provider that refuses a second session: one after the other, no failure.
- A packed and installed copy accepts the shipped record and refuses one of another build.
- All 17 cuts of `TWO_BUILDERS_17.md`, written as declarations, give the way in that table.
- With the setting off: nothing changed.

**One small paid test (not run).** The benchmark task `tightlycoupled`: four files that use each other, 29 hidden checks. The old rules cannot cut it soundly, so it tests the meeting. Three pairs, two builders against today's way, same model (`claude-haiku-5-5`), one provider. All must hold:

1. **Clock:** the middle build time with two is **at most 85%** of today's way, from the start of building to the accepted review, and no pair is slower than 100%.
2. **Quality:** no hidden check fails with two that passes today.
3. **Use:** the planner chooses two builders itself in at least 2 of 3 runs, and the clock shows both working at once.

If one fails, it stays off and the result is written down. Why 85: a small task holds much review, so 75% is out of reach; above 85 it is not worth 20% more tokens.

*Price:* about **$2**, a guess: 21 build turns at about $0.045 (four times the turn measured in `TWO_BUILDERS_REAL.md` on `test/two-builders-real`) and 36 planning calls at about $0.02. *Cap:* **$5**. KStack's own token limit cannot be used here, so the test uses a prepaid key holding no more than $5, and starts no new pair after $4. It shows that the method works on a small task with a small model, not that a large project gets 23% faster. That shows only in the first real builds, which record the same times. The task is hard for way 3, since most of the second half's tests need the first half: a fail there would speak for building way 2 before trying again, not against two builders as such.

## 7. Not known

- Whether a planner writes good `After joining:` lines. The benefit rests on that. The $6 wording trial in `BETTER_CUT.md` could be combined with item 3.
- How long meetings take. If they take 60% of the time spent on the joint tests instead of 25%, and nothing else goes wrong, no plan becomes a loss, but five that have a meeting win less than 4 minutes.
- Whether other projects look like the 17, which all build KStack itself.
- Whether two sessions of one account are slowed down by the provider.
