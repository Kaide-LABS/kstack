# Repair of `join/four-fixes`

Last code commit `b6d8cea`. Answers `JOIN_REVIEW.md` on `review/join-four-fixes`. Fake AI tools only, nothing spent.

**The blocker is closed, and the kind of fault with it: before the approval git fetches nothing.**

| Finding | Now |
|---|---|
| **1, blocker** | Reproduced in both forms, 6 starts each; now 0. Besides `repair.diff`, every git call before the approval, also an AI tool's, gets `GIT_NO_LAZY_FETCH=1` and `GIT_ALLOW_PROTOCOL`. They win over all settings, also in submodules and worktrees |
| **2** | `repair.diff` was not enough: the test failed once more in a full run, because both fake builders could hang. Repaired; then 20 of 20 under load |
| **7** | 2.5 instead of 3 |
| **8** | Real, but only in git calls a chat makes outside a run. Repaired |

- **`GIT_ALLOW_PROTOCOL` holds a random name.** With an empty or known one a project can still start a program (tried). It also covers what `protocol.<name>.allow=never` would, for names nobody listed.
- **Git versions:** 2.43.0 (Ubuntu's) and 2.56.1 were tried, with 14 ways to a remote and each variable alone. Older versions may not know the first variable; the second then holds alone.
- **No KStack call before the approval needs the network.** Cloning for the final check and the tests on GitHub Actions come after it and are unchanged.
- **When a file is missing,** the person reads that, and the command that gets everything. An ordinary partial clone works unless a file that is needed is missing; git got that silently before.

**Limits:** an AI tool that removes the variables; git-lfs with transfer programs of its own; a submodule's filter when an AI tool runs `git status` itself. No AI tool can use git over the network before the approval, for example to update its plugins.

| Tests of `b6d8cea` | Result |
|---|---|
| Full suite here | 4,116 tests: 4,070 passed, 0 failed, 46 skipped |
| Online, run 51772820539 | all jobs passed. Linux: 4,116 tests, 0 failed. Windows, three parts: 4,143 tests, 0 failed |
| Damages to the new code | 9, all noticed |

23 older tests ran steps from after the approval without saying so; now they say it. Not tried: a Mac, real AI tools.
