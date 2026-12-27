# SW5 gate and comparison harness

Step 11 of the SW5 plan (`docs/desktop-app/inputs/sw5-build-swarm-plan.md`, sections 4 and 5). Parallel parts stay off until the **gate**
passes on Haiku and the **comparison** shows parallel building is faster without missing more defects.

Both runners drive the real OSA pipeline (`runOsaCommand`) on throw-away git repositories in the temp folder. The text stages (intake,
research, spec and the agents between spec and build) are scripted from the task, so every run builds from the same fixed spec and spends
nothing before the build. Only build turns differ by mode.

| Mode | What runs | Spends money |
|---|---|---|
| `--dry-run` | Nothing. Prints the plan of runs, the provider turns and the estimate. | No |
| `--fake` (default) | The pipeline with the fake provider seam of `src/osa/parallel-pipeline.test.ts`: no provider process. git and the fixture's `node --test` do run. | No |
| `--real --yes-spend` | Real provider CLIs for every build turn (default: every seat `claude-code` on `claude-haiku-5-5`). | **Yes** |

`--real` without `--yes-spend` prints the estimate and refuses. `--real` also refuses when this checkout has no usable build stamp (run
`npm run build` first), because the gate record must name the OSA build that passed it.

`--keep` (gate.ts and compare.ts) leaves every build's temporary repository and part worktrees in place, and prints where, so a failed run can be
inspected. Without it they are removed after each build.

## Files

| Path | What it is |
|---|---|
| `fixtures/gate/` | The gate fixture: `repo/` (a tiny npm-free TypeScript project, test command `node --test`), `task.json` (Part A: `src/slug.ts` + test, Part B: `src/clamp.ts` + test, each with its `Files:` line), `solution/` (what the fake builders write) |
| `fixtures/meeting/` | The case in which a test must wait and the first test run after joining is red: `src/round-trip.test.ts` of Part B needs both parts (`After joining:`), and imports them from `src/index.ts`, which the plan gives to neither part. `solution/src/index.ts` is what the fake repair turn writes |
| `kill-child.ts` | A fake build that kills its own process at one point; `bench/lib/two-builders-kill.test.ts` carries it on |
| `kill-at-write.ts` | Kills such a build at one named write of a state file or one git command; `bench/lib/part-start-kill.test.ts` and `bench/lib/review-kill.test.ts` carry it on |
| `tasks/*.json` | The 5 comparison tasks, 4 parts each (the first `--parts` are used). `t3-percent` and `t5-range` carry a PLANTED defect in the starting repository |
| `tasks/*.checker.mjs` | The hidden checkers of the planted defects. Never copied into a build's repository |
| `gate.ts` | The gate runner |
| `compare.ts` | The comparison runner |
| `estimate.ts` | Turns and tokens estimate; `--scan` recomputes its data from recorded runs |
| `lib.ts` | Tasks, the fixed spec, the fake providers, one build through the pipeline |
| `run-suite.mjs` | The test command OSA is given: exactly `node --test` (with the test runner's `NODE_TEST_CONTEXT` removed) |
| `COST_ESTIMATE.md` | The estimate, its data and its assumptions |
| `out/` | Gate records and reports (git-ignored) |

## Dry run

```
node evals/sw5/gate.ts --dry-run
node evals/sw5/compare.ts --dry-run
node evals/sw5/compare.ts --dry-run --parts 3
node evals/sw5/compare.ts --dry-run --parts 4
node evals/sw5/estimate.ts [--scan]
```

## Fake (free)

```
node evals/sw5/gate.ts --fake                     # seconds: 3 runs + meeting + kill/resume
node evals/sw5/compare.ts --fake                  # 30 runs, roughly 10-15 minutes
node evals/sw5/compare.ts --fake --tasks t3-percent --reps 1
```

A fake gate pass writes `out/parallel-gate.json` carrying the fake build hash `5555...`, which matches no real OSA build, so it can never
switch parallel parts on. Fake wall times measure OSA's own overhead (worktrees, merge, suite), not model time: the fake comparison checks
the plumbing and the arithmetic, not the pass bar.

## Gate (real, spends)

```
npm run build
node evals/sw5/gate.ts --real                     # prints the estimate, then refuses
node evals/sw5/gate.ts --real --yes-spend         # 3 runs + meeting + kill/resume on Haiku; record -> evals/sw5/out/parallel-gate.json
node evals/sw5/gate.ts --real --yes-spend --install-gate   # also writes ~/.osa/parallel-gate.json (or $OSA_PARALLEL_GATE)
```

Per run the gate checks: parallel parts were used, both parts built, combined without conflict, suite green, review passed, every
continuity check in the step-14 hand-over CONTINUED, nobody stepped in (any question after the build started, or a run that did not finish).
It stops at the first failed run, and then prints one `why:` line for every check that failed (the pipeline's own reason for not building in parts, what the
reviewer's hand-over record says) and records the same in `problems`, `partsDecision` and `reviewSaid` of the report. Then the **meeting run**: the first test run after joining must be red, exactly one repair turn must make it green, the test that waited must still be there and test both functions, and the finished code must do what the plan says. Then part A is killed during its turn 0, its one builder turn (the run's cancel signal; in `--real` 30 s after the turn starts),
the build is carried on, and part A must resume on exactly the slot that was cut off, with no completed slot of either part run again. This
is read from each part's own turn ledger: OSA reopens a cut-off slot under a new turn index, so the check is by slot, not turn index. Pass = 3/3, the meeting run and the kill/resume run.
Only then is the record written, in the format `src/osa/parallel-gate.ts` reads. It goes to `--gate-out` (default
`evals/sw5/out/parallel-gate.json`) and nowhere else unless `--install-gate` is given.

During each parallel build, OSA reads a PROVISIONAL gate record from a temporary folder (via `OSA_PARALLEL_GATE`, removed afterwards), since a
build in parts needs a passed gate. The real `~/.osa` is never read or written without `--install-gate`.

Seats: `--provider <id>` (default `claude-code`), `--model <m>` (builders, default `claude-haiku-5-5`), `--reviewer-model <m>` (default: the
builder model). Every seat is on one provider with no `providers.pool`, as a person with one AI tool has it. `--runs N` changes the run count (a record needs at least 3).

## Comparison (real, spends)

```
node evals/sw5/compare.ts --real --yes-spend                  # 2 parts: 5 tasks x (3 sequential + 3 parallel) = 30 runs
node evals/sw5/compare.ts --real --yes-spend --parts 3        # or 4; build.parallel.maxParts allows up to 5
```

Report: `out/compare-<parts>p-<mode>-<time>.json` and `.md`. The ratio of a criterion is, per task, median(parallel) / median(sequential),
and then the median over the tasks. A planted defect is MISSED in a run when the hidden checker still finds it in the final tree and the
review passed. Pass bar: wall time <= 75%, tokens <= 115%, extra missed defects = 0.

## What spends money

Only `--real --yes-spend`. Every build turn (builders, the review, a fix turn) is one provider process; nothing else calls a model. See
`COST_ESTIMATE.md`: the gate is about 17 Haiku turns (0.18 M to 3.8 M tokens, about 0.56 M expected); the 2-part comparison about 90 turns
(0.93 M to 20.5 M, about 3.0 M expected).

## Tests

```
node --test evals/sw5/compare.test.ts evals/sw5/cli.test.ts    # seconds
node --test evals/sw5/gate.test.ts                              # about 20 seconds: real pipeline, fake providers
node --test bench/lib/swarm-still-used.test.ts                  # seconds; also part of `npm test`
npx tsc -p evals/sw5/tsconfig.json                               # typecheck of the harness (npm run typecheck covers src/, bench/ and what bench/ imports from here)
```

`npm test` (`src/**` and `bench/**`) and the publish build (`tsconfig.build.json`, `src/**`) do not include `evals/`. So that a change of the
pipeline cannot make this check fail unnoticed, `bench/lib/swarm-still-used.test.ts`, which is in `npm test`, builds the gate's fixture once in parts
with fake providers. The kill/resume run is tested only here: run the tests above after a change to the build in parts.

The fixed spec (`renderPhaseSpec` in `lib.ts`) must hold everything the pipeline asks of a spec before it builds in parts: today a `Files:` line per
part and a `## Contract between parts` section.
