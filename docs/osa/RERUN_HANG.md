# The re-run of a failed test must not hang

**What was wrong.** When a test failed, KStack ran it again by name. Node still loads every test file then. In a file where no test has that name, Node runs `after()` while an async `before()` is still starting its server: nobody stops the server, and the file never ends. The re-run was allowed the full limit of the suite, said nothing, and in the end the first failure stood.

Three more faults were found on the way:
- A test inside another test was not reached by its name alone, so the re-run could pass without having run it.
- With a script such as `node --test a && node --test b`, the second command could go unchecked after a shaky test in the first.
- If a test had started a server in a process group of its own, KStack's time limit ended the tests but then waited for that server for ever.

**What happens now.**
- Only the files that hold the failed tests are loaded, when that is certain: the output gives the place, the command runs that file itself, and no other file imports it. Otherwise all files are loaded, as before.
- The re-run may take twice as long as the first run took: at least 1 minute, at most 10, never more than the suite's limit. Then everything it started is ended.
- It counts as passed only when every failed test is seen to pass, and as failed only when one of them fails again. Anything else is no answer: the whole suite runs once more, and that run decides. If it gives no answer either, the first failure stands. There is no third try.
- A pass after a failure is still reported as shaky, never as a plain pass.
- The chat says "One test failed; running only that one again", says when the whole suite has to run, and how it ended. The record and the summary say it too.

**What was tried.** A small real project with one shaky test and three files with a server, under Node 22.24 and 24.24, with a suite limit of 12 seconds. Before: 12.5 seconds, "failed". Now: 0.7 seconds, "shaky". The tests also cover nested tests, the same name in several files, special characters, Windows paths, globs, scripts of several commands, and a re-run that hangs beside a detached server.

**Test numbers.** 20 new tests; those of the re-run also pass under Node 24. Full suite on Linux, Node 22, in four parts: 4,564 tests, 4,518 passed, 46 skipped, 0 failed. Type check and boundary check clean. Online (Linux and Windows, Node 22): all green for the code commit 3e85bce1 (run 52024773666).

**What is left.**
- The online run for a branch does not cover macOS or Node 24; the full run on a pull request does.
- Other test programs (pytest, jest and so on) are still not run again after a failure, as before.
- `src/acp/progress.ts` got three lines for the new chat message. The other job works in that file, so a small merge conflict is possible.
- A program that has cut every link to the tests before the limit is reached cannot be found and ended; KStack no longer waits for it.

READY FOR REVIEW: YES
