# Review of `fix/swarm-gate` (code `9019538`) against `origin/main` (`682c94a`), 2026-12-26

**Blockers: none.** Tried on Linux, Node 22, with fake builders only; no paid call. The change touches no file under `src/`.

1. **Cause: true.** With only the four contract lines taken out of the check's spec, run 1 fails with "The spec has no '## Contract between parts' section". The free check fails on `175edb5` and on `origin/main`, and passes on the parent of `175edb5`.
2. **No check became milder.** The seven checks and the pass rule are the same as on main. The new contract text is true: no part of any task imports another part's file. I broke eight things in turn; each turned the check red, with a true reason:

| Broken | Red checks begin with | Reason printed |
|---|---|---|
| Splitting: always refused / says "in parts" but builds one after the other | `parallelUsed` / `bothPartsBuilt` | the pipeline's refusal / "the parts did not finish" |
| Joining: refused / part B dropped / both parts dropped | `combinedWithoutConflict` | the refusal / the files missing from the merge |
| Review: says no / skipped but reported as passed (two ways) | `reviewPassed` / `suiteGreen` | "did not pass" / "No reviewer left a hand-over record" |

3. **Free check: 3 of 3 passed**, each with 3 builds plus kill and resume, 12 to 13 s. No program, worktree or build folder stayed. One small settings file stays in the temp folder (`osa-claude-isolation`); it is reused, not added to, and is not new.
4. **New test: red as claimed** (contract removed; new refusal added; also review or joining broken). Six copies at once beside the full suite: all passed, slowest file 9 s, limit 300 s per test. The 1.5 s stall limit in the harness is not applied to fake builders, so a slow Windows machine cannot trip it. Windows online: passed; the build test took 35 s there.
5. **Private data: no keys, no prompt text found.** A planted AWS key and GitHub token were stored redacted. A planted home path was stored as written (Fix later, c).
6. **Ordinary person (finding).** Yes: building in parts is off by default, and besides the setting it needs one passed paid check (about 15 cents by the author's estimate, which I did not test) for that exact build, and again after every update that changes `src/`; until then KStack builds one part after the other and says why. The npm package holds only `dist`, not `evals/`, so someone who installs it that way cannot run the check at all and needs a copy of the repository.
7. **Tests.** Types (also `evals/sw5`), build and test list pass. Full suite in two halves side by side: 4269 tests, 0 failed, 46 skipped. `evals/sw5`: 28 of 28. Online run 51947758651 of `9019538`: green on Ubuntu and on all three Windows parts (Node 22). Joining with main: main is an ancestor, so there is no conflict and the result is the reviewed tree.

**Fix later** (none is new with this change, except c)
- a. The check also passes when the two parts are built one after the other in their own worktrees (I tried it: 3 of 3 and resume). It proves splitting, joining and review, not "at the same time". Compare the parts' start and end times.
- b. The check cannot be run from the npm package (point 6). Ship it, or let a release carry its own record.
- c. The reviewer's words are now copied into the local report (`evals/sw5/out`, ignored by git) and the terminal, with any folder path in them. Shorten paths under the home and temp folders before sharing a report.
- d. The `evals/sw5` tests, with kill and resume, still run in no online job, on Windows neither. The author says so too.
- e. `README.md` still says the swarm "has never been run with real providers"; `COST_ESTIMATE.md` now records one real, failed run.
- f. Main's own online run of `682c94a` is red: "a hostile text is read in a second or two" took 32 s on Windows, Node 24. This change does not touch it.

MERGE VERDICT: YES
