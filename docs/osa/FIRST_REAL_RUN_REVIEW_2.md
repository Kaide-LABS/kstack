# Second review of the first real run

Reviewed: `fix/first-real-run`, code `56e0766`, 26 December 2026. Builds were played through the real `acp` process with fake AI tools and real Python 3.13, pytest, Node 22 and Go; repairs were tried in throwaway copies.

## Blocker

**A Python project with a library in its own `.venv` is told that its tests did not pass, and the build stops for good.**
- Tried with unittest and pytest: a new project, and an existing one with unittest files. The library was in `.venv`, as Homebrew and Debian Pythons require. Result: "The project's tests did not pass ... even after one fix attempt". `continue` ran the same command and stopped again. If pytest itself is only in `.venv`, the build finishes, but says that pytest "is not installed on this computer".
- Cause: KStack runs the computer's `python3`, never the project's (`src/osa/test-runner.ts`). New here: `main` finds no test command in these projects (tried), so it runs no tests and does not stop. A real AI might work around it in its fix turn; not tried.
- Repair tried: in `runTestSuite`, if `.venv` or `venv` in the project has a Python, put its `bin` (`Scripts` on Windows) first in `PATH` and set `VIRTUAL_ENV`, as `activate` does (12 lines). The unittest cases then say "Its tests passed", pytest in `.venv` is found, and a red test still stops the build. Types and 91 related tests pass. Not tried on Windows.

## Checked

1. **The five blockers** are repaired, apart from the case above. Of 20 READMEs (venv, numbered steps, install first, databases), 19 got the right command or none. In 30 test projects no red run was called passed. Missing pytest, go and an npm runner gave "cannot say".
2. **"Never stops a build":** work is called finished, never good. Word for word: "## Finished ... **KStack cannot say that its tests pass** (`go`, which the test command needs, is not installed on this computer), so do not treat it as tested." The summary says the same; the details file starts with "FINISHED, TESTS NOT VERIFIED". Clear enough.
3. **Critical crash:** with `ulimit` and `9>&-` in its command it now starts the fix stage, and stays in the chat while open. The remark about closed standard error is still only a note. Only the second AI's own answer "exotic" sets a critical one aside.
4. **Merge with `main`:** both merges done again and all 6 conflict files compared: nothing of `main` is lost. Joining `ebdd51a` gives one conflict, an import in `spec-discussion.ts`: keep `SurplusBrace` and `TEST_COMMAND_MARKER`. Types and build pass. Full suite in 4 parts: 4,340 tests, 4,294 passed, 46 skipped, 0 failed. (A first run was thrown away: I had changed its folder while it ran.)
5. **Join with `fix/costly-surprises` (`a3ab4ee`, after `main`).** Whoever joins second must:
   - `scripts/test-tiers.json`: keep both entries. `src/mcp/tools/osa.ts`: take the costly sentence, with the name KStack. `src/osa/pipeline.ts`: take the costly `research:` line, and `warnings` and `technicalDetail` from here.
   - `costly-surprises.test.ts`: expect `## Finished` instead of `FINISHED OK` (7 places), and let both fake test commands print `# pass 1` instead of only ending with 0. Without this 10 of 11 fail.
   - `plainStop` in `pipeline.ts`: return the sentence "The AI model this work was approved with is not available ... carry the run on" when a problem holds it. Without it the chat says only "The build stopped before it was finished".
   - Then all 11 pass; types pass too, and 290 related tests with these 11. Full suite not run on this join.
6. **The online failures** are not from this branch. In the files concerned only names and expected words differ from `main`.
   - *Hostile text:* chance. It also failed on `main` (`682c94a`); the second attempt of run 51953346061 is green (4,334 tests, 0 failed). `main` has since made the test steadier (`758d85f`).
   - *Killed after a builder saved:* a real, old and rare fault in `src/util/lock.ts`. If another program gets the killed process's number, the folder stays "Another build was already running" while that program lives. Shown on `main` too, by giving the lock another program's number; that this happened on Windows is likely, not proven.

## Fix later

- The lock should also save when its process began, as `run-owner.ts` does (not tried).
- A library installed nowhere is called failing tests, not "cannot say".
- `node --test && eslint .` without eslint is called failed; a red script of one's own that prints "ffmpeg: not found" is called "cannot say".
- "Put your key in config.json, then:" is not seen as a step before the command.

Not checked: real AI tools, macOS, Windows by hand.

MERGE VERDICT: NO
