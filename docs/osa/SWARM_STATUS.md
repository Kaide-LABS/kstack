# Swarm status (2026-12-24)

One page. Checked against the code on branch `fix/swarm-finish`, not against older docs. Where `README.md` ("Parallel parts" says `maxParts` is "up to 2") or `docs/osa/PARALLEL_PARTS.md` disagree with this page, the code wins and this page follows the code. No default is changed by this page or by the branch.

## 1. What works, with the measured numbers

One real-model benchmark, run on 2026-12-24 by the owner, task `fourindep` (four modules that import nothing from each other, 38 acceptance checks), swarm allowed four parts, 3 repeats:

| Measure | Result | Objective (`bench/lib/compare.ts` `THRESHOLDS`) |
|---|---|---|
| Parts made by the planner | 4, 4, 4 (3 of 3) | not a threshold |
| Build time, swarm / sequential | 55.6% | at most 75% |
| Tokens, swarm / sequential | 92.9% | at most 115% |
| Extra defects (checks failing in the swarm run that pass in the sequential run) | none | 0 |

These figures were given to this task by the owner; no results file is committed in the repository, so they cannot be re-derived from it. They are one task, one provider setup, 3 repeats.

What the code does and the tests cover with fake providers (not real models): the many-part planner rule, `Files:` and contract checks, worktree per part, combine, per-part reviewers, the code-made seam check and hand-over, resume of a stopped part, the pool limits and the warnings. The benchmark harness itself (`bench/`) is tested in fake mode only.

## 2. Still off by default, and the exact switches

Everything below is under `build` in `osa.config.json` (one project) or `~/.osa/config.json` (all projects). All keys are in `src/domain/osa-config.ts` (`BuildParallelConfig`).

- **The swarm itself** is off: `build.parallel.enabled` is `false`. To turn it on: `"build": { "parallel": { "enabled": true } }`.
- **A gate record is also required**, and `enabled: true` alone does nothing without it (`src/osa/parallel-gate.ts`, `decideParallel`): a file `~/.osa/parallel-gate.json` (or the path in `OSA_PARALLEL_GATE`) with at least 3 runs, all passed, a resume checked, made by the same Harnessify build (the record holds the build's source hash, so a new build needs a new record). The command that earns it spends real tokens and was not run here: `node evals/sw5/gate.ts --real --yes-spend --install-gate`. The benchmark writes a stand-in record to a temporary file for its own runs (`bench/lib/real.ts`); that is not a gate.
- **More than two parts**: `build.parallel.maxParts` (integer 1 to 5, default 2). The planner is given the many-part rule only when `enabled` is true, the process level is full and `maxParts` is above 2.
- **Several turns of one provider at once**: `providers.pool`, for example `"providers": { "pool": [{ "provider": "kiro-cli", "maxConcurrent": 4 }] }`.
- `maxParts` above 2 and `maxConcurrent` above 1 count only in `~/.osa/config.json`: a project may not raise a limit. `worktreeRoot` is refused in a project.
- Opt-in, absent means off: `partReviewers` (a reviewer per part), `overlapReview` (replaced by `partReviewers` when both are set), `partSpecFocus`.
- Default on when `enabled` is true, `false` turns them off: `tailOverlap`, `handover` (`"code"`; `"model"` turns it off), `similarSizedParts`, `concurrentWorktrees`, `sharedInstall`; `seamCheck` is `"deterministic"` (or `"model"`) and only used with `partReviewers`; `secondPass` is `"when-blocked"` (`"never"`, `"always"`); `worktreeRoot` and `installCommand` are optional.

A phase still builds one part after another, with the reason in the run's warnings, when any of these hold: gate not passed; light run or phase; the phase already started sequentially; the spec says the parts are not independent, or has no `## Contract between parts`; fewer than two parts can start together; the repository has submodules; the worktree root cannot be used; more parts than `maxParts`; no test-suite gate; the run has a token cap (`providers.maxRunTokens`) (`decideParallel` and `planPartSplit`).

## 3. Limits that are really in the code

- Parts per phase: at most 5 (`MAX_PARTS`, `src/domain/part-limits.ts`), letters A to E; `maxParts` default 2.
- Seats: a run has two seats (`providers.pair`). `providers.pool` has 1 to 3 entries, each with `maxConcurrent` 1 to 4 (default 1). So at most 4 turns of one provider run together. When all parts use one provider, a fifth part waits for a slot; when the parts are spread over two providers with enough slots each (for example 4 and 4), all five start together. Parts beyond the free slots wait and the run warns (`maxPartsPoolWarning`, `queueDecision`). With one slot on a single provider and no pool the phase is not split.
- A per-part reviewer needs a free slot beside a running builder, or its review is skipped (`partReviewersPoolWarning`).
- Not allowed with the swarm: light runs, a token cap, submodules, parts whose `Files:` paths overlap or name a manifest, lockfile, `tsconfig*.json` or a path under `runs/` or `.osa/`.

## 4. Unmeasured

- Any task other than `fourindep`, and any provider setup other than the one used on 2026-12-24 (the README says no real-provider result is committed).
- Over-splitting: whether the planner splits work that belongs in one or two parts. The task `tightlycoupled` and a PASS/FAIL line for "at most 2 parts" exist (`bench/README.md`) and were run only with fake providers. The command for the real run is in `bench/README.md`.
- Two-part and three-part swarms against the four-part one on the same task; `maxParts` 5; the effect of `partReviewers`, `overlapReview` and `seamCheck` on time and defects.
- Defects the acceptance checks do not name (`docs/osa/MEASURING.md`); resume of a stopped part under real load; fault list F4 to F14 in `README.md` ("Parallel parts") is older than this page and was not rechecked here.
- Wall-time effect on a task smaller or larger than `fourindep`; the paper bound (at most 75% when W >= 0.5R + 2O) is an estimate.

## 5. What I would require before making it the default

1. `tightlycoupled` run with real models, 3 repeats, `--max-parts 4`: `PASS` for "at most 2 parts" on every repeat. A single repeat with 3 or more parts is a no.
2. `fourindep` repeated on at least one more provider setup, and one more task shape that is not four equal modules (a task with a shared helper, and `fourmods`), each at 3 repeats, with the three objectives met and zero extra defects.
3. A resume test with real providers: stop a build mid-part, resume, same result.
4. A way for a person to earn the gate record that does not depend on this repository's maintainers' build hash, or a decision to drop the gate for a measured configuration; today `enabled: true` is not enough on its own.
5. The cost of a wrong plan: a measured number for what an over-split run costs in tokens and time against sequential, so the default's downside is known.
6. Documentation that agrees with the code (`README.md` still says `maxParts` is up to 2).

Until then the default stays off, and the swarm is for a person who has earned the gate record for their build and accepts the unmeasured parts above.
