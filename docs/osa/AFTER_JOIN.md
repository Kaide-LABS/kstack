# After the join: findings 3 to 6

Branch `fix/after-join` from `7ec0d59`, last code commit `3d83dac`. Fake AI tools only, nothing spent.

| Finding of `JOIN_REVIEW.md` | Now |
|---|---|
| **3** | The shown install command is saved with the run; no other one runs. A run begun before this installs nothing and says so |
| **4** | `.osa/` is left out at any depth. This reverses an older test that wanted a deeper one committed |
| **5** | The stop says what helps; the chat shows lines that keep the person's commit on a branch and bring it back. Nothing larger |
| **6** | Honest warnings. No reset goes over a commit that KStack cannot show, from git's reflog, to be its own or an AI tool's |

**Changed after this report** (see `AFTER_JOIN_REPAIR.md`): a redo also threw away uncommitted work, and the check did not see a person's commit that an AI tool had rewritten. Both are now kept under `refs/kstack/kept/` before a reset.

**Limits of 6:** an AI tool that drops `GIT_REFLOG_ACTION` looks like a person: the build stops, nothing is lost. (A reflog that the settings switch off is now switched on for builds.) A commit made between the check and the reset is not covered. A run begun before this may refuse to reset its own commits.

| Checks of `3d83dac` | Result |
|---|---|
| Full suite, Linux | 4,126 tests: 4,081 passed, 0 failed, 45 skipped |
| Types, build, test manifest, boundary | clean |
| Online, run 51843550415 | all jobs passed, Linux and Windows (counts need a sign-in) |
| The 7 new chat tests on the code of `7ec0d59` | 6 fail; the one without a restart passes there too |

**A red Windows run on the way** (`94b60d3`): a race in a new test's fake tool, which could miss the person's commit. Reproduced on Linux and repaired. To read the test's name, a temporary commit (`4324fe5`, taken out again) wrote failures as annotations.

**Not in this branch:** `join/four-fixes` got a second repair (`JOIN_REPAIR_2.md`, head `7a33a7d`) after this branch was made. It was not merged, as the task forbids merges; a trial merge has no conflicts. It states the two blockers of `JOIN_REPAIR_REVIEW.md` as a limit and repairs an unsteady test that this branch still has.

**Not tried:** a Mac (this online workflow has no macOS job), real AI tools. Commit `485779c` names another model in its last line; changing it would have needed a force-push once pushed.
