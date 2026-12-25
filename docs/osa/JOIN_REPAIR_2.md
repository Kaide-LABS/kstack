# Second repair of `join/four-fixes`

Last code commit `7df24fe`. It follows `JOIN_REPAIR_REVIEW.md` (on `review/join-repair`). By the owner's decision, blockers 1 and 2 of that review are not built out: they are a **stated limit**. A project folder copied by hand with its `.git` can hold settings that start programs before the approval. The README now says so; an untrue sentence about submodule hooks in `PLANTED_PROGRAMS_FIXES_2.md` is corrected.

**The red Windows job.** A test's own timer touched a file in a run folder that was already removed, and did not catch the error. Reproduced on Linux; the online log was not readable. The real program was not at fault: its timers that touch a run folder catch their errors. So the fix is in the tests (also three places with the same pattern in `run-owner.test.ts`), plus a new test that removes a run folder under a living owner. It fails when the product's catch is taken out.

**A real `git clone` of a made-up project** with planted `.gitattributes`, odd `.gitmodules` values, planted programs and hook folders: **no planted program started** during the clone or before the approval, in chat, terminal or MCP. This held for a plain clone, recursive clones (Git itself gave up on the odd values; the folder was opened anyway), a checked-out submodule and planted KStack settings. With planted Claude Code settings, KStack refused before the first AI call, as intended. Control checks showed that the planted programs can start.

**Checks.** Linux, on a PATH without real AI tools: full suite 4117 tests, 4072 passed, 0 failed, 45 skipped. Types, build, test manifest and boundary clean. Online run 51835814045 for `7df24fe`: all jobs green, Ubuntu and Windows.

**Not checked:** real AI tools (only fake ones, so an AI tool's own git was not tried in the clone); a Mac; git-lfs or other programs that a person's own Git settings name; an older Git than 2.56.1.
