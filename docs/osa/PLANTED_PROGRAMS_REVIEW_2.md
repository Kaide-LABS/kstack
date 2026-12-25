# Second review of `fix/planted-programs` (last code commit `8456814`, against `main` at `953724b`)

Scripts: `review/planted-programs-2/` (its README says what each one asks). The reviewed branch and `main` were not changed. Only fake AI tools were used, on a PATH checked for real ones.

## Summary in plain words

**Do not merge yet. One thing must be repaired, and the repair is small.**

- **The four blockers of the first review are repaired**, on Linux, Windows and Mac. One rare corner of the fourth is left (H-3).
- **New blocker: in some ordinary projects KStack can no longer save its work.** Many projects let a small checking program run at every Git commit. If that program lives in the project's own Python environment, a commit by hand works and KStack on `main` works, but on this branch KStack stops at its very first commit. This also hits projects at the top of a repository.
- **A person's files beside the project are safe.** I stopped or killed builds in a subfolder 185 times and carried on, partly while somebody was saving files next door. Nothing was lost, committed or unstaged by KStack.
- **One dangerous piece of advice remains.** After a kill in one short moment, KStack tells the person to "finish or abort" a merge. Aborting it by hand can throw away staged work in other folders (H-2).
- **Builds at the top of a repository behave as on `main`**, also when interrupted, apart from the blocker.

## Findings

| Id | Finding | Status | On `main` | Weight |
|---|---|---|---|---|
| H-1 | KStack's commits fail when a commit hook needs a program from the project's own environment | CONFIRMED | works | **blocker** |
| H-2 | Merging the parts in a subfolder: a busy Git leaves the build stuck; after a kill, following KStack's advice loses staged work | CONFIRMED | not reachable | important |
| H-3 | A subfolder project opened through a link cannot be built in parts | CONFIRMED | fails too, earlier | important |
| H-4 | `node` only inside the project, AI tool outside: "not found on PATH. Install it" | CONFIRMED | works | important |
| H-5 | A damage that reopens P-2 for the calls before the approval is not noticed by the tests | CONFIRMED | new | important |
| H-6 | Smaller ones | see below | | minor |

### H-1. BLOCKER: commit hooks that use the project's own environment

Git started by KStack no longer sees PATH folders inside the project, and hands that shortened PATH to the hooks. I used the real tools. "Active" means that the project's environment is on PATH, as after `source .venv/bin/activate`, in many editor terminals, or with `npx`.

| Hook | By hand | `main` | Branch |
|---|---|---|---|
| pre-commit with a `language: system` hook, tool in the active `.venv` | works | works | **fails** |
| own script in `.git/hooks`, tool in the active `.venv` | works | works | **fails** |
| own script in `.git/hooks`, tool from `node_modules/.bin` on PATH | works | works | **fails** |
| lefthook that calls a tool by its bare name, `node_modules/.bin` on PATH | works | works | **fails** |
| the same lefthook, `node_modules/.bin` not on PATH | works | fails | fails |
| husky 9 (4 kinds), simple-git-hooks, lefthook with `npx` or `npm run` | works | works | works |

**How often:** where it fails, it fails at every commit the hook checks. In a whole run at the top of a repository, KStack stopped at its first commit, before the research. A hook that only looks at code files fails later, after a build turn was paid for. JavaScript projects are mostly fine, because husky and `npx` find their programs themselves. Python projects with an active environment and a `language: system` hook are ordinary use. The report calls this "a side effect"; I count it as an ordinary project that stops working.

The message ends with `my-linter: not found`. It does not say that KStack hid the folder, so the person cannot understand it: the same commit works by hand. On Windows it is also buried under Git's line-ending warnings.

**Smallest fix (tried):** give `git commit`, and only that, the option `keepProjectPath`, and only when a commit hook exists where `git rev-parse --git-path hooks` points. Such a hook is a program the person has already switched on. With it all rows equal `main`, whole runs pass, and the planted `node` and `git` of P-2 still never run before the approval when there is no hook. The patch is `suggested-fixes.patch`. The merge commit of the parts (`combine-record.ts`) and the hand-over commit (`handover.ts`) have their own Git calls and need the same; the patch does not cover them.

### H-2. The merge of the parts in a subfolder

The merge is made in a temporary copy of the staging area and then taken over into the real one.

1. **Busy Git.** If another Git command holds the lock at that moment, for example an open editor of `git commit -a`, the take-over fails. In a whole run KStack ended the merge itself and nothing of the person was lost. But the merged files stay in the project's folder, and carrying on is refused: "The main repository has untracked files (a-p1.txt, b-p1.txt)". The person cannot know that these are KStack's. The parts can be built for a long time while the person works next door, so this will happen.
2. **A kill between the merge and its commit** leaves the merge open: 3 times in 27 stops of builds in parts. KStack then says "a merge is in progress; finish it or abort it first". `git status` and then `git merge --abort` threw away the person's staged changes and staged new files in other folders. If the kill came before the take-over, a plain `git commit` makes a merge without the parts' files, while Git counts them as merged. The fix report names the first danger, but no message does.

This is not counted as a blocker: KStack itself loses nothing, and the loss needs a kill in a short moment, staged work elsewhere and a command by hand.

**Smallest fix:** (1) when the take-over fails, abort in the same temporary copy (tried: no files left, and carrying on finishes). (2) On carrying on, let KStack end its own open merge with its own abort, or at least say: "First commit or copy what you have staged in other folders. `git merge --abort` would delete it."

### H-3. A subfolder opened through a link, built in parts

The build stops with `ENOENT ... copyfile '<other folder>/.git/index'`. `gitPathOf` and `gitPathsOf` join Git's answer (`../../.git/index`) to the link and not to the real folder. The check for an unfinished merge or rebase uses them too, so it looks in the wrong place (read). One builder works, and so does a link to the top of a repository. **Smallest fix (tried):** join to `realpathSync.native(repoDir)` in both.

### H-4. `node` lies only inside the project

pixi, devbox, `conda create -p ./env` and similar tools keep `node` in a folder of the project. An AI tool outside that needs `node` started on `main`. Now it does not, and `doctor` says "Claude Code CLI was not found on PATH. Install it and sign in yourself". The tool is there, so this is wrong. I tried pixi and conda for real. That it is refused follows from closing P-2, so it is not a blocker. **Smallest fix:** when the tool was found but ended with code 127 (Windows: "not recognized"), say that it needs `node` outside the project, and add it to the README lines.

### H-5. Tests

32 small damages on Linux, 26 noticed. **Not noticed:**

- **calls before the approval keep the project's PATH** (`text-call.ts`). This is the heart of P-2 and needs a test
- deleted files of a merge are not taken over into the real staging area
- a failed question to Git about the project's place counts as "the whole repository"
- the list of uncommitted files looks at the whole repository
- the temporary copy is never removed; it is not removed after the merge's commit

### H-6. MINOR

- **A hook that formats a file and runs `git add` itself:** the next commit of KStack stops the build with "nothing to commit". In a subfolder KStack's own commits cause this, because they name files. On `main` it happens at the top when a builder names files. The real lint-staged was fine. Skipping the commit when nothing is staged must happen in the caller; an existing test wants `stageAllAndCommit` itself to throw.
- **A lock of another Git command** stops a build with Git's own words. Carrying on works. The same on `main`.
- **A merge or rebase of the person's own** is open when a build starts: KStack stops with "cannot do a partial commit during a merge". Nothing is lost. The same on `main`.
- **A sparse index together with `git add -N`** made Git 2.43 write a broken commit. Plain Git does the same without KStack.
- Killed sessions sometimes leave a small copy of the staging area in the temp folder. It holds file names, no contents.
- **Known and still open:** `\\localhost\c$\...` in PATH, a project without Git, and `--repo-dir` from elsewhere (seen again).

## 1. Programs and PATH

- **P-1 closed:** the real `winget` starts on Windows. **P-2 closed:** 16 spellings of a project folder on Windows and 11 on Linux; on `main` all of them ran the planted program, on the branch only the known `\\localhost\c$`. The old probe's 49 planted cases on Windows give the same picture. **P-3 closed.** **P-4 closed**, except H-3.
- **Real installations, `main` against the branch, the same result:** nvm, corepack, volta, mise (both ways), asdf and Homebrew on Linux and Mac; fnm, conda and the Nix store on Linux. On Windows npm, pnpm, yarn, bun, scoop and volta: the same or better.
- **Different, and known:** tools inside the project or in the same outer repository, relative PATH entries, a `.cmd` tool behind `\\?\`.

## 2 to 4. Builds

| Stopped or killed at random moments, then carried on | Stops | Files lost, committed or unstaged |
|---|---|---|
| Subfolder, Linux (one builder 59, in parts 52) | 111 | 0 |
| Subfolder, Windows (25 and 19), a person working beside it | 44 | 0 |
| Subfolder, Mac, in parts, a person working beside it | 30 | 0 |
| Top of a repository, branch | 44 | 0 |
| Top of a repository, `main` | 47 | 0 |

The person's files were changed, staged, staged and changed again, renamed, deleted, new, and saved during the build. After a hard kill KStack often refuses to carry on because it cannot prove whose a commit is. That is by design, and both versions do it at the top.

- **17 kinds of repository** on all three systems: split index, sparse checkout, submodules, the repository as a submodule itself, work trees, a separate Git folder, hidden local changes, SHA-256, a project without any file in Git yet. All hold, apart from what is listed above.
- **Very large:** with 60,000 files in Git and 30,000 new ones beside the project, looking beside it takes 1 second, twice in each turn. With 130,000 new files it takes 3.3 seconds. No hang.

## 5. The settings file for Claude Code

`disableAllHooks` is a valid setting. The documentation names exactly this use, passed with `--settings`, and says that it wins over the project's settings. Hooks that an administrator has set stay on. It is passed in every text call and never in a build turn. Text calls also include the check of the finished app and the pre-mortem, which come **after** the approval; that does no harm, but the report says "before". Read, not tried with the real tool.

## 6. Messages

Good: the refusal of a program in the project, the warning about files beside the project, the README lines. Not good enough: H-1, H-2 and H-4.

## 7. Tests

| Check | Result |
|---|---|
| Type, tier and boundary checks, build | clean |
| Full suite, Linux, here and on GitHub | 3,958 tests, 3,914 passed, 44 skipped, 0 failed, both times |
| Full suite, Windows, four parts | 3,979 tests, 3,943 passed, 36 skipped, 0 failed |
| Full suite, Mac, two parts | 3,958 tests, 3,914 passed, 44 skipped, 0 failed |
| New tests on `d8bb639` | they fail as they should: 8 in `planted-programs`, 7 in `git-subfolder`, 4 in `parallel-pipeline`, 3 in `git-osa-skip`, 1 each in `turn` and `provider-isolation`. Two functions missing there were replaced by stand-ins |

GitHub shows my suite jobs for Windows and Mac as failed. No test failed: the last line of my workflow ended with an error when it found no failure to print. No existing test was weakened.

## 8. Trial merges (not pushed)

| With | Conflict | How to settle |
|---|---|---|
| `origin/main` | none, already contained | |
| `fix/acp-after-review` (`aeb639f`) | `src/util/exec.ts`, the start of `taskkill` | keep `windowsProgram("taskkill.exe")` from this branch and the callback with `unsure()` from the other |
| the same, **without a conflict mark** | `stashPaths` in `src/acp/chat-text.ts` | it tells the person to put aside the changes of the **whole** repository. In a subfolder only the project's folder is in the way now, so the line should name that folder. Two tests in `chat-text.test.ts` fail because of it (4,006 tests, 3,959 passed, 45 skipped) and must be adapted |
| `feat/stricter-limit-wins` (`ad2078c`) | `src/verify/git.ts`, the `git add -A` line | keep this branch's line (`PROJECT_FOLDER`). Full suite: 4,016 tests, 3,972 passed, 44 skipped, 0 failed |

## Not checked

- Real AI tools, and Claude Code's behaviour with the settings file.
- fnm, conda and Nix on Mac; nvm for Windows, fnm, mise and conda on Windows; devbox.
- The hook table on Windows: only one case was run there, and it fails in the same way.
- The damages on Windows and Mac.
- The full suite with the suggested fixes: only the nearest tests ran (172 passed).

## Before merging

1. **H-1:** commits with a hook get the project's PATH folders back, with a test that uses an active environment at the top of a repository.

Better at the same time, because they are small: H-2, H-3, the message of H-4, and the missing test for P-2 (H-5).

MERGE VERDICT: NO
