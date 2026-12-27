# Review of the cleared "Fix later" list

27 December 2026, branch `review/later-list`, made from `fix/later-list`, with the newest `main` in it (the re-run repair and the live progress). Last code commit: `d6f16f5`. Only stand-in AI programs ran; nothing was paid.

## Found and repaired (each with a test that fails without the repair)

| What went wrong | Now |
|---|---|
| **Names vanished from plans.** In a table of design tokens, `color-primary-500` or `text-2xl` was hidden as if it were a password; so were `REQ-014`, `RFC7519` and the header name of an API key. A builder would have got a plan with holes | They stay readable. Real-looking keys in the same places are still hidden |
| **A wrong pass was possible.** Two requirements of a plan with the same number (`R1` twice) in different groups: the answer to one counted for both | Each needs its own answer |
| **A wrong pass was possible after a resume.** A file saved while the final check ran counted as checked | It is noticed, and everything is checked again |
| One reply that calls a requirement both failed and passed: the last word won | That is no answer; it is asked again |
| Data one group left behind could make the next group call a sound project broken | The project's files are put back between groups, and the tester is told |
| A lost connection was taken for the usage limit when the project's own output said "daily limit reached": the run stopped instead of trying again | It is tried again |
| Limit reached before there was a plan: `status` named a `resume` that is refused | It says to send the request again |
| A warning printed before Claude Code's answer hid its limit message | It is read |

## Tried, and it held

- **Final check:** killed for real between groups, twice. Only what had no answer was asked again, and no builder worked twice. Left-out and invented numbers never pass.
- **Usage limit:** set off at every single AI call and every build turn of a one-phase run, then resumed: every run with a plan went on, no finished build turn was made again. Two builders: the existing tests with both, or only one, at the limit pass.
- **`--spec-only`, `--accept-risky`:** stopped at each AI call and resumed, and resumed after its end: nothing was ever built.
- **Hidden secrets:** 2 MB take about a quarter of a second; hostile texts stay fast. In 38 MB of this project and its packages, nothing ordinary was newly hidden.
- **Joining:** links to a folder outside the project, saved or not: refused, the advice fits, the folder outside was untouched.

## Known, not repaired

- A limit during the reviews of a plan means the plan is written, and paid, again after `resume`, when there was no debate. The research summary is too.
- An AI tool that prints plain text, crashes without a reason, and ends on words like "daily limit reached" is still taken for limited. `resume` goes on.
- Only imaginable: in a project that is one folder of a larger repository, changes beside that folder are not noticed on resume; a password shaped like `summer-2024` under the bare word "token" stays visible; someone told to delete a left-over link empties the folder behind it.

## Tests

Types pass. Full suite on `d6f16f5`, in 8 parts side by side: 4,654 tests, 4,607 passed, 46 skipped, 1 failed. The failed one (a corrected assumption reaches the builder, `src/mcp/tools/osa.test.ts`) then passed 6 times of 6. Its stand-in builder saves KStack's own folder with git while KStack writes there; the real program leaves that folder out, and this change did not touch it. Online: [run 52061806859](https://github.com/Kaide-LABS/kstack/actions/runs/52061806859) is green on Ubuntu and Windows (the quick tests and those the change touches). The run before it was red on Windows because of a mistake in a new test of mine, now corrected.

Not tried: real AI tools, a Mac, Windows by hand, a usage limit in a build of several phases.

MERGE VERDICT: YES
