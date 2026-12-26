# Fourth repair of `fix/after-join`

Last code commit `65fcd9b`. Fake AI tools only.

| Fault | Before | After |
|---|---|---|
| **Blocker:** your repository, noted by git as a link, stands where a file has to go | deleted, "nothing is lost" | stop, repository untouched |
| "Nothing it took away is lost" | said without a check | before the reset, what it would remove or write over is compared with the kept files. If one is missing or differs: stop. This alone also catches the blocker |
| 1. No test for the hard reset's branch check | removing it went unnoticed | the test makes a new branch at the tip, and fails without the check |
| 2. Line ends, folder of a larger repository | CRLF stayed, the shown line was refused | attribute files are restored first |
| 3. Your edits on a branch you switched to | committed there | not committed; the message names both branches |

**Decided:** a failed check stops the redo instead of rewording the note. An AI tool that switches branches itself and leaves work uncommitted now stops the build too.

| Run | As printed |
|---|---|
| Kept-commit tests, old code | `tests 53`, `pass 42`, `fail 11` |
| Switched-branch edit test, old code | `tests 1`, `pass 0`, `fail 1` |
| Full suite, Linux, `65fcd9b`, part 1 of 4 | `tests 1029`, `pass 1016`, `fail 0`, `skipped 13` |
| part 2 | `tests 1079`, `pass 1078`, `fail 0`, `skipped 1` |
| part 3 | `tests 1145`, `pass 1120`, `fail 0`, `skipped 25` |
| part 4 | `tests 958`, `pass 952`, `fail 0`, `skipped 6` |
| Types, build, test manifest, boundary | clean |
| Online, run 51929886476 | 7 of 7 jobs passed, Linux and Windows (counts not read) |

**Not tried:** a Mac; Windows by hand; real AI tools; T3 Code; Git LFS; a very large repository (the check reads every file once more); a git filter that gives other output each time (likely a needless stop); the reviewer's 84 cases; a full `runDispatch` run of the blocker (tested at function level).
