# Handover

Part A is finished and pushed. Part B is written and committed, but not finished: its full suite was stopped partway with 4 failures. Work stopped on request.

## The task, in full

> Public repository Kaide-LABS/kstack. Read docs/osa/JOIN_REVIEW.md on the branch review/join-four-fixes first, with the scripts in review/join-four-fixes/ there. It found one blocker in the branch join/four-fixes (head 29101d8) and some smaller faults. Work in two parts, in this order.
>
> PART A, on the branch join/four-fixes itself:
> 1. Reproduce blocker 1 in both forms with ext-run.ts, then repair it. The reviewer's repair.diff is tried and works; use it. But this is the second time a way around the list in src/util/git-switches.ts was found, so close the kind of fault and not only these two forms: before the approval KStack should not let git fetch missing objects at all, nor use any transport. Consider GIT_NO_LAZY_FETCH=1 (check which git versions know it), GIT_ALLOW_PROTOCOL, and `protocol.<name>.allow=never` for every transport, including remote helpers `<name>::`. First establish from the code whether any KStack call before the approval needs the network; if one does (cloning, a pull request), leave that one working and say so. Submodules and worktrees included, and calls the AI tools make themselves are named as a limit if they cannot be covered. A clear message when an object is missing instead of a raw git error. A failing test first for each form, plus a test that goes through the known transports.
> 2. Finding 2 (the unsteady test) and finding 7 (2.5 instead of 3) as in repair.diff. Run the unsteady test 20 times under load.
> 3. Finding 8: check whether it is real; if so the small repair.
> Then the documents that call this closed, the full suite, and push. Wait for the online jobs of the last code commit; both Linux and Windows green. Then commit and push docs/osa/JOIN_REPAIR.md on join/four-fixes, alone and as the LAST commit of part A (at most half a page): its arrival is the signal that part A can be checked. After that do not push to join/four-fixes again.
>
> PART B, on a new branch fix/after-join made from the end of part A: findings 3 (an install command that was never shown must not run after an approval), 4 (leave out .osa/ at any depth), 5 (say what helps when a person's commit stops the parts; no larger change) and 6 (honest wording, and no reset over a commit KStack did not make; the person's commit must never leave the branch). A failing test first for each; the smallest repair; full suite; online jobs green. Then docs/osa/AFTER_JOIN.md there, alone and LAST (at most half a page).
>
> Rules: only these two branches; no pull request, no merge, no force-push. Fake AI tools only, no paid call, harmless planted files. No personal names, addresses or private details. Simple code that a reader understands; no new dependency. If something cannot be done as asked, say so plainly in the report.
>
> End every commit message with:
> Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>

Later instruction: stop, commit everything with this file, push it to the new branch `handover/kstack`, do no more work.

## Done

**Part A**, `join/four-fixes`, head `7ec0d59`, last code commit `b6d8cea`. Report: `docs/osa/JOIN_REPAIR.md`.

- Findings 1, 2, 7 and 8 are repaired. Full suite: 4,116 tests, 0 failed, 46 skipped. Online run 51772820539: Linux and Windows green.

**Part B**, commit `485779c`, on top of part A. It is only on this branch: `fix/after-join` was never pushed. A failing test came first for findings 3 to 6 (`src/acp/meanwhile.test.ts`); those 7 tests pass now.

| Finding | Change |
|---|---|
| 3 | The install command that was shown is saved with the run (`install_argv` in the test command's file) and only that one runs. In a run from before this change none runs, with a warning |
| 4 | `.osa/` is left out at any depth (`src/verify/git.ts`, `src/dispatch/activity.ts`, the chat's stash line) |
| 5 | The message says what helps; the chat shows lines that put the person's commits on a `kept-...` branch, and one that merges them back |
| 6 | `resetHard` and `resetSoft` refuse to go over a commit KStack cannot show to be its own or a tool's. The build stops, names the commit, and `continue` does the turn again. Two warnings are worded honestly |

README and `docs/osa/ACP.md` describe this.

## Left

1. Four tests failed in the full suite of part B (stopped partway: 3,838 had passed). I have not examined them:

| Test | What is seen |
|---|---|
| `src/osa/turn-resume-e2e.test.ts:333` | Its message shows the warning I reworded in `src/osa/pipeline.ts` ("are counted as its work"); probably it expects the old words |
| `src/dispatch/cut-off-resume.test.ts:385`, `src/dispatch/run-loop-resume.test.ts:415` | `0 !== 1`. Both are about a reset after a failed check; perhaps their hand-made commits lack the mark, so the reset is refused |
| `src/mcp/tools/osa.test.ts:661` | The half-done phase is not folded back; perhaps for the same reason |

2. The full suite of part B to its end, then a push of `fix/after-join` and green online jobs. None of part B has run on Windows or with Git 2.56.
3. `docs/osa/AFTER_JOIN.md`, not begun.

## Found out

- **An empty or guessable `GIT_ALLOW_PROTOCOL` is a hole:** `remote.<name>.vcs` with an alias still starts a program. So the value is random.
- Git 2.56.1 does not always print "lazy fetching disabled"; the message for the person also goes by git's words about the missing object.
- No KStack call before the approval needs the network. The clone for the final check and the tests on GitHub Actions come after it.
- The unsteady test had a second cause: both fake builders could hang. After that repair 20 of 20 passed under load.
- How finding 6 tells commits apart: KStack sets `GIT_REFLOG_ACTION=kstack-build` for its own git calls after the approval and for the AI tools' turns, and reads `git reflog`. A tool that drops this variable, or a repository without a reflog, looks like a person: the build then stops instead of resetting. Not tried with real AI tools.
- A person's commit made in the moment between this check and the reset is not covered.
- Finding 4 reverses an older test that wanted a deeper `.osa` folder committed. A project that keeps such a folder on purpose no longer gets changes in it committed.
- The tests in `src/verify/git-osa-skip.test.ts` that watch whether git opens `.osa/` checked nothing, because filters are off before the approval. They run as an approved build now.
- Test commits that stand for a tool's need the mark (`BUILD_MARK` in `src/util/git-switches.ts`).
- kernel.org is not reachable from the environment used, so older Git versions were not tried.
