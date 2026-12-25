# Planted programs: fixes after the review

**Later changes:** this is a report of its time. The four branches of these days were joined since; what holds now is in `JOIN_FOUR_FIXES.md`. The two open doors of Claude Code and the settings listed under P-8 are closed since.

Branch `fix/planted-programs`, with `main` at `953724b` merged in (one conflict, `scripts/test-tiers.json`, both entries kept). Last code commit: `8456814`. The review is `docs/osa/PLANTED_PROGRAMS_REVIEW.md` on `review/planted-programs`. Only fake AI tools were used, on a PATH that I had checked for real ones, and nothing was spent.

## Summary in plain words

- **All four blockers are repaired**, each with a test. For P-2 to P-4 I saw the tests fail without the repair, on Linux. The test for P-1 needs Windows and was only run there with the repair; the review shows the fault.
- **KStack no longer commits, resets or puts back a person's files beside a project in a subfolder.** One limit remains: a builder can still do it with its own `git commit`. It is now told not to, and the person is told which files.
- **The suspicion about Claude Code is true, by its own documentation.** `claude -p` runs a project's hooks without asking. They are now off for every call before the approval. **Two related doors stay open and need a decision** (see "Claude Code").
- **All tests pass on Linux, Windows and Mac.** Two unsteady tests were found and repaired. One of them is very likely the Linux failure of the review.

## The findings

| Id | Before | Now |
|---|---|---|
| P-1 | Microsoft Store tools: "not found" | They start. Tested on Windows with the real `winget` |
| P-2 | A planted `node` ran 4 times in `doctor`, 5 times at the start of a run | Never, in both. Tested with a tool that begins with `#!/usr/bin/env node`, and on Windows with a `.cmd` tool |
| P-3 | The person's files were in KStack's commits; a file saved during a rejected turn was gone | Neither, with one builder and in parts. See below |
| P-4 | Through a link: the check of the app failed, a file outside the repository was overwritten | Git itself says where the top is, and only the project's folder is written. Tested with links and Windows junctions |
| P-5 | "not found on PATH" | The true reason, in `doctor`, `setup` and a run, for AI tools and git. A run with a refused git used to say "not a git repository" |
| P-6 | not in the README | Three lines under "Quick start" |
| P-7 | `ENOENT` | A message that names the `%`. The next tool of that name on PATH is tried first |
| P-9 | many damages unnoticed | see "Tests" |
| P-10 | `runProcess` threw without a home folder | It starts the program |

## P-2: what a child gets as PATH

- **Before the approval:** only folders with a full path outside the project. This holds for AI tools, git, the editor at the approval question and everything they start.
- **The approved test, install and pre-mortem commands:** PATH exactly as the person has it.
- **Build turns, the pre-mortem and the check of the finished app, after the approval:** they keep the project's folders, because an active virtual environment would break otherwise. Relative entries are still dropped, and the AI tool itself is never taken from the project.

**What remains:** in those later calls a planted `node` in a PATH folder of the project is still found by a tool that asks for it by name. At that point the person has agreed that the project's own commands run.

**A side effect:** git started by KStack also gets the clean PATH. A commit hook that needs a program found only in the project's virtual environment no longer finds it, and the commit then fails with the hook's own message.

## P-3: files beside the project

- Scanning, committing, resetting and keeping work after an interruption now look at the project's folder only. What is staged elsewhere stays staged exactly as it was.
- A merge takes the whole staging area, so in a subfolder the parts are merged, aborted and committed in a temporary copy of it. The person's own is updated for the project's folder only.
- If files beside the project change during a turn, or a builder's own commit holds some, the warnings name them. KStack cannot tell whether the person or the builder changed a file, and says so.
- Every place that stages, commits, resets, cleans, checks out or stashes was looked at. The others already name single files, or work in KStack's own copies.

**What remains:**

- **A builder's plain `git commit` takes in what the person has staged elsewhere.** Every turn in a subfolder is now told how to commit only its folder. If it does not listen, KStack names the files and leaves them, as decided.
- If a turn is cut off, files it changed beside the project without committing them are not named.
- If KStack is killed in the short time between merging the parts and committing, the merge stays open, as before. `git merge --abort` by hand would then also drop what is staged elsewhere. KStack's own abort does not.
- If a part changes a file beside the project in its own copy, the parts are not merged and the reason names the file.

## Claude Code and the project's settings

KStack starts it with `claude -p`, `--setting-sources project` and all permissions. [The documentation](https://code.claude.com/docs/en/headless) says: "If you omit `--bare`, `claude -p` runs the hooks in a project's `.claude/settings.json` [...] even in a folder you've never trusted." This was read, not tried, because it needs the real tool.

**Changed:** KStack already hands Claude Code a settings file of its own. For text calls it now also says `disableAllHooks`, the remedy the documentation gives. `CLAUDE.md` and skills are not affected. Build turns keep the project's hooks.

**Still open, needs a decision:** [the same documentation](https://code.claude.com/docs/en/permissions) lists the `env` block and helper commands such as `apiKeyHelper` in the project's settings as used without trust too. A helper command is a program before the approval. `--setting-sources user` would close this, but according to the documentation it also leaves out the project's settings, and what it does to `CLAUDE.md` and skills was not checked. The other AI tools were not looked at.

## P-8: not changed here

For `fix/status-and-settings`. These rows of the review look dangerous to me, the worst first:

1. `index.engine: "cbm"` with `index.cbm.binaryPath`: starts any file on `harnessify search`, without any question.
2. `trim.enabled` with `trim.binaryPath`: starts any file before the approval.
3. `index.semantic.apiKeyEnv` with `baseUrl`: sends any secret from the environment, and the project's code, to any address.
4. `build.parallel.installCommand`: starts any command, and the approval does not name it.
5. `tests.runner` with `tests.remote.*`: pushes commits.
6. Limits that a project can raise, above all `providers.maxRunTokens` and `intake.autoLockWhenNoRisky`.

`index.cbm.workDir` and `build.parallel.worktreeRoot` choose where files are written and belong with them.

## Tests

| Check | Result |
|---|---|
| Type, tier and boundary checks, build | clean |
| Full suite on Linux, last code commit | 3,958 tests, 3,914 passed, 44 skipped, 0 failed |
| GitHub Actions, last code commit, run 51732265444 | every test job passed. Ubuntu: 3,949 tests, 0 failed. Windows, three parts: 3,970 tests, 3,935 passed, 35 skipped, 0 failed |
| Mac, full suite, commit `219481a`, run 51729946729 | 3,958 tests, 3,914 passed, 44 skipped, 0 failed. After that commit only tests, the README and a temporary workflow changed |
| Whole runs at the top of a repository against `main` | the same 1,480 lines of commits, files and events, apart from the order of two events that happen side by side and one search score that also changes between two runs of `main` |
| The review's own scripts for P-2 to P-5, P-10 and interrupted builds | the faults showed before the fixes and are gone after them, on Linux. P-1 and P-7 were not reproduced again, because they need Windows. In `outside-files.ts` the fake builder's own `git commit` still takes in the staged file, and the warning names it |

**Failures on the way:** two new tests failed on Windows because Git writes CRLF there (the tests were corrected), and one existing test found a wrong error text in a first version. A first version of the Claude Code change would have stopped every Claude call. A trial run with fake tools showed it, not the tests; they check the final version.

**Damages:** I damaged the new and the earlier code in 41 small ways, on Linux. 40 are noticed. All the important ones of the review are among them: links, the start folder, the outermost repository, the approved commands, submodules, and four of the five name conversions. The Windows rules (no PATHEXT, `Path` beside `PATH`, quotes, `.exe` before `.cmd`, `%`) have tests that ran on Windows, but were not damaged there.

**Left:** the look-up of an attested file that no part changed, in a subfolder (`existsAt` in `combine-record.ts`). It only decides which of two error lists a file appears in.

**Changed tests:** three tests in `git-osa-skip.test.ts` expected files beside the project to be committed, one message changed its wording, and the fake builder now commits by file name.

## The Linux part that failed once

The review's workflow stopped before it printed the name, so the cause cannot be proved. It was part 2 of 4.

- **Very likely this one:** a test in `src/acp/server.test.ts`, which is in part 2, expected part A to be listed before part B, although both start at the same moment. It failed once in 14 local runs of that part under heavy load. It now accepts either order.
- **Also repaired:** `part-early-review.test.ts` (part 3) had failed once on GitHub on another branch. It waited for the end of a process, not for KStack's decision about it. With a delay put in that place it fails every time; now it waits for the decision.
- **And:** a helper in `planted-programs.test.ts` left a wrong PATH behind when a test used it twice.

Part 2 also ran 40 times on GitHub's machines without a failure, before the first repair. So this failure is rare, and another rare one cannot be ruled out. The whole suite ran four times under double load without a failure.

## Also still open, as the earlier report says

- A project without Git, and a project given with `--repo-dir` or over MCP or ACP while KStack was started elsewhere, when PATH names a folder of it in full.
- PATH entries such as `\\localhost\c$\...` into the project.
- No real AI tool was started, so none from the Microsoft Store either.
