# Review of `feat/swarm-waves` (steps 1 and 4)

Reviewed: e51ed89 against `main` at 729d347, 2026-12-24. The two later commits on the branch change only the author's report. Only fake AI tools were used and nothing was spent. The scripts are in `review/swarm-waves/`.

## Summary in plain words

- **It can be merged.** I found nothing that harms a build today.
- **The new plan reader is not used by any run.** With the swarm off, a run leaves the same records as before. With the swarm on, the only addition is the new times.
- **The new count of "builders at once" is right.** It matched the truth in 11 of 12 situations, including retries, cancels and a fallback to another tool. The twelfth is harmless: if the AI tool is not installed, failed starts are counted as builders.
- **One weakness must be fixed before the next step uses the plan reader.** If the planner writes the "Needs" line slightly differently, for example in quotes or as a numbered item, the reader ignores it without a word. Parts that depend on each other would then be built at the same time.
- **Going back to an older KStack in the middle of a swarm build does not work.** The older version refuses to continue the unfinished part and changes nothing. The newer version can then finish the build. Finish or drop such builds before going back.

## Findings

| # | Finding | Status | Origin | Weight |
|---|---|---|---|---|
| 1 | A `Needs:` line in an unexpected form is silently ignored, and the plan is accepted as one wave | CONFIRMED | new | important: fix before step 2, not before this merge |
| 2 | An older KStack cannot resume a part whose ledger has the new times | CONFIRMED | new | minor |
| 3 | After going back a version, the older code may not see which tool built a finished part when it chooses the reviewer | SUSPECTED | new | minor |
| 4 | `Needs:` inside a code example or an HTML comment is read as real | CONFIRMED | new, same habit as `Files:` on `main` | minor |
| 5 | A missing AI tool is counted as builders at work | CONFIRMED | new | minor |
| 6 | Two properties of the clock have no test | CONFIRMED | new | minor |
| 7 | Common good wordings are refused | CONFIRMED | new | minor |
| 8 | A part may declare a file under `.git/` | CONFIRMED | already on `main` | minor |

**1. Ignored `Needs:` lines.** With parts A, B and C, and B needing A, all of these were accepted as one wave "A, B, C":

- `> Needs: Part A`, `` `Needs:` Part A ``, `*Needs:* Part A`, `__Needs:__ Part A`
- `+ Needs: Part A`, `1. Needs: Part A`, `### Needs: Part A`
- `Need: Part A`, `Needs Part A`, `Depends on: Part A`, and a full-width colon
- a correct line placed after a code block that contains a `# comment`, because that comment is taken for a heading which ends the part

A missing `Files:` line stops the split, so the same mistakes are safe there. `Needs:` is optional, so nothing notices. `main` also accepts these plans today, but its planner is not told to write `Needs:`; step 3 will tell it. Suggested fix: refuse when a part's section has a line that looks like a needs line but cannot be read, and skip code blocks when looking for headings.

**2. Older version, newer ledger.** I cancelled and killed a run with the new code, then resumed it with `main`. Part A, already built, was accepted. Part B was refused with "Unrecognized keys: slot_granted_at, process_ended_at ... Nothing was changed." Resuming again with the new code finished both parts. Only swarm builds stopped while parts are being built are affected. Handling it now is not needed, because released code cannot be changed and the refusal is safe. A line in the release notes is enough.

**3. Reviewer choice after going back.** `partWriterProviders` on `main` treats an unreadable part ledger as "no writer known". If a fallback tool built the part, the older version could pick that same tool as reviewer. I read this in the code and did not reproduce it.

**4. Examples.** `Needs: Part A` only inside a code block gave B a real dependency. A real line plus the same line in an example is refused as two lines. Both err towards building less at once.

**5. Missing tool.** With the command not installed, 0 processes ran, but 8 turns got an end time and the count was 2. The comment in `turn-ledger.ts` says only that an empty end time means no process, which stays true. Such runs fail, so no benchmark result is affected.

**6. Test gaps.** Two of my deliberate breakages passed every selected test: recording the process end only when the call does not throw, and treating an unreadable part ledger as "no builders ran". The code is right in both places today.

**7. Refused wordings.** `Part A (the store)`, `Part A / Part B`, `A + B`, `[Part A]`, `n/a` and `none (foundation)`. The phase is then built in sequence, with a clear reason. The planner's instructions in step 3 should show the exact form.

## 1. The wave reader

- **Graphs.** I tried all 1,052,740 ways that 2 to 5 parts can need each other and compared the answers with my own reading of the author's rules. There were 0 differences; 480 plans were accepted. Loops, self-needs, missing parts and wrong shapes are all refused.
- **Overlapping files.** Letter case, `./`, `//`, `..`, backslashes, folder against file, Unicode forms, Windows short names, trailing dots, wildcards and the repository root were all refused, also across waves.
- **Shared files.** Only a part alone in its wave may name them, and two such parts may not name the same one. `runs/` and `.osa/` stay refused.
- `findCycle` is identical to the one on `review/interface-split`.

**The seven choices**

| # | Choice | Judgement | Tell the owner? |
|---|---|---|---|
| 1 | Three waves allowed | Right; section 2.5 of the design says so. Step 2 must refuse what it cannot run | no |
| 2 | Only one wave may hold several parts | Safe and within the design's intent, but strict | **yes** |
| 3 | Units first, then an index | Right; the `fourmods` task needs it | no |
| 4 | Shared files for a part alone in its wave | Right | no |
| 5 | `Needs: none`, and "not independent" wins | Right | no |
| 6 | Own moment for `process_ended_at` | Right; the design was wrong here | no |
| 7 | "Parts overlapped" uses the same clock | Right | **yes** |

- **Choice 2 matters in ordinary requests.** One shared piece, two users and one unrelated part is refused, so everything is built one after another. The planner must be told to make the unrelated part need the shared piece too.
- **Choice 7 changes how old results look.** Old swarm results now show `unknown` builders at once, while "parts overlapped" may still say `yes` from typed times. Do not compare old and new tables on these two columns.

## 2. Unused, and what changes in a run

- No production code calls `planPartWaves`, `waveSlotProblem` or `aloneInWave`, apart from the reader itself.
- I ran the same pipeline tests on `main` and on the branch, kept every file under `.osa`, and compared all fields with ids, times and numbers hidden.

| Swarm | Files | Difference |
|---|---|---|
| off | 248 and 248 | none, apart from the size of the search index, which also varies between two runs of `main` |
| on | 842 and 842 | the two new times in the ledgers of part builders; the same index noise |
| on, event log | | `builder_turns` in `parts_balance`; one ratio was empty instead of a number in one of 13 events, a rounding effect of very short fake runs |

This compares structure and short texts. Long texts were not compared word for word here; the recorded baseline test for "swarm off" passes with its file untouched.

## 3. The clock

`slot_granted_at` is taken straight after the wait for a seat, and `process_ended_at` when the process call returns, also when it throws. The last process of a turn wins. Every retry is a turn of its own.

| Situation | Truth | Count |
|---|---|---|
| 4, 3 and 2 seats | 4, 3, 2 | 4, 3, 2 |
| Retry after a missing record, 1 and 2 seats | 1, 2 | 1, 2 |
| Second pass always (1 seat), when blocked (2 seats) | 1, 2 | 1, 2 |
| Fallback to a second tool, 1 seat each | 2 | 2 |
| The process call throws, 2 seats | 2 | 2 |
| Cancel with others waiting, 1 and 2 seats | 1, 2 | 1, 2 |
| Tool not installed | 0 | 2 (finding 5) |
| Cancelled, then resumed | 2 | 2 |
| Harness killed, then resumed | 2 | `unknown` |

- The recorded span was at most 95 ms longer than the real process.
- `unknown` also appears for an older ledger, a missing part, a missing end and a clock that ran backwards.
- It is sometimes used when the answer could be known, for example when a part never got a worktree. That is the careful direction.
- The times come from the computer's clock. A clock correction during a build could shift them.
- The repair turn that may run after all parts have ended is not recorded. It runs outside the period being counted.

## 4. Records

Old ledgers are read by the new code: runs stopped by `main` were resumed and finished, with the count `unknown`. For the other direction see findings 2 and 3.

## 5. Tests

| Check | Result |
|---|---|
| Type checks and test-tier check | clean; 343 test files |
| Full suite after `npm run build` | 3,707 tests: 3,668 pass, 1 fail, 38 skipped |
| The one failure, the process-group test in `no-progress-stop.test.ts` | fails the same way on `main` on this machine, 2 of 2 runs |
| GitHub Actions on e51ed89, run 51671485517 | green: Ubuntu 3,655 pass, 0 fail, 37 skipped; Windows in 3 shards, 0 fail |
| 17 deliberate breakages | 15 noticed, 2 not (finding 6) |

The branch run selects tests; the full suite on all systems, with macOS and Node 24, runs only on a pull request or on `main`. The author's second failure, `watch-e2e`, passes once `dist/` is built, as the author said.

No check was weakened. One benchmark test was replaced because it asserted the old, wrong source of the times. Its overlap check is kept and the new test is stricter.

## 6. Trial merges (scratch copies, not pushed)

| Branch | Conflict | Type checks | Tests of the touched files |
|---|---|---|---|
| `fix/swarm-finish` 105ca1b | none | clean | 446 of 446 pass |
| `fix/token-cap` 3c9d3da | none | clean | 410 of 410 pass |
| `feat/acp` 86c1481 | none | clean after `npm ci` (new dependency) | 395 pass, 6 skipped; 4 ACP files first failed for lack of the dependency, and after `npm ci` all 26 ACP tests pass |
| `chore/remove-dead-weight` 5eb15d5 | `scripts/test-tiers.json`: keep both entries | clean | 752 pass, 0 fail, 8 skipped; tier check clean once resolved |

In that last conflict, simply keeping both sides leaves a broken file: the first entry needs its closing lines added. Separately, `chore/remove-dead-weight` and `fix/swarm-finish` conflict with each other in `parts-limits.test.ts`, without this branch being involved.

## Not checked

- Any real model: whether a planner writes `Needs:` lines, and in which form.
- Windows and macOS by hand; for Windows I rely on the Actions run.
- The full suite on the merged copies, and all branches merged together.
- A full product run through the command line with a kill during the combined review.
- Whether step 2 can be built on this code as designed.

MERGE VERDICT: YES
