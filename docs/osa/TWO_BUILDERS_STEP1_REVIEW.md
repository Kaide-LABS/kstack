# Review of two builders, step 1 (2026-12-26)

Reviewed: `feat/two-builders-step1`, code `de177a9`, against `main` at `e9ba165` (already joined here). I used the compiled `acp` command with a stand-in `claude` program: real processes, real git, no model, nothing paid.

**It had two blockers and one fault with a person's own work. All three were small and are repaired here. Do not merge `de177a9`. The commit that may be merged is `a6cd629a1c5c68bf057d0a65a402e2919ef2c3f0`** (branch `review/two-builders-step1`).

**Repaired by me** (each with a test that fails without the repair)
1. **Blocker: a waiting test that nobody wrote.** The build ended "FINISHED OK", although the two halves did not fit, and nobody was told. Now that counts as red: the one repair must write the test, and without it the phase ends as not passed.
2. **Blocker: a repair that switched off, emptied or weakened the waiting test.** The change was marked "EXPECTED" and the person heard nothing. Now the reviewer is told to doubt it and the person is warned. The same goes for a waiting test that its builder wrote switched off.
3. **A person's edit after a kill during the repair** was taken out of the project by `continue` (kept in git, mentioned only at the end). `main` moves nothing there. Now it stays, and the run stops with the reason and safe commands.
4. **"Fix later" 1 of `BETTER_CUT_REVIEW_2.md`:** the run that got stuck for good in `clearUnstartedParts`.
5. **Not said before the start:** the message before the approval now says whether two builders will be used, and if so what that can cost. The README steps now name the folder, the Windows path, the Node version, the restart and what to do after an update.
6. **A lock left by a killed build** stayed closed when the system had given its process number to a later program. It made one Windows test red online; `main` has the same fault. Now it is free after 30 seconds without a sign of life.

**What I checked**
1. *Off:* against `main`, the same 14 prompts, the same calls, files and events.
2. *On, one provider:* both builders overlapped. A refused second session did no work, waited and then ran once. The reasons for one after the other are true, but not all plain (see 1 below).
3. *Faults:* a deleted old test is named to the person. Still red after the repair ends as not passed.
4. *Kills:* in each half, after joining, during and after the repair, and in the review. Finished builders never ran again. A repeated repair is announced, and its first version is kept on a branch. Commits, branches and untracked files stayed. After the reviewer has committed, `continue` stops and shows the commands to go on.
5. *Spending:* limited in turns, not in tokens. Normally as many turns as one after the other; with failing builders I counted 8 builder turns against 2. A token limit switches two builders off.
6. *Switch-on steps:* followed from start to finish with the stand-in. With a missing or switched-off waiting test, or with one run instead of three, no record was written. On Node 22.12 the check does not start at all; it needs 22.18.

**Tests:** types pass. Full suite in four parts side by side on `a6cd629`: 4378 tests, 4332 passed, 46 skipped, 0 failed. (An earlier run on `d5c8885` had one failure, a missing line in a document.) Online run 51974630664 on `a6cd629` is **green** on Ubuntu and Windows. That is the branch run: quick tests and those the change touches. The full online run comes with a pull request or on `main`.

**Fix later**
1. Reasons for one after the other come only at the end, only for the first such phase, and some are clumsy ("Parallel parts were not used for phase 1: Parallel parts are not used because ...").
2. If the reviewer leaves a switched-off or weakened waiting test as it is, the build still ends as finished, with the warning.
3. Nobody checks that the project's test command really runs the waiting test file. The reviewer has to notice.
4. `npm test` with a missing test program counts as red, not as "could not start": two builders are used, and the phase then ends as not passed.
5. An edit made during the repair, or within 8 seconds of the kill, is still set aside, with the command that brings it back.
6. The safety check also passes when the provider lets only one builder work at a time, and its record does not say which tool or system it was made on.
7. The terminal command and the MCP tools do not say the cost before the start; only the chat does.

**Not shown:** the safety check with a real AI tool on Windows (online, only the version with fake builders runs there), and whether real planners write good `After joining:` lines.

MERGE VERDICT: YES
