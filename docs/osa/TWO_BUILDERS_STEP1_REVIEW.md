# Review of two builders, step 1 (2026-12-26)

Reviewed: `feat/two-builders-step1`, code `de177a9`. The newest `main` (`31496f5`) is joined here. I used the compiled `acp` command with a stand-in `claude` program: real processes, real git, no model, nothing paid.

**It had two blockers and one fault with a person's own work. All three were small and are repaired. The commit that may be merged is `f57a86211aeae6a41702a13e141aab2d5d23798e`** (branch `review/two-builders-step1`).

**`main` already holds `a6cd629`,** which the first version of this page named. With the feature off that is harmless. Merge `f57a862` too, before anybody switches two builders on: it adds the points marked with (new).

**Repaired by me** (1 to 4 and 6 each with a test that fails without the repair)
1. **Blocker: a waiting test that nobody wrote.** The build ended "FINISHED OK", although the two halves did not fit, and nobody was told. Now that counts as red: the one repair must write the test, and without it the phase ends as not passed. (new) Also when the test run found no test at all.
2. **Blocker: a repair that switched off, emptied or weakened the waiting test.** The change was marked "EXPECTED" and the person heard nothing. Now the reviewer is told to doubt it and the person is warned. The same goes for a waiting test that its builder wrote switched off.
3. **A person's edit after a kill during the repair** was taken out of the project by `continue` (kept in git, mentioned only at the end). `main` moves nothing there. Now it stays, and the run stops with the reason and safe commands.
4. **"Fix later" 1 of `BETTER_CUT_REVIEW_2.md`:** the run that got stuck for good in `clearUnstartedParts`.
5. **What the person is told:** before the approval, whether two builders will be used and what that can cost; (new) while it builds, why a phase goes one after the other, and that a repair is done again. (new) `main`'s new last message left out points 1 to 3; it names them now. The README steps name the folder, the Windows path, the Node version, the restart and what to do after an update.
6. **A lock left by a killed build** stayed closed when Windows had given its process number to another program. It made a Windows test red twice. (new) It is now also free when that other program was a short-lived one. The second cause is my reading of the log, not seen directly.

**What I checked**
1. *Off:* the same 14 prompts, the same calls and the same set of files as `main` (compared at `e9ba165` and `ec5448d`).
2. *On, one provider:* both builders overlapped. A refused second session did no work, waited and then ran once. Each reason for one after the other that I tried is plain and true (one or two sentences); the one for a missing safety check still speaks of a "gate".
3. *Faults:* a deleted old test is named to the person. Still red after the repair ends as not passed.
4. *Kills:* in each half, after joining, during and after the repair, and in the review. Finished builders never ran again. The first version of a repeated repair is kept on a branch. Commits, branches and untracked files stayed. After the reviewer has committed, `continue` stops and shows the commands to go on. I did all of this before the joins with the newer `main`; after them the kill tests pass.
5. *Spending:* limited in turns, not in tokens. Normally as many turns as one after the other; with failing builders I counted 8 builder turns against 2. A token limit switches two builders off.
6. *Switch-on steps:* followed from start to finish with the stand-in, before those joins. With a missing or switched-off waiting test, or with one run instead of three, no record was written. On Node 22.12 the check does not start at all; it needs 22.18.

**Tests:** types pass. Full suite in four parts side by side on `f57a862`: 4559 tests, 4513 passed, 46 skipped, 0 failed. Online run 51989091432 on `f57a862` is **green** on Ubuntu and Windows. That is the branch run: quick tests and those the change touches. The full online run comes with a pull request or on `main`. I also made one test of `main`'s research independent of the order in which topics start; it had been red once on Windows.

**Fix later**
1. If the reviewer leaves a switched-off or weakened waiting test as it is, the build still ends as finished, with the warning.
2. Nobody checks that the project's test command really runs the waiting test file. The reviewer has to notice.
3. An edit made during the repair, or within 8 seconds of the kill, is still set aside, with the command that brings it back.
4. Some stops after joining are still told as "One of the AI tools stopped the build on purpose", which is not true.
5. The safety check also passes when the provider lets only one builder work at a time, and its record does not say which tool or system it was made on.
6. The terminal command and the MCP tools do not say the cost before the start; only the chat does.

**Not shown:** the safety check with a real AI tool on Windows (online, only the version with fake builders runs there), and whether real planners write good `After joining:` lines.

MERGE VERDICT: YES
