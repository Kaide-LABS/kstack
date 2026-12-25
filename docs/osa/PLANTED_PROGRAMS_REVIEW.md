# Review of `fix/planted-programs` (last code commit `d8bb639`, against `main` at `953724b`)

Scripts: `review/planted-programs/` (its README says what each one asks). The reviewed branch and `main` were not changed.

## Summary in plain words

**Do not merge yet.** The branch is a real step forward, but four things must be repaired first. Three look like small repairs.

- **The main hole is closed.** A harmful `git.exe` or `claude.cmd` lying in a project no longer starts. I tried 12 kinds of file on Windows, and links, short names and other spellings of the folder.
- **One way in is still open, although the report says it is closed.** Someone who starts KStack with `npx` or `npm run` can still have a planted `node` started before any approval, because the AI tools themselves look for `node`.
- **Tools installed through the Microsoft Store no longer start on Windows.** On `main` they do. KStack now says they are not installed.
- **Building in a subfolder works, also after an interruption. But files in the neighbouring folders are not safe.** KStack puts a person's unfinished and private files from other folders into its commits, and in one case throws away what the person just saved. It then reports success.
- **Builds at the top of a repository are the same as before.**

## Findings

| Id | Finding | Status | On `main` | Weight |
|---|---|---|---|---|
| P-1 | Windows: tools behind an app execution alias (Microsoft Store) no longer start | CONFIRMED | works | **blocker** |
| P-2 | A planted `node` or `git` still starts through a child when PATH names a project folder in full | CONFIRMED | same hole | **blocker**: the branch claims it closed |
| P-3 | Subfolder builds commit a person's files from other folders, and can lose them | CONFIRMED | see below | **blocker** |
| P-4 | A subfolder project opened through a link: a file elsewhere is overwritten and the interrupted work is lost | CONFIRMED | stops with an error, no harm | **blocker** |
| P-5 | The refusal text never reaches the person | CONFIRMED | new | important |
| P-6 | An AI tool installed only in the project no longer starts | CONFIRMED | works | important, intended |
| P-7 | Windows: `.cmd` tools in a folder with `%` in its name no longer start | CONFIRMED | works | important |
| P-8 | A project's config can do more than name two programs | CONFIRMED | same | important, for the owner's decision |
| P-9 | Many damages to the new code are not noticed by the tests | CONFIRMED | new | important |
| P-10 | Smaller ones | see below | | minor |

### P-1. BLOCKER: Microsoft Store tools on Windows

The Store and other modern installers put a special file into `WindowsApps`, for example `winget.exe`. Windows can start it, but Node answers "no access" when asked what kind of file it is, and `isProgram` in `program-path.ts` takes that for "not there".

`winget --version` on GitHub's Windows machine: `main` prints `v1.11.510`, the branch says `spawn winget ENOENT`. The same happens with two other aliases that start on `main`. An AI tool installed this way is reported as not installed. I had no AI tool of this kind to try.

**Smallest fix:** in the `catch` of `isProgram`, on Windows and for `EACCES`, ask `lstatSync` and accept anything that is not a folder. I tried exactly this: `winget` starts again.

### P-2. BLOCKER: a planted `node` or `git` through a child

Tools installed with npm begin with "start me with the `node` on PATH". `npx` and `npm run` put `<project>/node_modules/.bin` first on PATH. KStack skips that folder for itself, but hands the unchanged PATH to the tool.

- Linux, `doctor --providers` with fake tools: the planted `node` ran 4 times. At the start of a run: 5 times, before any question (`env-node.sh`).
- Windows: the planted `node.exe` and `git.exe` both ran (`start-probe.mjs`).

The report says children get "PATH without entries that lead into the working folder" and that a `git` started by an AI tool "is the real one too". The code only removes entries that are not full paths.

**Smallest fix:** in `withoutWorkingFolderLookup`, also drop the entries that `findProgram` does not trust. The approved test and install commands keep their PATH. **To decide:** builder turns after the approval may need the project's virtual environment, so the cleaning may have to apply only before the approval.

### P-3. BLOCKER: a person's files in other folders of the repository

A person has a larger repository with changed, staged and never-added files in `other/`, and builds the project in `packages/app` (`outside-files.ts`, Linux and Windows):

1. **Committed.** After the first turn all of them, a private note that was never added to Git included, are in a KStack commit called "capture a dispatched turn's uncommitted working-tree changes". The build ends with success and no warning names them. If that branch is pushed, they are published.
2. **Lost.** If KStack rejects a turn and repeats it, it resets the whole repository. A file the person created in `other/` during that turn was gone and an edit was undone. The build again ended with success. The content is then only in a commit that no branch holds.

**And `main`?** The commit (1) also happens there, but a subfolder build then stops at once. The loss (2) happens on `main` at the top of a repository, but could not be reached in a subfolder. This branch makes subfolder builds usable, and so makes both real.

**Smallest fix:** in a subfolder, collect only changes of the project's folder, and in place of the hard reset of everything put back only that folder. Or refuse to start while other folders have uncommitted changes; that is simpler, but does not protect files saved during the build.

### P-4. BLOCKER: a project folder opened through a link

`repositoryTop` goes up with `..` from the path as typed. If that path is a link to a folder deep in a repository, `..` leads somewhere else (`linked-project.ts`, Linux and Windows):

- The check of the finished app fails, so the build stops.
- After an interruption KStack saves and "puts back" files at the wrong place. My test file outside the repository was overwritten with an old copy and the interrupted turn's work was gone, without an error. This needs a file of the same name at that wrong place, which is rare. Without one, carrying on fails.

**Smallest fix:** take the real path first, or ask `git rev-parse --show-toplevel`.

### P-5. The refusal text is true, but nobody sees it

With a tool only inside the project, `runProcess` returns the good text. `doctor` and a run show something else: "Claude Code CLI was not found on PATH. Install it and sign in yourself". The tool is on PATH, so this is wrong and sends the person the wrong way. The same for git: "git was not found. Install git". **Fix:** let the preflight pass the text on (`refusal-words.sh`).

### P-6. An AI tool installed only in the project

`npm install --save-dev` of an AI tool and then `npx` worked on `main` and is refused now. So are tools kept elsewhere in the same outer repository. The report says so, and it is the price of the protection, so I do not count it as a blocker. It belongs in the README, and it needs P-5.

### P-7. A folder with `%` in its name

A `.cmd` tool in a folder such as `50%` started on `main` and does not now. The report says so, but the message is only "ENOENT". The next tool of that name on PATH is not tried either. It can also hit a user name with `%`. A fallback for this one case, or a clear message, would do.

### P-8. What a project's own config can do

The project's file also wins over the person's own file in the home folder: a person's cap of 50,000 tokens became 900,000,000, "refuse" for risky light runs became "warn", and "never lock by itself" became "lock" (tried).

| Setting in the project's config | What it can do | When |
|---|---|---|
| `trim.enabled`, `trim.engine`, `trim.binaryPath` | starts any file | in the spec step, **before the build approval** (tried) |
| `index.engine: "cbm"`, `index.cbm.binaryPath` | starts any file | `harnessify search` and `cbm status` **without any question** (tried); the MCP tool `code_search` too (read); in a run after the approval, which does not name it (tried) |
| `index.cbm.workDir` | where that program works and writes | with it |
| `index.engine: "hybrid"`, `index.semantic.baseUrl`, `.model` | sends the project's code to any https address | in a run after the approval, which does not name it (tried); the MCP tool `code_search` before it (read). `harnessify search` sent nothing |
| `index.semantic.apiKeyEnv` | sends **any** environment variable to that address as the key, for example the key of an AI provider | with it (tried with a made-up secret) |
| `tests.command` | starts any command | after the approval, which names it (tried) |
| `build.parallel.installCommand` | starts any command in each part | after the approval; I found no place that names it (read) |
| `tests.runner`, `tests.remote.*` | pushes the commits to a Git remote and waits for its workflow | after the approval (read) |
| `build.parallel.worktreeRoot` | makes folders at any full path | after the approval (read) |
| `agents.redTeamPrompt.*` | replaces instructions of an agent; only files of the project | before (read) |
| `research.openalexMailto` | text sent to OpenAlex | before (read) |
| `providers.*`, `roles`, `research.researcher`, `.crossChecker`, `agents.*Provider`, `*Model`, `index.rewrite.*`, `premortem.*`, `spec.discussion.*`, `intake.*`, `process.*` | which AI tools and models run, and how often: cost | before |
| Limits: `providers.maxRunTokens`, `turnTimeoutMs`, `turnStallMs`, `turnBusyChildMs`, `turnChildChurnMs`, `textTimeoutMs`, `pool[].maxConcurrent`, `fallback`; `research.maxItems`, `batchSize`; `process.light.*`; `level.lightRisk`; `intake.autoLockWhenNoRisky`; `spec.discussion.maxTokens`, `maxStageMs`, `callTimeoutMs`, `debaters`; `premortem.timeoutMs`, `maxHypotheses`, `fixPhases`; `tests.timeoutMs`, `queueWaitMs`, `remote.waitMs`; `build.parallel.maxParts` | raises or removes a limit | before |

**For the owner's decision:** "only the person's own config may name programs" should cover `trim.binaryPath`, `index.cbm.binaryPath` and `index.cbm.workDir`, and in the same step `index.semantic.baseUrl` and `apiKeyEnv`, which are at least as dangerous. For limits: the project may lower, never raise. The approval should name `installCommand`.

**SUSPECTED, not from KStack's config:** Claude Code is started in the project with `--setting-sources project` and all permissions. If it runs the hooks in the project's `.claude/settings.json` in this mode, that is a program before any approval. I did not try it, because it needs the real tool.

### P-9. Tests

29 small damages, checked with the test files nearest to each. Linux noticed 9. On Windows I ran the 19 that concern starting programs: 6 were noticed. **Not noticed on either system:**

- links into the project are not followed; the folder KStack was started in does not count; the innermost instead of the outermost repository counts
- a missing PATHEXT; quotes in PATH; `Path` against `PATH`; `.cmd` before `.exe`; a file that may not be run
- the approved test, install and pre-mortem commands lose the project's PATH, which would break every virtual environment

**Not noticed on Linux, not tried on Windows:** submodules seen from a subfolder, and five of the changed name conversions (hand-over record, shared install, conflict names, combine lookup, hand-over commits).

The new tests do fail on `main`: 9 of 18, 5 of 6 and 2 of 2 on Linux. No existing test was weakened.

### P-10. MINOR

- **Still open, and the report says so:** a project without Git, and a project given with `--repo-dir` or over MCP or ACP while KStack was started elsewhere, when PATH names the project's folder in full (CONFIRMED with the real servers).
- A PATH entry such as `\\localhost\c$\...` into the project is not recognised (CONFIRMED). A person would have to write that themselves.
- A `.cmd` tool behind a PATH entry that starts with `\\?\` no longer starts (CONFIRMED). Rare.
- An account without a home folder (some containers): `runProcess` throws where it promised never to (CONFIRMED). KStack looks for its own config in that folder anyway.
- In a subfolder the reviewer is shown names from the top of the repository, while the plan uses names from the project. SUSPECTED to confuse a model.

## 1. What still works

About 90 layouts on Linux and on Windows, compared line by line with `main`. **The same or better on the branch:** real installs with npm, pnpm, yarn, bun and scoop; a linked folder as nvm for Windows makes it; linked files as winget makes them; folders with spaces, brackets, `&`, `^`, quotes, `;` and non-English letters; such arguments; long command lines; PATH with quotes, slashes, double, missing and empty entries, `Path` beside `PATH`, no PATHEXT; a home folder that is a repository; tool managers whose folder is a repository; shims told apart by name (mise), Nix-like links; `.bat`, `.js` and `.vbs` tools; an approved command from inside the project. pnpm and yarn shims and `Path` with spaces around an entry failed on `main` and work now.

**Volta:** its shim started on both, but my setup lacked the rest of volta, so this shows little.

## 2. What is closed

On Windows, all 12 endings I tried (`.com .exe .bat .cmd .vbs .vbe .js .jse .wsf .wsh .msc .ps1`), in the project and through `.` and `..`; full paths, links, short names, other letter case, `\\?\`, `\\.\`, a trailing dot, no drive letter, `subst` drives. On Linux the matching ones. The MCP server and the ACP chat, started in the project, merged with today's `main`: nothing planted ran, also with PATH `.` (on `main` up to seven planted programs ran). For what stays open see P-2 and P-10.

## 3. Builds in a subfolder

- Whole runs, one builder and in parts, with spaces and non-English names: fine.
- Stopped in the middle and carried on, also with a submodule beside the project and a link in it: fine, on Linux and Windows (the link on Linux only). The same files as at the top.
- I moved the projects of the existing build tests into a subfolder: 546 passed, 39 did not (4 skipped). I looked at the message of each of the 39: each test itself expects the project at the top. So the tests for carrying on one builder's turn say nothing there; my own script covers that case.
- **Top of a repository:** commits, file contents and events of whole runs are identical to `main`, apart from random ids and one search score that also changes between two runs of `main`.

## 5. Speed

| | `main` | branch |
|---|---|---|
| Linux, `git --version` | 2.1 ms | 2.8 ms |
| Windows, `git --version` | 27 ms | 28 ms |
| Windows, a `.cmd` tool at the end of a PATH with 60 extra folders | 26 ms | 58 to 66 ms |
| Whole fake run, Linux | 0.9 s | 0.9 to 1.0 s |
| Whole fake run, Windows | 4.8 to 5.5 s | 5.2 to 5.8 s |

No reason for concern: `.cmd` tools are started a few times per run.

## 6 and 7. Suites and trial merges

| Code | Result |
|---|---|
| The branch, Linux | 3,852 tests, 3,811 passed, 40 skipped, 1 failed. That one was my fault: a temporary file of mine lay in the folder it checks. It passes without it |
| With newest `main`, Linux and Windows | conflict only in `scripts/test-tiers.json` (keep both). Type, tier and boundary checks and build clean. Full suite passed in all four parts on Windows. On Linux one of the four parts failed once; my workflow did not show which test. That part then passed four times out of four (913 tests) |
| With `fix/acp-after-review`, Linux | the same conflict; full suite passed |
| With `chore/remove-dead-weight`, Linux | the conflicts the report lists, settled as it says; full suite passed |

## One mistake of mine

The rule was fake AI tools only. One of my scripts put the folder of `node` on PATH, and a real Claude CLI lay there. The branch rightly passed over my fake tool in the project and took the real one. KStack made its short test calls to it and began a run, which I cut off after its first lines. So a small amount may have been spent; I cannot say how much. I checked that nothing was left running and changed the scripts so that it cannot happen again.

## Not checked

- Mac. Real AI tools (apart from the mistake above). A real AI tool from the Microsoft Store. The real nvm for Windows, winget, asdf, mise, Nix and Homebrew: only their layouts were rebuilt.
- KStack started from inside `node_modules`: only the general rule was tested, not a real installation.
- Which Linux test failed once (see above).
- The damages to the subfolder code on Windows.

## Before merging

1. P-1: accept app execution aliases, with a test on Windows.
2. P-2: clean the PATH that children get, at least before the approval, with a test that uses `#!/usr/bin/env node`.
3. P-3: in a subfolder, commit and reset only the project's folder, or refuse to start.
4. P-4: find the top of the repository from the real path.

Soon after, better at the same time: P-5, and tests for links and for the approved commands (P-9). P-8 needs the owner's decision and can be its own branch.

MERGE VERDICT: NO
