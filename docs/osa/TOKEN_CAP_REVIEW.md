# Review of the token cap fix

Branch `fix/token-cap` at `3c9d3da`, against `main` at `729d347`. Scripts: `review/token-cap/` (its README says how to run them). Fake providers only;
no real model or paid API was called. The reviewed branch was not changed.

## Summary in plain words

- **Both faults are fixed.** Plan, spec, build and every resume now share one budget. A build whose final check the cap stopped is no longer called ok.
- **The counting is right.** In every single-process case I tried, the saved total equalled my own count of the fake providers' calls, to the token.
- **One thing must change before merging: a message that is not true.** When the cap is reached during research or spec, KStack says "raise the cap and
  run it again to carry on". That run cannot be carried on. The message is also on `main`, but the shared budget makes people meet it more often.
- **Four more things are worth fixing soon**, none of them a reason to wait: a finished run no longer says its pre-mortem was skipped; a cap
  changed while a run waits for approval is ignored; two processes on one run can each spend what is left; and two processes can lose part of the count.
- Without a cap, a run behaves as before. The only difference I found is the saved file.
- GitHub Actions is red for this commit, because of an old unreliable Windows test this branch does not touch.

## Findings

### BLOCKER

**R-1. The message after a cap stop in research or spec is false. CONFIRMED** (`06-spec-stop.ts`, `09-terminal-spec-stop.ts`)

The text is in `src/osa/text-cap.ts:25`: "Raise or remove providers.maxRunTokens and run it again to carry on."

- Over MCP, with the cap raised, `osa_spec` answers "was already decided or is already running" and `osa_build` answers "No spec is waiting".
- In the terminal the same report says both "run it again to carry on" and "this stage left nothing to carry on from". `harnessify resume` refuses.
- The only way on is a new run, which pays for the plan, research and spec again.
- `docs/osa/DEFAULT_CHANGES.md` (the entry before the new one) makes the same promise: "Run the same run again … that stage is redone from its start."

How bad: the tokens spent so far are lost, up to the whole cap, but no code is lost, because nothing has been built.

Worse than on `main`? The dead end and the wording are the same there, but it is easier to reach now. With a cap of 60,000, a plan of about 26,000 and
a spec stage of about 56,000, `main` reaches the approval gate; this branch stops for good in the spec stage. One case is better: when the **plan alone** passes the
cap, `osa_spec` now refuses before changing anything, and works once the cap is raised.

The dead end itself need not block; the false message should. Smallest change: for a stop before the build, say that this run cannot be carried on and that a new
run is needed with a higher cap, and correct the sentence in `DEFAULT_CHANGES.md`. A real fix looks small too: with `mcp-result.json` deleted by hand, `osa_spec`
carried the same run on to the gate, and repeated none of the research topics that had finished. Only the recorded stop blocks it.

### IMPORTANT (do not block)

**R-2. A finished run does not say that its pre-mortem was skipped. CONFIRMED** (`05-final-check.ts`)

The pre-mortem is on by default. If the last turn reaches the cap, the first session warns that the pre-mortem was not run. After the cap is raised, the
resume runs the final check and ends ok, "done", and neither its report nor the new summary mentions the pre-mortem. On `main` the one report that said ok also carried
the warning. The author's report admits that it is not run, not that the final result is silent. Fix: repeat the warning on the resume, or run the pre-mortem then.

**R-3. A cap changed while the run waits at the approval gate is ignored. CONFIRMED** (`08-gate-and-save.ts`); same on `main`

This is the normal MCP path (`osa_spec`, then `osa_build` in the same server). The waiting job keeps the cap it started with.

- Lowered to 5,000 with 12,723 already used: `osa_build` started, and the run went on to 57,394.
- Raised from 14,000 to 50,000,000: the build still stopped, "the token cap of 14000 was reached". It can then be resumed.

So "`osa_spec` and `osa_build` refuse a run that is over its cap" holds only after a server restart or for a stopped run; the new check at `mcp/tools/osa.ts:1123`
is not on the live-gate path. Changed seats are already refused at that point; the cap could be handled the same way.

**R-4. Two processes on one run can each spend what is left. CONFIRMED** (`03-two-processes.ts`; depends on timing)

Each session reads the earlier total once, at its start. Two at the same moment used 16,969 to 16,983 tokens under a cap of 9,000. The build has a lock; plan, research and spec have none.
`main` has no protection here either. The author's report mentions only a lost update, and the README says "one ceiling" without this limit.

**R-5. Two processes can drop part of the saved total. CONFIRMED** (`03-two-processes.ts`)

The file is read, changed and replaced with no lock. With two processes saving 150 times each as fast as they can, 1 to 3 of 6 rounds ended with too small a total. Real calls are
far apart, so this will be rare. The author's report admits it.

### MINOR

| Id | Status | Finding |
|---|---|---|
| R-6 | CONFIRMED (`04-files.ts`) | A file from a newer KStack (another version number, or one extra field) is treated as damaged. That is safe, but the message says "not a valid totals file" and offers deletion, which resets the count. It should say the file is from a newer version. |
| R-7 | CONFIRMED (`02-kill.ts write`) | A kill during a save can leave a `token-totals.json.*.tmp` file (15 to 21 in 39 kills aimed at the write). Nothing removes them. |
| R-8 | CONFIRMED (`05-final-check.ts`) | `harnessify resume` of a run started in the terminal says the interrupted phase "is folded back and redone", although only the final check runs. The new correct sentence is used only for runs with an MCP result file. |
| R-9 | CONFIRMED | `README.md:447` explains exit 11 only as "a turn's hand-over said blocked or halted". It now also means the cap, including a finished build that was not checked. |
| R-10 | CONFIRMED (`05-final-check.ts`) | When the stage summary after the build is refused, the warnings say "The run stopped before the call step14-summary-1", although the run went on. Same on `main`; same text as R-1. |
| R-11 | SUSPECTED (read only) | Provider probes are counted, but saved only once saving is switched on (`pipeline.ts:1107`). A session that fails before that (no git commit, no terminal) loses them. |

## The nine checks

**1. Are the faults fixed, and do the tests prove it?** Yes. My own scripts fail on `main` and pass here:

| | `main` | this branch |
|---|---|---|
| Spec session after a plan that used up the cap | 9 calls made | 0 calls, exit 11 |
| Build cancelled and resumed under a cap of 60,000 | 134,912 used, still going after 15 sessions | stopped at 65,051 |
| Last turn reaches the cap | ok, exit 0, "done" | not ok, exit 11, "verify" |

I ran all 14 new tests on the old code, including those the report says were not: 13 fail. The one that passes (cap reached in mid-build) is the guard the
report names. Eight of the 13 fail only because `token-totals.json` does not exist yet, so there they do not show the wrong behaviour itself. The table above does.

**2. Can a run pass its cap?** In one process, only by the calls already in progress.

- Eight sessions with cancels: 65,051 used under 60,000, less than one call over (the largest was 8,953).
- Calls in parallel: up to three were in progress together, and all three may finish past the cap.
- `kill -9`: 39 kills inside the write and 47 spread over 12 runs. The file was never half written, and the loss stayed within the calls in progress. Each kill can
  lose them again, and a build turn can be large. The report says so. (7 of the 12 runs did not finish, for reasons that are not the cap: a limit of the fake builder, and O-1.)
- Raised, then lowered: followed at the next session, except R-3. Several processes: R-4.

**3. Counted twice or lost?** Neither, in one process. Plan, spec and build: 28,285 saved, 28,285 counted by me. Also equal after cancels, resumes, parallel calls,
a text call that throws and a turn that throws. The fakes print plain text, so this does not test reading real Claude or Codex transcripts.

**4. The file.** Empty, cut off, not JSON, negative, another run's, a folder in its place, or newer: with a cap nothing starts; without one the run works, warns and leaves the file alone.
Missing (an old run): counts from zero. Damaged during a session: restored, with the earlier sessions kept. A save that fails: the run goes on with a warning.
A read-only run folder stops the run at another file first (`prd.lock.json`), cap or no cap, with a plain permission error; the old total stays intact.

**5. The final check.** Always not ok in the cases tried: cap reached before the check, by the stage summary, or inside the check. A check that ran and
failed keeps its own exit code 24, and one that passed while reaching the cap is ok. A higher cap runs the missing check and finishes, through the pipeline, MCP and `harnessify resume`.
Exit 11 already means "the run halted, the work is kept, resume it", which fits; stage "verify" tells it apart. I see no harm to a caller, only R-9.

**6. A cap reached in plan or spec.** See R-1.

**7. No cap.** Same calls, commits, files in commits, events, warnings and report fields as `main` (`07-no-cap-parity.ts`, traces compared). The one difference is `token-totals.json`, which now
exists from the first call. It is untracked, beside `events.jsonl`, and no commit contains it. One save takes about 1.5 ms, or 3 ms with 200 earlier sessions. The suite's recorded baselines pass.

**8. The usage lines.** Right, and equal to the saved total. The report says "about" and "an estimate"; `status` says "about". `status --json` and the MCP report give bare numbers (`tokens: {used, cap}`).
`osa_status` shows no usage while a run is working; `harnessify status` does.

**9. Trial merges** (scratch copies, not pushed)

| Branch | Conflicts with this branch | After the merge |
|---|---|---|
| `fix/swarm-finish` (`1a6ec11`) | none | types clean, 21 of 21 cap tests pass |
| `feat/acp` (`86c1481`) | none | types clean once its new package is installed, 21 of 21 cap tests and all 35 ACP and token tests pass |
| `chore/remove-dead-weight` (`5eb15d5`) | none | types clean, 21 of 21 cap tests pass |

Merging `fix/swarm-finish` and `feat/acp` **with each other** conflicts in `scripts/test-tiers.json`. That happens without this branch too.
I did not try all four together past that point, and did not run the full suite on the merged copies.

## Type checks, suite and GitHub Actions

- `npm run typecheck`: clean.
- Full suite, once, after `npm run build`: 3,705 tests, 3,666 passed, 38 skipped, **1 failed**: the process-group test in `src/dispatch/no-progress-stop.test.ts`. It fails on `main` here too.
- GitHub Actions for `3c9d3da` (run 51669020318): **failed**. Linux and two of three Windows parts passed. The third failed one test in `src/dispatch/parts-limits.test.ts:430`
  ("the token cap is one total for the parts", 3 turns instead of 4). Despite its name this is not the new code: the branch changes nothing in `src/dispatch`, the same test failed today on
  `fix/swarm-finish`, and `docs/osa/FLAKY_TESTS_2026-12-23.md` already lists it. I did not re-run the job. The full test run on macOS and Node 24 happens only on a pull request, so it has not happened yet.

## Older faults (do not block)

- **O-1. IMPORTANT, CONFIRMED on `main` too** (`02-kill.ts runs`). Some killed builds cannot be resumed: "BUILD_COMPLETE.md already exists" (exit 17), again on every try. I did not find the cause.
- R-3, R-4 and R-10 behave the same on `main`, as does the dead end behind R-1.
- Resuming the unchecked build adds a second summary commit (B-7, known).
- The two unreliable or failing tests named above.

## What must change

1. The message for a cap stop before the build (`src/osa/text-cap.ts:25`) must not promise that the run can be carried on, unless that is made to work; the same sentence in `docs/osa/DEFAULT_CHANGES.md` must follow.

MERGE VERDICT: NO
