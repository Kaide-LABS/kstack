# Repairs after the review of `fix/acp-after-review`

**Later changes:** this is a report of its time. The four branches of these days were joined since; what holds now is in `JOIN_FOUR_FIXES.md`. Several builders work in a subfolder now, and the `git stash` line covers only the project's folder.

The findings come from `docs/osa/ACP_AFTER_REVIEW_REVIEW.md` (branch `review/acp-after-review`). `main` at `953724b` was merged in first, without conflicts. Last code commit: `031b9bc`.
Only fake AI tools and made-up secrets were used, and no real AI tool was on the PATH. Nothing was spent.

## Summary in plain words

- **All five blockers are repaired,** each with a test. I reproduced every one of them first.
- **The redactor hides exactly what `main` hides.** In the review's 495,720 texts there is no difference any more.
- **The git lines no longer force anything,** so none of them can delete the person's work in the cases of the review.
- **Most ordinary sentences about passwords get an approval code again.** For the rest there is a cheaper way out: `rewrite`.
- **A stop reaches everything an AI call started,** and KStack says "stopped" only when it is sure.
- **All tests pass** here and on GitHub's Linux and Windows machines. **No Mac was available:** GitHub runs Mac tests only for pull requests and `main`.

## The blockers

| # | What happens now | How it was checked |
|---|---|---|
| **1. Redactor** | Back to `main`'s behaviour. The word list only decides whether a spec gets a code. The rest of an unquoted passphrase is still shown, as on `main`: hiding the rest of the line would also hide ordinary text. | The review's script finds no difference. `main`'s own redactor tests. |
| **2. Git lines** | `git reset` is gone. The commits get a branch; the old branch moves back only if nothing was added to it; then a plain change of branch, which git refuses when a file is in the way, also an ignored one. During an unfinished merge or rebase no line is shown, and the chat says why. | All three cases of the review with the real git, in `sh`, and on GitHub's Windows machines in the Command Prompt and PowerShell. |
| **3. `git stash` line** | Works once, whether `.osa/` is ignored or not, and in a subfolder. The second line also brings a staged version back. | All cases with the real git and KStack's own check for changes; two of them, at the top of a repository, also in a whole chat. |
| **4. Approval code** | See below. | 82 ordinary and 31 hostile sentences, and whole chats. |
| **5. Stop** | AI calls of the plan, research and spec lead a group of their own, and the whole group is stopped. When KStack cannot check for programs that left the group, it says so. | A process list that hangs, fails or is slow. The review's script: 0 of 2 processes left, before 1 of 2. |

### Blocker 4 in numbers

| Sentences | Get a code | Refused |
|---|---|---|
| The review's 36 | 34 (before: 20) | "The secret = everything after the colon.", "password: optional; username: required" |
| 46 new ordinary ones | 45 | "Tokens: revoked on logout." |
| 31 hostile ones | 0 | all |

- I chose all new sentences myself, so these are not rates for real specs. **On the first try 42 of the 46 passed;** I then added three words and a rule for test database addresses.
- **The rule:** a hidden piece is harmless only when it is short and every word in it is on a fixed list, or is a number. Any other word counts as hidden meaning. The redactor's mark stays, and the chat says that it stands for
  an ordinary word or a placeholder.
- **The way out, `rewrite`:** only the spec is written, and paid for, again. The research is kept. KStack does not tell the AI tool what to write differently, so the new spec may say the same. To change that, the reason would
  have to be passed into the prompt for the spec, which terminal and MCP runs use too.

### Blocker 5 compared with `main`

I ran a stand-in for KStack in a real terminal, with an AI tool that starts a second program. After Ctrl+C, a closed terminal, a polite kill, a forced kill, and a forced kill of the whole group, nothing was left, as on `main`.
KStack itself also ended in the same way. For the forced kills a small shell process waits beside each AI call and ends it when KStack is gone.

Two small differences, also in terminal and MCP runs: pausing KStack with Ctrl+Z no longer pauses these AI calls (builders already behaved so), and a stopped builder's leftovers that ignore the first signal are now ended too.

## Smaller findings

| # | Result |
|---|---|
| 6 | Thanks and praise in Chinese, Hindi, Spanish, French, Arabic, Bengali, Portuguese, Russian, Urdu, Indonesian, German and Japanese pay for no new plan. 24 messages that say something of their own were all read as a change. |
| 7 | When a plan has exactly one question, a bare "right", "fine", "sure", "correct", "agreed" or "yep" is its answer. "ok", "thanks" and praise are not. |
| 8, 9 | Not changed; now described in `ACP.md`. |
| 10 | Folder names with `$`, a backtick, quotes and the like are quoted safely. On Windows such a line works only in PowerShell, and the chat says so. |
| 11 | A folder that cannot be written is refused at once. Tested on GitHub's Linux with a write-protected folder, not with a read-only disk. |

**The five damages nobody noticed** are all noticed now. I damaged the code in 22 ways. 21 were noticed. The last one showed that some new code was not needed, so I removed it.

## Tests

| Check | Result |
|---|---|
| Type checks, tier check, boundary check, build | clean |
| Full suite here, last code commit | 3,954 tests: 3,915 passed, 0 failed, 39 skipped |
| GitHub, last code commit (run 51728765374) | Linux: 3,945 tests, 0 failed, 38 skipped. Windows, three parts: 3,950 tests, 0 failed, 40 skipped |
| Random person of the third review | 12 runs, 168 messages. One "broken rule" was a false alarm: the script did not expect a `continue` that the chat had offered |
| Random stops of the third review | 6 runs: 5 finished, 1 ended with the git lines. The old script does not know these new lines, so it did not follow them |

- **An earlier GitHub run had failures.** Two tests failed because of my changes: one expected other words in the chat, one tested the word list in the redactor. Both are settled. A third failed once on Windows: a stop cut off
  one of KStack's own git commands, and git left a `.lock` file behind. This part was not changed here. `ACP.md` now says what to do.
- **Existing tests that were changed:** the test of the word list in the redactor is gone. One example of a polite Chinese word moved to the other list. The test that follows the shown lines expects the new ones.

## Not done

- **Several builders in a project that is a subfolder of a larger repository** do not work: they do not find the spec. `main` does the same. I found it while testing the stash line, which itself works there.
- **A Mac, the real T3 Code app and a real AI model** were not tried.
- **A stop that comes while git writes** can still leave a `.lock` file (see above).
