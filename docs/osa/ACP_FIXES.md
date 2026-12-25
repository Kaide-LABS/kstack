# Fixes after the review of the ACP branch (`feat/acp`)

The review is `docs/osa/ACP_REVIEW.md` on the branch `review/acp`; it looked at commit `86c1481`. The last code commit here is `85086cd` (24 December 2026). Only fake AI tools were used.

## Summary in plain words

- **All four things the review asked for before merging are fixed**, and so are the smaller findings 8, 9, 10, 11, 14 and 16.
- **You approve with a code now.** KStack shows it under the spec, for example `approve 7f3a`. It is made from that spec, so nothing typed before you saw the spec can start a build.
- **Typing or pressing Stop during a build no longer destroys it.** Reply `continue` and it goes on. Your message does not turn into a new paid plan.
- **You see the whole summary.** Text that comes from AI tools is behind a quote bar, with links and pictures switched off, so it cannot pose as KStack.
- **`reject` always works**, also when files were changed or damaged.
- **Still true: use only one of terminal, MCP or ACP in a folder at a time.** Findings 5, 6 and 7 wait for the later step that gives each run one owner.
- **Not tried:** the real T3 Code app, a real AI model, macOS, and the setup steps on a Windows computer.

## How approval looks now

Shortened. The code differs for every spec.

> ## Ready to build?
>
> This is the whole summary of the spec. What is in a quote bar comes from the plan and the spec, which AI tools wrote; KStack itself speaks only outside of it.
>
> > **What you're asking for:**
> > A small command-line tool that counts words in text files.
> >
> > **Plan:** 1 build phase(s)
>
> **Risky assumptions to decide:**
> > 1. Input files may contain personal data and are never uploaded.
> > 2. Uses a remote word list.
>
> To build, each one needs your decision: reply `approve 7f3a with risks` to accept all of them, or decide one by one, for example:
> ```
> accept 1
> correct 2: what should hold instead
> approve 7f3a
> ```
>
> **Cost notes:** ...
>
> **To build this, reply `approve 7f3a with risks`. To stop here, reply `reject`.** The code belongs to exactly this summary and spec. Only a message from you in this chat counts; nothing is built until then.

Without risks the reply is just `approve 7f3a`. `approve`, `yes`, `approve with risks` or an old code start nothing, and KStack says why.

## What changed

Tests named without a folder are in `src/acp/`.

| Finding | What changed | Test that proves it | What is left |
|---|---|---|---|
| **1** Approval before the spec exists | The build needs a code made from the run, the spec files, the summary and the risks shown. The same goes for accepting risks. | `approval.test.ts`: "words sent before the spec was shown…" (with and without risks), "the code belongs to one spec"; `prompt.test.ts` | KStack still sees text, not a person: another agent that reads the code can type it. |
| **2** Typing or Stop during a build | A stop interrupts the build instead of ending it. The next message gets "unfinished run: `continue` or `new:`". This also holds during research. A message the app held back until the build ended is not planned either, unless it is sent again. T3 Code's *Queue* setting is documented. | `server-stop.test.ts`: "a message typed during a build…", five cases: first turn, after a commit, the reviewer, several builders, accepted risks; "…during research"; `server.test.ts`: "only an exact approval…" | "Held back" means it arrives within 3 seconds of the end of the build. In the first minute, while the plan is written, a message that interrupts replaces the request. |
| **3** Missing pieces in the summary | Only KStack's own notes around the summary are filtered. The summary and every listed assumption are shown whole. | `approval.test.ts`: "the summary is shown whole…"; `quote.test.ts`: "no character of a text is lost" | Secrets such as passwords are still removed, as everywhere in KStack. |
| **4** Windows setup | Command Prompt, `where node`, and `cd ..` before the project is made. | Text only | Not run on a Windows computer. |
| **8** AI text posing as KStack | Such text is always in a quote bar or a code block, with Markdown, links, pictures and hidden characters made harmless. | `quote.test.ts`; `approval.test.ts`: "text of an AI tool is quoted…". Also checked by hand with four Markdown programs: no link, no picture. | T3 Code's own screen was not checked. |
| **9** Changed spec blocks the chat | KStack says the spec was changed and cannot be approved. Undoing the change, `reject` and `new:` all work, also after a restart, and the folder is free again. `ACP.md` is corrected. | `approval.test.ts`: "a changed spec…", "reject and `new:` work whatever…" | After `reject`, `continue` writes the changed spec again, which uses your AI tools. |
| **10** File sent with an approval | KStack names the file and starts nothing until you send the reply without it. The same goes for `go` and `continue`. | `approval.test.ts`: "a file sent with a reply…" | |
| **11** Stop when the app no longer reads | Stop reaches the AI tools directly, without waiting for the app. Windows needed a second fix: there, writing to such an app froze all of KStack. | `server-stop.test.ts`: "Stop works when the client no longer reads…", on Linux and Windows | |
| **14** `approve` at the plan | Costs nothing; KStack explains that `go` comes first. | `approval.test.ts`: "an approval at the plan…" | |
| **16** Setup gaps | Installing Git and Node.js, updating KStack, and the security warnings of `npm ci` are explained. | Text only | |
| **5, 6, 7** Terminal, MCP and ACP together | Not changed, as decided. `ACP.md` and the README say to use only one in a folder at a time. | | The later step |
| **12, 13, 15** | Not part of this work. | | Open |

No fix needed a larger redesign.

**Terminal and MCP:** no behaviour was changed. In the shared file `src/mcp/tools/osa.ts`, only the function that interrupts a run was extended, and only ACP calls it.

**Existing tests that were edited:** the ACP tests that approved with a bare `approve` now use the code, and check that the bare word is refused. The test that expected a new plan right after a stop now
sends `new:`, because finding 2 asks for exactly that. No check was removed.

## Tests

**The new tests against the old code.** Run on `86c1481`, with only the test helper adapted to an approval without a code: all 9 tests in `approval.test.ts` and all 7 new stop tests failed. The new checks for
a message held back until the build ended were run before that fix and failed too.

| Run, last code commit `85086cd` | Passed | Failed | Skipped |
|---|---|---|---|
| Type checks, test-tier check, boundary check | all | 0 | |
| Full suite on the development machine (Linux) | 3,702 | **1** | 38 |
| GitHub Actions, Ubuntu ([run 51683683768](https://github.com/Kaide-LABS/kstack/actions/runs/51683683768)) | 3,703 | 0 | 38 |
| GitHub Actions, Windows, three jobs together | 3,708 | 0 | 33 |

- **The one local failure** is the "spinning grandchild" test the review describes. I ran it on `86c1481` on this machine too, and it fails there in the same way. The other known failure did not occur, because the build ran first.
- **Earlier pushes of this work failed on Windows**, three times, in the new test for finding 11. That was a real fault in KStack, and my first attempt to fix it was wrong. `85086cd` fixes it.
- **One other test failed once on Windows**, in the run for `7e31120`: "AC16: with a valid session_id…" in `src/osa/turn-resume-e2e.test.ts`. It passed in the runs before and after. A neighbouring test in that file
  failed in a similar way on another branch on 23 December, and `FLAKY_TESTS_2026-12-23.md` lists the file as unreliable. I did not find the cause, so **I cannot prove that it is unrelated**.
- **One new test was unreliable at first** ("one of several builders"). The cause was the fake builder, which failed when it repeated work it had already committed. After the fix it passed 32 times out of 32.
