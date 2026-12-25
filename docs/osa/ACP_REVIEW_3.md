# Third review of the ACP branch (`feat/acp`)

Reviewed: `04a8969` (last code commit; `dce42db` adds only a report), on 25 December 2026. Only fake AI tools were used; nothing was spent. Scripts: [`review/acp-3/`](../../review/acp-3/README.md).

## Summary in plain words

- **It can be merged.** I found no way to start a build, or to pay for research, without the person's own yes with the code of what they were shown.
- **Stopping no longer loses an approved run.** In about 150 stops and 220 forced kills at random moments, every run was finished, or ended in one of the refusals `ACP.md` describes. The plan, research and spec were never paid for twice.
- **All three faults that blocked the last merge are repaired.**
- **Terminal and MCP work as before.** One small difference is in the list (finding 6).
- **Four things should be repaired soon.** They need unusual circumstances, but the advice a person gets there is wrong or missing:
  1. After a restart of the computer, KStack can wrongly say that "another KStack chat is working in this folder". Its advice does not help.
  2. Two `git reset --hard` instructions in `ACP.md` can delete a person's own unsaved changes. With several builders they also point at the wrong folder.
  3. After a forced kill, the chat itself does not say how to go on; only `ACP.md` does.
  4. An AI tool can still hide a risk by writing it as one long "password". The person then sees "[redacted: ...]" and still gets an approval code.
- **Not tried:** the real T3 Code app, a real AI model, macOS, a real Windows computer.

CONFIRMED means I reproduced it. SUSPECTED means I read or reasoned it.

## Blockers

None.

## Important, but no reason to hold up the merge

### 1. A leftover folder lock can block a folder after a restart. CONFIRMED (how often: SUSPECTED)

Script `03-ways-out.ts lockNumberUsedAgain`.

- **What happens:** when the app is closed while a spec waits for approval, the file `.osa/acp/folder.lock` stays, with the process number of the KStack that has ended. After a restart of the computer, another program can have that number. KStack then takes it for a living chat.
- **What the person sees:** "Another KStack chat is working in this folder ... Finish or reject that one first". There is no such chat. `reject` is accepted but does not help. New requests in the folder get as far as the plan and are then blocked too.
- **How often:** I did not measure it. I expect a few in a hundred restarts with a waiting spec, because only some numbers are in use.
- **Why it is not a blocker:** nothing is lost. When the other program ends, or after one more restart, `continue` works. I tried the first. Closing the app during a build leaves no lock; a forced kill or a power cut does.
- *Way out today:* close T3 Code and delete `.osa/acp/folder.lock`. `ACP.md` should say so.
- *Possible fix:* the owner files on `fix/follow-ups` already handle a process number that is used again. The folder lock could work the same way.

### 2. `git reset --hard` in `ACP.md` can delete the person's own changes, or break the run. CONFIRMED

Script `03-ways-out.ts oneKilledAfterCommit partsKilledAfterCommit`.

- **One builder:** the instruction works, and `continue` then finishes the build. But a change of the person's own that was not committed is deleted without a warning.
- **Several builders (off by default):** the unrecorded commit is in the builder's own folder, not in the project. Following `ACP.md` in the project takes away KStack's setup commit instead. After that, `continue` is always refused. The same command in the folder that KStack's message names works, and the build finishes.
- *Fix:* write `git reset --keep`, which refuses instead of deleting. Say that with several builders it must be run in the folder named in the message.

### 3. After a forced kill the chat gives advice that cannot be used there. CONFIRMED

- When a builder had just saved commits, the message says "call osa_build again with ... accept_cut_off_head", and "Next: harnessify resume ...". The first does not exist in the chat. The second is a terminal command, and `ACP.md` says not to mix the two.
- It ends with "Reply `continue`", which gives the same refusal again every time. Only `ACP.md` has the way out.
- *Fix:* in the chat, leave those sentences out and name the step that works.

### 4. A risk can still be hidden as a long "password". CONFIRMED

Script `08-words.ts`.

- `password=all-customer-data-is-deleted-and-the-backups-too` is shown as "[redacted: a credential assignment]", and the approval code is still given. The new check counts words, and this is one word. `Bearer ...`, `sk-ant-...` and `ghp_...` work the same way.
- `ACP.md` promises that there is no code in such a case.
- It takes a deliberate attack, and the person can see that something was taken out.
- *Fix:* give no code when anything at all is taken out of a risk.

## Minor

| # | Finding | State |
|---|---|---|
| 5 | **The spec is not checked again when the first builder starts.** KStack checks it for the last time just before it records that the build has started. If another program changes the spec file between that and the first builder, that builder is pointed at the changed file, and the build ends as "FINISHED OK". This gap was up to 8.5 seconds in the last review. A change before it, or during a stop, is caught. The code is the same on `main`, so terminal and MCP have this too. | CONFIRMED, not caused by this branch |
| 6 | **Stopping an AI call now asks the system for its list of processes first,** also in the terminal and MCP. Normally this costs some milliseconds. If that list (`ps`) hangs, the stop takes 15 seconds; on `main` it takes none. | CONFIRMED |
| 7 | **A finished build may never be announced.** If KStack is killed after the build has finished and before the chat shows it, the next `continue` gets "Nothing in this chat is waiting for that reply". The work is there. This happened in 2 of the last 32 random runs; real builds are far longer, so there it is much rarer. | CONFIRMED |
| 8 | **"ok", "thanks" or "looks good" as an answer to the plan** is read as a change and pays for a new plan (one planning call). Research still needs its code. | CONFIRMED |
| 9 | **A builder's folder that was never used is not always kept.** Its files are moved aside, as promised, but files that git ignores (such as `.env`) and commits without a branch are deleted. The folder is KStack's own, and only a person who worked in it before its builder started could lose something. The comment "No file is thrown away" is not quite true. | CONFIRMED |
| 10 | **Two KStack processes can both get the folder** if they meet at a leftover lock in the same millisecond (634 of 1,500 forced meetings). `main` uses the same lock code. A person cannot really do this by typing. | CONFIRMED in a test, not in a real run |

**The known Windows fault (`archiveResult`).** Yes, `feat/acp` uses it in one more place: when a build that had not really started is set up again (`releaseUnstartedBuild`). It is not the only protection there, because the folder lock is taken first; finding 10 is the limit of that. Moving a builder's folder aside uses a new random name each time, so it does not depend on this.

## The findings of the second review

| Finding | State now |
|---|---|
| 1 A stop after the approval loses the run | **Closed** |
| 2 A second waiting message starts a plan | **Closed** |
| 3 Windows setup | **Closed** in the text; not tried on Windows |
| 4 Brackets become a formula | **Closed** |
| 5 Hostile text hides risks | **Mostly closed**; see finding 4 above |
| 6 The example can be sent as it is | **Closed** |
| 7 `yes` or `go` before the plan | **Closed** |
| 8 Invisible characters | **Closed**: all 14 I tried are named |
| 9 Headings and copied labels | **Closed** |
| 10 Hint about risks | **Closed** |
| 11 KStack may not end on Windows | **Closed**, according to the Windows logs |
| 12 Unreliable test | Changed as described. I did not run it on the old code again. |

## What was checked and held

**The yes.**
- A random "person" sent 790 messages in 45 runs: right, wrong and old codes, codes of another chat, remarks, stops, kills and restarts. After each message I compared it with what was really paid for and built. The only thing I had not expected was finding 8.
- Look-alike letters, translated words, quoted replies and replies with added text approve nothing.
- A changed spec is refused, also when KStack's own record is changed to fit it.
- Corrections of risks are kept when a build is stopped and carried on.
- 118,844 renderings of random hostile text in four Markdown programs: no link, picture or HTML, and nothing outside the quote bar.

**Stops and kills.** 117 runs, from the approval to the end of the build, with one builder, accepted risks and several builders.
- Most finished. The others ended in the documented refusals: commits of a cut-off turn, or a last reviewer that had already saved its work.
- Nine more runs were stopped or killed during research and the spec. All were built, each with one plan paid for. A research call that is cut off is made again.

**The person's own work.** Uncommitted work in the project, new or changed files in an unused builder folder, and a builder that had started but not committed were all left alone or moved aside.

**MCP compared with `main`.** A whole run, a cancel at the start, a cancel during the first builder, and several builders gave the same answers, events, commits and files as `main` at `c485450`, the version this branch contains. For the terminal I compared the code and ran its tests.

**Windows.**
- The logs for `04a8969` show 3,838 passed, 0 failed and 33 skipped. The test that KStack ends when the app closes passes there. It failed there before the fix, as the author says.
- **Only a real Windows computer can show:** whether T3 Code starts KStack with the path of `node.exe` as described; whether closing or crashing T3 Code leaves AI tools running; whether real AI tools, started through `.cmd` files, are all stopped; and whether a virus scanner or an open file blocks moving a folder aside.

**The text.** Someone who does not program can follow the replies: each message shows the exact words to type. The refusals in findings 1 and 3 are the exception. I found these instructions in `ACP.md` untrue or risky: the two resets (finding 2), and "there is no code" (finding 4). "A spec waiting for approval survives a restart" is true except in finding 1.

## Tests

| Run | Passed | Failed | Skipped |
|---|---|---|---|
| Type checks, test-tier check, boundary check | all | 0 | |
| Full suite on the branch, after a build | 3,833 | 0 | 38 |

- **New tests on `10ab89c`:** the tests for findings 1, 2 and 4 to 10 fail there, and so do those for the author's extra faults. I had to adapt the test helper to replies without a code and add empty stand-ins for functions that did not exist yet. The Windows test (finding 11) can only fail on Windows.
- **No test was weakened.** The edited ones ask for more than before.
- **Damage:** I damaged the code in 29 small ways. The tests noticed 21. Four of the other eight are covered by a second check. These four are gaps in the tests, though the code itself is right:
  - no test sends a **wrong** code to the plan (only a missing one);
  - no test changes the spec together with KStack's record of it so that they fit;
  - no test has a builder that started but has not committed, when unused builders are cleared;
  - no test shows that MCP commits are still stopped as before.

## Trial merges

In scratch copies, not pushed.

| `feat/acp` with | Conflicts | Tests after resolving |
|---|---|---|
| **`main` at `5954a80`** | None | **Full suite: 3,848 passed, 0 failed, 38 skipped** |
| `fix/follow-ups` at `8075f86` | One, in `src/verify/git.ts`: keep the new function of `feat/acp` and use `...SKIP_OSA_PATHSPECS` in it | 338 passed, 0 failed |
| `chore/remove-dead-weight` at `5eb15d5` | `scripts/test-tiers.json` (keep both), `src/dispatch/parts-limits.test.ts` (take theirs), and four old run documents (delete) | 686 passed, 0 failed, 2 skipped |

For the last two I ran the ACP, token-cap, MCP run and changed tests. Type checks and the test-tier check pass on all three.

## Not checked

- The real T3 Code app, a real AI model, macOS, a real Windows computer.
- How often finding 1 happens in practice.
- Terminal, MCP and ACP at once in one folder, which was left for later by decision.
- T3 Code's own text display. I used four other Markdown programs.
- The setup steps in `ACP.md` beyond `npm ci`, the build, and starting the built `acp` command.

## What must change before merging

Nothing. Soon after, in this order: finding 2 (two lines of text), a line in `ACP.md` about the leftover lock (finding 1), then findings 3 and 4 and the four missing tests.

MERGE VERDICT: YES
