# Swarm benchmark

Measures whether the build swarm (`build.parallel.enabled`, off by default) meets the owner's objective, against the same build with the swarm off:

| Objective | Threshold |
|---|---|
| Wall time | swarm <= 75% of sequential |
| Tokens | swarm <= 115% of sequential |
| Defects | zero extra defects |

**Status: never run with real providers.** The cloud environment this was written in has only one usable provider, and the swarm needs two different ones; see `docs/bench/CAPABILITIES.md`. Everything below works with fake providers; the real mode is written but has not been run.

## Layout

- `tasks/<id>/`: five tiny tasks (`wordcount`, `slug`, `csv2json`, `dateparse`, `lru`). Each has `task.json` (the goal given to OSA, the two parts, a token budget used only for the spend estimate), `fixture/` (the starting repository), `reference/` (a known-good solution, used by fake mode and to prove the checks are right), and `acceptance.mjs` (8 to 10 named checks; `node acceptance.mjs <repoDir>` prints JSON). Every task is two independent modules with their own tests, so the spec can declare one `Files:` line per part.
- `tasks-large/<id>/`: larger tasks in the same format, kept out of the default run. `exprlang` (an expression language: lexer and parser for part A, evaluator and built-ins for part B; about 410 lines of reference source, 37 acceptance checks) runs only when named: `node bench/run.ts --tasks exprlang`. A real build of it takes much longer than the 60 minute default `--timeout-min` may allow, so set that explicitly (for example `--timeout-min 180`).
- `tasks-large/fourmods`: a task made of four modules that never import each other (`src/csv.js`, `src/markdown.js`, `src/recur.js`, `src/limits.js`, each with its own tests) plus a `src/index.js` that re-exports them; about 500 lines of reference source and 40 acceptance checks, named `csv: ...`, `markdown: ...`, `recur: ...`, `limits: ...` and `index: ...` so a result shows which module failed. Its goal gives every signature and says nothing about how to divide the work. Its `task.json` has the usual two-way `parts` (the shape the older tooling and the test of the large tasks expect) and a `modules` list with the four real units. Because it has an index file that imports all four modules, the planner rule (a file that imports several units means 'Parts are not independent.' or two parts) expects it NOT to be split many ways. It is the control task: a many-part swarm that splits it four ways is over-splitting. Run it to check that: `node bench/run.ts --tasks fourmods --max-parts 4 --repeats 3 ...`.
- `tasks-large/fourindep`: the task that should show the many-part speed-up. The same four modules and tests as fourmods, with NO index file, no shared helper and no shared config, so the units are truly independent and the planner may write four parts. 38 acceptance checks (`csv`, `markdown`, `recur`, `limits`). Run it with the swarm allowed four parts: `node bench/run.ts --tasks fourindep --max-parts 4 --repeats 3 ...` (see "Many parts" below). Caveat: the goal avoids the planner rule's own words (it does not say the modules are independent or that there is no index or shared helper) on purpose, so that a real run shows whether the planner detects independence by itself; the independence is a property of the task's files, not of the goal text. Only a real-model run can show whether the planner splits it, and whether four parts are faster than two. Fake mode makes as many parts as are allowed on either task, so it cannot show the planner's decision.
- `tasks-large/tightlycoupled`: the over-splitting control. A double-entry ledger of four source files that import each other (`src/errors.js`; `src/money.js` imports it; `src/ledger.js` and `src/statement.js` import both), each with its own tests in `test/`. 29 acceptance checks named `errors: ...`, `money: ...`, `ledger: ...`, `statement: ...`. Its goal gives every signature and says nothing about how to divide the work (a test rejects the words part, parallel, swarm, split, independent). Its `task.json` has `"expect": { "maxParts": 2 }`, read by the harness only: a sensible plan for these files is one or two parts. The report adds one line per task with an expectation, `PASS` or `FAIL` for "at most 2 parts", with the parts of every repeat (`parts (tightlycoupled): at most 2 parts: run 1 made 1, run 2 made 2, run 3 made 4`); a run that did not split counts as one part. One over-split repeat makes it `FAIL`, and a FAIL makes the overall verdict FAIL. Without `--max-parts`, or with a part limit of 2 or less, the line reads `NO DATA` (the planner could not have over-split, so a PASS would prove nothing) and the overall verdict cannot be PASS. A task with an expectation is left out of the wall time and token ratios and out of the "did not split" and "never ran two parts at once" notes: a right plan for it is no faster. Never run with a real model. The command, which spends money (the first line prints the estimate and refuses without `--confirm-spend`):

```
node bench/run.ts --mode real --providers kiro-cli --seats 4 --max-parts 4 --tasks tightlycoupled --timeout-min 120 --repeats 3 --confirm-spend
```

  Use the provider(s) you have; the part limit must be 3 or more (4 here), otherwise the check reports `NO DATA`. In fake mode, `--fake-parts N` (1 to the part limit) sets how many parts the fake planner makes, to see how the report reads a 1, 2 or 4 part plan: `node bench/run.ts --tasks tightlycoupled --max-parts 4 --fake-parts 4 --repeats 2` reads `FAIL`.
- `lib/`: the harness. `measure.ts` reads a run's record, `table.ts` builds the results table, `compare.ts` applies the thresholds, `fake.ts` and `real.ts` are the two executors, `runner.ts` ties them together, `results.ts` saves and resumes the results files.
- `run.ts`: the runner. `report.ts`: prints the comparison from a saved `results.json`.
- `lib/bench.test.ts`, `lib/resume.test.ts`, `lib/manypart.test.ts`: tests with fake measurement records and the fake executor (part of `npm test`). `resume.test.ts` includes a SIGKILL of a running benchmark.

## Running

```
node bench/run.ts                          # fake mode: no model, synthetic numbers; checks the harness
node bench/run.ts --fake-profile defect    # fake profiles: typical, token-heavy, defect, no-engage
node bench/report.ts bench/results/fake/results.json

# real providers (spends money)
node bench/run.ts --mode real --providers codex-cli,claude-code                   # prints the estimate, then refuses
node bench/run.ts --mode real --providers codex-cli,claude-code --confirm-spend --repeats 3
node bench/run.ts --mode real --providers codex-cli,claude-code --confirm-spend --proof   # smallest task, once
```

Options: `--max-parts N` (see "Many parts"), `--seats N`, `--resume` (see below), `--tasks a,b`, `--repeats N` (1 to 20, default 1; a verdict needs at least 2 finished runs of each variant per task, so a single run, the default `--repeats 1`, can only give INCONCLUSIVE or FAIL, never PASS; for a real verdict use `--repeats 3`, for example `node bench/run.ts --repeats 3`), `--out DIR` (default `bench/results/<mode>/`, git-ignored), `--seed`, `--usd-per-mtok N` (the price used in the estimate; the default is a placeholder, not a quote), `--timeout-min N` (per OSA build, default 60). Exit code: 0 on an overall PASS with every run finished and none errored, 1 otherwise, 2 on a refused or invalid start.

For each task and repeat the runner builds the sequential variant, then the swarm variant (interleaved, so machine load spreads over both). Real mode builds in a fresh temporary git repository per run, kept afterwards so the result can be inspected. The only difference between the two configs is `build.parallel.enabled`.

## Many parts

`--max-parts N` (1 to 5) sets `build.parallel.maxParts` in the config of both variants (without it the benchmark keeps using 2). It is a ceiling: the planner decides how many parts it makes, and the report says how many it made.

It does not change how many turns a provider may run at once. That is `--seats N` (`providers.pool` `maxConcurrent`, 1 to 4, applied to each provider). With one provider on both seats and no pool, the scheduler gives that provider one slot and a swarm cannot start at all; with `--providers kiro-cli --seats 4` the config gets one pool entry for kiro-cli with `maxConcurrent: 4`, so four part builders can run together. If `--max-parts` is above `--seats`, the run prints a warning and the report notes it: the parts beyond the slots wait and do not overlap. The pool allows at most 4 per provider, so a fifth part always waits. With `--part-reviewers`, the part reviews also need a slot and are skipped while four builders hold all four.

```
# four parts allowed, four turns at once, kiro-cli on both seats (spends money: add --confirm-spend yourself)
node bench/run.ts --mode real --providers kiro-cli --seats 4 --max-parts 4 --tasks fourindep --timeout-min 180 --repeats 3
# the two-part swarm on the same task, for comparison (the default limit is 2)
node bench/run.ts --mode real --providers kiro-cli --seats 2 --tasks fourindep --timeout-min 180 --repeats 3
```

Each command also builds the task once per repeat with the swarm off (the sequential variant), so every benchmark has its own sequential baseline. Add `--model <name>` to name the one model both seats run.

With `--max-parts` the report gains, and only then:

- Runs table: `parts made` (parts in the busiest phase of the run's `parts.json`; 0 when the swarm did not split) and `builders at once` (the most builder turns in flight at the same moment, each from the moment it got its provider slot to the end of its provider process, by the harness's own clock: `builder_turns` in the run's `parts_balance` event). It reads `unknown` when the run does not hold those times for every builder: a run of an older harness, or one cut off while its parts were being built. The times a builder model writes in its hand-over record are never used.
- Comparison: a `parts made` column (a range such as `2-4` when repeats differ) and, for a swarm run that made fewer than 3 parts when 3 or more were allowed, a line `NOTE    did not split: ...`. The flag does not change the verdict.
- When some acceptance check failed: a section `Failed checks by module` that counts failures per `<module>: ` prefix of the check names.
- `results.json`: `parts_made`, `builders_overlapped` (null when unknown), `builders_clock: "harness"` and `max_parts` on every row (a row without `builders_clock` is older: if it was built in parts, its number came from typed times and the report prints `unknown`), and `max_parts` in the settings (a resume must use the same value).

A run that dies before it builds (an error, and no parts made, or no measured build time) is reported as ERRORED: it is not a "did not split" and not in the parts range, its time, tokens and checks are left out of the medians and the defect count, and a task with fewer than 2 finished swarm runs or fewer than 2 finished sequential runs is INCONCLUSIVE (so is the whole benchmark unless a measured threshold FAILs: FAIL beats INCONCLUSIVE; extra defects count as FAIL as soon as one task has a finished pair), never PASS, also when nothing died. Dead means: an error and no build stage in the measurement record (`build_started` false; in result files that predate the field, no build wall time). A run that started its build and was killed by the timeout or crashed (its build stage is open, no wall time) is not dead, and neither is one that errored after it built (even one that built in sequence, `parts_made` 0): its time, tokens and failed checks are counted, so it can make the verdict FAIL.

Known limit: a swarm run killed by the timeout during its build has no build wall time, so it is left out of the wall-time median (a slow, timed-out swarm can still read PASS on wall time); the overall line names the errored run and a warning is printed. `main` behaves the same.

In fake mode the fake swarm makes as many parts as `--max-parts` allows, up to the task's modules (a task of two parts never makes more than two), so the new columns can be checked without a model. Every part beyond the second is charged a fixed cost so more parts do not look free (the exact model is the comment above `PART_SPEC_READ_MS` in `bench/lib/fake.ts`: spec read 8 s and setup 4 s on each part's builder, 2.5 s in the combine, 6 s in the review, and 4% of the sequential tokens, each per extra part). The fake still ignores `--seats`.

## Saving results, and resuming

Runs can take hours, so `results.json` and `results.md` in `--out` are rewritten after **every** run, whether it succeeded or failed. Each file is written to a temporary file in the same folder, flushed, and renamed over the old one, so a kill or a power cut leaves the previous complete file or the new complete file, never half of one. `results.json` is written first and is the record `--resume` reads; `results.md` may be one run behind it if the process dies between the two renames, and is rewritten on the next start.

A report with fewer runs than planned is **partial** and says so. `results.md` opens with `PARTIAL REPORT: N of M runs done`, the threshold lines are labelled `so far PASS` or `so far FAIL`, and the last line is `OVERALL NOT FINAL: N of M runs done` instead of a verdict. `results.json` has `status: { complete, runs_done, runs_planned }` and the `settings` of the run. `node bench/report.ts <results.json>` prints the same partial text and exits 1.

```
node bench/run.ts --out DIR ...            # stopped or killed after some runs
node bench/run.ts --out DIR ... --resume   # same options: does only the runs that are not recorded
```

`--resume` reads the finished runs in `--out/results.json`, keeps them as they are, and runs only the missing ones. Rules:

- The settings must match what was recorded: mode, providers, seats, model, tasks (and so `--proof`), repeats, `--timeout-min`, `--research`, `--premortem`, `--overlap-review`, `--part-reviewers`, `--max-parts`, and in fake mode `--fake-profile` and `--seed`. If any differ, it exits 2 and names them. Nothing is written. A file written before this feature has no settings and cannot be resumed.
- A run that ended in an error is a finished run. It is kept as failed and is **not** redone. To redo it, use a new `--out` (or accept the failure in the report).
- A run that was in progress when the process died was never recorded, so it runs again. In real mode its build folder is left in the temporary directory.
- With no `results.json` in `--out`, `--resume` starts from the beginning.
- Real mode still needs `--confirm-spend`. The estimate it prints is for the whole plan, not only the runs left; the line starting `--resume:` says how many are left.
- Without `--resume`, a start whose `--out` holds a partial report is refused (exit 2), so it cannot bury unfinished work. A complete report in `--out` is replaced once the first new run finishes, as before.
- Do not run two benchmarks into one `--out`.

## Runs that ended in an error

A run that ended in an error (a build that exited non-zero, a missing measurement record) still has whatever numbers could be read, and those numbers are still counted: medians, ratios and extra defects are computed exactly as before. They are no longer presented as ordinary timings:

- In the runs table, the build wall, total wall and tokens of an errored run read `12.3 (error)`; the `error` column has the cause.
- In the comparison, a column `errored runs seq/swarm` gives the count per task, and a `WARNING` line gives the totals per variant.
- The `OVERALL` line, partial or final, ends with `(WITH ERRORED RUNS: sequential N, swarm M)`. The verdict word is not changed, but a `PASS` with errored runs exits 1.

## What is measured, and from where

- **Wall time**: `wall_ms` of the `build` stage in `.osa/runs/<id>/measurements.json`. The earlier stages (intake, research, spec) are the same for both variants and are left out of the comparison (they are in the table as "total wall").
- **Tokens**: the measurement record has no token counts. They come from the run's `token_breakdown` event (scope `run`) in `events.jsonl`: the providers' reported input + output + cache-creation tokens (cache reads are left out), else OSA's own estimate (characters / 4). The table says which. Sequential and swarm must use the same source to be comparable; mixed sources should be treated with suspicion.
- **Turns**: entries of the turn ledger in the record.
- **Parts overlapped**: true when two builder turns of one phase overlap in time in the record. It is how the harness knows the swarm really ran; a swarm run where it is false did not use the swarm, and the report says INCONCLUSIVE rather than PASS.
- **Tests passing**: `node --test` in the built repository. **Acceptance checks**: the task's `acceptance.mjs`.
- **Extra defects**: acceptance checks that fail in the swarm run and pass, by name, in the sequential run of the same task and repeat.
- **Several repeats**: per variant the median is used; overall ratios sum the per-task medians.

Verdicts per threshold are `PASS`, `FAIL` or `NO DATA` (a missing number is never a pass). The overall verdict is `PASS` only when all three pass and the swarm engaged on every task; `FAIL` if any threshold fails, even when other tasks have too few finished runs (those tasks are named in a separate NOTE line); otherwise `INCONCLUSIVE`. Precedence: FAIL over INCONCLUSIVE over PASS. A single run cannot give PASS, but it can give FAIL (`node bench/run.ts --fake-profile defect --tasks wordcount` reports `OVERALL FAIL`).

## Caveats that matter for reading real results

- **Fake mode proves nothing about the swarm.** Its times and tokens are synthetic. It runs the real reader, acceptance and test code on a reference solution. It does not drive the OSA pipeline; driving the pipeline with fake provider CLIs is already covered by `src/osa/parallel-pipeline.test.ts`.
- **The gate.** The swarm refuses to run without a parallel-parts gate record for the exact build. Nothing outside tests writes one. Real mode writes a benchmark-only record to a temporary file named by `OSA_PARALLEL_GATE` (never `~/.osa`), claiming three passing runs that did not happen. Treat swarm results as results for an unreviewed switch.
- **Small tasks.** These tasks take minutes, so the review turn and swarm overhead weigh heavily; the 75% objective may be missed on them even if it holds on real phases. `docs/osa/DEFAULT_CHANGES.md` gives the paper bound: at most 75% when W >= 0.5R + 2O.
- **Sample size.** `docs/osa/MEASURING.md` asks for at least 3 repeats, same models, same starting commit and CLI versions. One run per variant is a smoke test, not evidence.
- **Defects are only what the acceptance checks see.** A defect no check names is not counted (`MEASURING.md` lists the other defect sources, which are not collected here).
- **Cost.** The estimate is a guess from per-task budgets (about 100k to 170k sequential tokens per task) and excludes retries and the stages before the build.
