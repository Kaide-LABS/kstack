# Status messages, project settings and the guard: repairs after the review

**Later changes:** this is a report of its time. The four branches of these days were joined since; what holds now is in `JOIN_FOUR_FIXES.md`.

Branch `fix/status-and-settings`, with `main` (`953724b`) and `fix/acp-after-review` (`aeb639f`) merged in. Last code commit: `a9e33da`. Answers `STATUS_AND_SETTINGS_REVIEW.md`. Only fake AI tools and made-up secrets were used; nothing was spent.

## Summary in plain words

- **All three blockers are repaired,** each with a test that fails without the repair. I reproduced each one first with the review's own scripts.
- **The Windows test that failed now and then is explained and repaired.** A stop ended KStack's own `git` while it wrote a branch.
- **Also done:** findings 4, 5, 6, 7, 8, 10 and 11, and the four fetch-and-run shapes.
- **All tests pass** here and on GitHub's Linux and Windows machines. **No Mac was available.**
- **Still open:** see the end. The main one is a computer that sleeps while another one of the same name uses its folder.

## The blockers

### 1. A build paused with Ctrl+Z

| Step | Before | Now |
|---|---|---|
| `harnessify status`, `osa_status`, the chat | "Nobody works on this run ... carry it on" | "... its process N has given no sign of life for half a minute. It may be paused. Go back to that window and type `fg`." |
| `resume`, `osa_spec`, `osa_build` | took the run and failed | refuse with the same words, and change nothing |
| back to the first window (`fg`) | "taken over by another process" | **the build finishes** |

- **Same process or only the same number?** KStack now notes when its process began. Linux tells this exactly; on Windows and Mac KStack asks the system. A later program with the same number holds nothing: the run is free after half a minute, as before.
- **The way out is always named:** close the window, or end process N with the command shown. If the system does not tell whether it is still the same process, the message names the one file to delete. A paused process whose file was deleted notices that and stops.
- **On Windows** there is no Ctrl+Z, but text marked in the console pauses a program. The message says to press Esc there.
- **A long pause** no longer counts as "the AI tool hangs". Before, a pause of over ten minutes made KStack stop the AI tool's turn right after `fg`. `main` does that too.
- A paused chat now keeps its folder too. Before, another chat took it after half a minute.

### 2. Two computers with the same name and one folder

The second build is refused again, at once in the review's case. Checked with the review's two containers, and by test:

| Case | Result |
|---|---|
| Both were running before the lock was made | refused at once |
| The second one started after the lock was made, or a clock was changed | refused, after up to a few seconds: the holder now touches its lock every two seconds |
| A real restart, and another program has the old number | free after half a minute without a touch |

- The message names the possible other computer and the file to delete.
- **As on `main`:** this protects only while the holder's process number is also in use on the second computer. In containers that is usual.
- **Not protected:** the holder sleeps or is paused for over half a minute, and the second computer started after the lock was made.
- Finding 10 is repaired too: of many starts at the same moment exactly one gets a left-over lock.

### 3. `cbm install --write-config`

- Both files are written with the repository's own helper for safe writing: a new file beside the old one, then a rename. A link stays a link, and permissions stay.
- Tested: no room in the middle of writing, the process ended in the middle, read-only files, a link to a file that does not exist yet. The review's full-disk script now says "unchanged" for both files.
- **Finding 11:** if one of the two files is read-only, neither is written, and the message says which one and what to do.
- **New limit:** a file in a folder that may not be written to is refused now. Before, it was written in place.

## The Windows test

- **Cause:** the log says `Unable to create '.../part-p1-a.lock': File exists`. With several builders KStack runs `git worktree add`. A stop ended that command while it held the lock of the new branch. Git left the lock file behind, and the build could not be carried on. I made the same happen on Linux.
- **Repair:** a stop now lets KStack's git commands for the builders' folders and branches finish, for at most ten seconds.
- **Not changed:** commits KStack makes in a terminal or over MCP are still cut off by a stop. In a chat they already finish. To change that, the "stopped before any work" rule must also cover a run whose commit was finished after the stop. That is not small.

## The guard

**Time.** It now grows with the length of a text, not with its square. I tried 288 hostile texts of 500,000 characters, four at a time on a busy machine: the slowest took 2.1 seconds. Before, 200 KB of `npm install a` took 4 seconds and 1 MB had not ended after 20 seconds. No more than 500,000 characters of one text are read. The rest is cut out of fetched text, and a longer spec is refused.

**Ordinary text.** 3,447 public documents from npm, RubyGems and Go packages:

| Refused | `main` | Before | Now |
|---|---|---|---|
| as a spec, files as they are | 165 | 170 | 167 |
| as a spec, lines broken at 72 characters | 90 | 148 | 99 |
| fetched text, files that lose lines | 281 | 291 | 287 |

- **The new fetch-and-run patterns add one document.** It holds `bash <(curl https://...)` itself, as an install command.
- Refused now: `bash <(curl ...)`, download then run on one line, `rm --recursive --force /`, `rm -r -f /`, `rm -rf ${HOME}`.
- Not noticed: a download on one line and the run on the next line of a code block.
- Nothing that `main` refuses in these documents passes now. Of the review's 108 disguised orders 40 are refused (35 before, 9 on `main`).

## The other findings

| # | What was done |
|---|---|
| 6 | The approval shows control characters by number, for example `⟨U+000D⟩`. This holds for the install and test command, the names of remotes and workflows, and everything else the approval prints. Commands also show line breaks and invisible letters that way. |
| 7 | All eleven unnoticed damages have a test. I damaged the code in 54 ways, the review's 33 and 21 of the new code. The tests noticed 50; the other four got tests and are noticed now. |
| 8 | A terminal run whose window was closed before the approval can be carried on with `harnessify resume`. It keeps what was paid for, shows the spec and asks before it builds. `harnessify status` says so. |
| 9, 12 | Not changed: a look at a silent owner still takes half a minute, and the config files are still written in KStack's own layout. |

## Tests

| Check | Result |
|---|---|
| Type, tier and boundary checks, build | clean |
| Full suite here, last code commit | 4,020 tests: 3,978 passed, 0 failed, 42 skipped |
| GitHub, last code commit (run 51739477429) | every job passed. Linux: 4,020 tests, 0 failed, 40 skipped. Windows, three parts: 4,046 tests, 0 failed, 46 skipped |

**Failures on the way:**

- My first full run, on the code before my changes, had one failure: `dist/` was not built yet.
- The first GitHub run failed one Windows test. It gives an owner file the number of the test's own process, which had begun only seconds before KStack. On Windows that counted as the same process. The comparison is closer now, and the test says that the other program began at another time.

**Changed tests:** the lock test imitates a restart with an older time. The test of a paused process that loses its run now imitates another computer, because on the same computer the run is not lost any more. The one-run test is the one above.

**Trial merges** with `fix/planted-programs` (`b1147bf`) and `feat/stricter-limit-wins` (`ad2078c`), each alone: no conflicts. Their tests were not run together with this branch.

## Not checked

- A Mac, a real AI tool, a real restart, real sleep, and a real network folder between two computers.
- The Ctrl+Z key itself: the tests stop the process with a signal. On Windows no paused process was tried, only the question whether a process is the same one.
