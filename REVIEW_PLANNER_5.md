# Fifth (final, focused) review of `fix/planner-parts`: the round 4 repair (a5176c1..6c1d62f)

Hostile, independent review. I did not trust the 'Round 4' section of `docs/osa/PLANNER_REPAIR_2026-12-23.md`. I ran everything below in this session on tip 6c1d62f, on node 22.24.0 unless a line says otherwise. I ran the same inputs against `origin/main` (4032dd4) and the round 4 tip a5176c1, each in its own worktree. The repro and differential scripts were kept outside the repository.

## Round 4 defects

| # | Round-4 defect | Status | Evidence |
|---|---|---|---|
| 1 | `compareRuns` hid a measured extra-defects FAIL when another task had no finished run in one arm (BLOCKS-MERGE) | FIXED | Two tasks, 1 repeat (t1 pair with 3 swarm-only failed checks, t2 swarm dead before building): branch `FAIL extra defects: 3`, OVERALL FAIL. a5176c1 gives INCONCLUSIVE; main gives FAIL. With 3 repeats (t1 defects in every swarm run, t2 all 3 swarm runs dead): branch FAIL, main FAIL, a5176c1 INCONCLUSIVE. The new test fails on a5176c1 (`not ok 27 - round 4: ...`, the other 26 pass) and passes on the tip. |
| 2 | `DEFAULT_CHANGES.md` 16000-char entry described the round 1 design; 'Not yet measured' left out fourindep (KNOWN-LIMIT) | FIXED (one nit left) | The entry now says: a warning in the run report plus a `## Your request was cut` block at the gate, shown before approval, and "There is no `request_cut` safe assumption". This matches `src/osa/pipeline.ts:1781-1784` (`gateIo.show` comes before the gate's confirm) and `src/osa/intake.ts:379`. 'Not yet measured' has a `fourindep` bullet that says honestly that no real model was run on it. The `request_cut` event is not named in the entry (NITS). |
| 3 | A timed-out swarm build's null wall time is dropped from the median, so a slow swarm can read PASS (KNOWN-LIMIT) | KNOWN-LIMIT, now documented | `bench/README.md` has a new "Known limit" paragraph that says so and that main behaves the same. Repro: 3 seq at 1000 s; swarm 500 s, 500 s, and one timed out with all checks passing gives OVERALL PASS. This is unchanged and as documented. |

## New findings (most severe first)

DEFECT: bench/lib/compare.ts:159-164 (`anyPair` gate + the round-3 `else if` "+1 for an unpaired timed-out swarm run") | a FAIL must come from measured data | t1 sequential + swarm both finished and clean; t2 sequential died before building, and the t2 swarm run started its build and was killed with no checks (1 repeat) | expected: arguably INCONCLUSIVE, since t2 has no finished pair and t1 has nothing wrong. Main gives INCONCLUSIVE (extra defects PASS, 0) and a5176c1 gives INCONCLUSIVE (NO DATA). Actual: `FAIL extra defects: 1`, OVERALL FAIL. `anyPair` is true because of t1, and it lets t2's pair-less "+1" count, although t2 has no sequential baseline. This errs toward FAIL, never toward PASS. The defect it counts is real: the swarm run died inside its build. It matches the README rules ("extra defects count as FAIL as soon as one task has a finished pair"; a run killed during its build "can make the verdict FAIL"). It does not change any default, and it does not hide a failure. In the 300-case differential it is the only class (2 of 300) where the new FAIL comes from a task without a finished pair. | KNOWN-LIMIT (does not block; covered by the README rule text, though not called out as its own case)

No other new defect found.

## What I ran per attack item

1. **compareRuns.** I ran each case on the branch, a5176c1 and main:

   | Case | Branch | a5176c1 | main |
   |---|---|---|---|
   | No task has a finished pair (t1 and t2 each: seq ok, swarm dead) | INCONCLUSIVE, extra defects NO DATA | INCONCLUSIVE | INCONCLUSIVE (its threshold says PASS) |
   | Only the seq arm dead, swarm with 3 failed checks | INCONCLUSIVE / NO DATA | INCONCLUSIVE / NO DATA | INCONCLUSIVE |
   | 1 defect from the only finished swarm run (3 repeats, swarm runs 2 and 3 dead) | FAIL | FAIL | FAIL |
   | Dead sequential arm in t2, 2 defects in t1 | FAIL | INCONCLUSIVE | FAIL |
   | Mixed tasks, 0 extra, t2 swarm dead | INCONCLUSIVE | INCONCLUSIVE | INCONCLUSIVE |
   | Fully measured, 0 extra | PASS | PASS | PASS |
   | Swarm better than sequential (seq fails 3 checks, negative extra counted as 0) | PASS | PASS | PASS |

   - **Single-run defect.** A FAIL from a single swarm run is the same on all three: main and a5176c1 FAIL too. The round 4 fix did not change it.
   - **Bench.** I ran `node bench/run.ts` in four ways:

     | Flags | Result | Exit code |
     |---|---|---|
     | `--fake-profile defect --tasks wordcount` | OVERALL FAIL (extra defects 3, plus the "FAIL above is measured and stands" NOTE) | 1 |
     | `--tasks wordcount` | OVERALL INCONCLUSIVE | 1 |
     | `--tasks wordcount --repeats 3` | OVERALL PASS | 0 |
     | `--fake-profile defect --tasks wordcount --repeats 3` | OVERALL FAIL (9) | 1 |

   - **Differential.** I made 300 seeded random row sets: 1 to 3 tasks, 1 to 4 repeats, and each run one of these shapes:
     - finished (random wall and tokens);
     - dead (`build_started` false);
     - 1 to 4 failed checks;
     - timed out in build with no checks;
     - timed out with some checks;
     - errored after building;
     - an old row (no `build_started`), dead or finished.

     Each set went through all three versions. Counts of the verdict pairs (branch / main / a5176c1):

     | Branch | main | a5176c1 | Count |
     |---|---|---|---|
     | FAIL | FAIL | FAIL | 162 |
     | INCONCLUSIVE | INCONCLUSIVE | INCONCLUSIVE | 60 |
     | FAIL | INCONCLUSIVE | FAIL | 19 |
     | PASS | PASS | PASS | 16 |
     | FAIL | PASS | FAIL | 13 |
     | INCONCLUSIVE | PASS | INCONCLUSIVE | 13 |
     | FAIL | INCONCLUSIVE | INCONCLUSIVE | 6 |
     | INCONCLUSIVE | FAIL | INCONCLUSIVE | 6 |
     | FAIL | FAIL | INCONCLUSIVE | 5 |

     **The branch says PASS where main says FAIL: 0 cases.**

     The branch says FAIL where main says PASS or INCONCLUSIVE in 38 cases. They fall into two classes:
     - **(a) 32 cases from rounds 1 to 3, unchanged here (a5176c1 also FAILs).** Either a swarm run timed out in its build with no checks, so every passing check of its pair counts as a defect (main counts 0), or dead runs are left out of the token median (one case FAILs on tokens). Both are deliberate and documented.
     - **(b) 6 cases new in round 4 (a5176c1 INCONCLUSIVE).** Defects measured in a task with a finished pair, while another task has none: this is the fix itself. In 2 of the 6, part of the count is the pair-less "+1" of the finding above.

     **Opposite direction: the branch says INCONCLUSIVE where main says FAIL: 6 cases.** In every one, main's FAIL is on tokens, and it comes only from a dead sequential run's tokens used as the baseline. The branch leaves dead runs out, so it gives NO DATA. Those are not measured failures.

     Of the 11 cases where the branch now FAILs and a5176c1 did not, all FAIL on extra defects alone.
2. **Docs.** I read the `DEFAULT_CHANGES.md` 16000 entry against `pipeline.ts:1781-1784` and `intake.ts:379`: it matches. The 'Not yet measured' fourindep bullet is honest. `bench/README.md` lists the timed-out-build limit, and its INCONCLUSIVE sentence now says FAIL beats INCONCLUSIVE, which matches the code.
3. **Merge.** `git merge-tree --write-tree origin/main origin/fix/planner-parts` exits 0 with tree 3c33564, and there are no conflicts. `origin/main` is an ancestor of the tip.
   - `src/verify/worktree.ts` and `src/util/exec.ts` are byte-identical to main, and so are their tests (none of them in `git diff --stat origin/main`).
   - `bench/lib/results.ts` is NOT byte-identical. It has the branch's own `max_parts` setting and the two-sided `settingsDifferences` (7 lines, unchanged since round 4), and it keeps main's `renameWithRetry` (3 uses). `results-atomic.test.ts` is byte-identical.
   - `node scripts/test-tiers.mjs --check`: "manifest ok: 332 test files (269 fast, 63 slow, threshold 5s)".
4. **Numbers.** See VERIFIED CLAIMS.
5. **Regressions.**
   - **D1.** In `compareRuns`, a run that started its build and was then killed (wall null, `build_started` true, 30/40 failed checks, 9M tokens) gives FAIL, dead 0, defects 30. With no checks it gives FAIL, defects 40. With no record it is dead and the result is PASS. An old row with wall null is dead; an old row with a wall time counts (FAIL 30).
   - **D3.** `pipeline.test.ts` passes 34/34, including test 25: the interactive gate shows the cut notice once at 16500 under `## Your request was cut`, with 1 warning and 1 event, and nothing at 15999 or 16000. In the code, `gateIo.show(shownLines)` comes before the confirm.
   - **Prompt byte-identity.** I checked `phaseShape`, `declarationRules`, `nextPhasePartLines` and `manyPartsLines` (and so `balanceLines` as it is reached) against main over 72 configurations (level × parallel × maxParts none/1–5 × balanced none/false/true). The `phaseShape` objects are identical in 72/72. The prompt lines are identical in 63/72; the 9 that differ are exactly full + parallel on + maxParts 3/4/5. `balanceLines` called directly with maxParts 3–5 differs (it now takes N), but its only caller is `declarationRules`, so the prompt is unchanged where it matters. Round 5 touched no `src/` file.

## WHAT CHANGES FOR A DEFAULT USER

This round changes nothing on the product path. Only `bench/lib/compare.ts`, a bench test and docs changed. Everything from round 4 still holds:

- **The planner prompt:** byte-identical to main unless parallel is on, the level is full and maxParts is 3 to 5.
- **The intake prompt:** unchanged.
- **The request limit:** now 16,000 characters (was 8,000). A longer request is still cut, and the person is told: a gate block before they approve, one report warning and one `request_cut` event.
- **The intake re-ask:** changes only when a reply with more than 40 criteria was rejected.
- **The bench verdict:** this is the only thing round 5 changes. A measured extra defect is now FAIL even when another task has no finished run, as on main. A single-repeat bench still cannot PASS (INCONCLUSIVE or FAIL, exit 1). Nothing in CI runs the bench, and nothing spends money by default.

## VERIFIED CLAIMS

- `npm run typecheck`: exit 0.
- Full `npm test` on node 22.24.0: 3587 tests, 3547 pass, 2 fail, 38 skipped. The 2 failures are the known ones: `compiled dist/cli/main.js serves watch and status --json…` (needs a build) and `real processes: a spinning grandchild…`. This matches the repair report's numbers.
- The four bench test files (manypart, bench, resume, results-atomic; 68 tests), at concurrency 4: 20/20 on node 22.24.0 and 20/20 on node 24.24.0 (`/opt/node24/bin/node`).
- The new round-4 test fails on a5176c1 and passes on the tip. It is seeded, with no timing dependence.
- Merge is conflict-free; the tiers manifest is ok. The repair report's 'Round 4' claims (fix rule, docs, merge check, numbers) all match what I measured.

## NOT VERIFIED

- Any real-model behaviour: whether fourindep splits 4 ways, whether fourmods and a store+commands request stay sequential, real wall-time and token gains, the effect of the re-ask wording, and the real token cost of the 16000-char section. The branch says it has not measured these.
- What a real terminal or MCP client displays to a person, and a real `osa` bench timeout with providers.

## NITS

- `DEFAULT_CHANGES.md` 16000 entry says the person "is told in two places" but leaves out the new `request_cut` event (`intake.ts:379`). A third place, for an event consumer.
- The 'Not yet measured' command list has no `fourindep` command, though the bullet now names the task.
- With wall time and tokens, a task-level ratio that fails while another task has no pair still becomes NO DATA (INCONCLUSIVE). That is by design, because the overall ratio needs every task, and the per-task ratio is visible in the table. It is listed here so nobody reads it as a hidden FAIL.
- Carried over from round 4, not fixed:
  - the leftover alias at `src/osa/intake.ts:381-382` (`tagged0`/`tagged`);
  - at maxParts 3 the heading still names `'## Part D (fourth agent)'`;
  - the "nothing below makes a two-part split harder" sentence.

MERGE VERDICT: YES, the round 4 blocking defect is fixed (a measured extra-defects FAIL is no longer hidden, and in 300 random cases the branch never says PASS where main says FAIL), and nothing left changes a default or hides a failure.
