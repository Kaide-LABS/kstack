# Handover 2

**State: unfinished.** All code is written and committed (`94b60d3`). Its full suite ran once: 1 failure, only because `dist/` was not built. Nothing of part B is on `fix/after-join` on GitHub yet, no online job has been judged for it, and `docs/osa/AFTER_JOIN.md` is not begun. This file sits alone on `handover/kstack-2`, on top of `94b60d3`. It must not reach `fix/after-join`.

## The task, in full

As given to the second session:

> You take over an unfinished job from another session. You are on its handover branch. Read HANDOVER.md in the root of the repository first: it holds the full text of the task, what is done, and what is left. Check what it says against the code; do not trust it blindly. Then finish the task exactly as its text asks, with its rules, on the branches it names (not on the handover branch): make those branches from the state of the handover branch where that is ahead, without HANDOVER.md in them. Do not repeat work that is done. Never start claude, codex, opencode or kiro-cli with a real request; call no paid service. If an online job for macOS never got a machine, say so in the report and go on. The report docs/osa/AFTER_JOIN.md on the branch fix/after-join is committed and pushed last and alone.
> Every commit message ends with this line:
> Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
> Where an older text of this task names another model in the last line of commit messages, write that line instead.
>
> How this machine works. You run without a person at the keyboard: nobody answers questions, so decide yourself and say in the report what you decided. Several jobs share 4 cores and 15 GB: run a full test suite, or any other heavy command, only as `flock ~/jobs/heavy <command>` so that one runs at a time; small tests run freely. Wait for a long command in the foreground (up to an hour is allowed), or start it with `setsid nohup ... &` and look every few minutes with a foreground `sleep`; do not end your turn while something you need is still running. There is no `gh`; read online jobs from the public API without a sign-in, at most once every 4 minutes. If a command is refused, do the same step in a simpler form; never look for a way around a rule. Push with git only to the branches your job names; never force, never main, no pull request. Never open the branch labels/v1. Touch nothing outside your own folder, `/tmp` and `~/jobs/heavy`; other people's folders on this machine are not yours. No sign-in value is ever printed, copied or committed, and no personal details go into any file: the repositories are public.

The task itself (from the first handover):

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

(The owner then asked for this handover on `handover/kstack-2`.)

## Done

**Part A is finished. Do not push to `join/four-fixes` again.** Head `7ec0d59` is the report alone; last code commit `b6d8cea`; online run 51772820539 is `success` (checked again in the second session). Its findings and test counts are in `docs/osa/JOIN_REPAIR.md`.

**Part B**, local branch `fix/after-join`:

`485779c` (first session, findings 3 to 6, tests in `src/acp/meanwhile.test.ts`):

| Finding | Change |
|---|---|
| 3 | The shown install command is saved with the run (`install_argv`, `src/osa/test-command.ts`); only that one runs. A run from before this change installs nothing, with a warning |
| 4 | `.osa/` left out at any depth (`src/verify/git.ts`, `src/dispatch/activity.ts`, `src/acp/chat-text.ts`). This reverses an older test that wanted a deeper `.osa` committed |
| 5 | Message says what helps; chat shows lines that keep the person's commits on a `kept-...` branch and merge them back |
| 6 | `resetHard` / `resetSoft` refuse to go over a commit KStack cannot show to be its own or a tool's (`GIT_REFLOG_ACTION=kstack-build`, read from `git reflog`). Honest warnings |

README and `docs/osa/ACP.md` describe this.

`94b60d3` (second session):
- **A real hole in finding 6, closed.** A `checkout`, `reset` or fast-forward under the mark also wrote the commit into the reflog, so a person's commit counted as KStack's and could be reset over. Now only an entry of a new commit (its message goes on with the commit's subject) or of a merge counts (`madeUnderMark` in `src/verify/git.ts`). A failing test came first (`src/verify/git.test.ts`, "a person's commit does not become KStack's ...").
- `git reset` gets no mark from KStack (`src/util/exec.ts`), so the reflog still reads `reset: moving to X`. With the mark it read only `kstack-build: updating HEAD`, which broke two older tests (`cut-off-resume`, `run-loop-resume`: `0 !== 1`).
- Two older tests updated: the new warning words (`src/osa/turn-resume-e2e.test.ts`) and the mark on a hand-made commit that stands for a tool's (`src/mcp/tools/osa.test.ts`).

## Tested, and not

All on `94b60d3`'s content, Linux, Node 22.24.0, Git 2.56.1:

| Check | Result |
|---|---|
| `npm run typecheck` | clean (run before the commit) |
| `node scripts/test-tiers.mjs --check` | ok, 377 files (run on `485779c`; no test file added since) |
| 7 affected files (`git`, `git-subfolder`, `turn-resume-e2e`, `cut-off-resume`, `run-loop-resume`, `mcp/tools/osa`, `acp/meanwhile`) | 144 tests, 144 passed |
| Full suite (`npm test`), 728 s | 4,126 tests: 4,080 passed, **1 failed**, 45 skipped |

The one failure is `src/cli/harnessify/watch-e2e.test.ts:12`: "dist/cli/main.js is missing: run `npm run build` first". `npm ci` does not build. It was not run again after a build.

Not run: `npm run build`, `doctor --boundary`, any online job for part B, Windows, a Mac, real AI tools.

## Left, in order

1. In this repository the local `fix/after-join` is already at `94b60d3`. Elsewhere: `git fetch origin handover/kstack-2 && git switch -c fix/after-join FETCH_HEAD~1`.
   ```
   git switch fix/after-join
   git log -1 --format=%h      # 94b60d3
   ```
2. Build, then everything once more:
   ```
   npm ci && npm run build && npm run typecheck && node scripts/test-tiers.mjs --check
   flock ~/jobs/heavy npm test > /tmp/kst-full.log 2>&1; grep -E '^# (tests|pass|fail|skipped)|^ *not ok' /tmp/kst-full.log
   node src/cli/main.ts doctor --boundary
   ```
3. `git push origin fix/after-join`
4. Wait for the online run "CI (tiered, branch pushes)", Linux and Windows green (at most one request every 4 minutes):
   ```
   curl -s 'https://api.github.com/repos/Kaide-LABS/kstack/actions/runs?branch=fix/after-join&per_page=3'
   ```
   It has no macOS job (`.github/workflows/ci-tiered.yml`); say in the report that no Mac was tried.
5. Write `docs/osa/AFTER_JOIN.md` (at most half a page), commit it alone, push it last.

## Found out, worth a place in the report or worth knowing

- Limits of finding 6: an AI tool that drops `GIT_REFLOG_ACTION`, or a repository without a reflog, looks like a person, so the build stops instead of resetting. A person's commit made between the check and the reset is not covered. Real AI tools were not tried.
- A run begun before this change has unmarked commits: a retry may refuse to reset them, and a half-done phase is then not folded back. Both fail on the safe side. (From reading the code, not tried.)
- Commits that came into the main folder by merging a builder's branch may not be in its HEAD reflog, so would count as foreign: again no reset, no loss. (Reasoned, not tried; no test failed for it.)
- `continue` after a refused reset does the turn again on top of the person's commit; tested.
- Test commits that stand for a tool's need `BUILD_MARK` (`src/util/git-switches.ts`).
- An empty or guessable `GIT_ALLOW_PROTOCOL` is a hole (part A), so its value is random. Git 2.56.1 does not always print "lazy fetching disabled".
- Traps here: `flock` may wait long for other jobs' suites. A single foreground wait near an hour got killed twice; start with `setsid nohup ... &`, write a done file, and look in shorter steps. The full suite itself takes about 12 minutes.

## Files outside the repository

Kept in `~/jobs/t-kstack/keep/`:
- `full.log`: the full suite of `94b60d3` named above.
- `five.log`: the 144 affected tests.

Nothing else under `/tmp` is needed (`/tmp/kst/` held these logs and a throwaway repository for the reflog experiment).
