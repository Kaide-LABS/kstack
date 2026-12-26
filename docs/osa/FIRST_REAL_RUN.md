# Repairs after the first real build

A person asked KStack, in an empty project, for a small command line tool that counts the words in a text file. The tool worked, but the way KStack spoke about it did not. Branch `fix/first-real-run`.

**The rule.** KStack says that the tests passed only when the command the person approved was run by KStack itself, on the final files, with at least one test that really ran and none that failed; anything else is said as it is.

The rule lives in `src/osa/tests-passed.ts`. The chat, the summary, the terminal and `status` all read its one answer.

| Fault | Cause | Before | After |
|---|---|---|---|
| 1. A new project was never verified | The test command was looked for once, before anything was built; unittest was unknown; "passed" was decided by exit code, in several places | "Tests: NOT verified" | The spec names the command, the approval shows it and is bound to it, KStack runs it after each phase and at the end. unittest is detected |
| 2. Repaired findings were "still open" | A repair that KStack could not check with its own test run stayed open | 5 findings "still open" | Said as repaired, checked by a second AI, not run by KStack; accepted limits stand apart |
| 3. Two extra phases for `2>&-` | Every proven finding started a phase | 3 phases, finding still open | 1 phase, one line in the summary |
| 4. False password warnings | Replies were read as raw JSON: a commit id after `\n`, or a tool's own signature, looked like a key | 9 warnings | None; a real key is still reported, repeats are said once with the count |
| 5. The last message was for a programmer | The terminal report was pasted into the chat | See below | See below |
| 6. "What Harnessify built", `BUILD_COMPLETE.md` left behind | The old name in texts; the marker was never moved | Both in the project | "KStack" in texts a person sees; the marker is kept in `runs/<id>/` |

## What would now start a phase (`src/premortem/weigh.test.ts`)

- **Yes:** a traceback for a missing file (acceptance criterion), a wrong count for an ordinary file, a 4 GB file running out of memory, the program overwriting its input, a file name run as a shell command, data loss even where the plan mentions it, a reply that does not weigh the finding.
- **No, one line in the summary:** closed standard error (with and without the new labels), a full disk device, a UTF-16 file, a traceback for a folder, a typing error in the help, a criterion broken only in a strange setup.
- **No, an accepted limit:** words joined by dashes, which the plan allows.

The likelihood and harm are the second AI's judgement; the rule on top of them is code. Only `2>&-` comes from the real build, the other cases are made up.

## The final message, same case, real `acp` process, fake AI tools

Before (code of `main`, shortened where marked):

```
FINISHED, TESTS NOT VERIFIED (run 277ea330-...)
Tests: NOT verified (no test result was recorded for this run). Do not treat this build as tested; ...
PRD: runs/277ea330-.../baby-prd.md (sha256 5d79e6b85dcd...)
[7 more lines of this kind]
Build: finished after 3 phase(s) (D3_BUILD_COMPLETE_PRESENT)
Warnings:
  - phase 1: chat log: credential-shaped content detected in phase 1 turn 0 (executor/codex-cli, response entry). ...
  [8 more of these, 2 lines on added fix stages, 1 on the limit]
  - Pre-mortem finding still open: when a script closes standard error the tool exits 120 instead of 1
  [the same line twice more, 1 on the application check]
```

After, in full:

```
## Finished

Built: A small command-line tool that counts words in text files. It is in `/tmp/kstack-acp-repo-5HK0VA`.

To try it, open a terminal in that folder and run (the example from its README):

    python3 wordcount.py notes.txt

Its tests passed: KStack ran them itself on the finished files.

**What needs your attention:**
- Nobody tried the finished project against what you asked for: that check is switched off.

Everything else is in `runs/74629f4a-.../summary.md`, and the details for an engineer are in `.osa/runs/74629f4a-.../details.txt`.
```

The attention line is there because this test switches that check off. With a test file that holds no test, the tests line reads: "**KStack cannot say that its tests pass** (the test command ran, but its output shows no test that ran), so do not treat it as tested." With a failing test the build stops and says that the tests did not pass.

## Tests

Full suite on the last code commit, `93626c4`, Linux, Node 22, in two halves, as printed:

```
# tests 2230  # pass 2197  # fail 0  # cancelled 0  # skipped 33
# tests 1931  # pass 1918  # fail 0  # cancelled 0  # skipped 13
```

Online jobs of that commit: all green (Node 22).

```
ubuntu   1/1  # tests 4161  # pass 4117  # fail 0  # skipped 44
windows  1/3  # tests 1545  # pass 1530  # fail 0  # skipped 15
windows  2/3  # tests 1310  # pass 1279  # fail 0  # skipped 31
windows  3/3  # tests 1333  # pass 1326  # fail 0  # skipped 7
```

The skipped tests need another system, a program or a live service that is not there.

Trying the rule against real runners found wrong readings that made-up output had hidden: go with every test skipped was a pass; pytest and go in a project without tests were a failure; a test-free file in a folder with a space in its name was a pass in node. A pass made while an edit was unsaved could also stand after the edit was gone. All are repaired.

## Decided

- A runner whose output KStack cannot read gives "cannot say", not "passed". This also holds for a project's own script that prints no summary.
- A pass is reused at the end only if this session made it, on a folder with no unsaved changes and the same code. Otherwise the tests run once more. A flaky result stays flaky.
- A pass reported by GitHub Actions is not called a pass, because KStack did not run it.
- The spec may name only unittest, pytest, `node --test`, `go test ./...` or `cargo test`, in a plain form.
- Prompts and records that only AI tools read keep the old name, as do commands, files and folders.
- The recorded baseline of the sequential build was recorded again; only wording, layout, the marker's place and the tests answer changed.

## Not tried

- No real AI tool was started, so how well a real one names the command or judges likelihood is not known.
- jest, vitest, mocha, bun, deno, maven, dotnet, rspec, phpunit and minitest are read from known output formats, not from real runs.
- An npm `pretest` script added during the build is not noticed.
- A program that prints a false test summary would be believed.
- macOS and Node 24 are not part of the online jobs of a branch without a pull request.
