# Live progress: last check on the newest main

**Joined.** `review/live-progress` holds the newest `main` (`3cdfc7f`, with the repaired re-run of failed tests). One place collided, how a program is stopped and its output kept (`src/util/exec.ts`); I read the joined result and found no fault. The last code commit is `e05d17f`.

**The fault.** `kstack status` read the word "failed" from `cli-result.json`, the result of the attempt that had stopped. `resume` starts a new attempt and leaves that file in place. The live lines are shown only for a running build, so they were missing too.

**The repair.**
- An old result, or an old cancel request, counts only if it is newer than the moment a process last took the run.
- While a process carries the run on, `status` says `running`, the phase ("2 of 3") and what each AI turn does. With no turn live, it says how long ago something last happened. `watch` follows such a run too.
- If that process dies, `status` and `watch` say `stopped` and how to go on. This also holds for a first attempt that was killed; before, it stayed `running` with a note. `stopped` is a new word in the `--json` output.
- A long call shows its time: "Looking for hidden faults after phase 2 | 15m 02s | working for 15 min, no news from the AI tool". `watch` in a log repeats such a line every 3 minutes.
- `cancel` could now have claimed to stop a carried-on run while it went on. It refuses and says where to stop it.

**Tests.** Five new tests, one with a real second process that is killed; all five fail without the repair. Full suite on Linux: 4,614 tests, 4,566 passed, 0 failed, 48 skipped. Type check clean. Online tests of `e05d17f` (run 52055887182): green on Linux and Windows at the first attempt.

**What is left.** Not tried with a real AI program; no paid call was made. The pre-mortem's own test run has no line of its own. A run that was cancelled, carried on and then failed is still called `cancelled`. If two computers share a run folder and their clocks differ, an old result can count for longer.

MERGE VERDICT: YES
