# Two builders on the 17 real plans, one by one (2026-12-26)

Belongs to `TWO_BUILDERS_PLAN.md`. Nothing here was built or run. **Every cut and every "with two" time is a guess**; the "today" times are recorded unless marked.

## Where the times come from

No run left its own time records in the repository. The full git history did: every builder and reviewer turn ended in a commit. A turn's time is the gap from the commit before it to its own last commit, matched to the turn through `runs/*/step14/phase-N-handoff.md`. For `3e4f9eec` phase 2 the reviewer stopped and a person finished it.

Limits: a gap also holds short pauses, retries and test runs. In `e310d865` the review time holds KStack's own test runs (that suite took "about 28 minutes on a laptop", `DEFAULT_CHANGES.md`). **11 plans have clean gaps.** Six (marked †) were stopped and carried on, so part of their time is filled in:

| † Plan | What is filled in |
|---|---|
| `1d2e8c4f` 1 | Builder 1's gap is 132 min, far above the 30 min turn limit of that day. 22 used instead (same tool, phases 2 and 3). |
| `3e4f9eec` 3 | Builder 2 and the review share one commit (35.1 min). 10.7 used for the builder (middle of phases 1 and 2), the rest for the review. |
| `f920b7d5` 3 | Only the two sessions with a known start: 15.4 + 62.0 min. A 38 min turn that mostly checked is left out. |
| `f920b7d5` 4 | Builder 1 was stopped several times. 34.7 used (middle of phases 5 to 7). |
| `f1133892` 1 | Builder 2 never ran (40 assumed), nor was there a normal review (11.6 assumed, the middle of the 12 known reviews without a test run). |
| `a4537bc4` 1 | The 64.3 min after the builders hold a review and test runs that cannot be told apart. |

**Today** is not one builder but two, one after the other, then a review. "Two" replaces only the builders' time; the review stays whole.

**How "with two" is worked out.** The recorded minutes of each turn are shared out by the lines each piece changed (`git diff --numstat` per turn). Then: shared piece + the longer half + 2 min for joining + a meeting turn of a quarter of the time spent on tests that need both halves, at least 3 min. *Bad case:* building 25% slower, joining 4 min, the meeting 60% and at least 6 min.
**Extra tokens**, in turns of 133,000 (the middle recorded turn, `evals/sw5/COST_ESTIMATE.md`; today has 3 turns): reading twice 0.1, a base turn 0.5, a meeting turn 0.5. All guesses.

## The ways

**1 Side by side:** the halves share nothing. **2 Base first:** one builder makes a small shared piece, then two go on. **3 Side by side, then meet:** both start at once on a written agreement; the tests that need both halves run after joining, and one short turn repairs what they show.

## What each builder does

B1, B2 = builder 1, builder 2. In every way the review waits for both. "Meeting" lists the tests that wait for the joined code. A file in both recorded turns now has one owner.

| Plan | Way | B1: work and files | B2: work and files | Where they wait |
|---|---|---|---|---|
| `3e4f9eec` 1 | 2 | Base: `src/domain/intake.ts`, `fixtures.test.ts`. Then `src/osa/intake.ts`, `pipeline.ts`, their tests | `src/osa/baby-prd.ts` and its test | B2 waits for the base (about 4 min) |
| `3e4f9eec` 2 | 3 | Gate, lock, wiring: `spec-gate.ts`, `lock.ts`, `pipeline.ts`, tests | Summary and flags: `tldr.ts`, `cli/main.ts`, `terminal.ts`, `summary.ts`, tests | Meeting: gate tests through the pipeline |
| `3e4f9eec` 3 | 3 | All product code: `src/mcp/tools/osa.ts`, `pipeline.ts` | Tests from the written checks: `osa.test.ts`, `server.test.ts`, `surfaces.test.ts`; `CONFLICTS.md` | Meeting: nearly all of B2's tests |
| `1d2e8c4f` 1 † | 2 | Base: types in `run.ts`, `turn-limits.ts`. Then `exec.ts`, `process-tree.ts`, fake tools, tests | `activity.ts`, `failure-kind.ts`, `turn.ts`, `run-loop.ts`, settings, README, tests through a whole turn | B2 waits for the base; meeting: `turn-monitor`, `run-loop-monitor` |
| `1d2e8c4f` 2 | 2 | Base: `session.ts`, `session-support.ts`. Then `turn-ledger.ts`, `run-loop.ts`, `turn.ts` | Tool adapters, `activity.ts`, `exec.ts`, README, `session-ledger.test.ts` | B2 waits for the base (about 6 min); meeting: `session-ledger` |
| `1d2e8c4f` 3 | 3 | `turn-resume.ts`, `build-resume.ts`, `run-loop.ts`, `pipeline.ts`, tests | `resume-safety.ts`, `verify/git.ts`, `mcp/tools/osa.ts`, README, `turn-resume-e2e.test.ts` | Meeting: the end-to-end test |
| `f920b7d5` 1 | 3 | `measurements.ts` and test, `prompt.ts`, `run-loop.ts`, documents | `pipeline.ts`, `measurements-e2e.test.ts` | Meeting: the end-to-end test |
| `f920b7d5` 2 | 3 | `test-command.ts`, `test-runner.ts`, settings, `tldr.ts`, documents | `pipeline.ts`, `test-command-e2e.test.ts` | Meeting: the end-to-end test |
| `f920b7d5` 3 † | 3 | `src/dispatch` (`run-loop.ts`, `turn-resume.ts`, `prompt.ts`), `step14.ts`, `summary.ts`, documents | `suite-gate.ts`, `test-runner.ts`, `pipeline.ts`, `phase3-e2e.test.ts` | Meeting: the end-to-end test |
| `f920b7d5` 4 † | 3 | `criteria-map.ts`, `spec.ts`, `spec-mapping-check.ts`, `test-runner.ts`, `pipeline.ts`, documents | `src/dispatch`: `run-loop.ts`, `turn-resume.ts`, `spec-check-types.ts`, tests | Meeting: one end-to-end case |
| `f920b7d5` 5 | 2 | Base: the new level in `run.ts`, `driver.ts`, `intake.ts`, `osa-config.ts`. Then `process-level.ts`, `pipeline.ts`, tests | `plan.ts`, `run-loop.ts`, `light-risk-check.ts`, flags, research limits, documents | B2 waits for the base (about 5 min); meeting: `process-level-pipeline` |
| `f920b7d5` 6 | 1 | `worktree.ts`, `worktree-registry.ts`, `paths.ts`, `PARALLEL_PARTS.md` and its test | Setting and warning, the seven carried-over fixes, other documents | Nowhere |
| `f920b7d5` 7 | 1 | The line at approval and fixes 1 to 4: `pipeline.ts`, `osa.ts`, `light-risk-check.ts`, tests | Tests of old runs, fixes 5 and 6 in `worktree.ts`, documents | Nowhere. The recorded turns shared no file |
| `e310d865` 1 | 2 | Base: `package.json`, `main.ts`, `route.ts`. Then `run-store.ts`, `tailer.ts`, `render.ts`, tests | `plan-summary.ts`, `provider-notes.ts`, `pipeline.ts`, README, tests | B2 waits for the base (about 2 min) |
| `e310d865` 2 | 3 | `control.ts`, `run-store.ts`, `route.ts`, `index.ts`, `main.ts`, tests | `notify.ts`, the setting, `plan-summary.ts`, `pipeline.ts`, README, tests | Meeting: one notice after a real run |
| `f1133892` 1 † | 3 | `plan.ts`, `parts-run.ts`, `parallel-decision.ts`, `parallel-phase.ts`, `prompt.ts`, tests | The rule text in its own file, `spec.ts`, `spec-merge.ts`, `evals/sw5`, documents | Meeting: the recorded prompt file, two pipeline tests |
| `a4537bc4` 1 † | 3 | `phase-shape.ts`, `prompt.ts`, `spec.ts`, `spec-merge.ts`, tests, documents | `evals/sw5`, `cli/run.test.ts`, `install-command.ts`, pipeline tests from the checks | Meeting: the pipeline tests, the recorded prompt file |

## What it would bring

Minutes. "Step" = building plus review. "Won" is the share of the whole step.

| Plan | Way | Building today (B1 + B2) | Review and tests | Building with two | Won | Won, % | Bad case | Extra tokens |
|---|---|---|---|---|---|---|---|---|
| `3e4f9eec` 1 | 2 | 31.3 + 9.8 | 13.6 | 27 | 14 | 25% | +6 | 20% |
| `3e4f9eec` 2 | 3 | 11.5 + 11.6 | 18.1 | 19 | 4 | 9% | **-5** | 20% |
| `3e4f9eec` 3 † | 3 | 11.5 + 10.7 | 24.4 | 17 | 5 | 11% | **-3** | 20% |
| `1d2e8c4f` 1 † | 2 | 22 + 42.3 | 22.9 | 42 | 23 | 26% | +4 | 37% |
| `1d2e8c4f` 2 | 2 | 22.3 + 9.2 | 30.9 | 25 | 7 | 11% | **-3** | 37% |
| `1d2e8c4f` 3 | 3 | 21.0 + 20.2 | 48.3 | 29 | 12 | 14% | +1 | 20% |
| `f920b7d5` 1 | 3 | 5.0 + 15.7 | 17.7 | 16 | 4 | 11% | **-3** | 20% |
| `f920b7d5` 2 | 3 | 9.2 + 25.2 | 7.1 | 28 | 6 | 15% | **-7** | 20% |
| `f920b7d5` 3 † | 3 | 77.4 together | 9.6 | 51 | 26 | 30% | +6 | 20% |
| `f920b7d5` 4 † | 3 | 34.7 + 63.0 | 6.6 | 56 | 42 | 40% | +25 | 20% |
| `f920b7d5` 5 | 2 | 40.9 + 33.2 | 5.3 | 47 | 28 | 35% | +12 | 37% |
| `f920b7d5` 6 | 1 | 34.0 + 33.8 | 6.4 | 42 | 26 | 34% | +13 | 3% |
| `f920b7d5` 7 | 1 | 34.7 + 43.8 | 4.6 | 46 | 33 | 39% | +20 | 3% |
| `e310d865` 1 | 2 | 6.4 + 4.6 | 60.0 | 10 | 1 | 2% | **-3** | 20% |
| `e310d865` 2 | 3 | 14.0 + 19.3 | 30.1 | 22 | 11 | 17% | +2 | 20% |
| `f1133892` 1 † | 3 | 75.7 + 40 | 11.6 | 81 | 35 | 27% | +11 | 20% |
| `a4537bc4` 1 † | 3 | 73.1 + 46.7 | 64.3 | 88 | 32 | 17% | +3 | 20% |

| | Expected | Bad case |
|---|---|---|
| Total of the 17 (22 h 15 min today) | 308 min won, 23% | 77 min won, 6% |
| Middle plan, share of its step | 17% | 2% |
| Worst plan | 1 min won (`e310d865` 1) | 7 min lost, 17% (`f920b7d5` 2) |
| Extra tokens, all 17 | about 1.4 million, 21% | not estimated; a repeated turn adds about 33% of a step |

- **Really faster, also in the bad case: 11.** Four of these (`1d2e8c4f` 3, `e310d865` 2, `a4537bc4` 1, `1d2e8c4f` 1) then win 5% or less.
- **Faster only if it goes well: 4** (`3e4f9eec` 3, `1d2e8c4f` 2, `f920b7d5` 1 and 2). The gain is 4 to 7 minutes.
- **Not worth it: 2.** `e310d865` 1: building took 11 of 71 minutes; the rest was tests and review. `3e4f9eec` 2: 4 minutes at best, a loss if the meeting is long.
- Without the six † plans: 145 of 699 min won (21%), the middle plan 15%.
- **Worse than the bad case:** if one half must be built again, the step loses about that half's time, up to 81 min here.

## What this changes in earlier findings

- **Building, not reviewing, took most of the time in real work:** 71% over the 17, 65% over the 11 clean ones. The "review takes 70%" came from a tiny job where building took 17 seconds.
- `BETTER_CUT_17_SPECS.md` calls `a4537bc4` 1 a sound cut. By the clock its second half was 19 of 120 min, about 1 to 5, so that cut breaks the "at most 1 to 3" rule. It is way 3 here.
- All 17 plans build KStack itself. Other projects may differ. Of 13 benchmark plans that refused a cut (`SWARM_SCALE_DESIGN.md` on `docs/swarm-scale`), 10 stumbled over `package.json`, which way 2 solves; in all 13 the user's tests needed the real shared piece.
