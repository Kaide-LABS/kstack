# Repair after the review of the first real run

Branch `fix/first-real-run`: `main` merged (`682c94a`, later `8fd3d9a` without conflict), then the five blockers of `FIRST_REAL_RUN_REVIEW.md` and two points of its "Fix later". Fake AI tools only.

## The merge

| Conflict | Solved |
|---|---|
| `session.ts` | `main`'s choosing of models, with the branch's last message |
| `pipeline.ts`, `test-command.ts`, `turn-resume-e2e.test.ts` | `main`'s behaviour (only the shown install command runs; the honest line on counted commits), under the name KStack |
| `approval.test.ts`, `fakes.test.ts` | both sides' cases; `main`'s "FINISHED OK" is now "## Finished ... Its tests passed" |

No test was dropped. **Merged without conflict, yet broken together, now repaired:** the new last message hid the line that brings back a person's own work, and the note that an install command did not run; a stop that protects a person's commit was told as "an AI tool stopped on purpose"; the approval showed raw asterisks around the test command.

## The blockers (each has tests that fail on the old code)

| | Before | After |
|---|---|---|
| 1 | "run `my-app/`" | A command is named only if it starts a file or script of the project and neither README nor project files speak of a step before it; else "see its `README.md`". Stricter than the reviewer's repair, so more often silent |
| 2 | pytest or go missing: "failed", build stops | "cannot say (`pytest` ... is not installed on this computer)", no fix turn, build goes on. `node --test tests/` becomes `tests/**/*.*js` instead of being refused |
| 3 | `OK (expected failures=1)` stops the build | A pass |
| 4 | `ulimit` in the command sets a critical crash aside | Such words count only if the second AI gave no likelihood and did not call it high or critical; `9>&-` never |
| 5 | "Its tests passed", 9 of 10 skipped | "The tests that ran passed ... **9 tests were skipped**, so what they check is not tested." Also in summary, terminal and phase notes |

**Fix later:** once the spec named a test command, no other runs after a stop, whatever the saved file says (4 tests; one covers the check that had none). 200,000 blank lines are read at once; the old code was still busy after 60 seconds.

## The last message of the word counter case

```
## Finished

Built: A small command-line tool that counts words in text files. It is in `/tmp/kstack-acp-repo-K6j8ee`.

To try it, open a terminal in that folder and run (the example from its README):

    python3 wordcount.py notes.txt

Put the name of a file of your own in place of `notes.txt`: there is no such file in that folder.

Its tests passed: KStack ran them itself on the finished files.

**What needs your attention:**
- Nobody tried the finished project against what you asked for: that check is switched off.

Everything else is in `runs/e6c44be2-.../summary.md`, and the details for an engineer are in `.osa/runs/e6c44be2-.../details.txt`.
```

## Tests

Types, build and test list clean. Full suite on the last code commit, `56e0766`, Linux, two halves: `# tests 4334 # pass 4288 # fail 0 # skipped 46`. Results are read from real unittest, pytest 9.1.1, go 1.27.5 and node 22 (22 cases).

**Online, no single run is green on all systems.** Between these two commits nothing in `src` changed (only `main`'s bench and evals came in):

| | Windows 1/3, 2/3, 3/3 | Ubuntu |
|---|---|---|
| `56e0766`, run 51953346061 | green (4361 tests, 0 failed) | **red**, 1 of 4334: "a hostile text is read in a second or two" |
| `38a754b`, run 51948078402 | **2/3 red**, 1 of 1290: "killed just after a builder saved its work" | green (4331 tests, 0 failed) |

Neither test nor the code it checks differs from `main`. The first measures time: here the time does not grow the way it reported, so a busy machine is likely. In the second KStack took the killed process for a live one; probably Windows had given its number away again (not proven; 30 runs on Linux passed). The jobs were not run again, because the task allows that only for a job that got no machine.

## Decided

- "Never stops a build" holds for every source of the command. One old test wanted a stop for a missing program set in the config; it now asks for the opposite, as strictly. The same goes for a GitHub Actions result that cannot be had (`REMOTE_TESTS.md` said it stops).

## Known limits

- A README that forgets a needed library is caught only if a project file names it.
- "Not installed" is read from English messages of Python and the shells.
- That a person's commit was counted as a cut-off turn's work stands in the summary, not in the chat.
- After a crash on Windows, KStack may say for a while that another build is running (see above).
- The rest of "Fix later" is untouched.

## Not tried

Real AI tools; macOS and Node 24 (not in a branch's online jobs); real cargo, jest and other runners; Windows by hand; a real GitHub Actions test run.
