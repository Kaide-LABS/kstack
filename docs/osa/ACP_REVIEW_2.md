# Second review of the ACP branch (`feat/acp`)

Reviewed: `10ab89c` (last code commit `85086cd`), mainly what changed since `86c1481`, on 24 and 25 December 2026. Only fake AI tools were used; nothing was spent. Scripts: [`review/acp-2/`](../../review/acp-2/README.md).

## Summary in plain words

- **Do not merge yet. Two faults and one setup step must be fixed. All three look small.**
- **The approval code works.** I found no way to start a build without a person repeating the code of the spec that was shown.
- **Stopping just after you approve can lose the run.** For a short time after the approval (about 8 seconds in a project with 627 files), a Stop or a typed message leaves a run that can never go on. KStack keeps saying "reply `continue`", but that fails every time. The paid research and spec cannot be used any more.
- **A second waiting message starts a new paid plan.** The guides tell people to let messages queue during a build. KStack catches the first queued message when the build ends, but plans the second one as a new request.
- **On Windows, the main setup instruction cannot work.** T3 Code refuses the command `harnessify` there. The "full path" form further down is the right one.
- **The rest is solid.** Stop works at every later point of the build, finished work is not repeated, no AI process is left behind, and terminal and MCP behave as before.
- **The one unexplained Windows test failure is not caused by this branch.** I got the same failure on `main`, and `fix/random-test-failures` repairs its likely cause.

## What must be fixed before merging

CONFIRMED means I reproduced it, or read it directly in the code where stated.

### 1. Blocker: a Stop soon after the approval loses the run. CONFIRMED, new

Scripts `06-early-stop.ts`, `07-window.ts`.

- **What happens:** after the approval and the first test run, KStack records that the build has started, then indexes the project and makes a first commit. A Stop in between leaves a run without that commit. Every `continue` then ends with "The repository history no longer holds the commit that closed the setup before phase 1". Only `new:` helps, and that pays for the plan, research and spec again.
- **How long the gap is:** 0.4 seconds in the tiny test project, 8.5 seconds in one with 627 files (on a busy machine).
- **Why it is realistic:** with T3 Code's default setting, any message is a Stop. "Thanks!" or "wait, one more thing" right after approving is enough.
- **Why it is new:** the old code cancelled the run here, and a run cancelled before any build work can be built again from its saved spec. The new code interrupts it instead, and an interrupted run has no such way back. On `main` only a crash or a killed process at that moment can cause this.
- **Also after merging:** the result is the same with today's `main` merged in.
- *Possible fix:* when no build turn has started yet, treat an interrupted run like a cancelled one: build it from its saved spec.

### 2. Blocker: the second queued message starts a paid plan. CONFIRMED, new

Script `02-typing.ts heldBackTwo`.

- **What happens:** three messages waited while a build ran. The first was held ("send it again"). The second and the third each started a new plan.
- **Why:** the 3-second rule switches itself off after one message. T3 Code sends the next queued message as soon as the turn before it ends.
- **Why it is realistic:** `ACP.md` recommends *Queue*, a build takes 30 to 60 minutes, and two remarks in that time are normal. `ACP.md` also promises that such a message "is not taken as a new request".
- **What it costs:** one planning call per message. Research still waits for `go`, and the finished build is not touched.
- *Possible fix:* start the 3 seconds again after each message that was held back.

### 3. Important: the Windows setup names a command T3 Code refuses. CONFIRMED by reading T3 Code's source

- Step 3 says **Executable:** `harnessify`. On Windows, `npm link` creates `harnessify.cmd`. T3 Code refuses every `.cmd` and `.bat` file for a local command: "configure the underlying executable (for example node.exe) and pass the script path as an argument" (`AcpRegistrySupport.ts`, `validateLocalExecutable`). The versions the author worked from already did this.
- The right form is in the document, but only under "If T3 Code cannot find `harnessify`".
- *Fix:* make the `node.exe` form the normal instruction for Windows, in `ACP.md` and in the README.

## Other findings

None of these needs to hold up the merge.

| # | Finding | State |
|---|---|---|
| 4 | **Text in square brackets turns into a formula in T3 Code when "Render math" is on** (off by default). KStack writes `[` as `\[`, which T3 Code reads as the start of a formula. `[paths]` becomes a formula on a line of its own, and everything after a `%` inside the brackets **disappears**. Checked with T3 Code's own renderer (`11-t3-math.ts`). *Fix:* write `&#91;` instead of `\[`. | CONFIRMED, new, important |
| 5 | **Hostile AI text can hide risks from the list.** If one risk contains the start of a private key marker (with a tab in it) and a later one the end, KStack's last secret check removes everything between them, while the approval code still shows. The person sees "[redacted: a private key block]" and a gap in the numbers. It takes a deliberate attack. *Fix:* turn tabs into spaces before the first secret check. | CONFIRMED, new, important |
| 6 | **The example under the risks can be sent as it is.** Copying the block `accept 1 / correct 2: what should hold instead / approve <code>` starts the build with that sentence as the correction. | CONFIRMED, new, minor |
| 7 | `yes`, `go` or `continue` typed while the **plan** is still being written starts the paid research on a plan nobody has read. No build can start this way. | CONFIRMED, older than this fix, minor |
| 8 | Some invisible characters are not shown by name: left-to-right and right-to-left marks, zero-width joiners, soft hyphens and "tag" letters. The dangerous ones that reverse text are shown. | CONFIRMED, new, minor |
| 9 | AI text can turn a line into a heading (a line, then a line with only `- `), or copy one of KStack's bold labels, such as "**Review:** passed". Both stay inside the quote bar. | CONFIRMED, new, minor |
| 10 | "To accept every risky assumption, reply `continue with risks`" also appears when the reason was something else, such as a changed spec or a busy folder. | CONFIRMED, new, minor |
| 11 | On Windows, KStack may not end if the app closes its side but keeps the output open without reading it. The AI tools are already stopped by then. Reproduced on Linux with the same code and a blocking pipe. | SUSPECTED on Windows, new, minor |
| 12 | The new test "Stop works when the client no longer reads" does not reliably catch the old fault on Linux: adapted to the old code, it passed 2 times out of 3. The fault was real and is fixed: my own script fails on the old code and passes on the new. | CONFIRMED, minor |

## What was checked and held

**Approval.**
- 30 kinds of wrong reply were refused, including part of a code, quoted or code-marked replies, look-alike and hidden characters, extra lines, text added by the app, and a code from another chat.
- A changed spec, summary or risk list, or an extra file in the spec folder, builds nothing.
- Two approvals at once started one build. `reject` and an approval at once: nothing was built.
- After a restart, a bare `approve` is refused and the shown code works.
- **Chance of a lucky guess: 1 in 65,536 per try.** The number of tries is not limited. An old code fits a new spec by accident equally rarely. A program that can type into the chat can also read the code, so a longer code would not help; `ACP.md` says so.

**Stop and typing.** I stopped during research, at the first and second builder, after a commit, at the reviewer, and at three points with several builders.
- Each time nothing new was planned, `continue` finished the build, and turns that had ended were not run again. The interrupted turn is done again, as documented.
- All AI processes were gone when I looked 2 seconds later. The answer to the Stop came in under 0.3 seconds.
- Two stops and two `continue` at once gave one build.
- One message 0, 1 or 2.5 seconds after the end of a build is held back. After 3.5 seconds it is planned.

**Quote bar.** About 150,000 renderings of random hostile text in five Markdown programs, one of them T3 Code's own renderer: no link, no picture, no HTML, and nothing outside the bar.

**Ways out.** `reject` and `new:` worked with an emptied spec, a broken record and a deleted run folder, and the folder was free afterwards. A file sent with `go`, an approval or `continue` starts nothing.

**An app that stops reading.** Stop ended the AI tools in under 2 seconds. After 20,000 unread answers, all of them arrived later, once and in order. Memory grew by about 80 MB and then stayed level. The new Windows writer delivered 3,000 messages complete and in order to a slow reader, tested on Linux.

**Terminal and MCP.** Unchanged since the first review. In `src/mcp/tools/osa.ts` only functions that ACP alone calls were changed or added.

**Setup text.** The other T3 Code menu names, the *Queue* setting and its default match T3 Code's documentation and source at `c5f517b6`. The Command Prompt advice, `cd ..` and `where node` are right.

**Findings 5, 6 and 7 of the first review** (terminal, MCP and ACP at once) were left for later by decision. Nothing in the changed code makes them worse; I did not run those cases again.

## Tests

| Run | Result |
|---|---|
| Type checks, test-tier check, boundary check | Pass |
| Full suite here, after a build | 3,741 tests: 3,702 passed, 1 failed, 38 skipped |
| GitHub Actions for `85086cd` (run 51683683768) | Success. Ubuntu: 3,703 passed. Windows: 3,708 passed. |
| GitHub Actions for `10ab89c` (run 51685547969) | Success |

- **The one failure** is the known "spinning grandchild" test. `fix/random-test-failures` found the cause in the test itself and reports the same failure on `main`.
- **New tests on the old code:** all 9 approval tests and the 6 tests about typed messages fail there, as claimed. The seventh stop test is finding 12.
- **No check was weakened.** The edited tests ask for more than before.

**The Windows failure in `turn-resume-e2e.test.ts` (run for `7e31120`) is not caused by this branch.**
- Of the code changed since the first review, that test runs three lines: a function's first line, and creating and emptying a list that is always empty there. The changes before that only add token counters and an import to what it runs.
- A neighbouring test failed the same way on 23 December, on a branch without ACP.
- I reproduced the symptom ("no provider was called") on `main`: 1 failure in 3 while another process rewrote files in `.osa/`. The reason was `git add` meeting a file that had just disappeared.
- With `fix/random-test-failures` the same trial passed 3 out of 3. That this was the cause in the Windows run is very likely but not proven, because its log does not give the reason.

## Trial merges

In a scratch copy, not pushed. `main` moved during the review: `fix/token-cap` (`db60f27`) and `fix/swarm-finish` (`bee492f`) are now part of it.

| `feat/acp` with | Conflicts | Checks after resolving | Tests |
|---|---|---|---|
| **`main` at `09c68a9`** (today) | `scripts/test-tiers.json`: keep both sets of entries | Pass | 226 of 226 |
| `main` at `e470f2a` (earlier) | None | Pass | 160 of 160 |
| the same and `fix/token-cap` `db60f27` | None | Pass | 196 of 196 |
| the same and `fix/swarm-finish` `bee492f` | `scripts/test-tiers.json`, as above | Pass | 314 of 314 |
| the same and `chore/remove-dead-weight` `5eb15d5` | `scripts/test-tiers.json` and four old run documents. `main` alone has the same conflicts with that branch. | Pass | 582 passed, 8 skipped |
| the same and `fix/random-test-failures` `ff5b836` | None | Pass | Not run alone |
| all of them together | As above, and `src/dispatch/parts-limits.test.ts`, which is between the other branches | Pass | 283 passed, 7 skipped |

The tests are all ACP and MCP run tests and the tests the other branch changed; for "all together", a selection. "Checks" are the type checks and the test-tier check.

## Not checked

- T3 Code's real app, a real AI model, macOS, and a real Windows computer. Windows findings come from source code, GitHub's logs and tests on Linux.
- The full suite on a merged copy.
- How long the gap in finding 1 is on other machines.

## What must change before merging

1. A Stop or a message between the approval and the first builder must leave a run that `continue` can carry on (finding 1).
2. No message that was held back during a build may start a plan, however many there are (finding 2).
3. The Windows setup must use the `node.exe` form as its normal instruction, in `ACP.md` and the README (finding 3).

MERGE VERDICT: NO
