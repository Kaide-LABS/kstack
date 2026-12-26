# Review of the late repairs of two builders

26 December 2026. Reviewed: `546b212` against `main` (`31496f5`, still the newest). Only stand-in AI programs ran. **`546b212` had a blocker in the lock; it is repaired here. The commit that may be merged is `5737c911a8a2bec1f0f4e362f6cf2f55c4ce0929`** (branch `review/two-builders-late`). This report comes after it and changes no code.

**Repaired** (each with a test that fails without the repair)
1. **Blocker: two builds could hold one lock.** When several builds found the same dead lock at once, the later one could delete the lock the earlier one had just made. In a real trial with four processes this happened in 3 of 250 rounds, after the repair in 0 of 500. `main` has this fault too. The same gap for an empty lock file is closed.
2. A computer that sleeps while a build waits: on Windows the sleep could count as 30 seconds of silence. (Tested with a simulated clock.)
3. After the clock was set by over a minute, a living build on this computer was called "maybe another computer's", with advice to delete its lock.
4. The chat said "the build can be carried on" after a part had failed for good; "one part after the other" when the build in fact stopped; "stopped on purpose" when two builders could no longer be used; the same warning twice for two phases; and "parallel-parts gate" where it now says "safety check".
5. The flaky test: the message is now checked without its folder name. The folder now always contains "npm" and "README", so the old fault would show every time. The README check in that file had the same fault.

**Checked**
- *Lock, in real trials on Linux:* a killed build on the same computer frees its lock at once. A living build in another container kept its lock; after a kill it was free in 30 seconds, and of two waiting builds one got it. Locks written as after a restart, or as by `main`, were free after 30 seconds; one of the oldest kind at once. A holder on this computer that is too busy keeps its lock, because its process is still there. A network folder that goes away frees nothing (read in the code, and the existing test).
- *Not tried for real:* macOS, Windows, WSL and real sleep. I read the code for these and used locks without a boot name.
- *Chat:* read all changed sentences. None says that tests passed when none ran.
- *One builder:* the same build on `main` and on the repaired code gave the same events, prompts, warnings and results, apart from ids, times and numbers, which I masked. Only the lock differs.
- *Research test:* I broke the product in three ways (wrong order, a topic left out, reading again), and it failed each time.

**Tests.** Types pass. Full suite in 4 parts side by side: 4,530 tests, 4,484 passed, 46 skipped, 0 failed. Online: [run 51996401029](https://github.com/Kaide-LABS/kstack/actions/runs/51996401029) is green on Ubuntu and Windows, Node 22. That is the branch run (quick tests and those the change touches); macOS and Node 24 are not part of it.

**Fix later**
1. The 30-second wait for a lock is announced in the terminal, not in the chat. After a restart the chat can be silent that long, once per lock.
2. A build killed on Windows and carried on from WSL started later (same folder and computer name) stays blocked until the lock is deleted by hand or the build is run from Windows. `main` freed it at once, but also when the build was alive. The terminal names the file; the chat may only say that another build is running.
3. A build killed in the few milliseconds of taking over a lock leaves a `.taking` file, which must be deleted by hand. The message names it. `main` has this too.
4. A build in another container that is paused or too busy for over 30 seconds can lose its lock.
5. After a part failed for good, the chat still ends with "Reply continue", which cannot help. Some other stops while joining are still called "on purpose". `main` has both.

(Points 1 and 5 were repaired later on 26 December: see FIRST_BUILD_NOTES.md.)

MERGE VERDICT: YES
