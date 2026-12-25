# Review of `fix/random-test-failures`

Reviewed: last code commit `2661d45` (branch head `ff5b836` adds only the author's report). Date: 2026-12-25.

## Summary in plain words

- **The branch can be merged.** I found nothing in it that loses work or saves a file that should not be saved.
- **The product fix is real.** While a build runs, Harnessify keeps rewriting its own small files in the `.osa/` folder. On `main`, saving a build step sometimes failed because of that: 14 of 460 tries in my own script. With the branch: 0 of 460.
- **The right files are still saved.** I compared the old and new code on 110 different project layouts. In 108 the result was identical. In the other two the old code stopped with an error and the new code saved the right files.
- **The tests are much steadier.** Each changed test ran 30 times on a busy machine: no failures on the branch. On `main`, one of them failed 30 of 30 times and another 24 of 30.
- **One thing to repair soon, but not before merging.** Harnessify has a second safety step that keeps `.osa/` files out of commits. It still works, but since this change no test would notice if someone removed it. One small test closes that gap.
- **Merge order:** `fix/token-cap` and `fix/swarm-finish` reached `main` during this review. Merge this branch next, then `feat/acp`, and `chore/remove-dead-weight` last. That last branch needs a repair first, for a reason that has nothing to do with this one.

## Findings

| # | Finding | Status | New? | Weight |
| --- | --- | --- | --- | --- |
| 1 | No test guards the unstaging of `.osa/` any more | CONFIRMED | New | Important, not a blocker |
| 2 | No test checks that look-alike names such as `.osa-notes/` are still committed | CONFIRMED | New | Minor |
| 3 | The "spinning grandchild" test now accepts a kill that comes up to 10 s late | CONFIRMED | New | Minor |
| 4 | A project in a subfolder of a larger repository is not protected | CONFIRMED for the function, SUSPECTED for a whole run | Already on `main` | Important |
| 5 | The list of uncommitted files can miss an edit | CONFIRMED | Already on `main` | Minor |
| 6 | The pre-mortem test on Windows still fails at random | CONFIRMED, cause SUSPECTED | Already on `main` | Minor |
| 7 | `chore/remove-dead-weight` breaks a test that is now on `main` | CONFIRMED | Not from this branch | Blocker for that branch only |

**1. The unstaging step has lost its tests.** After `git add`, `stageAllAndCommit` runs `git reset -- .osa`. This still matters when an AI agent has run `git add` on `.osa/` files itself and did not commit. I removed the step on purpose:

- With `main`'s code, three existing tests in `git.test.ts` and `continuity.test.ts` fail.
- On the branch, the whole suite passes (3,658 passed, 0 failed), while `.osa/` files the agent had staged do get into the commit.

The cause is that the new `git add` skips `.osa/`, so in those tests there is nothing left to unstage. Suggested test: stage a file under `.osa/` with `git add -f`, call `stageAllAndCommit`, and check that it is not in the commit.

**2. Look-alike names.** The code handles them correctly (see section 1 below). But when I widened the skip pattern on purpose so that `.osa-notes/` was left out, neither the new test nor the older git tests failed. The same holds for a pattern that skips `.osa/` at any depth.

**3. A late kill passes.** I made the product kill the process group 4 s late, and the branch's test passed. The old test looked after 0.3 s. I think the change is right: in this container the old test fails every time on correct code. A kill that never comes, or that reaches only the provider, is still caught.

**4. Subfolder projects.** The skip and the unstaging both look only at the top of the git repository. If the project is `pkg/` inside a larger repository and `.osa/` is not ignored, `pkg/.osa/` files are committed and the race remains. My script had 8 failed commits of 40 on the branch and 3 of 40 on `main`; the difference is chance, because the code does the same there. I found no check that refuses such a folder, but I did not run a whole build in one.

**5. Missed edit.** `uncommittedPaths` copies git's index first. If a file is changed to other text of the same length straight after a commit, it is sometimes not listed: 4 of 200 on `main`, 8 of 200 on the branch, by the same code. The commit step itself never missed one (0 of 200 on both).

**6. Pre-mortem test.** The author found no failure text for this test. There is one now: run 51685009617 (`fix/swarm-finish`, Windows) failed with "nothing is left staged", because two pre-mortem report files were still staged. The test took 34.9 s and Harnessify stops a git command after 30 s, so a git command that timed out is a likely cause. I did not prove that.

**7. Dead weight.** With all branches merged, one test fails: "spec guard: the real specs, plans and PRDs kept in this repository pass (O2)" in `untrusted.test.ts`. It came with `fix/swarm-finish` and expects at least 45 documents, most of them under `runs/`. `chore/remove-dead-weight` deletes `runs/`, which leaves 9.

## 1. The product change

Script: `01-compare-commits.mjs`. It builds each layout twice, runs the function of `main` and of the branch, and compares the error, the committed files, the index, `git status` and the list of uncommitted files.

- **Same result (108 of 110; 50 written layouts and 60 random mixtures):**
  - `.osa/` not ignored, ignored in six ways, ignored by its own `.gitignore`;
  - tracked, partly tracked, tracked and ignored; files deleted, renamed, moved in or out; the whole folder deleted;
  - `.osa` as a file or a symlink; files the agent had staged;
  - names such as `.osa-notes/`, `.osa.md`, `.osab`, `.os/`, `src/.osa.ts`, `src/.osa-x/`; spaces, quotes and non-ASCII letters;
  - nested projects, nested repositories, and worktrees with their own `.osa/`;
  - no commits yet; a merge in progress.
- **Different (2), both better on the branch.** `main` stops with an error when `.osa/` holds a git repository without commits, and in a sparse checkout that leaves out tracked `.osa/` files. The branch commits the right files.
- The results are the same with git's four settings for path patterns (`GIT_LITERAL_PATHSPECS` and the like): no other differences.

**The original fault** (`02-race.mjs`: a second process rewrites `.osa/` files while the script commits):

| Situation | Failed commits, `main` | Failed commits, branch |
| --- | --- | --- |
| `.osa/` not ignored | 14 of 460 | 0 of 460 |
| `.osa/` tracked | 3 of 60 | 0 of 60 |
| In a part's worktree | 1 of 100 | 0 of 100 |
| A file is also cut to zero and refilled in place | 57 of 60 | 0 of 60 |
| `.osa/` ignored | 0 of 180 | 0 of 180 |

No commit held wrong content in any of these. In the fourth row, git stopped without a message and left its lock file behind, so every later commit failed too. My rates are lower than the author's 70 and 83 of 200, because my script and machine differ; the conclusion is the same.

**Callers.** I read all of them:

- `stageAllAndCommit` is called for a turn's leftovers (`turn.ts`) and a combined review's leftovers (`run-loop.ts`).
- `uncommittedPaths` is called in `resume-snapshot.ts`, `takeover-note.ts`, `remote-suite.ts` and `test-runner.ts`.
- All of them pass `.osa` as excluded, so none loses a file it used to get.
- Parts use the same turn code in their own worktree. The combine step commits through its own code in `combine-record.ts`, which this branch does not touch.

## 2. Are the tests weaker?

Script: `04-break-product.mjs`. Each line is a deliberate break of the product.

| Test | Deliberate break | Branch | `main` |
| --- | --- | --- | --- |
| git-osa-skip (new) | `git add` reads `.osa/` again, in the commit or in the list | Caught | No such test |
| git, continuity (not changed) | `.osa/` is not unstaged | **Not noticed** (finding 1) | Caught |
| live-turn | File never written; no tool calls counted; ended turn stays | Caught | Caught |
| live-turn | No redaction in the file writer; no throttling | Not noticed | Not noticed |
| no-progress-stop | Kills nothing; kills only the provider | Caught | Fails even without a break |
| no-progress-stop | Kills 4 s late | Not noticed (finding 3) | Fails even without a break |
| exec-activity-edge S4 | Kills nothing; kills only the provider | Caught | Caught |
| parts-limits token cap | No check after the slot is granted; cap never reached; cap doubled; no slot limit | Caught by both cases | Caught |
| turn-resume-parts, four parts | Wrong slot; a finished part planned again | Caught | Caught |
| turn-resume-e2e | Unproven commits accepted; finished turn repeated; conversation not reopened | Caught | Caught |

- **Token cap test:** stronger than before. One case now makes sure that a turn is waiting when the cap is crossed.
- **"Four parts" limit, 20 s to 60 s: justified.** With each git start delayed by 0.2 s, `main` is stopped at 20.0 s and the branch passes in 20.2 s. At 0.45 s it passes in 44 s. On the Windows runners it took 5.0 to 5.7 s. No check in the test changed, and a real hang still ends after 60 s.

## 3. Repeated under load

30 rounds each, with `main` (`e470f2a`) and the branch running at the same time on 4 cores with extra load (load average about 14).

| Test | Failed, branch | Failed, `main` |
| --- | --- | --- |
| no-progress-stop, spinning grandchild | 0 of 30 | 30 of 30 |
| turn-resume-e2e, simulated crash and AC15 | 0 of 30 | 24 of 30 |
| git-osa-skip | 0 of 30 | No such test |
| parts-limits, live-turn, turn-resume-parts, exec-activity-edge S4, phase3 "one warning" | 0 of 30 each | 0 of 30 each |

Two faults did not appear under plain load, so I forced them (`07-timing-faults.sh`):

- **Token cap,** with a random wait before each turn: 6 of 12 failed on `main` ("3 !== 4"), 0 of 12 on the branch.
- **Live file,** written 2 s late: fails on `main`, passes on the branch.

## 4. Type checks, full suite, GitHub Actions

All local runs: Linux, Node 22, after `npm run build`. Type checks and the test-tier check are clean on every row.

| Tree | Passed | Failed | Skipped |
| --- | --- | --- | --- |
| Branch `2661d45` | 3,658 | 0 | 38 |
| `main` `e470f2a` | 3,668 | 1 (spinning grandchild) | 38 |
| Newest `main` `09c68a9` + this branch | 3,753 | 0 | 38 |
| `main` `e470f2a` + this branch + the four others | 3,788 | 1 (finding 7) | 38 |

GitHub Actions: run 51681018374 on `2661d45` was green in all three attempts, on Ubuntu and Windows with Node 22, as the author says. Run 51687575914 on `ff5b836` is green too. In the logs of the five failed runs the author names, I read the failing tests and their error lines: they are as described. For the "one warning instead of two" failure the link to the product fault is still an inference (SUSPECTED), as the author also says.

## 5. Trial merges

Nothing was pushed. `main` moved from `e470f2a` to `09c68a9` during the review; it now contains `fix/token-cap` and `fix/swarm-finish`. The first five rows start from `e470f2a`.

| Merge | Conflicts | Type and tier checks | Tests touched by either branch |
| --- | --- | --- | --- |
| `main` `e470f2a` + this branch | None | Clean | Not run apart; see section 4 |
| + `fix/token-cap` `db60f27` | None | Clean | 135 passed |
| + `fix/swarm-finish` `bee492f` | None | Clean | 232 passed |
| + `feat/acp` `10ab89c` | None | Clean after `npm ci` (new package) | 200 passed |
| + `chore/remove-dead-weight` `5eb15d5` | 6 files, see below | Clean once resolved | 487 passed, 0 failed, 2 skipped |
| `main` `09c68a9` + this branch | None | Clean | Full suite, section 4 |

- **`feat/acp` onto the newest `main`** conflicts in `scripts/test-tiers.json`, with or without this branch. Keep the entries of both sides.
- **`chore/remove-dead-weight`** conflicts in four files under `runs/` (keep them deleted) and in `test-tiers.json` (keep both sides' entries for tests that still exist). `main` alone already has these conflicts. It also conflicts in `parts-limits.test.ts`.

**Which text of `parts-limits.test.ts` to keep:**

- This branch and `fix/swarm-finish` have exactly the same text, and the newest `main` has it too. Nothing to decide.
- Against `chore/remove-dead-weight`, keep **the dead-weight text**. It removes the token cap for parts together with its tests, so the two token cap tests have nothing left to test. With this branch's text the type check fails ("'maxRunTokens' does not exist"); with the dead-weight text everything passes.

**Order:** this branch now, then `feat/acp`, then `chore/remove-dead-weight` after finding 7 is repaired. Going early is useful because the later branches then get steadier test results.

## Not checked

- Windows and macOS on my own machine; I only read the Windows results on GitHub. Node 24, and the full pull-request suite on this branch, were not run.
- Other git versions than 2.43.0.
- A complete build in a subfolder project (finding 4).
- The Windows "never overwrites" failure in `combine-record`: neither reproduced nor explained.
- `chore/remove-dead-weight` and `feat/acp` merged one at a time onto the newest `main`: I listed the conflicts but ran no tests there. The tree with all branches covers the same code.
- The other branches themselves were not reviewed. No real AI session was started.

## Scripts

In `review/random-tests/`; the first lines of each say how to run it. They need checkouts of `main` and the branch with `npm ci` done. `08-touched.sh` runs the tests of a trial merge.

MERGE VERDICT: YES
