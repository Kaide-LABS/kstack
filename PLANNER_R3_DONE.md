# Planner repair round 3: done

Final head of fix/planner-parts: a5176c1949f4a2b7b3ef5e6f3796480ac170e077

- Items 1-6 done, each with a test that failed on b640ecd (manypart 22-26 and fourindep test 4, pipeline 25, parallel-many-planning 3-4), item 7 merged origin/main (one conflict, scripts/test-tiers.json, kept both entries).
- typecheck ok; tiers check ok (332 files).
- Full npm test, node 22.24.0: before merge 3552 tests / 3512 pass / 2 fail / 38 skipped; after merge 3586 / 3546 / 2 / 38. The 2 failures are the known ones (watch-e2e needs a build; no-progress-stop spinning grandchild).
- Changed test files, 20 runs each: node 22.24.0 20/20, node 24.24.0 20/20 (also the merged bench files). No failure in any loop.
- Not verified: any model behaviour (over- or under-splitting), a real bench timeout with the full osa binary, the real terminal look of the gate.
- Details: docs/osa/PLANNER_REPAIR_2026-12-23.md, section Round 3.
