# Review of `fix/flaky-tests`, round 3 (5 commits 08dc402..1208cda)

Reviewed on its own evidence: every claim was re-run on Linux (4 cores, git 2.43.0, node 22.24.0 and node 24.24.0). The round 3 report (`docs/osa/FLAKY_TESTS_2026-12-23.md`, "Round 3") was not trusted. The repro tests were run from scratch worktrees (round 3 with two counters added to `worktree.ts`: one logs each wait, one logs each clean-up round; round 2 = 08dc402's `worktree.ts` swapped in). Nothing of them is committed.

## Findings (most severe first)

DEFECT: src/verify/worktree-race-real.test.ts (the "outlasts the whole back-off" test) | the job's criterion "not timing-dependent in a way that will flake on a slow Windows runner"; the test pairs a fixed 2000 ms hold with a fixed 1900 ms bound, but a failing creation runs about 11 git processes (1 add plus 5 clean-up rounds of `rev-parse` and `branch -D`) on top of the 400 ms of sleeps | the test file run with a `git` on PATH that adds a fixed delay per call before running the real git (a stand-in for slow process start on Windows: Defender, a loaded runner) | expected: still passes (the product code is right: ≤5 adds, ≤400 ms of sleep). Actual: +50 ms per call passes; +100 ms per call fails `the back-off is bounded: 2150 ms`; +150 ms per call fails `created` (the 2000 ms hold ends before the last clean-up, so the part is created and `assert.equal(result.created, false)` fails). The other four holds (10, 20, 60, 150 ms) pass at every delay. It is the same kind of mistake as the 10 ms test the author had to fix: a wall-clock bound that counts git's own run time. Fix: measure only the sleeps (or allow 400 ms plus the number of git calls times a generous per-call allowance), and make the hold last until the test ends instead of a fixed 2000 ms (restore `commondir` after `createPartWorktree` returns).
DEFECT: src/verify/worktree.ts (`addWorktreeRetrying`, the `"other"` exit of the clean-up loop) | the round 3 rule "nothing is silently left behind" (test name, and the assertion `a branch left behind must be said in the error`) and the doc comment "When the budget ends with the branch still there, the error says that it is left behind". Only the out-of-budget exit (`giveUp`) says so | the add fails with the race message after making the branch, and the clean-up's `branch -D` then fails with an error that is NOT the race (repro: a scripted add makes the branch and checks it out in another worktree, so `branch -D` answers "cannot delete branch … checked out at …"; a ref lock held by another process would do the same) | expected: the reason names the branch left behind, as `giveUp` does. Actual: `{"created":false,"reason":"git worktree add failed: fatal: failed to read .git/worktrees/p1-a/commondir: No error"}`, branch `osa/11111111/part-p1-b` still there, registry entry `removed`, and the next creation of the part is refused ("already exists; it is not reused") with nothing in the first error to explain why. Low severity (needs a second, different failure during the clean-up). Fix: return through the left-behind message whenever the clean-up stops with the branch still present, not only when the budget runs out.

## Per attack-list item: what I ran

1. **Retry state machine.** States: ADD → (ok | not race | cancelled → return) → folder exists? → return (kept) → budget spent? → GIVEUP; else CLEAN: `rev-parse` (exit 1 → GONE; exit 0 → `branch -D`; other exit → classify its stderr) → GONE / OTHER (return added) / RACE (wait, or GIVEUP if no budget) → after GONE, wait unless the clean-up already waited → ADD. GIVEUP = one last clean-up round without a wait → "gone" returns the plain error, else the error names the branch left behind. Each pass back to ADD takes at least one wait, and each RACE takes one, from one counter (`waits` ≤ 4, sleeps 40/80/120/160 ms), so there are at most 5 adds and 400 ms of sleep. Nothing is counted twice (`waited` skips the extra wait). Scripted race on every add: with no branch made, 5 adds, waits [40,80,120,160], 460 ms; with the branch made each time, 5 adds, the same waits, 508 ms, and no branch left. Real git, `commondir` emptied before the first add and restored after a hold (3 runs each, the same every time):
   - 10 ms: 2 adds, waits [40], created.
   - 20 ms: 2 adds, waits [40], created.
   - 60 ms: 2 adds, waits [40], created.
   - 150 ms: 2 adds, waits [40,80], created.
   - 390 ms: 2 adds, waits [40,80,120,160], created in 494 to 502 ms.
   - 410 ms: 2 adds, waits [40,80,120,160], created. The restore lands at 429 to 436 ms because the git calls add time.

   After each created case the repository held 1 branch, the listed worktree and its admin folder, and the registry entry was `created`. 2000 ms: 1 add, 4 waits (400 ms), failed in 490 to 502 ms with "… (the branch osa/11111111/part-p1-b made by the failed attempt could not be removed and is left behind)". The branch was left, the registry entry `removed`, no folder and no admin folder, and a second creation was refused ("already exists").

   A different part (p1-c, real add) created at the same moment as the race, with both creations behind a shared `serialize` gate as production uses it: holds of 20, 150 and 410 ms gave both parts created (6 of 6 runs for 150 and 410 ms). The 2000 ms hold failed both parts, each with its own left-behind message and its own 4 waits, both entries `removed`. Without the gate the registry lost updates (`p1-b:intended`). That breaks the documented contract of `serialize` (an absent gate means the caller creates one part at a time) and is not a defect.

   A branch that existed before the call: `createPartWorktree` checks it before the add and refuses it. In the window between that check and the add, git 2.43 `worktree add -b` on an existing branch answers "a branch named 'userb' already exists" (exit 255) even while `commondir` is half-written. That does not match `ADD_RACE`, so the retry never deletes it. The code itself proves nothing here: it relies on git's order of checks and on the per-run, per-part name. `branch -D` refused because the branch is checked out: the second finding. SIGKILL of the add after 2, 5, 10 or 20 ms:
   - 2 ms: branch made, no folder, entry `removed`, reason "Preparing worktree …".
   - 5 and 10 ms: folder and admin folder left, entry `kept`.
   - 20 ms: created.

   Exit code null and no race text, so there was no retry in any case. The same as before the retry.
2. **Cancel.** These were run with my repro 2 still passing on the branch (`worktree-cancel.test.ts` is the same repro):
   - Abort before the first add (from `afterIntent`, real add): `{created:false,cancelled:true}`, entry `removed`, nothing left.
   - Abort in the back-off sleep after the branch was dropped: cancelled shape, waits [40] cut short, entry `removed`, no branch.
   - Abort in the sleep while the real race keeps the branch: cancelled shape, entry `kept`, branch left, no folder.
   - Abort during `rev-parse`: a `git` wrapper on PATH sleeps 1 s for that subcommand, and the abort comes at 300 ms. Cancelled shape, entry `kept` (the branch was there).
   - Abort during `branch -D`: the same set-up. Cancelled shape, entry `kept`.

   No case threw or left the entry `intended`. `pgrep` found no git child left over after any of them, and nothing was left on disk that the registry does not record.
3. **`ADD_RACE`.** Real git 2.43 messages: from the main checkout `fatal: failed to read .git/worktrees/other-wt/commondir: Success` (old and new pattern match); from a linked worktree of a repository under `…/msg dir/main repo/` the absolute form with spaces (new pattern matches, round 2 pattern does not). On 2.43 an empty or missing `gitdir` or `HEAD`, or a missing `commondir`, does NOT make `worktree add` fail, so those table entries could not be produced from real git. Non-race messages: "already checked out", "already exists", the branch-name conflict, `…/locked` do not match. It matches only made-up text: a path that itself contains `failed to read …worktrees/x/HEAD`, a quoted path (`'…/gitdir'`, which is right), `HEAD.lock` (the `\b`). None is a real git message. Speed: worst case is quadratic, not linear (nit below), and needs stderr hundreds of KB long. The table against round 2's pattern (exported for the run): 3 of 8 MATCH cases fail (Linux absolute path with space, Windows path with space, backslashes with space), the other 13 cases pass on both.
4. **New tests on round 2 code** (08dc402's `worktree.ts` swapped in):
   - `worktree-race-real`: 20, 60, 150 ms and the long hold fail; 10 ms passes on both.
   - `worktree-cancel`: fails, as it should.
   - `worktree-add-race`: the file fails to load, because round 2 does not export `ADD_RACE`. With it exported, see item 3.
   - `worktree-concurrent`: 3 of 3 pass on both (unchanged since round 2).

   The tests that pass on both prove nothing about round 3. Timing: the cancel test aborts with `setImmediate` after the add's promise resolves, so the abort always lands during `exists(path)` / the first spawn, and on round 3 code every landing point returns the cancelled shape, so it does not flake. The short holds pass at every git delay tried. The long hold flakes (first finding).
5. **Numbers.** See VERIFIED CLAIMS.
6. **Whole branch.** `git diff --name-status origin/main...origin/fix/flaky-tests`: 16 files, none named `zz-review*`, no `FLAKY_REPORT.md` or `REVIEW_FLAKY*` in the tree. No `console.log`, `debugger`, `.only`, TODO/FIXME or secrets in added lines. Test-only hooks: `runAdd` (createPartWorktree hooks) and `wrapScheduler` (`PartsRunDeps`). The only production caller, `src/dispatch/parts-run.ts:280-281`, passes `deps.worktreeHooks`, whose type has only `afterIntent`, so production cannot reach `runAdd`. `wrapScheduler` is not set by `src/osa/parallel-phase.ts` (checked in round 2, unchanged).

## VERIFIED CLAIMS

- The four worktree files (`worktree-race-real`, `worktree-cancel`, `worktree-add-race`, `worktree-concurrent`), 30 runs each: node 22.24.0 120 of 120 file runs passed, node 24.24.0 120 of 120. The two loops ran side by side with my repros running in other worktrees, on a clean checkout of 1208cda.
- `npm test`, node 22: tests 3545, pass 3505, fail 2, skipped 38 (5 min 54 s), the report's numbers. The 2 failures are the known ones: `watch-e2e` "compiled dist/cli/main.js serves watch and status --json …" and `no-progress-stop` "real processes: a spinning grandchild is killed …".
- `npm run typecheck`: exit 0. `node scripts/test-tiers.mjs --check`: "manifest ok: 331 test files (269 fast, 62 slow, threshold 5s)". Manifest diff against main: 5 entries added (`bench/lib/results-atomic`, `src/verify/worktree-add-race`, `worktree-cancel`, `worktree-concurrent`, `worktree-race-real`), 0 lines removed or changed. Round 3 added exactly the three it claims.
- R3.1: the round 2 defect is fixed. Real races of 20 to 410 ms are now survived with ≤5 adds and ≤400 ms of sleep; past the budget the error names the branch left behind.
- R3.2: the cancel defect is fixed at all four points tried (before the add, in the sleep, in `rev-parse`, in `branch -D`).
- R3.3: the new pattern matches the absolute-path-with-space message from real git.
- Fail-before: the report's list matches what I saw (10 ms passes on round 2, the rest fail).

## NOT VERIFIED

- Anything on Windows: the real race wording, how long it lasts, and real git process start time there. The flake in the first finding is shown with a delaying `git` wrapper, not on a Windows runner.
- Other git versions: that `worktree add -b` checks for an existing branch before it reads other worktrees' admin files (the retry relies on this so it never deletes a branch it did not make); and `gitdir` / `HEAD` race messages, which 2.43 does not produce.
- CI on 1208cda: not read.

## NITS

- src/verify/worktree.ts: the comment on `ADD_RACE` says "a long line is scanned in linear time". It is quadratic when there are many `failed to read ` starts: 108 KB 265 ms, 432 KB 4077 ms (alternating `failed to read worktrees/x/`). Harmless for git's short stderr, but the comment is wrong, and the test's own comment admits it ("each further … adds one more scan").
- src/verify/worktree.ts: a creation that fails with the branch left behind is recorded `removed`, while `recordCancelledCreation` uses `removed` to mean "nothing was left behind, so the part can be created again". A re-creation is then refused. The reason text says so. It was the same before round 3 for any failed add that left a branch.
- src/verify/worktree.ts: `giveUp` says "could not be removed and is left behind" for any clean-up result other than "gone", including a `rev-parse` that failed for another reason, when the branch may not exist.
- src/verify/worktree-race-real.test.ts: the restore is `void writeFile(...).then(resolve)`. If that write rejects (EBUSY/EPERM on Windows while git holds the file), `restored` never settles and `cleanup()` hangs until the 60 s test timeout instead of failing with the cause.
- src/verify/worktree.ts: `ADD_RACE`'s `[^\\/]+` also matches newlines, so a match can cross lines. That is harmless here.

MERGE VERDICT: YES-AFTER-FIXES, the retry and cancel code in `worktree.ts` is now right (bounded, never throws on cancel, survives real races up to the budget), but the new long-hold test will flake on a slow Windows runner, and one clean-up exit still leaves a branch without saying so, so fix those two before merging.
