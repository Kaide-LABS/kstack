# Fixes after the second review of the ACP branch (`feat/acp`)

The review is `docs/osa/ACP_REVIEW_2.md` on the branch `review/acp-2`; it looked at commit `10ab89c`. The last commit with code or tests is `04a8969` (25 December 2026). `main` is merged in twice, the second time at `c485450`. It has moved again since, to `5954a80`; a trial merge with that has no conflict, but I ran no tests on it. Only
fake AI tools were used; nothing was spent.

## Summary in plain words

- **Everything the review asked for before merging is fixed**, and so are all its smaller findings.
- **Stopping right after you approve no longer loses the run.** Reply `continue`, and the build starts from the spec you approved. The plan, the research and the spec are not paid for again.
- **A message that waited during a build never starts a new plan**, however many wait and however late they arrive.
- **New: starting research needs a code too.** Under the plan you now see, for example, `go 4c1e`. A plain `go` or `yes` starts nothing, because the app may have held it back since before you saw the plan.
- **New: after a build, a new request needs one more reply.** KStack shows your message with a code, and `new 4c1e` makes a plan from it. That is the price of the point above: KStack cannot see when you typed something.
- **If text that looks like a key hides a part of the spec, the spec cannot be approved.** KStack says so.
- **On Windows, the setup now uses `node.exe`.** The review's suspicion that KStack may not end there was right. It is fixed and tested on Windows.
- **I found four more faults the review had not seen**, and fixed them. They are listed below.
- **Not fixed: with several builders at once (off by default), a stop just after the last reviewer has saved its work cannot be carried on with `continue` alone.** `ACP.md` says what to do then.
- **Not tried:** the real T3 Code app, a real AI model, macOS, and the setup steps on a Windows computer.

## What changed

Tests named without a folder are in `src/acp/`.

| Finding | What changed | Test that proves it | What is left |
|---|---|---|---|
| **1** A stop after the approval loses the run | A build that was stopped or killed before its first commit is started again from its saved spec. The spec must still be exactly the approved one: its files are checked again, and `continue` is refused for any other spec, also when KStack's own record was changed with it. | `carry-on.test.ts`: "a stop between the approval and the first builder…" and "a kill…", each with one builder, accepted risks and several builders; "a spec changed after its approval…" | If KStack had not yet recorded the approval, it shows the same spec and asks for its code once more. Accepted risks are asked for again, with `continue with risks`, as before. |
| **2** A second waiting message starts a plan | There is no time limit any more. Once a chat has had a build, a message that is not a reply gets a code, and only `new` with that code makes a plan. This also holds for `new: ...`, after a stop, and after a restart. | `carry-on.test.ts`: "no message that waited during a build…", with up to 3.5 seconds between messages; "messages that waited behind a stopped build…"; `server.test.ts`: "only an exact approval…" | After a restart KStack has forgotten the messages and asks you to send the request again. |
| **3** Windows setup | `node.exe` is the normal instruction for Windows in `ACP.md` and the README. | Text only | Not run on a Windows computer. |
| **4** Brackets turn into a formula | Brackets and backslashes are written as character references (`&#91;`). | `quote.test.ts`: "nothing is read as a formula…" | T3 Code's own build of its text display was not at hand. The public version (0.3.0) has no such formulas, so I could not see the fault itself there; the test checks that no backslash stands before a bracket. |
| **5** Hostile text hides risks | Every kind of space becomes a plain one before secrets are looked for. There is no code if the last secret check removes anything, if a key block was removed anywhere, or if a "password" holds more than three words. The same goes for the plan. | `approval.test.ts`: "a fake secret cannot hide risks…"; `quote.test.ts`: "text between two pieces of a fake secret…" | A real private key in a request also blocks the approval. KStack then asks for the request without it. |
| **6** The example can be sent as it is | The example has a marked gap to fill in. Sent unchanged, it starts nothing. | `approval.test.ts`: "the printed example…"; `prompt.test.ts` | |
| **7** `yes` or `go` before the plan | Research needs the code of the plan. | `approval.test.ts`: "words sent before the spec was shown…"; `prompt.test.ts` | Any other waiting message is still read as a change to the plan, which costs one planning call. `ACP.md` says so. |
| **8** Invisible characters | All of them are shown by name. Only the mark that colours an emoji is left alone. | `quote.test.ts`: "what a person cannot see is named…" | |
| **9** Headings and copied labels | A line with only `-` no longer makes a heading. A label is bold only where KStack can have put it, and never when it is there twice. | `quote.test.ts`: "a line with only a list mark…", "a label an AI tool copied…" | |
| **10** Hint about risks | It appears only when open risks are the reason. | `carry-on.test.ts`: "a spec changed after its approval…" | |
| **11** KStack may not end on Windows | It ends itself when the app keeps the connection open without reading. | `server-stop.test.ts`: "KStack ends when the client closes its side…". It failed on Windows without the fix (run 51696553622) and passes with it. | |
| **12** Unreliable test | The build now has something to say at the moment of the Stop, which is when the old fault showed. | The test itself: on the old code `86c1481` it failed 7 times out of 7. | |

### Found while attacking the fixes

| Fault | What changed | Test that proves it |
|---|---|---|
| With several builders, a stop while their folders were being made could never be carried on. | A builder that never started is set up again. Folders with anything in them are moved aside, not deleted. A builder with any sign of work is left alone. | `carry-on.test.ts`: "…several builders"; `src/osa/unstarted-parts.test.ts` |
| A stop after the last reviewer had written its result, but had not ended, could never be carried on. | KStack knows that this file belongs to the same build. | `carry-on.test.ts`: "a stop while the last reviewer…" |
| A stop during one of KStack's own commits left a git lock that blocked everything after it. | Such a commit is finished first. | `carry-on.test.ts`: "a stop in the middle of a commit…"; `src/verify/git-whole-commits.test.ts` |
| A stop at the very end of a build said "cannot be carried on", although the build had finished. | The result is shown. | `carry-on.test.ts`: "a stop that comes as the build ends…" |

### What is left

- **Several builders, stopped just after the last reviewer saved its work.** This is a deliberate rule of KStack: no second review of a project the first reviewer has changed. I did not override it. The build is refused with
  an explanation, and `ACP.md` gives the way out. If that review had already passed, only the summary and any later phases are missing, but they need a new request.
- **KStack killed by force just after a builder or reviewer saved work.** `continue` is refused until those commits are taken off the project. `ACP.md` explains it. This was so before.
- **An AI tool's own git command that is cut off** can leave a lock file. KStack says so; deleting the file is enough.
- **After stops during the last test run,** a finished build is sometimes reported as "tests not verified". That is true, and nothing is lost: run the tests yourself.
- **Using terminal, MCP and ACP at once in a folder** is still not safe. That was left for later by decision.

**Terminal and MCP behave as before.** The new handling in shared code is switched on only by ACP; without it the old paths run unchanged.

**Existing tests that were edited:** those that typed `go` now use the code, and check that the bare word is refused. One line expected a message sent right after a build to be planned on the second try; that was the fault of
finding 2, so it now expects a code. The check after a stop with `new:` does too. Expected texts with brackets changed because of finding 4. No check was removed.

## Tests

**On the old code.** I ran the new tests against `10ab89c`, with only the test helper adapted to replies without a code. All tests for findings 1, 2 and 4 to 10 failed there, and so did those for the first three extra
faults. The tests for findings 11 and 12 and for the fourth extra fault were checked separately, each against the code before its fix.

**Attacks on the fixes**, on Linux:

| Attack | Result |
|---|---|
| Stop, then kill, at every single step between the approval and the first builder: one builder, accepted risks, several builders | All were built from the saved spec, and nothing was paid for twice. Run before the second merge of `main` and the last code commit; the chosen steps in `carry-on.test.ts` ran again after them. |
| Stop at the steps from the first builder to the end, one builder | Run before the fixes: all went on, except in the reviewer moment described above. That part was run again after the fix and passed. |
| The same with several builders | All went on, except after the last reviewer's commit (see "What is left") |
| About 2,000 stops, with one or two messages after each, at random moments in 366 whole runs | Only the first plan of each run was paid for. All builds finished but one, which met the lock file named above. A few reported "tests not verified". |
| About 215 stops and forced kills mixed, in 33 runs | All finished, some with "tests not verified" |
| About 220 stops in 27 runs with several builders | 10 finished; 17 ended in the refusal named above. No other fault. |
| 148,565 renderings of hostile text in five Markdown programs | No link, picture, heading or HTML, and nothing outside the quote bar |

**Regular runs**:

| Run | Passed | Failed | Skipped |
|---|---|---|---|
| Type checks, test-tier check, boundary check | all | 0 | |
| Full suite on the development machine (Linux), after a build | 3,833 | 0 | 38 |
| GitHub Actions, Ubuntu for `04a8969` ([run 51703684189](https://github.com/Kaide-LABS/kstack/actions/runs/51703684189)) | 3,833 | 0 | 38 |
| GitHub Actions, Windows, three jobs together | 3,838 | 0 | 33 |

- **The known "spinning grandchild" failure is gone.** The merge of `main` brought its repair.
- **Two earlier pushes failed on Windows.** The first (`41648a0`) on purpose: it held the test for finding 11 without its fix, to see whether the fault is real. The second (`4a38ca1`) failed in one new test, because the test
  cut off the fake AI tool's own git command, which leaves the lock file named above. The fake tool now finishes such a command.
- **On Windows, half of the chosen steps are tried for a stop and the other half for a kill,** because each run is slow there. On Linux all of them are tried both ways.
