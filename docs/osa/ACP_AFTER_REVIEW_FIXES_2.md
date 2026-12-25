# Repairs after the second review of `fix/acp-after-review`

**Later changes:** this is a report of its time. The four branches of these days were joined since; what holds now is in `JOIN_FOUR_FIXES.md`.

The findings come from `docs/osa/ACP_AFTER_REVIEW_REVIEW_2.md` (branch `review/acp-after-review-2`). Last code commit: `d15a29b`.
Only fake AI tools and made-up secrets were used, and no real AI tool was on the PATH. Nothing was spent.

## Summary in plain words

- **Both blockers are closed,** each with a test that fails on the old code. I reproduced both first.
- **Findings 3 to 7, 9, 10 and 12 are repaired, 8 in part.** 11 was not asked for and is unchanged.
- **All eight gaps in the tests are closed.**
- **All tests pass** here and on GitHub's Linux and Windows machines. **Nothing was run on a Mac.**
- **One thing got stricter:** two sentences about passwords in the *same line* can now cost the approval code (see blocker 1).

## The blockers

**1. A hidden sentence could be approved.** `main`'s rule is back beside the word list: no line may lose more than three words.

| Sentences of the review | Code before | Code now |
|---|---|---|
| 155 ordinary ones | 137 | 144; none lost its code |
| 28 hostile ones that got a code with something hidden | 28 | 1 |

- Of the nine short ones that `main` lets through too, eight are closed. A user name, `secret` or `password` as the value, a zero, or a huge number now counts as hidden.
- **The one left:** `Signing secret: "changeme" is used in production`. Closing it would take the code from the ordinary `API_KEY=changeme` of an example file. Other weak choices in a word or two can get through as well.
- "It hides no instruction" is gone. The chat now says that only the words were checked, not what they mean together, and that a weak choice can stand there.
- **The cost:** the rule counts per line. A line such as "Passwords: stored as hashes. Password: minimum 8 characters." gets no code, as on `main`. I had to change one existing test for this, which had such lines. The way out is `rewrite`.

**2. A program that is not KStack's could be killed.** Once a tool has ended and its group is empty, its number is never signalled again, and the watcher is sent away.

- The time limit and the builders had the same fault, and are repaired in the same way.
- In the review's script the person's program now survives both a stop and a forced kill of KStack.
- KStack looks ten times a second whether the group is empty. A number given away again within that tenth of a second is not excluded.
- On Windows a tool that has ended is no longer passed to `taskkill`. No test covers that line by itself.

## Smaller findings

| # | Result |
|---|---|
| 3, 4 | The branch is moved back with a `git push` into the same folder. Git refuses it while the branch is checked out, whatever the person's settings. The review's script: 301 runs in `sh`, 4 with a loss. All 4 are on no branch (detached head) and in the wrong order; there the chat now says to keep to the order. The Command Prompt and PowerShell were tried with six wrong or blocked orders on GitHub's Windows machines. |
| 5 | The chat says that `rewrite` usually takes about six AI calls, two of them for the research. |
| 6 | `rewrite` at a plan pays for nothing. |
| 7 | The saved verdict holds only for marks already in the text. Anything newly hidden is judged by itself. |
| 8 | Nine harmless words were added. Of the 15 sentences without a code, 8 are left. |
| 9 | When a file is marked with `git add -N`, the chat says to run `git add` for it first. |
| 10 | The chat says that everything else is back, and which command shows the person's own version of the file. |
| 12 | The chat recognises KStack's own unfinished merge and shows a `git stash` line that puts it aside. `continue` then finished the build, and the person's own edit came back. Another merge is called the person's own, and no line is shown for it. |

## Tests

| Check | Result |
|---|---|
| Type, tier and boundary checks, build | clean |
| Full suite here | 3,966 tests: 3,927 passed, 0 failed, 39 skipped |
| GitHub, last code commit (run 51742134095) | Linux: 3,957 tests, 0 failed, 38 skipped. Windows, three parts: 3,963 tests, 0 failed, 44 skipped |

- **Damage:** 18 small damages, among them the eight gaps of the review. All are noticed now. The first try missed two of the gaps, so I made those tests stronger.
- Terminal and MCP runs share the repair of blocker 2. Nothing else changes for them.

## Not done

- **A Mac, the real T3 Code app and a real AI model** were not tried.
- The review's random person, random stops and real-terminal scripts were not run again.
- **`fix/status-and-settings`** contained the earlier state of this branch when it was reviewed. It needs these repairs too before it is merged.
