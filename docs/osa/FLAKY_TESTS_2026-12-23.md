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

---

# Round 2 (review of the branch by an independent Opus run, and one more Windows CI flake)

Same machine as round 1. "30 of 30" means 30 separate `node --test` runs in a row, each on node 22.24.0 and node 24.24.0 (both 30/30 unless stated).
The two node versions ran side by side, so the machine was loaded.

## R2.1 Review defect 1: the no-progress windows in `spawnMonitored` (real defect)
- **Cause.** Round 1 moved the stall check to the round's start, but the CPU window (`busyChildMs`) and the churn window (`churnChildMs`) still measured
  `now()` at the moment a slow probe's answer arrived. A probe that answers later than the window made a turn whose last file evidence was one poll old look
  silent for longer than the window. Both windows are on by default (`src/dispatch/turn.ts`), so in production a turn could be stopped early by up to one round.
- **Fix.** `cpuSince` and `anySince` use `roundStartedAt`; so does the blind-round `stallHeldBack` flag (it only changes what the report says). The doc comment of
  `spawnMonitored` now says exactly this: the stall check and the two windows are measured to the round's start and can be delayed by at most one round; the
  ceiling is a separate timer.
- **Proof.** The reviewer's repro is committed as two cases in `src/util/exec-activity.test.ts` (cpu, churn). Before the fix both failed in round 3
  (`{"cause":"cpu",...,"sinceMs":1550}` and `{"cause":"child_activity",...,"sinceMs":1552}`); after it both pass. Two more cases show that busy children with no other
  sign of life are still stopped at their window (stop reason `stall`, cause `cpu` / `child_activity`, `sinceMs` at least the window and far below the ceiling).
  `exec-activity.test.ts` as a whole: 30 of 30 on node 22 and on node 24.
- Not run: the other test that covers this code, `no-progress-stop.test.ts`, was not looped; it ran once in the full suite (its "spinning grandchild" case fails, as on `main`).

## R2.2 Review defect 2: parts-limits test lost the queue-order link (low)
- **Cause.** In round 1 the test took the built part from the result, so it no longer checked how the outcome relates to the queue order.
- **Fix.** New optional, tests-only dep `wrapScheduler` of `runParts` (default: the scheduler as it is). The test records the order of slot requests and of grants around the
  real scheduler and asserts: grants equal requests; four requests; the third turn run (`h.log[2]`) is the built part's second turn, which is the earlier of the two
  second-turn requests. Both outcomes of the race stay allowed.
- **Limit worth knowing.** With two parts at most one turn is ever waiting for the slot, so reordering the queue (`unshift` instead of `push`) cannot be seen by this test
  (I tried it: the test passed). What it can see is a request that takes the slot ahead of a waiting one.
- **Mutation proof.** I changed `free()` in `scheduler.ts` so the slot is handed on only after 300 ms (a request arriving in between takes it first). The test failed with
  "the slot was granted in the order it was asked for" (`[0,2,1]` against `[0,1,2]`). I restored `scheduler.ts` from a copy (`git diff src/dispatch/scheduler.ts` was empty
  afterwards) and did not commit the mutation. The earlier mutation attempts (`unshift`; an immediate-grant variant) are not counted as proof: the first passed, the second
  failed only on the request count.
- **Proof of stability.** The test: 30 of 30 on node 22 and on node 24.

## R2.3 No test for the `results.ts` retry
- `writeAtomic(path, text, deps?)` now takes the same optional `{ rename, sleep, attempts }` as `renameWithRetry`; the default is the real rename (no change for callers).
- New `bench/lib/results-atomic.test.ts`: two EPERM failures then success (3 renames, sleeps 25 and 50 ms, no temp file left); ENOENT is not retried (1 rename, old file kept,
  temp file removed); every attempt failing with EBUSY throws the last error, keeps the old file and removes the temp file. 30 of 30 on node 22 and on node 24.
- Not verified: a real Windows EPERM. On Linux only the injected errors exercise the retry.

## R2.4 The ninth flaky test: `parallel-phase-many` "a seam conflict between parts 2 and 3..." (Windows: `failed to read .git/worktrees/p1-a/commondir: No error`)
- **Where the worktrees are made.** `src/dispatch/parts-run.ts:279`: with `concurrentWorktrees` on (the default; `pipeline.ts:2334`, `parallel-phase.ts:344`) only the registry reads and
  writes are queued (`inOrder()` in `parts-swarm.ts`); `git worktree add` itself (`addWorktree` in `src/verify/worktree.ts`) runs for all parts **at the same time** in one repository. So creation is
  **not** serialised, on purpose (it is the slow step).
- **Cause (candidate, not reproduced).** While `git worktree add` checks that a branch is not checked out twice it reads the admin files of every other worktree
  (`.git/worktrees/<name>/commondir`); one that another add has not finished writing gives exactly this error. A leftover `.git/worktrees/<name>` from an earlier test is not the cause here: each test has its own temp repository.
- **Fix (as built in round 2; see Round 3 for what is true now).** The creations stay concurrent. `createPartWorktree` now runs the same `git worktree add` again (up to 4 more times, 40 ms times the attempt number) only when git's message matches that
  signature, only when the failed attempt left no folder, and after removing the branch the failed attempt had already made (a branch the same call had proved did not exist). Any other failure is
  reported at once as before. I chose a retry over a per-repo mutex because a mutex would remove the concurrency that `concurrentWorktrees` exists for.
- **Proof.** New `src/verify/worktree-concurrent.test.ts`: five parts create their worktrees at once in one real repository (all five created, registry and `git worktree list` agree), and three
  tests of the retry with git's answer scripted through a tests-only `runAdd` hook (two failures that leave their branch then success; another error is not retried; a race that never ends is
  reported after the last try). 30 of 30 on node 22 and on node 24 (run twice, before and after a type-only change). **The real race did not occur on Linux in 100 runs of the five-part test
  before the change, so the test cannot show that the race is gone.** The scripted tests show only that the retry does what it says.
- **Unverified on Windows.** I could not run Windows. Whether git's real message on Windows matches the pattern is taken from the failure text given to me; if git words it differently, the retry does not trigger.
- **Correction (round 3).** Round 2 said the retry survives the race. It did not, beyond a few milliseconds: with real git the clean-up's `git branch -D` fails with the same error, so the loop gave up after one add whenever the race lasted 20 ms or more (only a 10 ms race was survived), and the branch stayed behind. The scripted tests could not see this. The pattern also missed an absolute path with a space. Both are fixed in Round 3.
- Risk to know (the review found it did not occur: git names the new admin folder `p1-b1`): if git leaves its own `.git/worktrees/<part>` folder behind after the failure, the retry fails with "already exists" and that second message is what is reported.

## R2.5 Nits
- `turn-resume-e2e.test.ts`: `osaRunStatus` runs only when no provider was called (and a throw in it is folded into the message). 30 of 30 on node 22 and on node 24.
- `bench/lib/resume.test.ts`: whether the benchmark had ended is read before `results.json`. 30 of 30 on node 22 and on node 24.
- `FLAKY_REPORT.md` moved to `docs/osa/FLAKY_TESTS_2026-12-23.md` (`git mv`; the move is in the commit of R2.4, because it was staged when that commit was amended).
- `scripts/test-tiers.json` updated for the two new test files (328 files). Exactly two entries were added (`bench/lib/results-atomic.test.ts`, `src/verify/worktree-concurrent.test.ts`) and no other entry changed (the round 2 review checked the diff).

## Round 2 whole suite and checks
- `npm run typecheck`: clean. `node scripts/test-tiers.mjs --check`: manifest ok, 328 test files.
- `npm test` (node 22, Linux): tests 3523, pass 3483, fail 2, skipped 38. The two failures are the known unrelated ones: `watch-e2e` "compiled dist/cli/main.js ..." (no build) and
  `no-progress-stop` "a spinning grandchild is killed ...".
- Still not verified: everything on Windows (R2.3, R2.4), the causes of the round 1 CI flakes 1 to 3 and 8 (see above).

# Round 3 (review of round 2: `origin/review/flaky-tests-2`, verdict YES-AFTER-FIXES)
The review accepted the `exec.ts`, parts-limits and `results.ts` work. Its defects were all in `addWorktreeRetrying` (`src/verify/worktree.ts`). One commit per item.

## R3.1 The retry gave up on the race it exists for (most severe)
- **Cause.** With a real half-written `commondir`, the first `git worktree add -b` fails but has made the branch. The retry's clean-up `git branch -D` reads every worktree's admin files too and fails with the same message, so the loop returned after one add (`calls=1`) for any race of 20 ms or more, and the branch was left behind.
- **Fix.** Clean-up is one step ("is the branch there, delete it") whose failure is classified: not the race (return at once, as before), the race (wait with the same back-off and repeat). Every wait, before an add or inside the clean-up, draws on ONE budget `ADD_RACE_RETRIES = 4` (waits of 40, 80, 120, 160 ms): at most 5 adds and at most 400 ms of waiting. When the budget ends, one last clean-up is tried; if the branch is still there, the error says so ("the branch ... made by the failed attempt could not be removed and is left behind"). A `rev-parse` that fails with the race is retried the same way.
- **Proof.** New `src/verify/worktree-race-real.test.ts`, real git, `commondir` emptied just before the first add and restored by a timer: holds of 10, 20, 60 and 150 ms each end with the worktree created, the branch exactly once, the worktree listed once, registry `created`, at most 5 adds (a 10 ms hold is sometimes over before git reads the file, so one add is allowed; my first version demanded two and failed 3 of 60 runs); a 2000 ms hold (longer than the whole back-off) fails the part with the race message in under 1.9 s, with at most 5 adds, and the branch is either gone or named as left behind in the error. **Before the fix** (on the round 2 code) 20, 60, 150 ms and the failure test FAILED, 10 ms passed. After: all pass. Counts of 30 consecutive runs are in "Round 3 proof" below.
- **Not verified.** Windows. On Linux the race was made by hand (emptying `commondir`); a natural one never happened. How long the Windows race lasts is unknown: if it outlasts 400 ms the part still fails (now with the branch removed if the race ended before the last clean-up, and otherwise named as left behind).
- Observed, not changed: in the failure case the branch can remain, because deleting it needs git to read the same files. The error says so instead of hiding it.

## R3.2 A cancel during the retry threw
- **Cause.** The retry's own `rev-parse`, `branch -D` and its back-off sleep were not wrapped like `addWorktree`; an abort landing between them threw `RunCancelledError` out of `createPartWorktree` and left the registry entry `intended`.
- **Fix.** The whole retry runs inside a catch of `RunCancelledError` that returns exit code -1 (as `addWorktree` does), so `createPartWorktree` returns `{ created: false, cancelled: true }` through `recordCancelledCreation`. The sleep is the module's `cancellableSleep`, so a cancel no longer waits out a back-off.
- **Proof.** New `src/verify/worktree-cancel.test.ts` (the review's repro 2: a scripted add that aborts with `setImmediate`): asserts the cancelled shape and the entry state `removed` or `kept`, not `intended`. It FAILED before the fix (RunCancelledError escaped) and passes after.
- **Not verified.** Windows; the narrow timing window of a cancel is hit here only because the test aborts at that moment on purpose.

## R3.3 `ADD_RACE` did not match an absolute path with a space
- **Cause.** `\s+\S*worktrees` cannot step over a space in `fatal: failed to read /tmp/x/g2 sp/r/.git/worktrees/w1/commondir: Success` (a linked worktree of a repository whose path has a space) or `C:/Users/Jane Doe/proj/.git/worktrees/p1-a/commondir`.
- **Fix.** `/failed to read .*?worktrees[\\/][^\\/]+[\\/](commondir|gitdir|HEAD)\b/i` (the reviewer's pattern), exported for the test.
- **Proof.** New `src/verify/worktree-add-race.test.ts`, table-driven: 8 matching strings (relative form, both path examples, backslashes, gitdir, HEAD, after progress lines) and 7 that must not match ("is already checked out at", "already exists", a branch-name conflict, another file under `worktrees`, another read failure, an unrelated failure, empty); plus a no-blow-up check (a 240 KB line with one start, and 1,000 starts; the pattern is linear per start, so the worst case is bounded by the size of git's stderr; my first version with 20,000 starts was quadratic and took 2 s, so I cut it). Before the fix 3 of the matching cases failed.
- **Not verified.** The real Windows wording; the pattern is only as good as the text given to me.

## R3.4 Documentation and nits
- R2.5 and R2.4 corrected above. In `worktree.ts`: the check-then-act comment now says the branch was found absent just before and the name is per run and part; `AddWorktree`, `ADD_RACE` and `ADD_RACE_RETRIES` each have their own comment. In `worktree-concurrent.test.ts`: one blank line, imports grouped. `parts-limits.test.ts`: the comment says a two-part test cannot see a last-in-first-out queue (the scheduler's own tests do).

## Round 3 proof and checks
- Four files (`worktree-race-real`, `worktree-cancel`, `worktree-add-race`, `worktree-concurrent`) run together, 30 consecutive runs: node 22.24.0 30 of 30, node 24.24.0 30 of 30 (Linux). An earlier 30-run loop failed 4 and 1 times for two flaws in my own new tests (a quadratic "linear time" input, and demanding two adds for a 10 ms hold); both tests were corrected, the loops restarted from zero and the counts above are from the corrected tests.
- Fail-before: the three new real-git and cancel tests were run on the round 2 code first: 20, 60, 150 ms, the long-hold test and the cancel test failed; 10 ms passed.
- `npm run typecheck`: clean. `node scripts/test-tiers.mjs --check`: ok, 331 files after `--update`, which added exactly three entries (`worktree-add-race`, `worktree-cancel`, `worktree-race-real`, all fast) and changed none.
- `npm test` (node 22, Linux): tests 3545, pass 3505, fail 2, skipped 38. The two failures are the known unrelated ones (`watch-e2e` needs a build; `no-progress-stop` spinning grandchild).
- Not verified: everything on Windows.

# Round 4 (review of round 3: `origin/review/flaky-tests-3`, verdict YES-AFTER-FIXES)

## R4.1 The long-hold test flaked when git was slow (test only)

`worktree-race-real` "outlasts the whole back-off" held the file broken for a fixed 2000 ms and bounded the call by a fixed 1900 ms, so git's own run time (about 11 processes) counted. Now: `createPartWorktree` has a test-only `onWait` hook that reports each back-off sleep; the test asserts at most 4 waits totalling at most 400 ms, and no wall-clock bound. The file stays broken until the creation call has returned, and is then restored (no fixed hold). The restore write is failure-safe: a rejected write is returned as an error and fails the test with its cause instead of hanging to the 60 s timeout.

Before/after, with a `git` wrapper on PATH that sleeps 150 ms before the real git: old test file: 4 passed, 1 failed (the long hold); new test file: 5 of 5 pass at 0, 150 and 300 ms per call. The 10, 20, 60 and 150 ms hold cases passed with the wrapper at 150 ms on the old test and still pass on the new one (and at 300 ms), so they needed no change.

## R4.2 A clean-up that left the branch without saying so (`worktree.ts`)

`addWorktreeRetrying` now returns through one message builder (`stillThere`) whenever the clean-up stops with the branch present, not only when the budget ends. New test in `worktree-concurrent.test.ts`: a scripted add makes the branch and checks it out in another worktree, so `branch -D` is refused; the reason must name the branch and say "is left behind". Fails on the round 3 code (reason had no such text), passes now.

## R4.3 Nits

The `ADD_RACE` comment now says the scan is quadratic with many `failed to read ` starts (no code change). When `rev-parse` itself fails for another reason the message says "whether the branch ... is still there could not be checked" instead of "is left behind".

## Round 4 proof and checks

- Four worktree files, 30 runs each: node 22.24.0 120/120 pass, node 24.24.0 120/120 pass. The same loop with the 150 ms git wrapper: 120/120 on both nodes.
- `npm run typecheck`: exit 0. `node scripts/test-tiers.mjs --check`: manifest ok, 331 files; no new test files, so no manifest entry changed.
- `npm test` (node 22): tests 3546, pass 3506, fail 2 (the known `watch-e2e` needing a build and `no-progress-stop` "spinning grandchild"), skipped 38.
- Not verified: Windows (real race wording and process start time there); the slow git is simulated with a wrapper. CI on the new head was not read.
