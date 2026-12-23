# Planner repair round 1: done

Branch fix/planner-parts, final head commit: 1da2b52823bb46f996de692ee0b508da81d5a316

- Items A to H implemented; report: docs/osa/PLANNER_REPAIR_2026-12-23.md on that branch.
- typecheck clean; test-tiers --check ok (327 files, no entries changed).
- npm test on node 22: 3538 tests, 3498 pass, 2 fail (watch-e2e needs a build; no-progress-stop spinning grandchild; both known, unrelated), 38 skipped.
- Changed test files (parallel-many-planning, intake, bench manypart), 20 runs each on node 22.24.0 and node 24.24.0: 0 failures in 120 runs.
- New and changed tests fail on 0a7784a (or main's src for the weak intake test) and pass now.
- Not done: no code-level shared-module check in planPartSplit (cannot be made reliable from file lists); the 2-run INCONCLUSIVE rule applies only when a swarm run died; no real model or benchmark was run.
