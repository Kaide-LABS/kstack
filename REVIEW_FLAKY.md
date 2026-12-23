# Review of `fix/flaky-tests` (6 commits on main d992b5e, head 1f3f995)

Reviewed independently: diff read line by line, every claim re-run on Linux, 4 cores, node 22.24.0 and node 24.24.0.

## Findings (most severe first)

DEFECT: src/util/exec.ts | claim (a), and the doc comment the branch rewrote ("silence proven up to that round's start … a slow probe can delay a stop but never cause a false one"): the fix covers only the stall check. The two no-progress windows from the swarm-hang fix (`busyChildMs` CPU window, `churnChildMs` churn window) still measure `at = now()`, the time the slow answer arrives, so the same bug the branch fixes is still there for them | a scripted round 3 that reads the same file fingerprint as round 2 and then answers 1500 ms late, while a child-process probe reports `busy` (`childOnly: "cpu"` or `"churn"`), window 1000 ms, stallMs 400, poll 50, files change again from round 4 on (repro test below) | expected no no-progress stop (the file evidence is one poll old when round 3 began, and files keep changing), so the 6 s ceiling ends it; actual a no-progress stall in round 3: `{"cause":"cpu","windowMs":1000,"sinceMs":1552,…}`, and `{"cause":"child_activity","setting":"providers.turnChildChurnMs","sinceMs":1551,…}` in churn mode. Both windows are on by default (`DEFAULT_TURN_BUSY_CHILD_MS` 2 400 000, `DEFAULT_TURN_CHURN_CHILD_MS` 3 600 000, passed by `src/dispatch/turn.ts:303`). In production a stop can come early by at most one round's length, but the comment now says this cannot happen. Fix: take `cpuSince`/`anySince` from `roundStartedAt` too.
DEFECT: src/dispatch/parts-limits.test.ts (and FLAKY_REPORT.md §1 "Nothing was loosened") | the claim that no assertion was loosened | the old test required the part that ran first (`h.log[0].part`) to be the built one. The new test takes the built part from the result, so it no longer checks how the outcome relates to queue order. A scheduler that let a part's second turn jump ahead of a turn already waiting in the FIFO queue now passes this test (the old one failed it) | expected either the old link or a replacement (for example, that the built part's second turn is `h.log[2]` and asked for the slot before the other part's second turn); actual the check was removed with no replacement. Both orders still need exactly one part built and one stopped: both built fails the `deepEqual`, neither built fails `assert.ok(first …)`. The race that justifies the change was never reproduced (the report gives 0 failures in 12 loaded runs before the fix). Low severity.

## Repro test for the first finding (not committed; run from the worktree as src/util/zz-review-cpu.test.ts)

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess } from "./exec.ts";
import type { ActivityProbe } from "./exec.ts";
import { fakeEnv, silentAfterHello, writeScript } from "../dispatch/fake-provider-kit.test.ts";

for (const mode of ["cpu", "churn"] as const) test(`slow round vs ${mode} window`, { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "rev-"));
  try {
    const script = await writeScript(dir, "s.mjs", silentAfterHello(60_000));
    const windowMs = 1000;
    let rounds = 0;
    const file: ActivityProbe = { kind: "file_change", async sample() {
      rounds += 1;
      const fp = rounds === 1 ? "A" : rounds <= 3 ? "B" : `C${String(rounds)}`;
      if (rounds === 3) await new Promise((r) => setTimeout(r, windowMs + 500));
      return { fingerprint: fp, detail: `r${String(rounds)}` };
    } };
    const kids: ActivityProbe = { kind: "child_process", async sample() { return { busy: true, detail: "kids", childOnly: mode }; } };
    const r = await runProcess({ command: process.execPath, args: [script], cwd: dir, env: fakeEnv(), timeoutMs: 6000,
      activity: { stallMs: 400, pollMs: 50, probes: [file, kids], ...(mode === "cpu" ? { busyChildMs: windowMs } : { churnChildMs: windowMs }) } });
    assert.equal(r.stop?.reason, "ceiling", `round ${String(rounds)}: ${JSON.stringify(r.stop?.noProgress)}`);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
```
Result on the branch: 0 pass, 2 fail (round 3, the output quoted above).

## Per attack-list item: what I ran

1. **exec.ts watchdog (stall check).** Read `spawnMonitored`. The new check `roundStartedAt - max(lastActivityAt, lastBlindAt) >= window` is never easier to meet than the old `now() - …`, because `roundStartedAt <= now()`. So it **cannot declare a stall earlier** than before, and it never misses one: rounds keep coming, and the ceiling is a separate timer that does not change. It can declare a stall **later**, by at most one round. Arithmetic, stallMs 400, poll 50, a probe that answers 1000 ms after it starts, last activity credited at t=0: *old* round starts at 50, answers at 1050, 1050−0 ≥ 400, stall at 1050; *new* round starts at 50 (50 < 400, no stall), next round starts at 1100 and answers at 2100, 1100 ≥ 400, stall at 2100 (+1050 ms, one round). With a 300 ms probe both give a stall at 700 (no change). `idleChildMs` uses the same expression, so it follows the same rule. The CPU and churn windows were not changed, and that is the first finding. The blind-round `stallHeldBack` flag also still uses `now()`; it only affects what the report says. Only caller with `activity`: `src/dispatch/turn.ts:300`. The "fails before the change" claim: with main's `exec.ts` swapped in, the new test fails (`the slow round was not taken for a stall: the stop came in round 3`, 0/1). On the branch it passes (1/1). **Reproduced.**
2. **results.ts retry.** `renameWithRetry` (src/code-index/store.ts:75) is bounded: 10 attempts, sleeps of 25·i ms, about 1.1 s in all. It retries only EPERM, EBUSY and EACCES and rethrows anything else, or the last error. The write, `fh.sync()` and close come before the rename, as before. On failure the `catch` still removes the temp file, and `results.json` is only ever replaced by rename, so it is never half-written. Writes to results.json and results.md are sequential (results.ts:88-89), so their temp names do not collide. The bench→src import is allowed: `npm run typecheck` exit 0 (both tsconfigs), `doctor --boundary` "247 file(s) scanned, 0 violation(s)". No defect.
3. **Loosened tests.** parts-limits: one constraint dropped (second finding); every other assertion is the same. exec-activity: a test added, nothing removed. live-turn: a 30 ms sleep replaced by `flushLiveTurns()`, assertions unchanged. resume.test: the poll went from 5 ms to 50 ms; it now fails fast when the child exits, and the error message is richer; the `rows >= 2 && < 16` and other assertions are unchanged. turn-resume-e2e: one assertion added, none removed.
4. **live-turn.** The test uses `noTimers: true`, so no throttled timer is pending. `flushLiveTurns` awaits each registry's `writing` chain (and drops pending timers, of which there are none here). If the file was never written, `readFile` throws ENOENT and the test fails, so a missing file cannot pass. I dumped the file the test reads: it holds the final record (`tool_calls: 2`, `bytes_received: 489`, which includes the PLAIN-LEAK line, `quiet: true`), so the leak check runs on the last state. No defect.
5. **Report claims.** See VERIFIED CLAIMS.
6. **Other.** No secrets, emails or tokens in the diff. Only the files listed in the report were touched. No dead code found. For smaller items, see NITS.

## VERIFIED CLAIMS

- 30× each changed test file, separately for node 22.24.0 and node 24.24.0 (the two loops ran side by side): live-turn 30/30 and 30/30; bench/lib/resume 30/30 and 30/30; parts-limits test "the token cap is one total…" 30/30 and 30/30; exec-activity (whole file, including the new test) 30/30 and 30/30; turn-monitor 30/30 and 30/30; turn-resume-e2e 30/30 and 30/30. 360 runs in all, 0 failures.
- Whole suite `npm test`, node 22: tests 3513, pass 3473, fail 2, skipped 38. **Exactly the report's numbers.** The 2 failures are the two the report names: `watch-e2e` "compiled dist/cli/main.js…" (dist not built) and `no-progress-stop` "a spinning grandchild is killed…". That one also fails with main's `exec.ts` swapped in (10 pass, 1 fail, both ways), so it was not caused by the branch.
- `node scripts/test-tiers.mjs --check`: "manifest ok: 326 test files", exit 0.
- `npm run typecheck`: exit 0. `doctor --boundary`: 0 violations.
- The new exec-activity test fails on main's exec.ts (stop in round 3) and passes on the branch.
- §5/§6: a54c1c0 is on main and changes parallel-phase-many.test.ts and install-share.test.ts as described.
- CI: run 51205226552 (head 2423767, "CI (tiered, branch pushes)") succeeded on every job: ubuntu node 22 1/1, windows node 22 1/3, 2/3 and 3/3, and the manifest. The branch tier for this diff lists 328 files, including resume, install-share, live-turn, parts-limits, parallel-phase-many, turn-resume-e2e, exec-activity and turn-monitor. The run for the report commit (1f3f995) was still queued when I checked.

## NOT VERIFIED

- Any Windows behaviour (the EPERM rename in results.ts, the live-turn ENOENT, §5/§6). There is no Windows machine here, and on Linux the rename retry is never used.
- That the CI flakes of tests 1, 2 and 3 had the causes the report gives. I did not reproduce them either; my 30× runs are on a fixed branch, so they cannot tell a fix from a flake that is simply rare.
- The report's "before the fix" figures (12 loaded runs, 25 and 20 loaded runs, 8 of 8 for e2e): not re-run.
- The results.ts retry has no test: `writeAtomic` takes no injectable rename, so nothing exercises the EPERM path in the bench code.

## NITS

- src/osa/turn-resume-e2e.test.ts:393: `await osaRunStatus(...)` in the message runs on every pass, not only on failure, and if it throws, its error would hide the real assertion.
- bench/lib/resume.test.ts: `saved` is read before `ended` is checked. If the child saves its last rows and exits between the two, the error says "ended … (N saved)" with a stale N. That can only happen in a run that fails anyway (all 16 done), but the message would be wrong.
- src/util/exec.ts:696-697: the rewritten doc comment's last line is much longer than the rest of the block. The comment also now says too much (first finding).
- FLAKY_REPORT.md is committed at the repo root. It is a branch report, not project documentation, and will end up on main if the branch is merged as it is.
