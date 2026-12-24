# Tests that failed at random (branch `fix/random-test-failures`)

## Summary

- **All four failed runs from 2026-12-24 were random.** None of them found a real fault in its branch.
- **One cause was a real fault in the product.** While a build runs, Harnessify keeps rewriting small files in its own `.osa/` folder. Its step that saves work into git read those files too, and failed if one changed at that moment. A user could have lost a build step this way. It is fixed.
- The other causes found were faults in the tests themselves: looking too early, or copying a folder while it was still being written.
- **Three suspects could not be made to fail** (two on Windows, one in cloud containers). Their status is listed below. A red result can be trusted much more now, but not yet completely.
- One time limit was raised (the "four parts" test, 20 s to 60 s), after showing that slowness alone makes it fail.

## The four failed runs

| Run | Branch | What failed | Random or real |
| --- | --- | --- | --- |
| 51669020318 | `fix/token-cap` | token cap test, "3 !== 4" (Windows) | Random. A fault in the test, which `main` also has. |
| 51668423881 | `chore/remove-dead-weight` | `git add -A` failed: "short read while indexing .../live-turns.json" (Windows) | Random. A fault in the product, which `main` also has. |
| 51665672133 | `fix/swarm-finish` | the same token cap test (Linux) | Random. That branch has since fixed it. |
| 51664906382 | `review/whole-repo` (documents only) | one "test command changed files" warning instead of two (Windows) | Random. Very likely the same product fault; see row 2. |

An older run on Linux (51308445198, 2026-12-23) failed on the product fault too: "unable to stat .../live-turns.json.54729.tmp".

## Each test

"Before" is `main` at 729d347. "After" is this branch. Counts are failures out of the number of runs, on Linux with 4 cores, with extra processes running to load the machine.

| Test | Cause | Fault in | Fix | Proof | Still unknown |
| --- | --- | --- | --- | --- | --- |
| phase3 "a test command that writes files gives one warning", and any test that ended in "git add -A failed" | `git add -A` read files under `.osa/` while they were rewritten or renamed. The files were unstaged afterwards, which is too late. | **Product** | `git add` no longer opens anything under `.osa/` (`src/verify/git.ts`). | A script that commits 200 times while a second process rewrites `.osa/` files: 70 and 83 failed commits before, 0 and 0 after, and 0 under load. New test `git-osa-skip.test.ts` fails before and passes after (30 of 30). The named test: 0/30 before and 0/30 after, so Linux did not show this one. | For the warning count, the link is inferred: the code that counts changed files swallows a failed `git add`, so the log does not show it. |
| parts-limits "the token cap is one total" | The last turn can be refused before it asks for a slot, giving 3 requests, not 4. Both are correct. | Test | The same change as on `fix/swarm-finish` (d8f8210), so the two merge cleanly. One case holds the turn so 4 is certain; a second case allows 3 or 4. | With a random delay added before each request: 5/30 before, 0/30 after. Without it: 0/30 and 0/30. | Nothing. |
| turn-resume-e2e "simulated crash" | The test copied a repository while the fake turn was still committing in it. The copy missed a file, and could carry git's lock. | Test | Wait until the turn has finished its work; skip temporary files in the copy. | 8/30 before. 4/30 with only the product fix. 0/30 after this fix. | The older "git add failure" was not seen again here; a copied git lock is the likely explanation, not a proven one. |
| no-progress-stop "spinning grandchild" | A killed process stays listed, dead, for about a second in cloud containers. The test counted it as alive and looked once, after 0.3 s. | Test | Wait until it is gone (at most 10 s); a dead, uncollected process counts as gone. | 30/30 before, 0/30 after. With the kill deliberately broken, the test still fails. | Nothing. |
| exec-activity-edge "S4: SIGTERM" | The same single look after 0.3 s. | Test | Wait until both processes are gone (at most 10 s). | 0/30 before and 0/30 after. With the kill deliberately broken, the test still fails. | **Not reproduced.** |
| turn-resume-parts "four parts" | The test runs about 100 git commands one after another. That takes 5 to 7 s on a Windows runner and passes 20 s when each command takes 0.2 s to start. | Test (limit too tight) | Limit raised to 60 s for this test only. No check changed. | With each git start delayed 0.2 s: timed out before, passed after (20.2 s). Plain load: 0/30 and 0/30. | Nothing. |
| live-turn "the live file is written throttled" | It slept 1.5 s, then read a file that is written in the background. | Test | Wait for the file to show the expected content. | With the write delayed by 2 s: fails with ENOENT before, passes after. Plain load: 0/30 and 0/30. | Nothing. The product's reader already copes with a missing or half-written file. |
| combine-record "never overwrites" (Windows, merge failure) | Not found. | Unknown | **No change.** | 0/30 and 0/30 on Linux. | No failure text was found in the failed runs whose logs were read. The next failure prints git's reason. |
| pre-mortem final-phase fix-stage test on `BUILD_COMPLETE.md` (Windows) | Not found. | Unknown | **No change.** | 0/30 and 0/30 on Linux. | Same as above. I took this to be the "fix stage cannot be committed" tests in `premortem/stage.test.ts`. |
| `watch-e2e.test.ts` | It needs `npm run build` first. This is not random. | Neither | **No change:** the failure already says "run `npm run build` first", and GitHub Actions builds first. | Passes after a build. | Nothing. |

## Seen in older runs, not fixed

- **AC15 in turn-resume-e2e, Windows** (run 51329740795, 2026-12-23): the resumed run called no AI tool, and the test hid the reason. It now prints what the run reported. The cause is unknown.
- **"unable to write file .git/objects/...: Permission denied", Windows** (runs from December 11 and 12): several parts ran `git add` on identical content at once in a test. Not seen in the later logs read. Not changed.
- **An AI agent that runs `git add -A` itself** can still collide with the `.osa/` files if the project does not ignore `.osa/`. The fix covers only Harnessify's own git steps. A possible follow-up is for Harnessify to put a `.gitignore` inside `.osa/`; that changes what users see, so it is your call.
- **The changed-files count ignores its own errors** (`uncommittedSet` in `src/osa/test-runner.ts`): if git fails there, the warning is silently missing or wrong. Not changed.

## Checks

- Linux, node 22: type check clean; test-tier check clean; full suite 3,696 tests, 3,658 passed, 0 failed, 38 skipped. On `main` the same suite had 2 failures (the grandchild test, and `watch-e2e` without a build).
- One entry was added to `scripts/test-tiers.json` for the new test file, because the tier check requires it.
- No test was skipped or deleted, no retry was added, and no real AI session was started.
- Node 24 was not run.

## GitHub Actions

Run 51681018374, "CI (tiered, branch pushes)", on the last code commit `2661d45`. It was run three times: **green all three times**, on Ubuntu and on all three Windows parts (Node 22).

This workflow runs the tests a branch needs, not the full suite on every system (that happens for a pull request). In the first run Ubuntu ran 3,681 tests and the three Windows parts 3,681 together, with no failures.

Three green runs are a good sign, not proof: a test that fails once in ten runs can easily pass three times.
