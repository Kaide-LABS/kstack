# Token cap: two fixes before merging

Branch `fix/token-cap`, on top of `3c9d3da`. Code commit: `c378ced`. Findings from `docs/osa/TOKEN_CAP_REVIEW.md` (branch `review/token-cap`).

## In plain words

- **The blocker is fixed, and the message is now true.** When the spending limit stops a run during research or the spec, you can raise the limit and carry
  the same run on. The plan and the research already finished are kept, and what was already spent still counts.
  - From your AI tool: run the spec step (`osa_spec`) again on the same run.
  - From a terminal: `harnessify resume <run-id>`. It stops to ask for your approval, so it needs a terminal you can type in.
  - If you have not raised the limit, both say so and change nothing.
- **A limit you change while a run waits for your approval is now used.** If the run has already spent more than the new limit, the build is refused and keeps
  waiting. Otherwise it builds under the new limit, whether you raised, lowered, added or removed it.
- **Three small things are also fixed:** a resumed run repeats that a safety check (the "pre-mortem") was skipped; a spending file from a newer version is no
  longer offered for deletion; the list of exit codes explains code 11 properly.
- **A run without a limit behaves as before.**
- Only fake AI tools were used. Nothing was spent.
- **The online checks (GitHub Actions) are red for the code commit**, because of one timing test on Windows in a part of the program this change does not
  touch. Details at the end.

## Findings

| Finding | What changed | Test that proves it | What is left |
|---|---|---|---|
| R-1 (blocker): a run stopped by the cap in research or spec could not be carried on | `osa_spec` accepts such a run (the old result is kept as `mcp-result.capped.json`). `harnessify resume` carries it to the approval gate (old result kept as `cli-result.capped.json`). The stop is recognised only if the plan was locked, the build was never approved, and it was not a cancel | `osa-token-cap.test.ts`: "...stopped in the spec stage is carried on...", "...research stage...", "a stop the cap caused by a stage that threw...", and the guard "a run that failed for another reason ... is not carried on". `token-cap-run.test.ts`: "a terminal run the cap stopped in the spec stage names `harnessify resume`..." | See "Limits of carrying on" |
| R-1: the false sentence | Removed from `text-cap.ts`; the stop before the build now names the two ways above. `DEFAULT_CHANGES.md` corrected and a new entry added; `README.md` updated | the same tests | nothing |
| R-10: the same words after the build | A refused call now only says that the call was not made | "a call the cap refused after the build does not say the run stopped..." | The line "stopped before the call" is gone; the build's own "stopped before turn N" is unchanged and true |
| R-3: a cap changed at the approval gate was ignored | `osa_build` reads the config at that moment, refuses if the run is over it, and otherwise the build runs under it | five tests in `osa-token-cap.test.ts`: raised, lowered, added, removed, lowered below what was used | A config that cannot be read at that moment leaves the earlier cap in place |
| R-2: a resumed run did not say its pre-mortem was skipped | A resumed build repeats it | "a finished run resumed after the cap still says its pre-mortem was skipped" | It is still not run afterwards |
| R-6: a newer totals file looked damaged | Said to be from a newer version; deletion is not offered | "a totals file from a newer version is said to be that..." | nothing |
| R-9: README on exit 11 | Now covers the cap | none (text only) | nothing |

Against `3c9d3da`, the 12 new tests of behaviour all failed and the one guard passed. Each passes now.

## Limits of carrying on

- **The terminal way needs an interactive terminal**, because it ends at the approval question. Without one it refuses and changes nothing.
- `--accept-risky` is not used on this path (you are asked instead). Options of the first command such as `--cbm` are not remembered.
- If the terminal carry-on is itself cancelled or fails for some other reason, `harnessify resume` will not take it up again, like any other such run.
- If your AI tool is carrying on a run that was started in a terminal, do not also run `harnessify resume` for it: until the tool's job ends, the terminal still
  shows the old stop and would start a second session.
- A run stopped **before this change** is recognised if it ended with a normal report (the spec stage case). One that ended with a thrown error (seen with the
  research stage) carries no mark and still needs a new run.
- A stop while the plan itself is being written needs a new run; there is no plan to keep.

## Open, not touched

| Id | Finding |
|---|---|
| R-4 | Two processes on one run can each spend what is left |
| R-5 | Two processes can drop part of the saved total |
| R-7 | A kill during a save can leave a `.tmp` file |
| R-8 | `harnessify resume` of an unchecked terminal build says a phase is redone, although only the check runs |
| R-11 | Probe tokens can be lost if a session fails very early |
| O-1 | Some killed builds cannot be resumed |

## Checks run

- `npm run build`, `npm run typecheck`: clean. `node scripts/test-tiers.mjs --check`: `manifest ok: 343 test files`.
- Full suite (`npm test`, Linux, node 22): 3,718 tests, 3,679 passed, 38 skipped, **1 failed**: the "spinning grandchild" test in `no-progress-stop.test.ts`,
  already recorded as failing on `main`.
- The review's scripts on the fixed code: `05` all hold; `06` and `09` now carry every stopped run on; `08` as written stops with exit 13, because it assumes
  `osa_build` always releases the waiting run, and the lowered-cap case now refuses and keeps it waiting. With only that assumption changed, all of `08` holds.

## GitHub Actions

Run 51679745170 for `c378ced`: **failed**.

- Passed: the test manifest, Linux, and Windows parts 1 and 2.
- Failed: Windows part 3, one test of 1,336 run in that part: `src/dispatch/no-progress-stop.test.ts:137`, "a command that starts or ends restarts the CPU window,
  but the churn window still stops a loop that only launches commands" (`undefined` where `child_activity` was expected). It is a timing test with real processes,
  and this branch changes nothing in `src/dispatch`. I have not shown that it is random: I did not re-run the job or repeat the test on Windows.
- The `parts-limits.test.ts` failure seen on `3c9d3da` did not occur in this run.
