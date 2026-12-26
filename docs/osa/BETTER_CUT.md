# A better cut into two parts (2026-12-26, branch `feat/better-cut`, from `fix/swarm-gate` at `c161127`)

Before the planner says that two builders cannot work at once, it must now look for one other cut and name what stands in the way. Only with `build.parallel.enabled` on a full run; otherwise the prompts are byte for byte the old ones (compared for the spec, rewrite and next-phase prompts).

| | Old wording | New wording (short) |
|---|---|---|
| Giving up | "ONLY when one part truly needs the other's code or both must change the same file" | "ONLY after you looked for another cut and one file or function still stands in the way of every sound one" |
| Second cut | not asked | "keep code that calls each other in ONE part, and look for work that stands on its own" |
| Shared names | may go in the contract | the same, and "NO reason" to give up; a small first shared piece may stand there in full |
| Unequal cut | "keep the uneven split" | above about 3 to 1, or made only to have two: "worse than one builder" |
| Reason | "one line saying why" | "names the file or function that prevents every cut, and why" |

**The check.** Plain code looks for a file name, a call such as `save()`, a code-style name or a word in backticks. Without one the reason counts as missing. That gives at most one repeat, and none if the spec stage already used its one retry. Then the parts are built one after the other, and the person reads one sentence: *Phase 1 is built one part after the other, not two parts at the same time, because the plan found no sound way to cut the work in two: "both parts must change src/store.ts".*

**The 17 real specs** (`BETTER_CUT_17_SPECS.md`). In my reading 3 had a sound cut into two, 2 are doubtful, 12 had none. Even a perfect planner would split few phases of this kind of work.

**Decisions.** The sentence appears once per run, for the first phase not split; later reasons are in the event log. Later phases get the new wording but no repeat, because the reviewer writes their specs. The debaters of the optional spec discussion also get the new wording; their files are untouched. Safety rules, `maxParts` and the rules for three or more parts are unchanged.

**Commits.** `c25abee` code and tests, `0afd285` the list of 17, then this report.

**Tests.** 14 new tests; nine deliberate breaks of the code were each caught. Types pass. Full suite in two halves: 4283 tests, 0 failed, 46 skipped (one failed at first because the test copy had no `dist/`; it passed after a build). Free gate with fake builders: passed three times. `evals/sw5`: 28 of 28 (one failed while the gate wrote to the same folder beside it; alone all pass). Online: run 51952160059 on `0afd285` is **red**: Ubuntu and two of three Windows groups pass, and one Windows test fails, "a kill between the approval and the first builder ... several builders" (`src/acp/carry-on.test.ts`). It failed at the same kill point (`parts.json`) on 25 December in runs 51794822816 and 51800490777, on other branches, before this change; it passes here on Linux. Not repaired and not run again. It looks like a real, occasional Windows fault in carrying on a build in parts, worth its own job.

**Plan for a small real trial (not run; dropped by the owner, so it will not be run). Kept only as a record.**
- *What:* 8 of the 17 phases: the 3 sound, the 2 doubtful, 3 with none (`3e4f9eec` phase 3, `1d2e8c4f` phase 3, `f920b7d5` phase 2). Old and new wording, twice each: 32 plans, no building. The small script for it must still be written.
- *Models:* `claude-sonnet-5-6`; only if that is better, also `claude-opus-5-6`.
- *Better means:* at least 2 more sound cuts in the 6 plans for sound phases, and no unsound cut anywhere. A person judges every cut. One unsound cut means the wording is not used.
- *Price:* about **$6** on Sonnet (at most $9 with repeats), then about **$12** on Opus (at most $18). This assumes 20,000 tokens in and 15,000 out per plan, which is a guess; run one plan first. List prices of 2026-12-10.

**Not known.**
- **Fake builders cannot show how a real model reacts to new words.** Nothing here shows that more phases will be split, or split well.
- The check reads wording only: an invented file name passes, and so does a real one that prevents nothing. No code measures whether a cut is unequal.
- Being asked to look again could tempt a model into an unsound cut. The old checks compare files; they cannot see that one half calls the other.
- The list of 17 is one reader's judgement. Any change under `src/` needs a new real gate before parallel building can be used.
