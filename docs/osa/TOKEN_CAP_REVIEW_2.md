# Second review of the token cap fix

Branch `fix/token-cap`, code commit `c378ced`, against `3c9d3da` (reviewed before) and `main`. Scripts: `review/token-cap-2/` (its README says how to run them).
Only fake AI tools were used; nothing was spent. The reviewed branch was not changed.

## Summary in plain words

- **It can be merged.** The fault that blocked it is fixed: a run stopped by the spending limit during research or the spec can now be carried on, from your AI tool
  and from a terminal. The plan and the finished research are kept, and what was already spent still counts.
- **Nobody can skip your approval.** In every case I tried, nothing was built without a yes to the spec. Cancelled, failed, approved or finished runs are not mistaken for a run stopped by the limit.
- **A limit you change while a run waits for your approval is now followed.**
- **One weak spot should be fixed soon.** If you make a typing mistake in `osa.config.json` while raising the limit and then carry on, that attempt uses up the
  chance: after you correct the mistake, the same command refuses. The tokens spent so far can be lost. No code is lost. Before this change such a run was always lost, so merging makes nothing worse.
- **Do not carry on the same run from a terminal and from your AI tool.** They do not see each other, and both would spend.
- A run without a limit behaves as before. The red online check was an unreliable Windows timing test, not this change.

## Findings

No blockers.

### IMPORTANT (do not block)

**N-1. A failed start uses up the carry-on. CONFIRMED, new on this path** (`12-config-typo.ts`, `20-real-cli.ts`)

The message says to edit `osa.config.json`. If that edit leaves the file unreadable (a trailing comma, the number in quotes, a misspelt key), `tokenCapRefusal` returns null, because it cannot
read a cap. The record of the stop is then moved aside, the job fails on the config, and the new record is an ordinary failure.

| Carried on with | After the mistake is corrected |
|---|---|
| `osa_spec` | `osa_spec` ("already decided") and `harnessify resume` ("never started its build") both refuse. Only a new run is left. |
| `harnessify resume` | `harnessify resume` refuses; `osa_spec` still works. |

Any other failure during the carry-on ends it the same way: with the real command when no AI tool could be started, and over MCP when the fake AI tool failed half-way (`24-by-hand.ts`). So the claim "with the cap not raised, both refuse before changing anything" is
not true when the config cannot be read. The report mentions the general limit for the terminal, but not for `osa_spec`, and not that a typing mistake is enough.

Why it does not block: on `3c9d3da` every such run was lost, and a cancelled run carried on with a broken config is lost there in the same way (`22-failed-carry-on.ts`). Smallest fix: in
`osa_spec` and `resumeAfterCap`, refuse when the config cannot be read, before the record is moved. Better: put the record back when the job ends before its first model call.
By hand, once the config is right, renaming `mcp-result.capped.json` back to `mcp-result.json` brings the run back (tried).

**N-2. Two processes can carry the same run on at once. CONFIRMED, new** (`16-two-at-once.ts`; depends on timing)

For a run stopped over MCP, `resumeAfterCap` ignores the answer of `archiveResult` (`control.ts`: `if (fromMcp) await mcp.archiveResult(...)`), so the process that lost the race goes on too.

| Started at the same moment | Both worked |
|---|---|
| `resume` + `resume`, run stopped over MCP | 4 of 5 |
| `osa_spec` + `resume`, run stopped over MCP | 1 of 5 |
| `osa_spec` + `osa_spec` | 0 of 5 |
| `resume` + `resume`, run stopped in a terminal | 0 of 5 |

Both then spend, each up to what is left (R-4, known). Fix: refuse when `archiveResult` returns false.

**N-3. The MCP tools do not see a carry-on in a terminal. CONFIRMED; old for terminal runs, new for runs started over MCP** (`11`, `16`, `17`, `18`)

- While `harnessify resume` works, `osa_status` calls the run "interrupted" and `osa_spec` starts a second session: 5 of 5, no race needed. The author's report warns only about the other direction.
- After it has **finished**, `osa_status` still says "interrupted". Following its advice (`osa_build`) is harmless: only the final step runs. `osa_spec` instead goes to the approval gate again, and a yes starts another build turn.
- With a yes in both, one of two trials ran two builds in one repository, and both ended with an error. In the other trial one was refused and the other finished.

The cause is old: these tools never read `cli-result.json` or `cli-run.json`. On `3c9d3da` a plain terminal run looks the same to them. New is that a run started over MCP can now get there, by a command its own message names.

### MINOR

| Id | Status | Finding |
|---|---|---|
| N-4 | CONFIRMED, new (`14`) | A config that cannot be read when `osa_build` is called leaves the earlier cap in place, as documented, but nothing tells the person. Someone who meant to lower the cap is not warned. |
| N-5 | CONFIRMED (`15`), old rule | If the terminal carry-on is killed, also at the approval question, `harnessify resume` says the run "is running" and will not take it. `osa_spec` carries it on; nothing is lost. |
| N-6 | CONFIRMED with a hand-made file (`11`) | A cancel request that came too late stays in the run folder. The next `harnessify resume` is then cancelled at once, and the run cannot be resumed there again. |
| N-7 | CONFIRMED (`13`), old rule | A plan file edited after the stop is locked again and used without a word that it changed, by both ways. The gate shows the edited plan and asks, so approval is not skipped. |
| N-8 | CONFIRMED (`10`), new | With a damaged event log, `harnessify resume` refuses but gives a wrong reason ("already being carried on"). |

## The checks

**1. Carrying on (R-1): fixed.**

- Works with `osa_spec` and `harnessify resume`, after a stop in the spec, in research, and after a stage that threw. A second stop can be carried on again. In the runs compared, the saved total equalled the fakes' own count.
- Cap unchanged, lowered or exactly equal to what was used: both refuse, the records stay the same and no call is made. For the real command: also without a terminal.
- Not taken for a cap stop: cancelled (`resume`; `osa_spec` could always carry a cancel on), failed by report or by error, build approved, a build turn recorded, a phase finished, finished ok, declined at the gate, event log missing.
- Approval: `osa_build` still needs the right spec hash. The real question in a pseudo-terminal builds on "y", and not on "n" or Enter.
- Edited files: a changed or missing plan record is refused by `osa_spec`; a missing one also by `resume`, before any change. A missing or damaged plan file stops the run without building, and uses up the carry-on as in N-1. A tracked, edited `osa.config.json` and uncommitted source edits do no harm.
- `kill -9` at six points: nothing was built, no token of a finished call was missing, and `osa_spec` carried every one to the gate.
- Messages: the two ways named are true, and the old false sentence is gone. Not true: N-3 (`osa_status`), N-5, N-8, and the claim in N-1.
- What is paid again: the spec stage, and a few checks around the research. The finished topics are not repeated.

**2. The cap at `osa_build` (R-3): fixed.** Raised, lowered, added and removed are followed by the build turns themselves (`21`). Below or equal to what is used: refused, still waiting, and it builds once raised. Unreadable: N-4.

**3. The small ones.** R-2, R-6, R-9 and R-10 are fixed; the first review's scripts `04` and `05` now hold throughout, and the README text on exit 11 is right.

**4. No cap: as before.** The trace of a whole run (calls, commits, events, files, warnings) is identical on `3c9d3da` and `c378ced`.

**5. Tests.**

- On `3c9d3da`, 12 of the 13 new tests fail and the guard passes, as claimed. No existing check was removed or loosened.
- `npm run build` and `npm run typecheck`: clean. Test tiers: `manifest ok: 343 test files`.
- Full suite: 3,718 tests, 3,679 passed, 38 skipped, **1 failed**: the "spinning grandchild" test in `no-progress-stop.test.ts`. It fails on `main` here too.
- GitHub Actions, run 51679745170: **the author is right, CONFIRMED.** The only failed test is `no-progress-stop.test.ts:137`, on Windows part 3.
  - The next commit, `db60f27`, adds only the report. Its run 51681722939 is green, and the same test passed on the same Windows part. Same code, two results.
  - None of the source files that test loads was changed by this branch.
  - The reason it failed is only SUSPECTED. The test uses invented process ids from 9000 up; if the real process gets one of them, it fails with the same error at the same line (`23-pid-collision.sh`), and the
    time in the log fits. But Windows normally gives ids that are multiples of 4, which does not fit the id needed. A pause of up to 1.4 s did not make it fail.

**6. Trial merges** (scratch copies, not pushed). No conflicts, type checks clean, test tiers ok in all of them.

| Merged with | Tested at | Tests run | Failed | Head at the end |
|---|---|---|---|---|
| `main` | `cec6c7a` | 464 | 0 | `e470f2a`, only an old run's documents changed. Full suite there: 3,734 tests, 3,695 passed, 38 skipped, 1 failed (the same "spinning grandchild" test) |
| `fix/swarm-finish` | `39343a5` | 497 | 0 | `bee492f`, one report added |
| `feat/acp` | `85086cd` | 440 | 0 | `10ab89c`, one report added |
| `chore/remove-dead-weight` | `5eb15d5` | 696 (2 skipped) | 0 | unchanged |

The tests run are those the other branch changed, the cap tests, and those using the shared files. The newer heads were merged and type-checked again without conflicts.

## Not checked

- Real AI tools, and reading real transcripts for tokens. Windows and macOS, except through the GitHub logs. I did not re-run any GitHub job.
- The four branches merged all together, and the full suite on any merge except the one with `main`.
- R-4, R-5, R-7, R-8, R-11 and O-1 of the first review: the author left them open, and I did not test them again.

MERGE VERDICT: YES
