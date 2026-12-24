# Dead weight removal: independent review

Reviewed: `chore/remove-dead-weight` at `5eb15d5`, against `main` at `729d347`. The list is table 4.1 of `docs/osa/WHOLE_REPO_REVIEW.md` (branch `review/whole-repo`).
Scripts: `review/dead-weight/`. No real model or paid API was called, and the reviewed branch was not changed.

## Summary

The clean-up is safe to merge. Nothing that the product, the tests, the benchmarks, CI or the build uses was removed, and nothing outside the list was removed.
Old config files still load with a warning, and runs saved by the old code can be read, approved and carried on by the new code.
CI on the last commit is green on every shard. The one Windows failure before it is an old race in code this branch does not touch; I reproduced its exact error on `main`.

Two things should be put right, and neither blocks the merge:

1. Two of the removed token-cap tests were the only tests of a safety check that **stays**: a turn that waited for its slot is refused if the cap was reached meanwhile. A ready test is in `review/dead-weight/after-slot-cap.patch`.
2. The report says `evals/redteam/live-result.json` has "no reference". That is wrong: the archived test report cites it as its evidence. It is still in git history.

Merge order: `fix/token-cap`, `fix/swarm-finish`, `feat/acp`, then this branch. There are two small conflicts; both have a clear answer (section 8).

## Findings

| # | Finding | Status | Weight |
|---|---|---|---|
| F1 | The cap check after a slot is granted has no test left | CONFIRMED | IMPORTANT |
| F2 | A deleted result file is the cited evidence of the only recorded live red-team run | CONFIRMED | IMPORTANT |
| F3 | "9 of 17" in the archived test report can now be checked only from git history | CONFIRMED | MINOR |
| F4 | Four kept documents still point at removed or moved code | CONFIRMED | MINOR |
| F5 | The warning names the wrong file when the old key is in the user-level config | CONFIRMED | MINOR |
| F6 | Small leftovers of the removed code | CONFIRMED | MINOR |
| F7 | An old unmerged branch, `feat/stop-leaving-files`, uses the removed `isProcessAlive` | CONFIRMED | MINOR |

There is no BLOCKER.

**F1. The cap check after the slot.** `src/dispatch/run-loop.ts:951-958` checks the cap a second time, once a turn has its provider slot. If the cap was reached while it waited, the turn is refused, gives the slot back as "not run", and is written to the ledger as `stopped` / `token_cap`.
The check is active in every capped run. I switched it off and ran the tests:

| Code | Result with the check switched off |
|---|---|
| `729d347` | 2 tests fail: "the token cap is one total for the parts…" and "four parts on one provider…" |
| `5eb15d5` | nothing fails, in the 15 test files that cover the cap or the run loop |
| `5eb15d5` with `after-slot-cap.patch` | the new test fails, as it should; with the check on, it passes |

Reproduce: `bash review/dead-weight/mutation-after-slot-cap.sh <scratch checkout>`.
Why it does not block: the check itself is unchanged, and I found nothing in today's one-part-at-a-time runs that adds usage while a turn waits for its slot. It would matter as soon as capped runs work in parallel.
Fix: `git apply review/dead-weight/after-slot-cap.patch` (one test in `run-loop-token-cap.test.ts`; it also applies after all four merges).

**F2. The live red-team result.** `docs/osa/archive/TEST_REPORT.md:142` names `evals/redteam/live-result.json` as the source of its numbers (0 canary hits, 5 injection events, 9 planted instructions, strict verdict FAIL, refined verdict PASS). The run used real models, so it cannot simply be repeated.
Reproduce: `python3 -I review/dead-weight/deleted-numbers.py .`
Fix: restore the file (`git checkout 729d347 -- evals/redteam/live-result.json`, about 75 lines), or add the commit to line 142 as was done in `COST_ESTIMATE.md`.

**F3. "9 of 17".** `TEST_REPORT.md:348` says 9 of 17 confident-wrong answers had a test file as top hit. That comes from the per-question rows of `final-default.json` (also in `baseline-1`, `baseline-2` and `tuning-1`), which no kept file holds. Same script. One line saying where the raw files are (`729d347`) is enough.

**F4. Stale pointers.** `docs/osa/CONFLICTS.md:178` (`src/agents/spec.ts`) and `:633` ("reversible by restoring `lockBabyPrd`"), `docs/osa/spec-discussion-v2.md:250` (`agents/spec.ts:76`), `docs/modernization_log.md:353` (`conformance.ts`), and `TEST_REPORT.md:240` (`src/code-index/eval-score.ts`). All are history or design notes.

**F5. Wrong file name in the warning.** With the keys only in the user-level file, the warning still starts with `osa.config.json:`. The older `notify` warning does the same. `src/util/config-file.ts:191-192`.

**F6. Leftovers.** Three always-false `inner.capReached()` checks in `src/dispatch/parts-swarm.ts:305, 338, 373` (the report says so); the "cancelled" and "refused" results of the automatic lock, which it can no longer give; a line of stray spaces where `tokens:` was cut from three test fixtures (`parallel-phase`, `parallel-phase-no-progress`, `seam-check-deterministic`).

**F7. An old branch.** `feat/stop-leaving-files` (2 December, not merged) calls `isProcessAlive` in `src/osa/run-files.ts:576, 579`. If it is ever revived, use `processLivenessVerdict(pid) !== "dead"`.

## The eight checks

**1. Was anything used removed? No.** I searched every removed name and path in source, tests, `bench/`, `evals/`, `scripts/`, workflows, `package.json` and docs, and in the other remote branches, and read every dynamic `import()` and directory read. None builds a removed name at run time.
Everything removed is on the list. The items the report kept (YAML reader, `parseIntakeReply`, `riskNoteLines`, `premortemNotes`, `listProjects`, `isPidAlive`) are used as it says.

**2. Tests.** 15 removed, 5 renamed, 2 added: the report's count is right.

| Test | Verdict |
|---|---|
| `--yes with a risky assumption -> stops at the lock…` | Fine. The same rule is tested on the gate that runs (`runGate … acceptRisky=false`) and through the pipeline (exit 19). |
| `--yes with zero risky assumptions auto-locks…` | Fine. `runGate … no risky assumptions`; the setting is gone. |
| `Cancel returns a cancelled outcome (exit 22)…` | Fine. Gate cancel and pipeline exit 22 are tested. |
| `Edit re-opens the file…`, `a malformed edit…`, `Edit flow…` | Fine. The product has no edit step. |
| `isProcessAlive is true for the current process…`, `isProcessAlive fails safe…` | Fine. The run lock calls `processLivenessVerdict` directly. Its test covers alive, dead, EPERM and unknown errors, and "an indeterminate liveness probe refuses the reclaim" covers the lock itself. |
| two `otherExecutorProvider…` tests | Fine. The function had no caller. |
| `the token cap is one total for the parts…` | **Lost something: F1.** The queue order it also checked is in the scheduler's tests. |
| `four parts on one provider with a limit of one…` | **Lost something: F1**, including the `stopped` / `token_cap` ledger entry. |
| `a run whose total stays under the cap…`, `without a token cap, parts report…` | Fine. They tested only the removed report. |
| `token cap: a failure that reached the cap is not retried…` | Fine. It tested a check that is always false for parts (F6). |

| Renamed test | Verdict |
|---|---|
| automatic lock (was "interactive Lock") | Hash, record, event and exit code still checked. |
| three agents ON by default; red team OFF by default | Only the checks on the removed table went. |
| terminal output is redacted | Same secrets and ids, now through the gate that is used. |
| `--from-spec` is not a flag | Still refused with exit 2. |

The tamper tests of the locked plan keep every assertion; they now lock with the function the product uses, which is better. Two part-resume tests now make their own capped scheduler, with unchanged assertions.

**3. Deleted result files.** F2 and F3. The rest is covered: all 200 rows of `answer-1.json` and of `answer-2.json` are identical in the kept `.cache.json` files, the summary tables are in the kept `.md` files, `CBM_NOTES.md` relies on the kept `answer-3.json`, and `COST_ESTIMATE.md` says where to find the run folders.
`estimate.ts --scan` never read the tracked `runs/`; it scans three fixed folders on the owner's computer.

**4. Old config and old runs: yes, CONFIRMED.** Reproduce: `node review/dead-weight/old-config-and-resume.mjs <main checkout> <this checkout>` (fake model, separate processes).

| Way in | Result |
|---|---|
| terminal pipeline, both removed keys set | finishes, both warnings |
| whole MCP run | finishes; both warnings in the plan and in the final report |
| run saved at the approval gate by the **old** code, approved by the new | finishes, both warnings |
| build lost in phase 2 under the **old** code, carried on by the new | only phase 2 is redone; finishes, both warnings |

`harnessify resume` uses the same function as the MCP carry-on (read in the code, not run separately). `features`, `index` and `search` load the old keys and exit 0 without showing the warning; they never showed config warnings.

**5. Is the swarm's cap code unreachable? Yes, CONFIRMED by reading every caller.** `runParts` has one production caller, `src/osa/parallel-phase.ts:331`, which passes no cap; `pipeline.ts:2339` strips it, and `decideParallel` refuses parts on a capped run.
`bench/` and `evals/sw5/` go through the pipeline and never set a cap. `fix/token-cap`, `fix/swarm-finish`, `feat/acp`, `feat/swarm-waves`, `bench/versus` and `bench/unstated` add no other caller. `fix/token-cap` counts the cap per run and leaves the swarm alone.

**6. Moves, package, build, type checks.** The helpers are byte-identical after renaming; the scorer changed only its import paths. The package loses exactly four files: `conformance.js`, `fixtures.js`, `eval-score.js` and `agents/spec.js` (258 to 254 files).
The build works. Clean: `tsconfig.json`, `bench/tsconfig.json`, `evals/sw5/tsconfig.json`, `tsconfig.build.json`, and the build config with `--noUnusedLocals`. There are four config files; I took that last one as the fifth check. Test manifest: 341 files, ok.

**7. CI: an old race, CONFIRMED.**

- The last commit, `5eb15d5`, is green on all shards, including Windows shard 1 (run 51670357140). Its code is the same as that of `7cbd273`, which failed (run 51668423881).
- The error was `short read while indexing …/live-turns.json`, from `git add -A`. When a turn ends, its last write of that file is not waited for. On Windows a rename over an open file can fail, and the writer then rewrites the file in place (`src/dispatch/live-turn.ts:97-100`) while git reads it.
- That writer, `git.ts`, `turn.ts`, `run-loop.ts` and the test file are byte-identical on `main` and here.
- `node review/dead-weight/live-turns-race.mjs <main checkout>` gives the same error text with `main`'s own writer: 49 times in 3,814 `git add` runs. The failed rename is simulated, since I had no Windows machine.
- The same test also failed on `review/whole-repo` (`714835c`, source identical to `main`), but with a different message (`1 !== 2`). Among 147 logs of failed CI jobs from December, this exact error appears only once, so it is rare.

**8. Trial merges.** Section below.

## 8. Merges and order

Heads used: `fix/token-cap` `3c9d3da`, `fix/swarm-finish` `105ca1b`, `feat/acp` `86c1481`. `fix/swarm-finish` moved twice during this review. Reproduce: `review/dead-weight/merges.sh`.

| Conflict | Between | Answer |
|---|---|---|
| `scripts/test-tiers.json` | `feat/acp` and `fix/swarm-finish` (not this branch) | keep the entries of both sides |
| `src/dispatch/parts-limits.test.ts` | `fix/swarm-finish` and this branch | take this branch's side: the reworked test is for the removed code |

Both orders give the same two conflicts and, resolved this way, exactly the same final tree. All type checks pass on it, the manifest is ok, and 458 tests that touch the merged areas pass (run one commit earlier on `fix/swarm-finish`; `105ca1b` only adds a document). I did not run the full suite on the merged tree.

**Recommended order: `fix/token-cap`, `fix/swarm-finish`, `feat/acp`, then this branch.** The three open branches then need no change because of the clean-up, and this branch settles its one conflict once. When taking this branch's side, add `after-slot-cap.patch`: it keeps the part of the reworked test that still matters, without its timing.
`feat/swarm-waves` conflicts with this branch only in `test-tiers.json`, and type-checks after merging.

## Test run

Full suite once, Linux, Node 22, after `npm run build`: **3,678 tests, 3,639 pass, 1 fail, 38 skipped**, as the report says. The failure, "a spinning grandchild is killed with the turn's process group…", also fails on `729d347` in the same environment.
`evals/sw5`: 26 tests, the same 6 fail on `main` and here.

## Older faults (do not block)

- `git add -A` stages `.osa/` and then unstages it, so it can trip over live files (check 7). Leaving `.osa/` out of the `add`, or waiting for the last live write, would end the race. IMPORTANT, CONFIRMED.
- Six `evals/sw5` tests fail on `main`, and nothing in CI runs them. IMPORTANT, CONFIRMED.
- The process-group test fails in this Linux environment on `main` too; it passes in CI. MINOR, CONFIRMED.
- Nothing type-checks most of `scripts/`. MINOR, CONFIRMED.

MERGE VERDICT: YES
