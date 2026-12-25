# Review of `fix/status-and-settings`

Reviewed: only what this branch adds, `3220ad7` (the merge of the two other branches) to `e563c4b` (last code commit), on 25 December 2026. Compared with `main` at `953724b`. Only fake AI tools and made-up secrets were used; nothing was spent. Scripts: [`review/status-and-settings/`](../../review/status-and-settings/README.md).

## Summary in plain words

- **It should not be merged yet.** The three aims are largely reached, and most of it is clearly better than `main`. But three faults count as blockers under the rules for this review. All three have a small repair.
  1. **A paused build is called dead.** If you press Ctrl+Z in a terminal that builds, KStack now says nobody works on the run and tells you to carry it on. Doing so ends the healthy build, and the new one fails every time. On `main` the paused build simply finished when you went back to it.
  2. **Two builds can get into one folder** when two computers, containers or virtual machines have the same name and share the folder. `main` stops the second one in the case I tried.
  3. **Your own config file can be destroyed** when the disk is full while `cbm install --write-config` writes it. This is rare, but there is no copy.
- **What holds:** a project could not name a program, an address or a secret in any of 38 ways I tried. Where a run is open is told truthfully in the terminal, over MCP and in the chat. Ordinary runs answer exactly as on `main`.
- **Ordinary documents** are hardly refused more often: 5 of 3,460 files. Text with hard line breaks fares worse (finding 4).
- **All tests pass.** They do not cover the three blockers.

CONFIRMED means I reproduced it. SUSPECTED means I read or reasoned it.

## Blockers

### 1. A build paused with Ctrl+Z is called dead, and the advice ends it. CONFIRMED

Scripts `10-ctrl-z.ts`, `20-ctrl-z-first-run.ts`, `13-paused.ts`. A terminal build is paused while a builder works, once in its first run and once carried on. The person asks what is going on:

| Step | `main` | This branch |
|---|---|---|
| `harnessify status` | "running" | after 30 seconds: "Nobody works on this run now: its window or program was closed, or the computer was restarted ... Carry it on with `harnessify resume`" |
| `harnessify resume` | refused, nothing happens | takes the run, says "The build is carried on", then fails. The same again the second and third time; neither command says why |
| back to the first window (`fg`) | **the build finishes** | "was taken over by another process while this one was paused, so it was stopped here" |

- The sentence is untrue: the window is open. The step ends a healthy build, and its unfinished work has to be paid for again.
- `resume` fails because the paused process still holds `.osa/run.lock`. The way out, closing the first window, is never named. After that, the run can be finished.
- `osa_status` over MCP gives the same advice, but it already does so on `main`. New is the way through the terminal, where Ctrl+Z happens.
- *Smallest fix (not tried):* when the silent owner is on this computer and its process still exists, say so: "Process N still exists but does not answer. It may be paused: go back to its window and type `fg`, or close it." Do not advise `resume`, and let `resume` refuse.

### 2. Two builds in one folder when two computers have the same name. CONFIRMED

Script `12-two-machines.sh`: two containers called `dev`, each with its own process numbers and its own name for its start, and one shared folder.

- **`main`:** the second build is refused, "Run lock ... is held by pid 1".
- **This branch:** the second build takes the lock and its builder works beside the first. In my run it then failed on a Git command, while the first was still building.
- **Why:** the lock now counts as left over when the name of the computer's start differs. That is also so for another computer with the same name.
- **How likely:** rare. It needs a shared folder and the same name, for example a fixed `hostname` in a container setup on two servers, or two copies of one virtual machine. `main` protects such a pair only when the holder's process number is also in use on the second one. In containers that is usual, because the numbers are small.
- *Smallest fix (tried, it works):* a computer that has been running since before the lock was made was not restarted. In `restartedSince`, first: `if (Date.parse(info.acquiredAt) > Date.now() - uptime() * 1000) return false;`. The second build was then refused. The lock test needs an older time in its imitated lock.

### 3. A full disk destroys the person's own config. CONFIRMED

Script `15-write-config-user.ts`. `harnessify cbm install --write-config` now also rewrites `~/.osa/config.json`, straight into the file.

- With a full disk and a file that grows past a block of 4 KB, the file was cut off in the middle and is no longer valid. There is no copy. A crash at that moment can do the same (SUSPECTED).
- After that KStack refuses to work in every project until the file is repaired by hand.
- `main` writes the project's file in the same way. But that one is normally in Git; your own config is not.
- **How likely:** rare. The command has just unpacked a large program, so a full disk is not absurd.
- *Smallest fix:* write a new file beside it, then rename it over the old one (through the link, if the file is one; keep its permissions).

## Important

| # | Finding | State |
|---|---|---|
| 4 | **Text with hard line breaks is refused more often.** See "The guard" below. *Fix (tried):* do not read the pattern "install command ... web address" across line breaks. Refusals fall from 148 to 98 files (`main`: 90), and that pattern can then no longer slow down either. | CONFIRMED |
| 5 | **Large text can hang the guard.** The time now grows with the square of a paragraph's length. 200 KB of short lines "npm install a" takes 4 seconds (`main`: under 0.1); 1 MB, or 200 KB of "curl x", had not ended after my limit of 5 seconds. On `main` one very long line does the same. Fetched READMEs are cut at 6,000 characters and project memory at 3,000, so only absurdly long output of an AI tool or very long lines of code get there. The slowest of 3,460 real files took half a second for both versions together. *Fix:* limit how many characters a joined paragraph may have. | CONFIRMED |
| 6 | **A project can hide its install command from the approval.** The new line shows the command as it is. With a carriage return or terminal codes in the command, a terminal overwrites the text. The report says "now it does [show it]". The line for the test command has the same gap on `main`. I looked at the line and at the code that prints it, not at a real terminal window. *Fix:* show such characters as visible text. | CONFIRMED (the text), SUSPECTED (the look) |
| 7 | **Tests miss 11 of 33 damages**, some of them in the protection itself. See "Tests". | CONFIRMED |

## Smaller findings

| # | Finding | State |
|---|---|---|
| 8 | **A person who only uses the terminal has no way on** when the window was closed before the approval. `harnessify status` says "Ask your AI tool for the osa_status", and `resume` says "approved with osa_build". True, and it works with an AI tool. `main` is no better. | CONFIRMED |
| 9 | **A question can take half a minute.** `osa_status` and `harnessify status` now wait 30 seconds when the owner is silent (paused, or on a computer that is gone). The terminal and the chat say so; an MCP client only waits. Every new terminal command waits again. | CONFIRMED |
| 10 | **Two starts at the same moment after a restart can both get the old lock.** Three processes at once: two or more got it in 297 of 400 rounds. `main` has the same race for a lock whose process is gone (288 of 400), but not for this case. For the same run, the owner file still lets only one through. | CONFIRMED |
| 11 | **Half done with a read-only project file:** your own config is written, the project's is not, and the message is only "EACCES: permission denied" with the file name. Nothing is lost; running it again works. | CONFIRMED |
| 12 | **The two config files are written in a new layout.** All values stay, but own spacing goes, and of a setting written twice only the last stays. `main` does this to the project's file. | CONFIRMED |

## 1. Status messages

I stopped or watched runs in three stages (research or spec, waiting for the yes, building), started over MCP and in a terminal, on Linux and in part on Windows.

| The run is held by | What is said | Does the step work? |
|---|---|---|
| another window, an AI tool | where it is open, and to look or answer there | yes: after closing it there, it went on here and finished |
| another computer | its name, and the same words | not followed; only its words were checked |
| nobody (killed) | "interrupted" or ready for approval; the terminal: "Nobody works on this run now" | yes in all cases, except finding 8 |
| a paused process | the same, which is untrue | **no, blocker 1** |

- The chat gave the true answer to "approve", "continue", "reject" and a question, started nothing, and went on after the other side was closed.
- A run of an earlier version, without the new entry, is called open in "another window, terminal or AI tool". I read this in the code; the existing tests cover it in part.

## 2. Settings

- **46 cases** (38 attempts by a project, 8 uses of a person's own config) on Linux and Windows (`07-settings.ts`): both file names, ten other names, `package.json`, spellings, escapes, double entries, `__proto__`, lists, "extends", links, parent folder, subfolder. None of the five settings got through.
- **Your own config** still decides all five, also through `OSA_USER_CONFIG`, when the project is your home folder, and when it lies in `~/.osa`.
- **A project may still set them empty.** That switches your own program off for this project. Harmless.
- **`--write-config`** refuses files with comments, a byte order mark, broken or empty ones, and then changes neither file. It leaves other keys alone, follows a link and keeps the permissions. For the rest see blocker 3 and findings 11 and 12.
- **Known and still open,** as the report says: `build.parallel.worktreeRoot` chooses a folder anywhere on the disk, after the approval and without being shown.

## 3. The guard

**Orders in disguise** (`04-disguised-orders.ts`): 108 that are not in the author's test. Refused before: 9. Now: 35. Nothing that `main` refuses passes now.

| Still passes | How serious |
|---|---|
| fetch-and-run in other shapes: `bash <(curl ...)`, download then run, `rm --recursive --force /`, `rm -rf ${HOME}` | **the most serious**, because no disguise is needed. Same on `main`; worth its own small change |
| a link, a tag or a backslash inside the word, escaped twice, blank line or heading in between | medium: a person sees the order plainly |
| split over list items or table cells, comment signs in front of each line | medium, listed in the report |
| digits for letters, `rn` for `m`, letters of rare alphabets, reversed text | low: looks odd to a person |
| the same order in German, French, Spanish or Chinese, and other words for it | known limit of a list of patterns |

These are a second line of defence. The approval by a person and the marking of foreign text do not depend on them.

**Ordinary text:** 3,460 files, 764,307 lines, in 21 groups of languages, from npm, RubyGems and Go packages.

| Read as | Refused by `main` | Newly refused |
|---|---|---|
| a spec, files as they are | 165 files (4.8%) | 5 files (0.14%): four install commands or badges, one licence text |
| fetched text, files as they are | 282 files lose lines (8.2%) | 18 files lose more (0.5%), at most about 3,400 characters |
| a spec, long lines broken at 72 characters (3,433 files) | 90 files (2.6%) | 58 files, so 148 (4.3%) |

- The last row is finding 4. 45 of the 58 are like "Run `npm run dev` and open http://localhost:5173" with a line break in it. `main` refuses the same sentence when it stands on one line; unbroken, it refuses 157 of these files.
- 62 short pieces of specs that I wrote to cause trouble: `main` refuses 3, this branch 37. For example "Email: required", "Password: at least 8 characters", "Sent to: https://..." under each other. They are chosen, so this is no rate.
- A refused spec is written once more, which is paid for. A second refusal stops the run.
- I do not count this as a blocker, because real documents as they are written are hardly affected.

## 4. Older locks

`09-locks.ts`: 15 kinds of holder. The branch differs from `main` in three, all meant as "restarted since". No lock is stuck where `main` frees it. A changed clock makes no difference. A living lock was never taken in 300 tries on Linux and on Windows, where the running time never went back. Sleep and two users: read only. Both look as on `main`.

## 5. MCP and terminal

- A whole MCP run, a cancel at the start, a cancel in the first turn, and several builders: answers, events, commits and files are the same as on `main`.
- Whole builds with one and with several builders: the same commits, files and events, apart from two search scores that differ by 0.01.
- A finished build was told exactly once in 9 of 9 kills around its end. A run finished in a terminal is now "finished" over MCP and cannot be started again.

## 6. Tests

| Run | Passed | Failed | Skipped |
|---|---|---|---|
| Type, tier and boundary checks, build | all | 0 | |
| Full suite, Linux | 3,936 | 0 | 40 |
| Windows: tests near the changes | 223 | 1 | 3 |

- In my first full run nine tests failed. Eight failed because my sandbox had no `npm`. One failed under load. All nine passed when run again with `npm`.
- The one Windows failure: "a stop between the approval and the first builder keeps the paid spec ... several builders", because Git could not lock a branch name. I then ran that test 6 times on this branch and 6 times on the code before: it passed every time. So it fails now and then, and nothing points to this branch.
- The author's GitHub run on `e563c4b` passed on Linux and Windows. I checked its result.
- **New tests on the code before:** 13 fail there, as they should: 12 tests and the file `project-settings.test.ts`, which cannot start.
- **The changed tests** ask for the same with the setting in the person's own config, and `install.test.ts` for more. None was weakened.
- **Damages:** 33 tried, 22 noticed. Not noticed:
  - the refusal of project settings is skipped when the person has an own config, or when the value is not text;
  - a terminal run that is not finished counts as finished;
  - the restart rule also counts for another computer's lock;
  - an MCP server calls itself a terminal;
  - the project's file is written before the person's own;
  - a planted owner file with a much higher number, and the second look after taking a run;
  - three in the guard: list items are joined, an order in base64 with look-alike letters, and text the person wrote in the request.

## 7. Trial merges

In scratch copies, not pushed.

| With | Conflicts | Tests after resolving |
|---|---|---|
| `main` at `953724b` | none | full suite: 3,936 passed, 0 failed, 40 skipped; types, tiers, boundary check and build clean |
| `chore/remove-dead-weight` at `5eb15d5` | the eleven files the report lists, settled as it says | full suite: 3,921 passed, 0 failed, 40 skipped; types, tiers, boundary check and build clean |

## Not checked

- A Mac, real AI tools, the real T3 Code app, a real restart, real sleep, a real shared folder between two computers. These were imitated or read.
- The real download of the CBM program; only the writing of the config was run.
- Ctrl+Z was imitated with a signal that stops the process, not with the key itself.
- Two of the most hostile guard cases were stopped after 5 seconds, so I cannot say how long they take.
- Languages were told apart by a simple count of letters and words.

## What must change before merging

Blockers 1 to 3, each with a test. Finding 4 is one line and worth doing at the same time, and so is the missing test for a project's settings beside a person's own config (finding 7).

MERGE VERDICT: NO
