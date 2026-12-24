# Dead weight removal: report

Branch `chore/remove-dead-weight`, from `main` at `729d347`. It works through table 4.1 of `docs/osa/WHOLE_REPO_REVIEW.md` (branch `review/whole-repo`).
Nothing from 4.2 or 4.3 was touched. No pull request, no merge, no history rewrite. No real model or paid API was called.

## Summary

- Most of the list is gone. The repository went from **1,058 files / 17.0 MB to 844 files / 10.4 MB** (before this report). History is unchanged.
- Some things on the list are used after all, so they stayed: the YAML reader, `test:full`, five "dead" symbols and three result files.
- `/runs/` is **not** in `.gitignore`. With that rule, KStack's own `git add` of `runs/<id>/…` fails on this repository.
- Full suite: 3,691 tests before, 3,678 after. The only failure, before and after, is the known process-group test.
- **One thing to watch:** the swarm's token-cap code is unreachable today, so it was removed. If a later change lets a capped run build in parts, revert
  commit `04ef974`. `fix/token-cap` as it stands (`3c9d3da`) does not do that: it merges cleanly with this branch and type-checks.
- **CI is not all green:** on the last code commit, one Windows shard failed one test (details below).

## Every item in table 4.1

| Item | Result | Evidence |
|---|---|---|
| `runs/` (15 folders, 196 files) | **Removed** | No code or test reads them (`src/util/redact.test.ts` uses one id as a plain string). `evals/sw5/COST_ESTIMATE.md` quotes token figures from three: the figures stay there, and it now says how to read the files from history. |
| `/runs/` in `.gitignore` | **Left out** | Reproduced in a scratch repository: `commitPaths` fails with "The following paths are ignored by one of your .gitignore files". |
| `evals/code-search/results/*.json` (13) | **10 removed, 3 kept** | Kept `answer-3.json`: `docs/osa/CBM_NOTES.md` section 6 quotes 75.7% / 80.0% / 70.0% / 5,037 and 58.6% / 7,090 tokens, which are computed from its rows and are in no `.md` table (recomputed from the file; they match). Kept `answer-1.cache.json` and `answer-2.cache.json`: `scripts/code-search-answer-eval.ts` reads `<tag>.cache.json` to resume, and `answer-1` is its default tag. |
| `docs/previous-builds/` | **Removed** | KStack writes this folder in target repositories and creates it itself (`src/osa/stale-marker.ts`). Nothing reads these three files. |
| `evals/redteam/live-result.json` | **Removed** | No reference. |
| `docs/adaptation-signals.md` | **Removed** | No reference. |
| `scripts/code-search-embed-eval.ts` | **Removed** | Only its own header names it. Its result tables (`embed-rerank-*.md`) stay. |
| `scripts/report-tables.mjs` | **Removed** | Rendered tables of the archived test report. Its inputs are among the removed JSON files. |
| `lockBabyPrd`, `makeTerminalLockIO`, `parseLockAnswer`, `resolveEditorCommand`, `runInteractive` | **Removed** | Only tests called them; the pipeline uses `autoLockBabyPrd`. |
| `intake.autoLockWhenNoRisky` | **Removed** | Old config files still load; a warning says the key is ignored. |
| `src/agents/spec.ts` | **Removed** | Imported by two tests only. |
| YAML reader (`parseBlock`, `fromYaml`, `parseScalar`, `splitEntry`, `readOutlineFiles`) | **Kept** | It is how `src/research/yaml.test.ts` and `outline.test.ts` check the YAML **writer**, which stays (round trips). Removing it would weaken those tests. |
| `SetupError`, `PreflightError`, `TierWeldingError`, `hasLiveParser`, `levelOf`, `otherExecutorProvider`, `isProcessAlive`, `hasRiskyAssumption`, `effectiveTurnLimits` | **Removed** | No production use and no use on the six branches. Exit codes stay. |
| `parseIntakeReply` | **Kept** | Used by `bench/unstated/lib/unstated.test.ts` on branch `bench/unstated`. |
| `riskNoteLines`, `premortemNotes` | **Kept** | The review is wrong here: `processLevelTldrLines` (`src/osa/process-level.ts`) and `writePremortemReport` (`src/premortem/premortem.ts`) call them. |
| `listProjects` | **Kept** | The memory tests use it to see what was saved and forgotten. |
| `isPidAlive` | **Kept** | `src/cli/harnessify/control.ts` calls its own; the one in `src/util/process-tree.ts` is how several process tests check that a child was killed. |
| Unused locals | **Removed (5 in source)** | All were unused imports. `tsc -p tsconfig.build.json --noUnusedLocals` is now clean. |
| `noUnusedLocals` setting | **Not turned on** | It still fails in test files (`tsc -p tsconfig.json --noUnusedLocals`), which this job does not cover. |
| Unreachable token-cap code, `src/dispatch/parts-swarm.ts` | **Removed** | Proof below. |
| `index.embedder` | **Removed** | No reader. Old config files still load, with a warning. |
| `--from-spec` stub | **Removed** | Still refused, now as `Unknown flag`. The pipeline's `fromSpec` (MCP `osa_build`) is untouched. |
| `test:full` script | **Kept** | `docs/TESTING.md` tells a person to run it. |
| `src/adapters/conformance.ts`, `src/cli/harnessify/fixtures.ts` | **Renamed** to `*.test-helper.ts` | `tsconfig.build.json` excludes them. `npm pack --dry-run` below. |
| `src/code-index/eval-score.ts` | **Moved** to `scripts/lib/eval-score.ts` | Its test moved to `bench/lib/`, not `scripts/lib/`: nothing runs or type-checks tests under `scripts/`. |

## Why the token-cap code could not be reached

1. The only production caller of `runParts` is `runParallelPhase` (`src/osa/parallel-phase.ts`), and it passes no `maxRunTokens`. So `runParts` never built its
   scheduler with a cap. Separately, `decideParallel` refuses parts on a capped run.
2. Without a cap the run loop records no usage, so the report was constant: no cap, 0 used, 0 over.

Also removed with it: `PartsRunResult.tokens` and the always-zero `overshoot` field of the `parts_finished` event. The cancel handling that shared the wrapper
stays. Three `inner.capReached()` checks elsewhere in the file are also always false; they are outside the listed lines and were left.
`src/dispatch/scheduler.ts` and the cap code in `src/osa/pipeline.ts` were not touched.

## Tests removed (15), renamed (5), added (2)

| Removed test | Reason |
|---|---|
| `--yes with a risky assumption -> stops at the lock…` | removed interactive lock (the gate's own refusal tests stay) |
| `--yes with zero risky assumptions auto-locks; autoLockWhenNoRisky=false…` | removed lock and setting |
| `Cancel returns a cancelled outcome (exit 22)…` | removed lock |
| `Edit re-opens the file, re-shows the edited PRD…` | removed lock |
| `a malformed edit is reported in plain language…` | removed lock |
| `Edit flow: the edited text is what gets locked…` | removed lock |
| `isProcessAlive is true for the current process…` | removed function |
| `isProcessAlive fails safe…` | removed function (`processLivenessVerdict` keeps its own test of the same cases) |
| `otherExecutorProvider returns the other member…` | removed function |
| `otherExecutorProvider throws InternalError…` | removed function |
| `the token cap is one total for the parts…` | removed cap code (queue order is still tested in the scheduler's tests) |
| `four parts on one provider with a limit of one: the first turn crosses the cap…` | removed cap code |
| `a run whose total stays under the cap reports no overshoot…` | removed report |
| `without a token cap, parts report no cap and no overshoot` | removed report |
| `token cap: a failure that reached the cap is not retried…` | removed cap code and report |

Renamed, with the assertions about what stays kept: the lock/hash test (now the automatic lock), the two "agents declare…" tests (now the config defaults
only), the terminal redaction test (two gates and the nudge; the same secrets, run id and commit id), and the `--from-spec` test.

Added: exit codes for a cancelled or refused lock; an old config with the removed keys loads and warns.

Changed setup only, same assertions: the hash and tamper tests now lock with `autoLockBabyPrd`; two part-resume tests in `parts-limits.test.ts` used a
capped parts run only to leave a part stopped, and now do that with their own capped scheduler; `turn-limits.test.ts` calls `resolveTurnLimits` directly;
test fixtures and event assertions lost the `tokens` / `overshoot` fields.

## Size

| | before (`729d347`) | after (without this report) |
|---|---:|---:|
| tracked files | 1,058 | 844 |
| tracked bytes | 17,038,284 | 10,428,015 |
| lines in tracked text files | 326,066 | 177,351 |
| `src/` lines, not tests | 55,612 | 55,134 |
| test lines (`src/`, `bench/`) | 81,062 | 80,790 |
| published package: files | 258 | 254 |
| published package: size | 810.2 kB | 801.8 kB |

## Checks

`npm run typecheck` (`tsconfig.json` and `bench/tsconfig.json`): clean. `evals/sw5/tsconfig.json`: clean. `npm run build`: ok.
`node scripts/test-tiers.mjs --check`: `manifest ok: 341 test files (278 fast, 63 slow, threshold 5s)`.

Full suite (`npm test`, Linux, Node 22, `dist/` built both times, so the `watch-e2e` failure did not occur):

```
before (729d347)                 after
# tests 3691                     # tests 3678
# pass 3652                      # pass 3639
# fail 1                         # fail 1
# cancelled 0                    # cancelled 0
# skipped 38                     # skipped 38
# todo 0                         # todo 0
# duration_ms 423282.38966       # duration_ms 380949.784419

not ok 887 - real processes: a spinning grandchild is killed with the turn's process group, and an unrelated process is left alone
```

The same line fails in both runs. 3,691 - 15 removed + 2 added = 3,678.

`evals/sw5` is outside `npm test` but imports `src/`, so it was run too. Before and after are identical: 26 tests, 20 pass, **6 already fail on `main`**
(tests 5 and 20-24: the fake gate, kill/resume and `--parts 4` planning).

`npm pack --dry-run`: these lines were in the package before; none of them, and no `test-helper` file, is in it now.

```
npm notice 6.4kB dist/adapters/conformance.js
npm notice 2.2kB dist/cli/harnessify/fixtures.js
npm notice 4.4kB dist/code-index/eval-score.js
```

**CI on `7cbd273`** (the last code commit): test manifest, Ubuntu and Windows shards 2 and 3 passed. **Windows shard 1 failed one test**,
`a test command that writes files gives one warning per run…` (`src/osa/phase3-e2e.test.ts`): `git add -A` hit `.osa/…/live-turns.json` while it was being
rewritten ("short read while indexing"). This branch does not change that test or that code, and it passes on Linux, so it looks like a Windows race.
That is not confirmed: the job was not re-run.

## The other branches

Trial merges with this branch: `fix/swarm-finish`, `feat/acp` (with its new dependency installed), `bench/versus`, `bench/unstated`, `docs/swarm-scale` and
`fix/token-cap` merge cleanly and type-check. `feat/interface-split` conflicts in four files, the same four as against plain `main`.
`bench/unstated` and the others were type-checked, not test-run, after merging.

## Getting something back

One kind of item (each is its own commit): `git revert <commit>`.

| Commit | What |
|---|---|
| `a06eee1` | `runs/` |
| `561589f` | code-search result JSON |
| `aecf5d9` | `docs/previous-builds/` |
| `ff551ea` | live result, adaptation signals, two scripts |
| `22927b3` | interactive PRD lock (also revert `a017b56` with it) |
| `9e7b1e4` | the two settings keys |
| `d7a199b` | `src/agents/spec.ts` |
| `19cf58c` | dead symbols and unused imports |
| `04ef974` | swarm token-cap code |
| `f84239a` | `--from-spec` stub |
| `bbe3c60` | test helper renames |
| `7cbd273` | scorer move |

Later commits can touch the same lines (the settings keys build on the lock removal), so a revert may need a small manual fix.

One file or folder: `git checkout 729d347 -- <path>`, for example `git checkout 729d347 -- runs/e310d865-90dc-4a00-a7ef-a56c16337712`.
