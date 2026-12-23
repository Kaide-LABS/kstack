# Flaky test report (branch `fix/flaky-tests`, from `main` d992b5e)

Machine: Linux, 4 cores. Node 22.24 and node 24.24 were both available and both were used for the proof runs.
Windows could not be run here. The CI run for the branch push is described at the end.

Short version: 5 of the 8 tests have a fix I can show works (or can reason about); 1 (test 8) I could not reproduce and did **not** fix;
tests 2 and 3 are fixed through a product change whose link to the CI failures is reasoned, not reproduced (I could not make them fail on Linux).
Two of the fixes are real product bugs.

## 1. `parts-limits.test.ts` : "the token cap is one total for the parts..."
- **Cause (test race).** The test named the "first" part by who ran first and assumed that part also gets the slot for its second turn. Both parts queue
  their second turn after the slot is freed, and which one reaches the queue first depends on how long each part spends between turns. When the
  other part's turn wins, the opposite parts end up built and stopped. The product is right either way (one part built, one stopped, cap crossed once).
- **Fix.** The test takes the built part from the result and checks every same assertion on it and on the other part. Nothing was loosened: it still
  requires exactly one built and one stopped part, 3 turns, the overshoot figures, the stop reason, worktrees and ledgers.
- **Proof.** The named test: 30 of 30 on node 22, 30 of 30 on node 24. The whole file: 3 of 3 on each (a run of the file takes about 85 s).
  I could not make it fail before the fix on this machine (12 runs under CPU load, 0 failures), so the cause is from reading the scheduler (FIFO queue) and the test.
- **Not verified:** the failure itself was not reproduced.

## 2 and 3. `turn-monitor.test.ts` AC4 and `exec-activity.test.ts` AC2 (stalled although the fake kept working)
- **Cause (product bug, found by reasoning).** `spawnMonitored` judged a stall from the time a probe round *ended*. A probe (git, file stat) reads its
  evidence at one moment and can answer much later on a busy machine, so a round whose evidence was a moment old but which took a whole stall window to
  return stopped a turn that was making commits or changing files. This contradicts the function's own comment ("a slow probe can delay a stop but never cause a false one").
- **Fix.** `src/util/exec.ts`: the stall check uses the time the round began. A stall still comes, one round later at most, when the evidence stays the same.
  New test in `exec-activity.test.ts` ("a probe that answers slowly cannot cause a stall...") uses a scripted probe (no machine speed involved): it
  **fails before the change** (stop in round 3) and passes after, and it also checks that a real stall is still found.
- **Proof.** Both files, 30 runs each, node 22 and node 24: 120 of 120 passed. Before the change I also ran AC4 (turn-monitor) 25 times and AC2/AC4
  (exec-activity) 20 times on node 24 under heavy CPU load, plus 30 loops of both files with a second test suite running beside them: 0 failures. So
  I **could not reproduce the CI failures here**; the link between this bug and those two CI failures is an inference, backed by the scripted test.
- **Not verified:** that these two CI failures were this cause. If they come back, the next place to look is `commitScale`/`loadScale` in `fake-provider-kit.test.ts`
  (the windows are sized from one measurement taken before the test).

## 4. `bench/lib/resume.test.ts` : kill the benchmark part-way (Windows)
- **Cause (product bug plus a hammering test).** `writeAtomic` renamed the temporary file over `results.json` once. Windows refuses a rename onto a file
  another process has open at that moment. The test read `results.json` every 5 ms, so it was such a process; the benchmark stopped on the failed save, `results.json`
  stayed one run short, and the test waited its full 60 s and reported only "never wrote results.json".
- **Fix.** `bench/lib/results.ts` retries the rename briefly (the same helper the code index uses). The test polls every 50 ms and says how many runs were saved
  and what the benchmark wrote to stderr when the benchmark ends early or the wait runs out.
- **Proof.** 30 of 30 on Linux node 22, 30 of 30 on node 24. These runs cannot show the Windows failure, because Linux does not refuse such a rename.
- **Not verified on Windows by me.** This is reasoning from the code.

## 5. `parallel-phase-many.test.ts` (Windows)
- **Already fixed on `main`** by a54c1c0 (the two providers' first turns meet at a barrier instead of a 40 ms pause; the kill test waits for the parts index to say
  "built"). The CI failures in the list match the code before that commit. I made no change.
- **Not verified on Windows by me;** see the CI result below.

## 6. `install-share.test.ts` (Windows, "a relative link stays relative")
- **Already addressed on `main`** by a54c1c0 (the check accepts the backslashes Windows reports, and still requires the link to be relative and to name the same place).
  The product code copies links as they are (`verbatimSymlinks: true`). I made no change.
- **Not verified on Windows by me;** see the CI result below.

## 7. `live-turn.test.ts` : "no prompt text, file contents ... " (Windows, ENOENT)
- **Cause (test race).** The live file is written in the background, queued behind earlier writes. The test slept 30 ms and then read it; on a slow Windows runner it did not exist yet.
- **Fix.** The test awaits `flushLiveTurns()`, which resolves when the queued writes have landed. The leak checks are unchanged.
- **Proof.** 30 of 30 on node 22 and node 24 on Linux (it did not fail on Linux before either). **Not verified on Windows by me.**
- Note: the neighbouring test "the live file is written throttled..." also waits a fixed 1500 ms. It was not in the list, so I left it.

## 8. `turn-resume-e2e.test.ts` : "AC12/AC13/AC17: a stalled phase is carried on..." and the "simulated crash" git add failure
- **NOT FIXED. I could not reproduce either failure.** The file ran 8 of 8 on node 24 with four other test suites running beside it, and once in the whole-suite run.
- What I know: "Cannot read properties of undefined (reading 'req')" means the carry-on finished without any provider call being recorded, so the run ended
  before dispatching. Why it ended is not visible in the test, because it read `calls[0]` directly. A likely suspect for the `git add` failure is two git processes
  contending for `.git/index.lock` (the fake provider's `git add` against another git call of the pipeline), but I did not confirm it.
- **Change made (diagnostic only).** The test now asserts that a call exists and prints the run's status if not, so the next CI failure names its reason. This does not make the test more reliable.

## Whole suite (`npm test`, node 22, Linux)
tests 3513, pass 3473, fail 2, skipped 38.
- `watch-e2e.test.ts` "compiled dist/cli/main.js ...": needs `npm run build` first (dist is missing here). Not related to this work.
- `no-progress-stop.test.ts` "a spinning grandchild is killed ...": fails the same way on unmodified `main` code (I swapped the original `exec.ts` back in and got the same 1 failure), so it is not caused by this branch. It is deterministic here, probably this sandbox.

`node scripts/test-tiers.mjs --check` passes; no test file was added or renamed.

## CI on the branch push
The workflow "CI (tiered, branch pushes)" ran on the push of the five fix commits (before this report was added). Result: **success** on every job:
branch tier on ubuntu-latest (node 22) and on windows-latest (node 22, shards 1/3, 2/3, 3/3), and the test manifest. The Windows shards ran 326 test files in all, including
tests 4, 5, 6 and 7. That is **one** run, so it is a good sign, not proof that the Windows flakes are gone: they failed only some of the time before. The workflow does not run node 24.
