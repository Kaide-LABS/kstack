# Second token cap review: scripts

They belong to `docs/osa/TOKEN_CAP_REVIEW_2.md` (code reviewed: `c378ced`). Not product code, not part of `npm test`. Fake providers only: no model, no paid API.
Run one with `node review/token-cap-2/<file>` after `npm ci` (Linux; each takes 10 to 100 s); add `2>/dev/null` to hide the seat list. `ROOT=<another checkout>`
runs the same script on other code. `HOLDS` / `BREAKS` is the outcome of the claim on that line; the exit code is always 0. The first review's scripts 01 to 09 were
used again from branch `review/token-cap`; `08` hangs on this code because the lowered cap now leaves the run waiting, so `14` and `21` replace it.

| Script | Question |
|---|---|
| `10-recognition.ts` | which recorded stops are taken for a cap stop: cancelled, failed, approved, built, finished, damaged records |
| `11-lifecycle.ts` | two stops in a row, declined, cancelled, approved, finished, cap not raised, a late cancel request |
| `12-config-typo.ts` | a mistake in `osa.config.json` while raising the cap |
| `13-edits.ts` | plan, plan record, lock record, config or source files edited before carrying on |
| `14-cap-at-build.ts` | the cap read at `osa_build`: every change, and an unreadable config |
| `15-kill.ts` | kill -9 in the middle of carrying on (child: `child.ts`) |
| `16-two-at-once.ts` | two processes at the same moment, and one while the other works. Timing-dependent: run it a few times |
| `17-terminal-side.ts` | how the MCP tools see a terminal run; run it on `3c9d3da` too: that behaviour is old |
| `18-both-approve.ts` | both processes reach the gate and both are approved. Timing-dependent |
| `19-ci-pause.mjs` | a pause in the test that failed on Windows (preload it; `AT` and `PAUSE` in ms). It did not make the test fail |
| `20-real-cli.ts` | the real command in a pseudo-terminal, no AI tool on PATH, no network (needs root for `unshare -n`); then the real approval question with fakes (child: `tty-child.ts`) |
| `21-cap-mid-build.ts` | the cap set at the gate stops, or no longer stops, the build turns |
| `22-failed-carry-on.ts` | is "one failure ends the run" old? Run it on `3c9d3da` too |
| `23-pid-collision.sh` | one way the Windows test can fail with nothing wrong in the product |
| `24-by-hand.ts` | N-1: putting the record back by hand; an AI tool that fails in the middle of carrying on |
