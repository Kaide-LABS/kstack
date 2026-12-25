# Planted programs, and builds in a subfolder

**Later changes:** this is a report of its time. The four branches of these days were joined since; what holds now is in `JOIN_FOUR_FIXES.md`. A project's config can no longer name a program to start, and hooks of the repository are off until the approval.

Branch `fix/planted-programs`, started from `fix/follow-ups` at `490b16a`. Last code commit: `d8bb639`. Only fake AI tools were used and nothing was spent.

## Summary in plain words

- **A program that somebody hid in a project is no longer started in place of a real tool.** This was a real fault, on Windows above all, and in part on Linux.
- **A whole build in a subfolder of a larger Git repository now runs to the end**, with one builder at a time and in parts.
- **One related hole is still open and needs a decision:** a project's own config file can name a program by its path, and KStack starts it before any approval (see "Not done").
- **All tests pass on Linux and Windows. Nothing was tested on a Mac:** GitHub had no machine free.

## 1. Planted programs

### What was shown before

The test `src/util/planted-programs.test.ts` was pushed first, without the fix (commit `f43774f`, run 51711203209). The planted programs only write a marker file.

| Without the fix | Windows (GitHub's machine) | Linux |
|---|---|---|
| `.exe` or `.com` in the project, with and without the shell fallback, and as a build turn | started | does not apply |
| `.cmd` or `.bat` in the project, with the shell fallback and as a build turn | started | does not apply |
| `.cmd` or `.bat`, without the shell fallback | not started | does not apply |
| PATH entry that is empty, `.`, relative, or `..\project\bin` | started, all four kinds of file | started |
| `git` asked for by KStack itself | the planted one answered | the planted one answered (PATH with `.`) |
| `git` started by a child of KStack | the planted one answered | the planted one answered (PATH with `.`) |
| `cmd.exe` and `taskkill.exe` | the planted one took the place of the real one | does not apply |

On Windows 31 of the 33 new tests failed, on Linux 7. In the first version of the test a planted `.exe` was noticed by its answer and exit code, not by its marker; that is corrected.

### What changed

All starts already go through `src/util/exec.ts` (a boundary rule sees to that), so the fix is there, with one new file, `src/util/program-path.ts`:

- **KStack looks a bare name up itself**, only in PATH folders with a full path that lie outside the project, and starts the file it found by its full path. "The project" is the outermost Git repository around the working folder or around the folder KStack was started in. A repository that holds the home folder (a person's dotfiles) does not count.
- **Children get a clean environment:** PATH without entries that lead into the working folder, and on Windows `NoDefaultCurrentDirectoryInExePath`. So a `git` started by an AI tool, by Node or by `cmd.exe` is the real one too.
- **`cmd.exe` and `taskkill.exe`** are started from the Windows folder.
- **`.cmd` tools from npm** are started by their full path through `cmd.exe`.
- **The person's own approved test and install commands** keep their PATH and environment, so a virtual environment or a script of the project still works. Only the hidden search in the working folder is gone for the program KStack itself starts.
- **The message** when a tool is only in the project: "KStack did not start git: it was found only at ..., which is inside the project or reached through a PATH entry that is not a full path. ... Install git outside the project and put the full path of its folder on PATH."

### What to know

- A tool that is only reachable through a relative PATH entry, or that lies only inside the project, is now refused.
- On Windows an AI tool that types `build.bat` in `cmd.exe` must now type `.\build.bat`. The approved test command is not affected.
- A missing program on Windows now gives "not found" at once and no longer goes through `cmd.exe`.

## 2. A build in a subfolder

### What was shown before

A whole run with fake tools in the folder `mein prøjekt` of a larger repository, with the files `zähler ä.txt` and `données/été 数.txt`:

- One builder at a time: stopped at "artifacts_read never references 3 required loopr artifact path(s)", the fault that was described.
- In parts: stopped earlier, because each part worked at the top of its copy, where the plan is not.

### What changed

- Files at a commit are looked up from the project's folder.
- Names from `git diff` count from the project's folder. A file outside it starts with `../`.
- A part works in the project's folder of its copy.

### Further faults behind it, all small and fixed

- The check of the finished app, on by default, tried to clone the subfolder and stopped the run. The pre-mortem used the same step.
- Combining the parts compared names from the top with names from the project and undid the merge.
- Keeping and putting back uncommitted work after an interruption looked in the wrong folder.
- Setting aside a reviewer's throwaway file did the same. A file outside the project is now left alone.
- The check for submodules looked only at the project's folder.

Both whole builds now run to the end, the app check included, and `.osa/` is not committed. A part that changes a file outside the project is not merged, and the reason names the file.

## Tests

| Check | Result |
|---|---|
| Type checks, tier check, boundary check, build | clean |
| Full suite on Linux | 3,852 tests, 3,812 passed, 40 skipped, 0 failed (at `0baed4e`; the one commit after it changes a single test, which was run again) |
| GitHub Actions, last code commit | run 51715050802, every job passed. Ubuntu: 3,852 tests, 0 failed. Windows, three parts: 3,873 tests, 3,839 passed, 34 skipped, 0 failed |
| Mac | did not run. A temporary Mac job was queued twice and cancelled both times because no machine was free. It is removed again |

One failure on the way: a new test of point 2 compared a file from a fresh clone on Windows without allowing for Windows line endings. The test was corrected, not the program.

## Trial merges (scratch copies, not pushed)

| Merged with | Conflicts | Result |
|---|---|---|
| `feat/acp` (`dce42db`) | `src/verify/git.ts`, one place, known before: keep the text of `feat/acp` and write `...SKIP_OSA_PATHSPECS`. New: `scripts/test-tiers.json`, keep both | types, tiers, boundary and build clean; 784 tests near the changed code (all of `src/acp` among them), 0 failed, 23 skipped |
| `chore/remove-dead-weight` (`5eb15d5`) | the ten known ones (eight files under `runs/`: keep them deleted; `scripts/test-tiers.json`: keep both; `src/dispatch/parts-limits.test.ts`: keep the text of that branch). New: `src/util/exec.ts`: keep `runInteractive` deleted, and delete the editor test in `planted-programs.test.ts` with it | types, tiers, boundary and build clean; 709 tests near the changed code, 0 failed, 23 skipped |

The full suite was not run on the merged copies. After their test runs one small change followed (the start folder that is gone); it was copied in, and the types and the planted-program tests were run again there. The last test-only commit was not.

## Not done

- **A project's own config can still name a program to start.** With `trim.enabled` and `trim.binaryPath: "./evil"` in `osa.config.json`, KStack starts that file at the beginning of a run, before any approval. Shown here with a harmless script. `index.cbm.binaryPath` is the same kind of setting (read in the code, not tried). This is a path, not a bare name, and refusing it changes what a config may do, so it needs a decision. A simple rule would be to accept such paths only from the person's own config in the home folder.
- **A project without Git:** a PATH entry with a full path into such a folder is still followed. The working folder itself is not searched.
- **A project given with `--repo-dir` or through the MCP server:** calls that run in a temporary folder only know the folder KStack was started in as the project. A PATH entry with a full path into the other project is followed there.
- **What an environment setting cannot do:** a child that ignores the setting, or that calls Windows directly with a bare name, still finds what Windows finds.
- **A tool in a folder with `%` in its name** can no longer be started when it is a `.cmd` file.
- `scripts/` and `bench/` start `git` and `node` themselves. They are for developers, are not in the package, and were left alone.
- **The whole builds in a subfolder use fake tools inside the test process**, with real Git. No separate fake program was started for them.
- **Mac:** not tested. The rule for PATH entries is the same code as on Linux.
