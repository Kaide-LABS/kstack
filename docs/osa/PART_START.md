# A part killed at its start can be carried on

**What was wrong.** With two builders, KStack noted a part as started before that part had its list of turns. After a kill between the two, `resume` took the missing list for a lost one and refused the part for good. Holding KStack in that moment and killing it fails on `main` every time. The moments just before it failed too.

**What I tried.** A stand-in (`evals/sw5/kill-at-write.ts`) kills the whole process at one named write of a state file or one git command, so speed does not matter. Another process then carries the build on. I killed before each write, and half way through each write made in place, from the setup to the final check. No paid AI was called.

| Build | Kills | Carried on to the end | Stopped with a true reason |
| --- | --- | --- | --- |
| Two builders | 163 | 126 | 37 |
| Two builders, a reviewer for each part | 190 | 148 | 42 |
| One builder | 100 | 85 | 15 |

No finished part was built twice or lost. Two of the 148 were repaired after this run and tried again. On the final code I repeated only 48 kills around the start and the joining: all were carried on.

**What changed.** Each repair has a test that fails without it.

- **Start of a part:** its empty list of turns is written first. A part that was never noted is made again if nothing was built in it. Other files in its folder are moved aside, not deleted.
- **Joining:** a merge killed before its commit is taken back and made again, but only if it holds exactly the parts' work.
- **Half-written files:** hand-over records and the record of the joining are put in place whole. Half of one used to block the build for good.
- **Setup:** a build killed before its setup was committed starts from the approved spec.
- **Completion file:** KStack's own uncommitted `BUILD_COMPLETE.md` no longer stops the build.
- **Chat:** when another process finishes a stopped run, the chat says how it ended (one line in `src/acp/session.ts`).

**What is left.** These stops are older decisions. They say why, and nothing is lost.

- After the joint review passed, until the phase is closed, `resume` asks a person to decide. This includes the pre-mortem, an AI call, so it can last minutes. It is the one most worth changing next.
- The same happens after the joint reviewer has committed and before its result is noted.
- With one builder, a commit that is not yet noted must be accepted by a person.
- Not tried: a power cut that stops git itself half way, and later phases of a longer build.

**Tests.** Type check clean. Full suite on Linux at the last code commit (`8c39c7d`): 4,565 tests, 4,519 passed, 0 failed, 46 skipped. The online branch tests of that commit are green on Ubuntu and Windows.

READY FOR REVIEW: YES
