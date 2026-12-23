# Round 4 done

Head of fix/flaky-tests: 5574b04438ba363a2ebb961e243c448b4b5d393c

- Defect 1 (long-hold test flake) fixed: sleeps measured through a test-only onWait hook, file restored after creation returns, restore failure-safe. With a 150 ms git wrapper the old test failed, the new one passes; the 10/20/60/150 ms holds were stable and unchanged.
- Defect 2 (left-behind message) fixed with a new test (fails before, passes after). Nits: ADD_RACE comment, "could not be checked" wording.
- Four worktree files x30: node 22 120/120, node 24 120/120; with 150 ms git wrapper 120/120 on both.
- typecheck ok; test-tiers --check ok (331 files, no manifest change).
- npm test: 3546 tests, 3506 pass, 2 fail (known: watch-e2e, no-progress-stop), 38 skipped.
- Not verified: Windows.
