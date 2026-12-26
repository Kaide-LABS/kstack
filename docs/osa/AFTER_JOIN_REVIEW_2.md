# Second review of `fix/after-join`

Code `201e67d`, head `7ccffa4`, compared with `7ec0d59`. Fake AI tools and made-up files only.

**The first blocker is gone for ordinary uncommitted work. One kind is still lost without a word:** an edit in a file marked `assume-unchanged`. The repair is one line.

## Blocker

**A redo overwrites an edit that git was told not to look at, when the turn did not touch that file. CONFIRMED** in real `acp` runs, at the top and in a folder. A person had run `git update-index --assume-unchanged settings.txt` and changed the value, a common way to keep a local setting. One turn was done again. Result: `FINISHED OK`, the file holds the shared value again, the kept commit does not hold the person's value, and no warning names the file.

`src/verify/kept.ts` looks only at marked files whose entry differs from the commit gone back to. `git reset --hard` also overwrites the others (`git restore` in a folder too). The README and the repair report say KStack stops here. `main`'s plain reset overwrites it as well.

**Repair (tried in a copy):** in that filter use `(option === "--no-assume-unchanged" || replaced.has(p))`. All 84 cases below then ended in a stop or byte for byte, and both `acp` runs stopped with the value kept. `skip-worktree` files that the turn did not touch were already left alone. A test is needed.

## Later, most important first

1. **A same-second edit is lost. CONFIRMED** at function level: 3 to 5 of 15 tries. A change of the same size, saved in the second in which git last wrote its index, is missing from the kept commit. The copied index gets a new time, so git takes the file for unchanged. With the copy given the original's time (rounded down to the second): 0 of 30. **This is a loss;** I did not count it as a blocker because the window is under a second.
2. **A person's own repository can be deleted. CONFIRMED** at function level. A turn removed the file `a.txt`; a folder `a.txt/mine/`, holding its own repository, stands there at the redo. It is removed with its history. KStack stops only if the repository *is* the path in the way, not inside it. Also a loss, and very unlikely. Repair (not tried): look for repositories under that path too.
3. **The shown line often ends in conflicts. CONFIRMED.** The turn done again usually rewrites the same files, so `cherry-pick` leaves conflict markers there; the same for the second of two lines on one file. Nothing is lost (`git show <ref>:<file>`), but it is not byte for byte, and the message only speaks of a refusal. Say so, and show that second line.
4. **Line endings may change. CONFIRMED.** With `* text=auto` or `core.autocrlf`, a file written with CRLF or mixed ends can come back with others.
5. **A switched branch is moved. CONFIRMED** at function level. The person checks out an older branch during a turn; the redo moves that branch forward to the build's commit. No commit is lost, but the message does not name the branch. `main` resets the same way.

## The five later points of the first review

| Point | Now |
|---|---|
| 1. A tool rewrites history | Repaired: after a forced rebase, a squash and an amend the files came back with the line. A squash hides the person's commit message in the list shown |
| 2. Needless stops | Two blanks and reflog off: repaired (their tests). A tool that drops the mark still stops, and says so |
| 3. Part reviewers without the mark | Repaired: taking the repair out fails a test |
| 4. No test noticed a tool without the mark | Repaired: 3 of 3 targeted tests failed without it |
| 5. Two `kept-...` branches, one merge line | Repaired (their test, in the full suite) |

## Checked

| Check | Result |
|---|---|
| 21 kinds of uncommitted work, top and folder, left or committed by the turn (function level) | 84 cases: 76 byte for byte, 4 stops (rightly), **4 lost** (the blocker) |
| Kinds | edited, staged, new, ignored, renamed, deleted, in a folder, in parts (staged and unstaged differ), mode, link, odd names, file and folder swapped, `assume-unchanged`, `skip-worktree` |
| Untracked or ignored things standing where a file goes | 8 of 8 byte for byte (not the repository of later point 2) |
| Commits: 9 messages and 9 kinds by a tool, 5 ways for a person's | no tool commit taken for a stranger; all 5 person's commits recognised |
| Redone turn fails, or is rejected twice (`acp`) | line shown both times; `continue` finished |
| Damages of mine | 5, all noticed |
| Full suite, Linux | 4,154 tests: 4,109 passed, 0 failed, 45 skipped |
| Types, test manifest, build, boundary | clean |
| Online, `201e67d`, run 51881148443 | 7 of 7 jobs passed, Linux and Windows (test counts not read) |

**Not checked:** real AI tools, a Mac, Windows by hand, the T3 Code app, terminal and MCP paths end to end, Stop during a redo, submodules, Git LFS, a very large repository, a merge with `join/four-fixes`. I did not repeat the first review's tries of the install command or `.osa/`; the suite's tests for them pass. Planted programs in a hand-copied `.git` folder are outside the owner's scope.

**Decided without the owner:** how later points 1 and 2 are ranked; loss that `main` has too still counts.

MERGE VERDICT: NO
