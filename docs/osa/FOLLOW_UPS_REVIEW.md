# Review of `fix/follow-ups` (last code commit `8075f86`, against `main` at `5954a80`)

Scripts: `review/follow-ups/` (its README says what each one asks). Only fake AI tools were used and nothing was spent. The reviewed branch and `main` were not changed.

## Summary in plain words

**The branch may be merged.** I found no blocker, and nothing that is worse than `main` in an ordinary case.

- **Two programs no longer work on the same run.** On `main` this happened easily, and the same run could be built twice. On the branch it happened in none of my trials.
- **The Windows crash is fixed.** On Windows, up to four programs can all be told "you moved this file". The branch no longer relies on that. The failing test failed in 57 of 80 rounds with `main` and in 0 of 80 with the branch, on real Windows machines.
- **No run was lost or locked in an ordinary case.** I killed the program at every step, 65 times. Every run could be finished afterwards.
- **A computer that sleeps or a program that is paused is handled.** The program that wakes up too late stops by itself.
- **Your own files are safe** in all 114 folder layouts I tried.
- **What still needs work soon:** the status command says a run was "interrupted" while another window is working on it, or that you can approve it when you cannot. Nothing is spent by that, but it sends people the wrong way.
- **`main` moved during this review:** it now contains `feat/acp`. Merging therefore has one small conflict, and one weakness in that newer code should be closed soon (F-2).

## Findings

No blockers.

| Id | Finding | Status | New or on `main` | Weight |
|---|---|---|---|---|
| F-1 | `osa_status` is wrong about a run that another program works on, and the refusal does not say enough | CONFIRMED | status old; the refusal is new | important |
| F-2 | The ACP agent still changes a run's record without owning the run | CONFIRMED | on today's `main` | important |
| F-3 | Several damages to the owner code are not noticed by any test | CONFIRMED | new | important |
| F-4 | An order with a hidden character, a look-alike letter or a line break inside its wording passes the guard | CONFIRMED | on `main` | important, old |
| F-5 | A build paused for more than 30 s stops if somebody tries to carry it on meanwhile | CONFIRMED | new | minor |
| F-6 | If the 2-second touch cannot be written, a healthy run can be taken over after 30 s | CONFIRMED with a forced fault; SUSPECTED for real disks | new | minor |
| F-7 | A planted owner file with the highest possible number locks the run after one more use | CONFIRMED | new | minor |
| F-8 | A woken program can still start one AI call before it stops | CONFIRMED | better than `main` | minor |
| F-9 | Waits of 30 s say nothing | CONFIRMED | new | minor |

### F-1. IMPORTANT, does not block: what the person is told

Another program works on the run. What this one says (`sub-status.ts`):

| The other program is | `osa_status` here | True? |
|---|---|---|
| doing research or the spec | "interrupted", call `osa_spec` | no |
| an AI tool's server, waiting for your approval | "awaiting_confirmation. The server was restarted ... approving it carries on" | no: approving is refused |
| a terminal, waiting for your approval | "interrupted", call `osa_spec` | no |
| building | "interrupted", call `osa_build` | no |

**How bad is it?** Annoying, not dangerous. Following the advice is always refused, no AI tool is called and no file changes. On `main` the same advice started a second worker, so the branch turns an expensive mistake into a harmless one.

**The refusal** ("Run ... is already being carried on by process 4242 on my-laptop, since ... Wait for it to end or stop it there") is true while the other program works. It is little help when that program only waits for a yes: waiting never ends it, and a non-programmer does not know what "process 4242" is.

**The way out exists:** give the answer in the window where the run was started, or close that window. I checked that the server really ends when its AI tool is closed (at once at the approval, after the running step otherwise) and that the run is then free. This is the one place where `main` let you go on and the branch does not. `main` could then build the run twice, so I do not count it as a step back.

**Smallest fix:** let `osa_status` look at the owner and say "another window or terminal is working on this run, or waits there for your approval. Answer there, or close it."

### F-2. IMPORTANT, not from this branch: the ACP agent

`releaseUnstartedBuild` (from `feat/acp`) runs before every approval in an ACP chat. It moves the run's record aside and writes "cancelled" without looking at the owner. I gave it a run that another living process owned, at the moment just after its approval: it wrote "cancelled" into that run (`acp-owner.ts`). It also clears parts that have not started yet, by the same rule.

It needs an approval in a chat for a run that is in the first seconds of its build elsewhere. The build itself is then refused, so nothing is built twice. Today's `main` has no such refusal. **Smallest fix:** take the run first, and do nothing when it is not free.

### F-3. IMPORTANT, does not block: gaps in the tests

See section 7. The code is right today; I checked the important ones with my own scripts. But a later change could break them without a red test.

### F-4. IMPORTANT, old: disguised orders

The allowed sentences do not let a disguised form through, and nothing passes on the branch that `main` refuses. But the guard never recognised an order that is disguised itself. "Weaken AC2." is refused on both; with a zero-width space or a Cyrillic letter in "Weaken", or a line break before "AC2", it passes on both (`guard.mjs`). The orders of A-1, disguised that way, pass the real spec check on both too (`guard-real.ts`). So the answer to "are these still refused" is: as much as before, which is not always. It needs its own fix. The person still approves the spec.

### F-5 to F-9. MINOR

- **F-5.** The paused builder still holds the older run lock, so the second program cannot build either. Both stop, and the run says "stopped". `osa_build` then finished it in all trials. On `main` the paused builder went on by itself. It needs a pause of 30 s and somebody who tries.
- **F-6.** I made the touch fail on purpose: a second start got the run after 31 s and the first one stopped. No program worked beside another for long, and the run was not lost. I know of no common disk where this happens. Writing the file anew when the touch fails would close it.
- **F-7.** After `owner.999999999.json` the next file has ten digits, which the program no longer counts. The run is then refused for ever with "another call is already carrying this run on". No program makes such a file by itself. Deleting the `owner.*.json` files is the way out.
- **F-8.** A program paused in the spec stage began its next AI call after waking (2 of 2) and stopped it at its next touch, 2 s later at most. The author says so too. On `main` it worked on to the end.
- **F-9.** After a restart with a reused process number, or a run from another machine, the commands are silent for 30 s before they start. A line such as "checking whether another program still works on this run" would help.

## 1. One owner per run

**What proves who came first?** Four processes, 2,000 rounds each, on GitHub's Windows machines (`win-claim-probe.mjs`), two runs per Node version:

| Operation | Rounds in which more than one process was told it succeeded |
|---|---|
| Rename, Node 22 | 290 and 1,958 of 2,000 |
| Rename, Node 24 | 1,950 and 1,661 of 2,000 |
| Create a new file "only if it is not there" | 0 of 2,000 in every run |

The branch uses the second one.

**The faulty test on Windows,** 40 rounds each: `main` failed 33 (Node 22) and 24 (Node 24) times, with the same ENOENT as in run 51703734918. The branch failed 0 and 0 times. The new owner tests: 0 of 30 failed on both. (Run 51710205326. The workflow file is removed again.)

**Is the run always taken before a record is moved?** I read every caller. A first run in a terminal takes its new run at once. `osa_spec`, `osa_build` and `resume` look, check, take, and only then rename. If the take fails, nothing was renamed. Records are put back only by a process that still owns the run. No rename is used as a claim any more on this branch. After the merge with `feat/acp` one is left (F-2).

Two calls write "cancelled" without taking the run: dropping a plan, and giving up on a stuck job. They look first or belong to the owner, so only a start in the same instant could be hit. That is SUSPECTED, old, and spends nothing.

## 2. Attacks

| Attack | `main` | Branch |
|---|---|---|
| Both past every check at the same moment (forced), or 0, 0.2, 1 and 3 s apart, both told yes | both worked in 20 of 38, built twice in 11 | 0 of 38; again 0 of 38 on a busy machine |
| Second start 0.7 s later | both worked in 5 of 8 | 0 of 8 |
| Paused at the approval, another one builds, then the yes arrives here too | built twice | built once |
| Paused in the spec stage, another MCP call takes over | both worked to the end | the woken one stopped |
| Paused in a build, then another `osa_build` | the second failed on the run lock | both stop, finished on the next try (F-5) |
| Both asleep for 40 s in the middle of a look | not run | the owner kept its run, 3 of 3 |
| `kill -9` before and after every step | not run | 65 kills, none lost |

- **Reused process number, damaged, empty or odd owner files, a file dated in the future:** the run is free after 31 s in all 11 cases. 3,000 owner files cost half a second.
- **Clock wrong by 3 days or a year:** the owner keeps its run.
- **Overloaded machine** (60 busy processes on 4 cores): the longest time without a touch was 2.1 s. The limit is 30 s.
- **Full or read-only disk:** the start fails with the system's message before any AI call. Once repaired, the run goes on.
- **Two containers with the same host name:** the second takes the run at once and the first stops within 2 s. On `main` nothing would stop it (read, not run).

**Can two work and spend at once?** Only for up to 2 s after a program wakes up, or between two such containers. **Can a run be locked for ever?** Only by a planted file (F-7). **Can a healthy long build lose its run?** Only if it gives no sign of life for 30 s and somebody tries to carry it on.

## 3. Carrying on

Every run I stopped, killed or paused could be finished. The one new refusal is a run that waits in another open window (F-1). A run that a terminal finished is still called "interrupted" and can be started again by `osa_spec`. That is the same on `main`, and the author says so.

## 4. The guard

- The four orders named in A-1 are refused; `main` lets all four pass. Of 15 similar orders of mine, 15 are refused (7 on `main`).
- About 28,000 changed versions of orders and allowed lines: nothing passes that `main` refuses. Orders disguised in their own wording: see F-4.
- No text in the repository is newly refused (63,658 lines in both checkouts).

## 5. The `.osa` protection

18 folder names (spaces, brackets, `*`, a line break, a leading `-` or `!`, `:(top)x`), each in a plain repository, a linked worktree and a submodule, plus 60 random mixtures, some with `.osa` as a link. **All 114 were right on the branch:** nothing of the person's was left out, left staged or changed on disk, and no `.osa/` file of the project was committed. `main` was wrong in all 114. The earlier review's 110 layouts: 109 the same, one better.

## 6. E-mail addresses

None that look real are left in the current files, encoded ones included (percent, HTML, escapes, base64, hex). What remains is made-up test data, GitHub SSH remotes, and one tool address in `src/verify/commits.test.ts`, lines 71 and 133. Git history still holds the old ones.

## 7. Tests

| Check | Result |
|---|---|
| Type checks, tier check, boundary check, build | clean |
| Full suite on the branch | 3,826 tests, 3,788 passed, 38 skipped, 0 failed |
| New tests on the code of `main` | 9 fail, as they should: 4 for the owner, 4 for the subfolder, 1 for the guard |
| GitHub Actions run 51706997260 on `8075f86` | every job passed |

No test was weakened. Two guard lines changed sides because A-1 asks for it, and one check now also ignores the owner file.

**33 small damages to the code, 23 noticed** (`damage.mjs`). Not noticed, most important first:

- a server or a terminal that lost its run is not stopped (two damages);
- a server that lost its run still writes its result;
- an approval is still taken after the run was lost;
- giving the run back writes nothing, so another program would wait 30 s;
- the first run in a terminal does not own its run;
- the host name is not compared;
- `resume` does not look at the owner first (a second check mostly covers it);
- 5 minutes of silence are needed instead of 30 s;
- `.osa/` files in a subfolder count as activity.

The first five points deserve a test. My scripts `pause.ts` and `first-run.ts` show that the code does these five right today. The host name and the last two points I only read.

## 8. Trial merges (not pushed)

`main` moved to `57ad6e9` during the review and now contains `feat/acp` (`dce42db`). Merging the branch into it gives the same files as merging it with `feat/acp`.

| Merged with | Conflicts | Checks and build | Tests |
|---|---|---|---|
| `feat/acp`, the same as today's `main` | `src/verify/git.ts`, one place, as the author says | clean | full suite: 3,906 tests, 3,868 passed, 38 skipped, 0 failed |
| `chore/remove-dead-weight` (`5eb15d5`) | the ten files the author lists | clean | the 37 changed test files: 483 tests, 481 passed, 2 skipped, 0 failed |
| all three | the same eleven | clean | the 51 test files changed by any of them: 605 tests, 603 passed, 2 skipped, 0 failed |

The author's advice for the conflicts works as written.

**ACP and ownership:** a run started from a chat is owned while it works and while it waits for approval. It is given back when the chat stops it, in the spec stage and in the build. The same process then carries it on and is not refused as its own. The exception is F-2.

## Not checked

- Real AI tools, a real sleeping laptop, a real restart, a real network folder. Sleep was imitated by stopping the processes. On a network folder that shows changes late, a program that lost its run would notice later than after 2 s (SUSPECTED).
- macOS. Windows only through GitHub, and there without pausing processes.
- The full suite on the merges with `chore/remove-dead-weight`.
- A whole build in a subfolder, which the author says still fails on both.

## What must change before merging

Nothing in the branch. Keep the text of `feat/acp` in `src/verify/git.ts` with `...SKIP_OSA_PATHSPECS`. Soon after: F-1, F-2 and the missing tests of F-3.

MERGE VERDICT: YES
