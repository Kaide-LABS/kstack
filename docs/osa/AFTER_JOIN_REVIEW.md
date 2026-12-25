# Review of `fix/after-join`

Code `3d83dac`, head `fe39585`, compared with `7ec0d59`. Fake AI tools and made-up files only.

**Findings 3 to 6 are repaired as described, but a person's uncommitted work can still be lost without a word.** `main` has the same reset, so this branch does not make it worse. By the rule for blockers it still counts.

## Blocker

**A turn that is done again throws away uncommitted work. CONFIRMED** in `acp` runs with a fake tool. While the turn ran, the person changed something; its hand-over then failed the check, and KStack reset and ran it again.

| The person's work | Result |
|---|---|
| unsaved edit of a tracked file, whole repository | gone, `FINISHED OK` |
| the same in a folder of a larger repository | gone, `FINISHED OK` |
| new file added with `git add`; the tool's commit took it along | gone from the branch and the folder, `FINISHED OK` |

The check for foreign commits sees no commit here. `git reset --hard` (in a folder: `git restore`) then runs. `main` has the same `git reset --hard` (read, not run). The README now promises that a commit stays, and says nothing about other work.
**Repair (not tried):** before such a reset, keep what is there (`git stash create` then `git stash store`, and the old HEAD under a ref) and name both in the warning. Stopping instead would not do: the tool's own unsaved work looks the same.

## Later, most important first (all CONFIRMED)

1. **An AI tool that rewrites history takes the person's commit with it.** After the person committed, the fake tool ran `git rebase --force-rebase`, or squashed. The rewritten commit counts as the tool's: with a redo it was dropped silently; `git reflog` still has it. The ref of the repair above would keep it too.
2. **Needless stops**, only when a turn is done again. In all three `continue` finished:
   - the tool's commit subject has two spaces in a row: git's log keeps one, so KStack calls its tool's commit foreign. Compare both with spaces collapsed;
   - `core.logAllRefUpdates=false`;
   - a tool that drops `GIT_REFLOG_ACTION`.
3. **Without a reflog, reviews per part break** (`partReviewers`, `overlapReview`; both off by default). The same check stops their reset. With the reflog off in a test home, 6 of 22 tests failed: the reviews did not count, and a reviewer's changes were not undone. These resets of KStack's own part folders need no such check.
4. **No test notices if AI tools get no mark.** With `BUILD_MARK` taken out of `src/dispatch/turn.ts`, 145 targeted tests passed. The fake tools commit through KStack's own git call, which adds the mark itself. In real use, every redo after a tool's commit would stop.
5. After two stops in a build in parts there are two `kept-...` branches. The second message shows the merge line for the second only.

## The questions

- **Commits:** kept when made before or after the tool's commit, by amend or fast-forward merge, in a worktree, and during a build in parts (also in a folder, twice, and beside an unsaved edit), with stop and `continue`. The exception is later point 1.
- **Needless stops:** none in the suite's ordinary builds; see later point 2.
- **Install command:** I found no way to run one that was not shown. Using the config's command instead of the saved one made a test fail.
- **`.osa/`:** left out at every depth I tried (top, three folders down, a name with a space; ignored or tracked; run at the top or in a folder). `x.osa/` and `.osaX/` are still committed, as they should be.

## Checked

| Check | Result |
|---|---|
| Full suite here | 4,126 tests: 4,080 passed, 1 failed, 45 skipped. The failure needed `npm run build` first; after it, 1 of 1 passed |
| Types, build, test manifest, boundary | clean |
| Online, `3d83dac`, run 51843550415 | 7 of 7 jobs passed, Linux and Windows (test counts not read) |
| Own `acp` runs | 17 sequences of commits, edits and stops |
| Damages | 4: install command from the config, `.osa/` only at the top, no check before a soft reset: each noticed. No mark for the tool: **not noticed** (later point 4) |

**Not checked:** real AI tools (whether each passes `GIT_REFLOG_ACTION` to git), a Mac, the T3 Code app, the terminal and MCP paths end to end, a commit between the check and the reset (a stated limit), a merge with `join/four-fixes`. Programs planted in a hand-copied `.git` folder are outside the scope the owner set.

**Decided without the owner:** loss that `main` has too is still ranked a blocker.

MERGE VERDICT: NO
