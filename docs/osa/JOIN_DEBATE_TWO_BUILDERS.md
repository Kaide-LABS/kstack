# The debate and two builders, joined with main

26 December 2026. Branch `join/debate-two-builders`: `main` (`ec5448d`) + `b8a97be` (debate on large tasks) + `a6cd629` (two builders, off by default), one real merge each. **The commit that may be merged is `2878b03120666425a0ec9717ed5a686342244ed3`.** This report comes after it and changes no code. Only stand-in AI programs were used; nothing was paid.

## Conflicts

**Debate, 6 files.** Both sides kept in all.
- `test-tiers.json`, `fakes.test.ts`, `session.ts`, `main.ts`: neighbouring lines. The chat keeps main's last messages, the terminal keeps the debate's line.
- `tools/osa.ts`, `pipeline.ts`: a plan now carries main's list of research topics and the task size; the summary has main's test command lines and the debate's line.

**Two builders, 4 files.**
- `session.ts`, `pipeline.ts`: both kept. `parallel-phase.ts`: going back to the joined work is kept, with main's name KStack.
- `lock.ts`: both sides had made the same repair. The stricter one stands: a lock that belongs to another computer of the same name is never taken over.

## Changed because of the join

- **Two texts of main had changed under the tests.** The fixed copy of the plan prompt was renewed from main's own code, and one test now expects `## Finished`.
- **One more test run.** Main tests the finished files once more after the review. Nine tests of two builders did not expect that; they now expect exactly that run. No test was dropped.
- **The message before the approval** named only the cost of two builders. It now also says "The debate about the plan has already taken 6 more AI calls, not counting repeated ones." The new test fails without this.
- The README now clones `kstack` into `kstack`.

## What I ran and saw (compiled `acp`, a stand-in `claude`)

- **Both on, large task:** debate (6 calls), both halves at the same time, joined, reviewed, finished with passing tests; also in a new, empty project, where the test after joining was red and one repair fixed it.
- **Both off:** same calls and chat as main. The prompts are the same except for run times and a search score that varies by 0.01 between runs.
- **Stopped and killed in the debate:** only the missing calls were made. **Killed in half A, stopped in half B, killed in the repair, stopped in the review:** `continue` finished each, and no finished builder ran again. These four used a medium task, so without a debate. A kill right after joining is covered by the test suite only.
- **Costs:** the plan states the debate's cost once, before `go`. The approval message states each cost once.
- **Usage limit:** in the debate, one AI writes the spec and the reason is shown. If the spec writer is limited too, the run is kept and `continue` works. In one half or both, the last message names the limit and `continue` finishes.
- **Typed words:** `go` or `approve` in an attached file, in a quote or inside a sentence started nothing; `continue` at the approval only showed it again.
- **Safety check for two builders,** with fake builders: `GATE PASS`.

**Tests:** types pass. Full suite on `2878b03` in 4 parts: 4,518 tests, 4,472 passed, 46 skipped, 0 failed. Online on `2878b03`: [run 51981986095](https://github.com/Kaide-LABS/kstack/actions/runs/51981986095) is green on Ubuntu and Windows, Node 22. That is the branch run; macOS and Node 24 run only for a pull request or on main.

## Fix later

- At a usage limit in a half, the chat first says that the tool "did not let two builders work at the same time". That is not the real reason; the last message has it right.
- When a limit ends the debate, the reason in the summary is long and cut off in the middle of a sentence.
- The terminal and the MCP tools still do not state the cost of two builders before the start.
- The README and `package.json` still name `harnessify` in other links.
- The open points in the reports of both pieces.

Not checked: real AI tools, macOS, Windows by hand.

MERGE VERDICT: YES
