# Review: a part killed at its start can be carried on

**Result.** I found no blocker in the branch: no work was lost, no person's merge was taken back, and no part was built twice or taken for finished half-built. I repaired the stop the report named, and five smaller faults, one of them older. No paid AI was called.

**What I tried** (stand-in AI programs, real git, from the start of the build on)

| Attack | Tries | Ended |
| --- | --- | --- |
| Kill at each write, two builders | 179 | 179 carried on |
| The same, with a reviewer for each part | 204 | 204 carried on |
| Killed twice in the same place | 39 | 39 carried on |
| Kill at each git command and turn record, one builder | 28 | 19 carried on, 9 ask a person (older decision) |
| Kill from the pre-mortem on, with a fix phase | 24 | 19 carried on, 5 ask |
| Program and git killed together at a random moment | 50 | 49 carried on, 1 asks |

Only the fix phase and part of the last row ran on the final code, the others on earlier states of this branch. Also tried: a second process while the first was only paused (no part built twice, no work lost); missing and halved state files; commits by a person or a hook; a person's own commit of the half-made merge; a slow disk; seven files made read-only. Each was carried on, or stopped with a reason and went on once the obstacle was gone, or left the decision to a person.

**Repaired**, each with a test that I saw fail without the repair.

- **After the joint review.** `resume` now closes the phase without asking and without a new review, when the records, the branch and git's log prove that nothing changed since. A person's commit, edit, new file or other branch still stops it. A cancel meanwhile keeps the review.
- **Reviewer killed after its commit.** Nothing proves that it had finished, so its commits are kept on a side branch and the joined work is reviewed again.
- **Completion file.** `resume` moved the current build's own file away as if it came from an old build. A move that was itself cut off is now finished.
- **Fix phase** (older fault). One killed while it was being closed was taken for finished. One already added is no longer looked for again.
- **Windows.** A hand-over record that another program keeps open, and lets nobody rename, made the turn fail after ten seconds. It is now written in place. A test that really holds such a file open ran green on Windows.

**Still asks a person; nothing is lost**

- One builder killed after a commit that was not yet noted.
- The instant in which the pre-mortem writes its fix phase.
- Git itself killed in the middle of the joining: the message does not say how to clear the staged files.
- A stop by the person during the last test run right after the review (read in the code, not tried).
- With a reviewer for each part, those reviewers run again after a stop between joining and review. This costs AI calls and is older.

**Tests.** Type check clean. Full suite on Linux in two parts at `7c0ac86`: 4,611 tests, 4,562 passed, 0 failed, 49 skipped. The last code commit, `fbb0145`, only adds checks to one test file, which passes. Its online tests are green on Ubuntu and Windows.

**Other branches.** Trial merges with `review/live-progress` (`7efe565`, now in `main`) and `review/later-list` (`d6f16f5`) do not collide; both pass the type check and the kill and joining tests I ran in them. This branch holds `main` as it was before live-progress was merged; it merges into the newest one without a conflict.

MERGE VERDICT: YES
