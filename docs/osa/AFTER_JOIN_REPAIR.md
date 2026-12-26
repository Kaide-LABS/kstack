# Repair of `fix/after-join`

Last code commit `201e67d`. Fake AI tools only, nothing spent.

| Fault | Before | After |
|---|---|---|
| **Blocker:** a redo threw away the person's work | gone, `FINISHED OK` | first kept as one commit under `refs/kstack/kept/`; the warnings show the line that brings it back |
| 1. A tool that rewrites history takes the person's commit along | dropped silently | kept the same way, and the commit is named |
| 2a. Two blanks in the tool's commit message | needless stop | no stop |
| 2b. git's log of the branch switched off | needless stop | switched on for builds; no stop |
| 2c. A tool hides KStack's mark | needless stop | **still stops**: it looks like a person. The stop now says so; `continue` finishes |
| 3. Part reviewers' changes not undone without the mark | review did not count | KStack's own part folders are put back without that check |
| 4. No test noticed a tool without the mark | 145 tests passed | a fake tool commits with plain git; 3 tests notice |
| 5. Two stops, two `kept-...` branches, one merge line | second only | one line for each |

**The review's idea, checked and not used.** KStack commits what a turn left uncommitted *before* any redo, so `git stash create` would mostly find nothing; it also leaves out new files. Instead the kept commit holds the files, the commits taken off and any different staged versions. The line is `git cherry-pick --no-commit`: it refuses to write over uncommitted changes, and also brings back the tool's rejected work. The stash list is not touched. No project hook runs for keeping; `submodule.recurse` is overridden.

**Decided without the owner.** Instead of resetting, KStack stops while a merge, rebase, cherry-pick or revert is unfinished, over an edit hidden with `assume-unchanged` or `skip-worktree`, or when keeping fails. It never removes a kept ref.

**Other places that change the person's files.** Soft resets leave files alone. The resume copy writes over files: those are kept too. `git clean` and resets in part folders are KStack's own folders. Reviewer scratch files are moved, not deleted. Spec and completion files are KStack's own. **Not changed:** `git merge --abort` after a failed combine; a change staged in those seconds would be lost.

**Tests, as printed**

| Run | Result |
|---|---|
| New chat tests on the old code | `tests 8`, `pass 1`, `fail 7` (the pass is fault 4, a missing test) |
| New part-reviewer test on the old code | `tests 1`, `pass 0`, `fail 1` |
| Full suite, Linux, `201e67d` | `tests 4154`, `pass 4108`, `fail 1`, `skipped 45` |
| The failed one (a timing test this branch does not touch), its file alone | `tests 9`, `pass 9`, `fail 0` |
| 300 redos in a row | `pass 1`, `fail 0`: 300 refs, empty stash list |
| Types, test manifest, boundary | clean |
| Online, run 51881148443 | all jobs passed, Linux and Windows (counts need a sign-in) |

**Damages, 10 of 10 noticed:** nothing kept; reset follows `submodule.recurse`; files in the way not kept; no merge check; hooks run; tool gets no mark; blanks compared as written; log left off; part folders checked; only the newest branch named.

**On the way.** Windows found a fault of the new code (a hidden file only written again made git refuse the reset); repaired, with a test. One other test timed out once on Windows and passed on the next run. The unit tests of the kept commit were written before the code but never ran against it.

**Limits and not tried.** A change made between keeping and resetting is lost. After Stop during a redo the line may not be shown (`git for-each-ref refs/kstack/kept` lists the refs). Changes inside submodules are neither kept nor reset. Not tried: a Mac, real AI tools, the T3 Code app, Git LFS, a very large repository, typing the shown lines by hand in Windows shells, a merge with `join/four-fixes`; no test for a nested repository standing where a file must go.
