# Windows path fix on fix/planner-parts

Head commit: 2316103 (pushed to fix/planner-parts, normal push).

## What changed
- New bench/lib/posix.ts: toPosix() turns backslashes into forward slashes.
- bench/lib/manypart.test.ts: the fourindep reference listing (readdir recursive) goes through toPosix; the expectation is unchanged. New test "toPosix" feeds backslashed paths through it.

## Audit of the other tests changed on the branch
- Only manypart.test.ts:138 listed paths from readdir(recursive). The fourmods test uses explicit forward-slash paths and join(), so it is not affected.
- bench/lib/measure.ts readdir(recursive) only passes entries to join(), which is fine on Windows.
- No other path-separator, CRLF, case-sensitivity or hard-coded /tmp problems found. /tmp in intake.test.ts and parallel-many-planning.test.ts is a fake cwd/path never touched on disk. Split on "\n" is of strings the code builds itself.

## Numbers
- Simulation: toPosix test fails with an identity function (pass 0, fail 1) and passes with the fix.
- typecheck ok; test-tiers --check ok (332 files).
- manypart.test.ts 20 runs: node 22 0 failures, node 24 0 failures.
- Full npm test on node 22: 3588 tests, 3548 pass, 2 fail (watch-e2e needs a build; no-progress-stop spinning grandchild), both known and unrelated.

## NOT verified
- Windows itself. Only simulated on Linux; confirm with the windows-latest CI run on PR 10.
