# KStack ready: the last short review

26 December 2026. Branch `review/kstack-ready`: `main` (`e9ba165`) + `fix/first-real-run` + `fix/costly-surprises`. **The commit that may be merged is `3fdd2fc`** (this report comes after it and changes no code). Fake AI tools only, nothing was paid.

## To install and start this version

1. With Node 22 or newer, git and a signed-in Claude Code or Codex: `git clone https://github.com/Kaide-LABS/kstack && cd kstack && git checkout 3fdd2fc && npm ci && npm run build && npm link`
2. Run `harnessify doctor`: it shows which AI tools KStack can use. (The command is still called `harnessify`.)
3. In a git folder with at least one commit run `harnessify "what you want built"`, or enter `harnessify` with the argument `acp` in a chat app such as T3 Code.

## Joining

- Conflicts solved as point 5 of the second review says. New ones, with `feat/better-cut`: `session.ts`, `pipeline.ts`, `spec.ts`; both sides are kept.
- One more hidden break: a chat test of `feat/better-cut` expected the old last message. Changed to `## Finished`.

## Blockers I repaired myself (each test fails without its repair)

1. **The chat no longer said why a build stopped** at a usage limit, a missing sign-in or a gone model, only "The build stopped before it was finished" (in parts: "stopped the build on purpose"). New with `fix/first-real-run`; `main` says it. It is named again, with the tool, also in the summary. A tool that is not installed and a lost network use the same code; those two were not played.
2. **A usage limit while the spec is written ended the run for good, and the paid research was lost.** Older than these branches, but ordinary use. The run can now be carried on, also after a missing sign-in or a lost network (network not played).

## Checked

- **Python:** KStack installed as above or from its package, real `acp` command, a fake `claude` program. New and existing project, green and red, with unittest and with pytest installed by pip in `.venv`: green says "Its tests passed", red stops the build. A listed library that is missing: "KStack cannot say that its tests pass", with its name.
- **From beginning to end:** new and existing project, from the request to the last sentence; also with a usage limit in between, `continue` and `approve`.
- **Lock:** a holder that stood still for 34 seconds, a lock with a wrong date (2020, 2031) and one with a wrong start time were never taken over while the holder lived; after it was killed the lock was free at once. Real sleep and a moved system clock were not tried, only imitated on Linux; for macOS and Windows I read the code.
- **Older runs with models per tool**, stopped in each of three turns, go on with the right models. **The planner's model gone:** `continue` works, no topic is read again.
- **Tests:** types pass. Full suite on `3fdd2fc` in 4 parts: 4,409 tests, 4,361 passed, 48 skipped, 0 failed. Online: [run 51972983866](https://github.com/Kaide-LABS/kstack/actions/runs/51972983866) on `3fdd2fc` is green on Ubuntu (4,409 tests, 0 failed) and Windows (4,436 tests, 0 failed), Node 22. The pytest cases were skipped online, since pytest is not there; they ran only here, on Linux.

## Fix later

- After a stop while the spec is written, the topics are kept, but the second AI's check of the research and the look at similar projects are paid for again.
- If every research topic fails at a usage limit, the message does not name the limit, and the run cannot be carried on.
- Building in parts (off by default): a part that failed twice, for example at a limit, is not run again by `continue`, though the message offers it. Older behaviour.
- A gone model can be named as a limit or sign-in problem if the tool's output also holds such words.
- The README still tells people to clone `harnessify`, not `kstack`.
- The points left open in the two repair reports.

Not checked: real AI tools, macOS, Windows by hand.

MERGE VERDICT: YES
