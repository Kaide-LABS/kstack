# Planner repair round 2: done

Branch fix/planner-parts, final head commit: b640ecdc6d77021b396e77ea505f34722422195b

All six items done (details in docs/osa/PLANNER_REPAIR_2026-12-23.md, "Round 2").

- typecheck clean; test-tiers --check ok (327 files, no manifest entries changed).
- Full npm test, node 22.24.0: 3546 tests, 3506 pass, 2 fail (known: watch-e2e needs a build; no-progress-stop spinning grandchild), 38 skipped.
- Changed/new test files (intake, pipeline, parallel-many-planning, manypart, bench, resume), 20 runs each: node 22 0 failures, node 24 0 failures (120 runs each). No test rewritten.
- New tests failed on 1da2b52 and pass now (compare 3, planning 4, cut notice 4).
- New bench task fourindep (38 checks), reference passes all, own tests pass.
- Not verified: no real model run; over- or under-splitting can only be shown by one. Nothing merged or rebased onto main; no PR.
