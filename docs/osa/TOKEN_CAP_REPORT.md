# The token cap now does what it says

Branch `fix/token-cap`, from `main` at 729d347. Findings B-3 and B-6 of the whole-repository review.

## In plain words

- `providers.maxRunTokens` is now one limit for a whole run. Plan, spec, build and every resume draw on the same total.
- The total is saved to `.osa/runs/<id>/token-totals.json` after each model call, so a killed process loses at most the call in progress.
- A run that has used up its limit says so at once: how much was used, the limit, and how to raise it.
- A build whose final check the limit stops is now **not ok** (exit 11). The work is kept. Raise the limit and carry it on: only the check and the summary run.
- Without a limit, runs behave as before, except that the totals are saved (and include the small provider probes).

## What changed

- **Saved total** (`src/osa/token-totals.ts`, `tokens.ts`, `pipeline.ts`): read at the start of every session, written during the session and on every way out, temporary file then rename. A session adds only the earlier sessions' entries, so nothing is counted twice.
- **Old run, no file:** counts as zero.
- **Damaged file:** never read as zero. With a cap the session does not start, and says to repair the file, delete it, or remove the cap. Without a cap the run goes on with a warning and leaves the file untouched.
- **Final check** (`pipeline.ts`): exit 11, stage `verify`, with a message. `harnessify resume` works, and `osa_status` / `osa_build` offer the run again (`mcp/tools/osa.ts`, `errored-build.ts`).
- **MCP:** `osa_spec` and `osa_build` refuse a run that is over its cap *before* changing anything. Launching the job only to have it fail would have left a run waiting at the gate impossible to approve.
- **Usage shown** in the final report and in `harnessify status`, only when a cap is set.
- **Docs:** `DEFAULT_CHANGES.md`, `README.md`, the config comment.

The cap still does not use the swarm. `src/dispatch/parts-swarm.ts` is untouched. B-10 is not fixed in general.

## What is counted

Counted (estimates): provider probes (new), intake, research and cross-check, spec writing, spec reviews, spec swarm and discussion, the index query rewrite during a run, build turns including retries, fix and fallback turns, pre-mortem, stage summaries, the plain-words rewrite, the application check. A test checks that after plan and spec the saved total equals the sum of every text call. I did not find the backlog note about the first spec request; by that test it is counted.

Not counted, or only partly:

- a call cut off before it returned (cancel, kill, crash);
- work inside a provider CLI that it does not print (for Kiro, OpenCode, Copilot and Antigravity, everything but prompt and printed output);
- cached context and tool definitions of text calls;
- calls outside a run: `doctor`, legacy `run`/`drive`, a `code_search` query rewrite made by the MCP server for an agent.

## Test output

New tests: `src/osa/token-cap-run.test.ts` and `src/mcp/tools/osa-token-cap.test.ts` (fake providers only). Against the code before the fix, the first 11 tests of `token-cap-run.test.ts` as then written gave `# pass 0`, `# fail 11`; most of that was the missing totals file and a fault in my test setup (a two-phase spec). After correcting the setup: `# pass 1`, `# fail 10`. The one that passed (cap reached mid-build, then resume) is kept as a guard. The cap-at-the-last-turn case failed with `expected: false, actual: true` for `ok`. The cancel test was adjusted after that, and the status and MCP tests were written after the fix, so they were not run against the old code.

Full suite, run once (`npm test`):

```
# tests 3705
# pass 3664
# fail 3
# cancelled 0
# skipped 38
```

The three failures:

1. `watch-e2e.test.ts`: `dist/cli/main.js is missing`. Known. It passed after `npm run build`.
2. `no-progress-stop.test.ts`, the process-group test. Known. It also fails on a clean checkout of 729d347.
3. `measuring-doc.test.ts`: my new `DEFAULT_CHANGES.md` entry lacked a required label. Fixed; that file then gave `# pass 8`, `# fail 0`. I did not rerun the whole suite after this docs-only fix.

`npm run typecheck` is clean. `node scripts/test-tiers.mjs --check`: `manifest ok: 343 test files`.

## What is left

- **A cap reached during plan or spec cannot be carried on from a front end.** `osa_spec` answers "already decided", and `harnessify resume` needs a started build. This was so before, but a shared budget makes it easier to reach. The message still says "run it again". Worth fixing next (close to B-10).
- A pre-mortem that the cap skipped is not run on resume; only the final check and summary are.
- Resuming the unchecked build writes a second summary commit and a second memory entry (B-7, already known).
- A turn that throws is in the saved total but not in that session's live count; the next session includes it.
- The file has no lock. Two processes working on the same run at the same moment could drop one update.
