# The swarm's safety check: why it failed, and the repair (2026-12-26, branch `fix/swarm-gate`)

**Cause.** The pipeline builds in parts only if the spec has a section `## Contract between parts`, which says what the parts share. The check builds from a fixed spec of its own, and that spec had no such section. So the pipeline did the safe thing and built one part after the other. The pipeline was right; the check's spec was out of date.

**Since when.** Commit `175edb5` (2026-12-09): it fails the free check, its parent passes. Nobody noticed because `npm test` and the online tests run only `src/` and `bench/`. Five tests of the check in `evals/sw5` were red for 17 days, unread.

**Repair.** The fixed spec now states its contract (the parts share no code; who owns which file). No check became milder. A failed run now prints and records a reason for every failed check, with the pipeline's own reason and what the reviewer wrote. New test `bench/lib/swarm-still-used.test.ts` (2.5 s, in `npm test`) does the same build with fake builders. It turned red when I removed the contract, and when I added a new refusal to the pipeline.

| Free check | Before | After |
|---|---|---|
| Runs passed | 0 of 3 (stopped at run 1) | 3 of 3, three times in a row |
| Kill and resume | not reached | passed, three times in a row |

The check always uses 2 parts; its build also passes with `maxParts` 4. Comparison tasks with 3 and 4 parts passed too, without a kill.

**"Parts are not independent" in real use.** This repository holds 17 phase specs from 6 real runs. None has that line, and none could be built in parts: their writers were told to put in Part B what depends on Part A. In my reading 14 are dependent as written; 3 (`f920b7d5` phases 6 and 7, `e310d865` phase 2) could perhaps have been cut differently. How often the line is needless today cannot be measured here, and the spec of the real project is in neither repository. In the instruction (`src/dispatch/phase-shape.ts`) I found:
- It never asks for another cut before giving up.
- It pulls two ways: parts may share names through the contract, yet the line is allowed when "one part truly needs the other's code".
- Any stated reason is accepted unread.

*Proposal, not built:* ask first for one other cut that keeps code that calls each other in one part; say that a name the contract can describe is no reason; require the reason to name the file or function that prevents every cut. The safety rules stay. Fake builders cannot show how a model reacts to new words, so this needs a small real trial.

**Tests.** Types, build and test list pass. Full suite in two halves: 4269 tests, 0 failed, 46 skipped. The check's own tests: 28 of 28. Online: run 51947758651 on commit `9019538` (Ubuntu and Windows, Node 22: the fast tests and the slow ones this change touches) is green in all jobs, first attempt. macOS and Node 24 run only on a pull request or on main, so not here.

**Price of the real check.** `npm run build && node evals/sw5/gate.ts --real --yes-spend --install-gate`. The failed run cost 3.4 cents for 3 turns; a full check has 13, so **about 15 cents**. By tokens, `COST_ESTIMATE.md` gives 9 (low), 29 (expected) and 195 cents (high). Prices: `src/cost/prices.json` in harnessify; this repository has no price list.

**Known limits.**
- A pass with fake builders shows that the pipeline splits, combines, reviews and resumes. It does not show that a real model keeps to its part, reviews well, survives a real kill, or is faster. The real check was not run.
- A passed check does not split a project whose spec says its parts depend on each other.
- The record counts for one exact build: any change under `src/` needs a new check.
- Kill-and-resume is not in `npm test`; run `node --test evals/sw5/gate.test.ts` after changes to building in parts.
