# Review of `fix/flaky-tests`, round 2 (6 commits 1f3f995..08dc402)

Reviewed independently: diff read line by line, every claim re-run on Linux, 4 cores, git 2.43.0, node 22.24.0 and node 24.24.0. The round 2 report
(`docs/osa/FLAKY_TESTS_2026-12-23.md`, "Round 2") was not taken on trust. The repro tests below were run from a scratch copy and are not committed.

## Findings (most severe first)

DEFECT: src/verify/worktree.ts (`addWorktreeRetrying`) | report R2.4 and the commit message of 03ac501: "the branch it left is removed and the worktree is then created"; the retry exists to survive git's "failed to read .git/worktrees/<other>/commondir" race | a REAL git race, not a scripted one: another worktree's `commondir` exists but is empty (half-written) for 20 ms or more after the part's first `git worktree add` starts. Reproduced with real git: an extra worktree `other`, its `commondir` emptied just before the first add and restored by a timer after N ms, then `createPartWorktree` with the real `git worktree add` (repro 1 below) | expected: the first add fails, the retry removes the branch, waits (40, 80, 120, 160 ms, about 400 ms in all) and the next add succeeds once the file is restored; actual: `git worktree add -b` HAS made the branch, `git rev-parse` finds it, but `git branch -D` reads every worktree's admin files too and dies with the same "failed to read …/commondir" error, so the loop takes `return added` at once. Only one add is ever run (`calls=1`) for every race of 20, 40, 60 or 150 ms (3 of 3 runs each); only a 10 ms race was survived (`calls=2`). The part fails with the race message, the branch is left behind, and a second creation of the part is refused with "The branch osa/11111111/part-p1-b already exists; it is not reused". So the retry helps only when the race is over before `rev-parse` and `branch -D` have run; the backoff budget is never used. The scripted test ("git's failed-to-read-commondir race is tried again …") cannot see this: its fake makes the branch with `git branch` in a healthy repository, so `branch -D` always succeeds there. Fix: treat a failed `branch -D` whose stderr matches `ADD_RACE` as one more retryable step (sleep and try the delete again), and add a real-git test like repro 1.
DEFECT: src/verify/worktree.ts (`addWorktreeRetrying`, called from `createPartWorktree`) | the cancel contract of `createPartWorktree`: a run cancelled while `git worktree add` runs returns `{ created: false, cancelled: true }` through `recordCancelledCreation`, never a throw (comment of `addWorktree`: "A run cancelled before git starts gets exit code -1 rather than a throw, so the caller reads one shape") | `osa_cancel` lands after a failed add matched `ADD_RACE` and passed the `currentRunCancelled()` check, while `exists(path)` is awaited (or between `rev-parse` and `branch -D`): the next `git(...)` in the retry is spawned after the abort. Repro 2 below aborts with `setImmediate` from inside the scripted add | expected (and what 1f3f995 did): `{"created":false,"cancelled":true,…}` with the registry entry `removed` or `kept`; actual: `RunCancelledError: The run was cancelled; no further process was started.` escapes `createPartWorktree` and the registry entry stays `intended` (3 of 3 runs). With a 5 ms delay instead, the spawn is killed rather than refused and the cancelled shape comes back (3 of 3), so the window is narrow but real. The bare `rev-parse` and `branch -D` in the retry are not wrapped like `addWorktree` is. Fix: catch `RunCancelledError` in the retry and return a result with exit code -1, as `addWorktree` does.
DEFECT: src/verify/worktree.ts (`ADD_RACE`) | report R2.4: the retry triggers on git's race message | the repository given to the swarm is itself a linked worktree (a person working in `git worktree add` checkouts) and its main repository's path contains a space, e.g. `/home/u/My Projects/app`. git then prints the other worktree's admin path as an absolute path: `fatal: failed to read /tmp/claude-0/sp/g2 sp/r/.git/worktrees/w1/commondir: Success` (reproduced with git 2.43: from the main checkout git prints the relative `.git/worktrees/w1/commondir`, from a linked worktree the absolute one) | expected the pattern to match, as it does for the relative form; actual `ADD_RACE.test(...)` is false: `\s+\S*worktrees` cannot step over the space, so no retry. The same for `C:/Users/Jane Doe/proj/.git/worktrees/p1-a/commondir` (false). Low severity (a narrower pattern only means no retry, as before). Fix: `failed to read .*?worktrees[\\/][^\\/]+[\\/](commondir|gitdir|HEAD)\b`.
DEFECT: docs/osa/FLAKY_TESTS_2026-12-23.md (R2.5) | "`scripts/test-tiers.json` updated for the two new test files (328 files). The update re-measured the manifest, so a few other entries changed too." | `git diff origin/main...origin/fix/flaky-tests -- scripts/test-tiers.json` | expected some other entries changed; actual exactly two entries were ADDED (`bench/lib/results-atomic.test.ts` fast 0.28 s, `src/verify/worktree-concurrent.test.ts` fast 1.31 s) and no other entry changed. The manifest itself is right (nothing moved between tiers); the report is wrong. Documentation only.

## Repro 1 (the real race defeats the retry; run as src/verify/zz-review2-wt.test.ts)

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import { runProcess } from "../util/exec.ts";
import { createPartWorktree } from "./worktree.ts";
import { worktreeRunPrefix } from "../util/paths.ts";
const RUN = "11111111-2222-4333-8444-555555555555";
async function git(cwd: string, args: readonly string[]) { return runProcess({ command: "git", args, cwd, timeoutMs: 60_000 }); }

for (const holdMs of [10, 20, 40, 60, 150]) test(`a real half-written commondir that lasts ${holdMs} ms`, { timeout: 60_000 }, async () => {
  const repoDir = await tempGitRepo();
  const root = await mkdtemp(join(tmpdir(), "rev-wt-"));
  try {
    const baseSha = (await git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
    assert.equal((await git(repoDir, ["worktree", "add", "-b", "other", join(root, "other"), baseSha])).exitCode, 0);
    const cd = join(repoDir, ".git", "worktrees", "other", "commondir");
    const saved = await readFile(cd, "utf8");
    let calls = 0;
    const r = await createPartWorktree({ repoDir, root, runId: RUN, part: "p1-b", baseSha }, {
      runAdd: async (d, b, p, s) => {
        calls += 1;
        if (calls === 1) { await writeFile(cd, ""); setTimeout(() => void writeFile(cd, saved), holdMs); }
        const x = await git(d, ["-c", "core.autocrlf=false", "worktree", "add", "-b", b, p, s]);
        return { exitCode: x.exitCode, stderr: x.stderr };
      },
    });
    await new Promise((res) => setTimeout(res, holdMs + 50));
    const br = await git(repoDir, ["rev-parse", "--verify", "--quiet", `refs/heads/osa/${worktreeRunPrefix(RUN)}/part-p1-b`]);
    console.log(`HOLD ${holdMs}: calls=${calls} result=${JSON.stringify(r)} branchLeft=${br.exitCode === 0}`);
    if (!r.created) console.log(`HOLD ${holdMs}: second creation -> ${JSON.stringify(await createPartWorktree({ repoDir, root, runId: RUN, part: "p1-b", baseSha }))}`);
  } finally { await rm(root, { recursive: true, force: true }); await rm(repoDir, { recursive: true, force: true }); }
});
```
Result on the branch (3 runs, same each time): 10 ms `calls=2`, created; 20, 40, 60, 150 ms `calls=1`, `git worktree add failed: fatal: failed to read .git/worktrees/other/commondir: Success`, branch left, second creation refused ("already exists; it is not reused").
By hand, in the same broken state: `git worktree add -b newb …` exit 128 and `refs/heads/newb` exists afterwards; `git rev-parse --verify --quiet refs/heads/newb` exit 0; `git branch -D newb` exit 128 with the same "failed to read" line.

## Repro 2 (cancel during the retry throws; run as src/verify/zz-review2-cancel.test.ts)

```ts
// imports as above, plus runCancelScope from ../util/exec.ts and readWorktreeRegistry from ../dispatch/worktree-registry.ts
const RACE = "fatal: failed to read .git/worktrees/p1-a/commondir: No error\n";
const ac = new AbortController();
await runCancelScope(ac.signal, () => createPartWorktree({ repoDir, root, runId: RUN, part: "p1-b", baseSha }, {
  runAdd: async () => { setImmediate(() => ac.abort()); return { exitCode: 128, stderr: RACE }; },
}));
// -> throws RunCancelledError; readWorktreeRegistry(repoDir, RUN).entries[0].state === "intended"
// with setTimeout(() => ac.abort(), 5) instead: returns { created: false, cancelled: true }, state "removed"
```

## Per attack-list item: what I ran

1. **exec.ts windows (round 1 defect 1).** My round 1 repro (cpu and churn) on the branch: 2 of 2 pass (stop reason `ceiling`). With 1f3f995's `exec.ts` swapped in: 2 of 2 fail, as in round 1. The four new tests in exec-activity.test.ts against 1f3f995's `exec.ts`: the two "a slow round cannot trip the … window" tests FAIL (good); the two "a … child with no other sign of life is still stopped at its window" tests PASS on the old code too, so they prove nothing about the fix. They are guards against over-fixing: with the windows disabled (`cpuSince`, `anySince` forced to 0) both fail, so they do have a job. **The opposite error (late or never).** The new code can only stop later than the old one, never earlier (`roundStartedAt <= now()`). Measured, window 1000 ms, every probe answer 1500 ms late, file fingerprint changes only between rounds 1 and 2: rounds start at 54, 1606, 3158, 4711 ms; branch stops in round 4 at 6212 ms (`sinceMs` 1603, cpu; churn the same, 6212 ms); 1f3f995 stopped in round 3 at 4659 ms. So the stop is late by exactly one round (1553 ms), as the new comment says. Rounds cannot overlap (`schedule()` runs only after a round ends). `roundStartedAt` is a local of each round, so it cannot be stale after a blind round; `lastBlindAt` is still taken at the answer (`now()`), which only delays. A round that never returns stops every stall and window check until the ceiling, but that was so before (pre-existing) and the real probes' git calls have a 10 s timeout (`src/dispatch/activity.ts:28`). `stallHeldBack` now uses the round's start: it is only reported with a `ceiling` stop, and the condition is now the same as the stall check's (minus `lastBlindAt`), which is consistent.
2. **Worktree retry.** (a) Too narrow: the absolute-path-with-space case (third finding). Not too broad: "is already checked out at", "a branch named … already exists", "… already exists" do not match; a persistently broken foreign worktree matches, but then `branch -D` fails too and the loop returns after one add (repro 1), so no extra wait. (b) The branch is checked absent before the registry write and before `afterIntent`; the only window is between that check and the add (TOCTOU), and the name is `osa/<run8>/part-<part>`, unique per run and part; parts are unique within a run, so a branch the user or another part owns cannot be deleted in practice. `branch -D` refuses a branch checked out anywhere. (c) A pre-created `.git/worktrees/p1-b` is not a problem: git named the new admin folder `p1-b1` and succeeded. Eight `git worktree add` killed with SIGKILL after 1 to 8 ms left admin folders `k3`..`k8` with a full `commondir` and their checkout folder, so the retry stops on `exists(path)` as intended; a later add succeeded. The "already exists" risk the author names did not occur; the real risk is the first finding. (d) `runAdd` is optional in `createPartWorktree`'s hooks; the only production caller (`src/dispatch/parts-run.ts:280-281`) passes `deps.worktreeHooks`, whose type has only `afterIntent`, so production cannot pass it. `AddWorktree` and `ADD_RACE_RETRIES` are exported for the test only. (e) The retry runs for every creation, with `concurrentWorktrees` on or off; with it off the creations are gated, so it can only fire for a race with a process outside this run. **Runs:** the 5-part test 30 of 30 on each node (see VERIFIED CLAIMS); my 12-part variant, also on a 12-level-deep path with spaces in every folder name, 30 of 30 (60 test runs, run while other loops loaded the machine). **With the retry disabled** (`attempt > 0`) the 5-part and 12-part tests still pass 15 of 15: on Linux they never meet the race, so they test concurrency, not the retry (the report says this honestly).
3. **parts-limits ordering check.** `wrapScheduler` is reachable only through `PartsRunDeps`; the only production caller of `runParts` (`src/osa/parallel-phase.ts:331`) builds its deps explicitly without it. Mutations of `src/dispatch/scheduler.ts`, 5 runs each of the cap test: LIFO (`queue.pop()`) PPPPP (missed); `unshift` PPPPP (missed); a slot handed on twice per release (grant two waiters) PPPPP (missed); a second concurrent grant (`limit + 1`) FFFFF (caught, by `deepEqual`); `free()` not counting the new grant FPFPP (caught 2 of 5); a slot never released FFFFF (caught, by the 120 s timeout); a grant deferred 20 ms so a later request barges in FFFFF (caught by "the slot was granted in the order it was asked for"). The same barging mutant against the round 1 version of the test and against main's version: PPPPP and PPPPP. So the new assertion does replace the link round 1 found missing. With two parts and one slot at most one waiter is ever queued, so LIFO, `unshift` and grant-two are structurally invisible here; a 3-part variant would have two waiters and would catch LIFO and `unshift`. It does not matter: the LIFO mutant fails the scheduler's own tests ("waiters are served first come, first served" and 9 more in `src/dispatch/scheduler.test.ts`, `run-loop-scheduler.test.ts` and others).
4. **results.ts.** The test imports the real `writeAtomic` from `./results.ts`. The new third parameter is optional and passed straight to `renameWithRetry` (default `{}`: real rename, real sleep, 10 attempts), so both callers (`results.ts:88-89`) are unchanged. Every case asserts `readdir(dir)` is exactly `["results.json"]` afterwards. Mutations: retry removed (`attempts: 1`) fails cases 1 and 3; the temp-file `rm` in the `catch` removed fails cases 2 and 3. The test is sound.
5. **Manifest.** Only two entries added, none changed (fourth finding); no file moved between tiers. `--check`: 328 files, 266 fast, 62 slow.
6. **Numbers.** See VERIFIED CLAIMS.
7. **Other.** No secrets or personal data in the diff. `FLAKY_REPORT.md` is no longer at the root (moved to docs/osa). Nits below.

## VERIFIED CLAIMS

- 30 runs each, separately on node 22.24.0 and node 24.24.0 (the two loops ran side by side, clean checkout): bench/lib/results-atomic 30/30 and 30/30; bench/lib/resume 30/30 and 30/30; parts-limits "the token cap is one total…" (name pattern) 30/30 and 30/30; src/osa/turn-resume-e2e 30/30 and 30/30; src/util/exec-activity (whole file, the four new tests included) 30/30 and 30/30; src/verify/worktree-concurrent (whole file) 30/30 and 30/30. 360 runs, 0 failures.
- Whole suite `npm test`, node 22, branch: tests 3523, pass 3483, fail 2, skipped 38, 5 min 14 s. Exactly the report's numbers. The 2 failures: `watch-e2e` "compiled dist/cli/main.js serves watch and status --json …" (no build) and `no-progress-stop` "real processes: a spinning grandchild is killed …".
- `no-progress-stop.test.ts` on main d992b5e (separate worktree): pass 10, fail 1, the same "spinning grandchild" case. On the branch: pass 10, fail 1, the same case. Not caused by the branch.
- `npm run typecheck`: exit 0. `node scripts/test-tiers.mjs --check`: "manifest ok: 328 test files (266 fast, 62 slow, threshold 5s)". `doctor --boundary`: "247 file(s) scanned, 0 violation(s)".
- R2.1: the round 1 repro fails on 1f3f995's exec.ts and passes on the branch; the stop is late by one round at most (numbers in item 1).
- R2.2: the "deferred hand-on" mutation is caught and `unshift` is not, as the report says.
- R2.3: the three results-atomic cases do what the report says, and each catches a mutation.
- R2.5: the two test nits from round 1 are fixed as described (a0cea57).

## NOT VERIFIED

- Anything on Windows: the real wording of git's race message there (the pattern is taken from the CI log the author was given), the EPERM rename, and whether the Windows race lasts long enough to hit the first finding. On Linux the race was only made by hand (emptying `commondir`); a natural one never happened in my 5-part and 12-part runs.
- CI on the round 2 head: not checked (no CI run was read).
- The cause of the ninth flake (`parallel-phase-many` on Windows) is the author's candidate; I did not reproduce it naturally.
- A first loop run of the six files was discarded: while it ran I was mutating `scheduler.ts`, `exec.ts`, `worktree.ts` and `results.ts` in the same checkout, and one `turn-resume-e2e` run failed with "Promise resolution is still pending" during a scheduler mutation. All counts above are from a second, clean run with no mutation in that checkout.

## NITS

- src/verify/worktree.ts: the retry's sleep is a plain `setTimeout`, not `cancellableSleep` from exec.ts, so a cancel waits up to 160 ms; harmless, but the module has the helper for this.
- src/verify/worktree.ts: the comment "the branch did not exist before this call (it was checked above)" is a check-then-act, true in practice only because the name is per run and part.
- src/verify/worktree.ts: `AddWorktree` and `ADD_RACE_RETRIES` are exported for one test file; the type's doc comment is the one for the race (it reads as if it documented the type).
- src/verify/worktree-concurrent.test.ts: two blank lines after `RACE_STDERR`; the imports are not grouped (`worktreeRunPrefix` sits among the node imports).
- src/util/exec.ts: activity is credited at the answer's arrival (`now()`) while silence is measured to the round's start, so a no-progress `sinceMs` understates the real silence by up to a round (1603 ms reported where the last file evidence was 4606 ms old in the item 1 run). Only the report's number, and on the safe side.
- src/dispatch/parts-limits.test.ts: the comment says a later grant out of order is what the test can see; it could say that LIFO cannot be seen with two parts (the report says it; the code does not).

MERGE VERDICT: YES-AFTER-FIXES, the exec.ts, parts-limits and results.ts work is right, but the worktree retry gives up on the very race it is for once that race lasts 20 ms and can throw on cancel, so fix `addWorktreeRetrying` (retry a failed `branch -D`, wrap its git calls for cancel) and add a real-git test before merging.
