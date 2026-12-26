# Review of the better cut (2026-12-26, code `0afd285` against main `8fd3d9a`)

**Verdict: two blockers, both small.** One repair for both, tried, is in `BETTER_CUT_REVIEW.patch` (not applied; `git apply` works on this branch, and after joining with main or with `fix/ambition-push`).

**Blockers**
1. **A private path reaches the person and the project's history.** The plan's reason is shown as the model wrote it. With `/home/jane/secret-client/src/a.ts must change in both`, a full fake run put that path in the terminal's and the ACP app's end report, and committed it in `summary.md`. Terminal colour codes in a reason also pass through. On main the reason was never shown. *Cause:* `notSplitByPlan` uses `safeExcerpt`, which removes neither. *Repair:* control characters are removed; if the reason holds a private path, only the file's own name is shown.
2. **Ordinary true reasons are refused, and the person is then told something untrue.** "The SessionStore class holds nearly all the work" counts as naming nothing. So do `RunLoop` and `.gitignore`. It cost one more spec call, and the sentence said the plan "does not name the file or function". *Cause:* `isCodeWord` wants a small first letter; `isFileWord` wants a name before the dot. *Repair:* both are accepted, and the planner is told to put the name in backticks, which already works for any name (`App`, `main`).

**What I checked**
1. *Parallel off, or a light run:* full fake runs on main and here gave the same prompts, calls, events, specs and summary, after run ids, hashes, times and temporary paths were evened out.
2. *Wording:* mostly clear, but it leans towards cutting. "NO reason for (b)" stands against "one part cannot run its own tests without it"; a constant cannot be imported from a contract; and (b) needs one file that blocks *every* cut, which tempts a planner to invent one when the work is just small. Better words, in full in the patch: *"(b) is a good answer, not a failure. One builder is better than ... a cut you are not sure of."* / *"no reason for (b) by itself. It is one when a part's own tests must RUN the other part's code."* / *"When several files stand in the way, or the work is simply too small, name the most important one. Never invent a name."* Put them in before the paid trial.
3. *Check of the reason:* at most one repeat, none after a failed first reply, no stopped run, no new spec call when a build is carried on. Eleven hostile texts of 400,000 characters: under 0.1 s each.
4. *Sentence:* once per run, the same in both places; a carried-on run gives its own true sentence. Faults: blockers 1 and 2.
5. *The list of 17.* I judged five specs before reading the list, but `BETTER_CUT.md` had already told me that two of them were "none".

| Spec | List | Mine | Faster in two halves? (estimate; no build times are recorded) |
|---|---|---|---|
| `f920b7d5` phase 6 | Yes | Yes | Probably: the halves are fairly even |
| `f920b7d5` phase 7 | Yes | Yes, with a risk: the old-run tests may demand a fix in `pipeline.ts`, which the other half owns | Perhaps a little |
| `a4537bc4` phase 1 | Yes | **Doubtful**: the first half looks three to four times the second | Hardly: joining eats the gain |
| `3e4f9eec` phase 3, `1d2e8c4f` phase 3 | No | No | - |

6. *Trial:* the planned $6 (Sonnet) is worked out correctly, but it is not the cheapest. Same guess of 20,000 tokens in and 15,000 out, $0.19 a plan. Stop at the first failure: (a) new words, 5 phases with no sound cut, once: **$0.95**; one unsound cut ends it. (b) New words, the 3 "sound" phases, twice: $1.14; fewer than 3 sound cuts of 6 ends it. (c) Old words, the same 3, twice: $1.14; the new words must win by 2. **At most $3.23**, half that as a batch. The judge should not know which words made a plan. It shows only a large effect.
7. *Tests:* types pass. Full suite in two halves: 4283 tests, 0 failed, 46 skipped. `evals/sw5`: 28 of 28. Free gate: passed, with kill and resume. Joining with main and with `fix/ambition-push`: no conflicts, types pass; 599 planner and part tests pass on the second (main adds only a document). With the repair: types and 356 related tests pass, not the full suite.
   **Online run 51952160059 is red**: Ubuntu and two of three Windows jobs are green; one Windows test failed, `src/acp/carry-on.test.ts`, "a kill between the approval and the first builder ...: several builders" ("Part p1-b already has a worktree recorded as created"). This branch changes nothing in that path, and the test passed three times each on main and here on Linux. My guess, not proven: Windows still held the part's folder after the kill, and `clearUnstartedParts` swallows that error. I do not count it as a blocker of this change, but the job must be run again and be green before merging; I did not restart it.

**Fix later**
- In the ACP app, a reason that mentions a command such as `osa_build` is cut out and the sentence ends at the colon.
- `Gemfile`, a folder name, or a plain word such as "the User model" still counts as no name unless it is in backticks.
- Nobody has shown that a real model cuts better with these words.

MERGE VERDICT: NO
