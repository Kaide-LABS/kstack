# Large tasks get a debate, with two models of any provider

**How it works for a person.** The call that writes the plan also grades the task. On a large one, two AIs debate the plan before the spec is written, and both are pushed to look for a bolder design. The two go together, however the debate was decided; only `push: false` or `no debate` parts them. Nobody needs a second provider: KStack picks two models of the one there is, not dearer if possible, else the cheapest dearer one. Only when it knows a single model does one AI write the spec.

**The sentences** (each follows `Task size: large (5 separate parts, 4 open questions, ...).`)
- Debate: "2 AIs will debate the plan before the spec is written: claude-code (opus) and claude-code (sonnet). The debate costs more: usually 6 more AI calls, 3 for each AI, and one more for each answer that cannot be used as it came."
- Added after the names, if so: "The second one costs more per call than the one you use." or "KStack cannot tell whether the second one costs more per call than the one you use."
- One model: "One AI writes the spec, without a debate: a debate needs two different models, and KStack knows only one here, codex-cli (its default model)."
- Small or medium: "The AIs will not debate the plan: that costs more and is only done for large tasks."
- Switched off: "The AIs will not debate the plan: you turned that off for this run."
- Saying no: chat "Say `no debate` to skip it."; terminal "Hold this debate? (Y/n)", or with `--yes` "(--discussion off changes that for a run.)"; MCP tells the agent that the person can say no.
- Carried on with a word on the debate (MCP): "This run has 2 of them already; what still fits is not asked again."

**Conflicts.** The three named in `DEBATE_MODELS.md`, solved as it says.

**Hidden breaks, solved, each with a test**
- The chat worked out the debaters from the providers without their models, so it could name others than those that debate. It now also repeats the line when "haiku builds" changes them.
- After a stop, every finished debate call was paid for again: the research report holds the time it was made and a note on reused findings. Both are now ignored in the comparison.
- `rewrite` could replay the unusable spec of a debate, and said "about six calls". It now writes a new one and says 12.
- The README still said that two providers are needed. A debate asked for over `enabled: false` warned that its push does nothing. With one model and `true`, the reason came twice. A debate that cannot be held was offered.

**Added by the review**
- After a stop, the research is summed up and checked again in other words, and every finished debate call was then paid for again. A run now keeps the research its debate began with (`.osa/runs/<id>/debate-research.json`) while the findings are the same; `rewrite` takes the new one.
- In a chat, `no debate`, `debate` and `continue without debate` also work after a stop, before the spec is written.
- In a terminal only Enter or a plain yes holds the debate. "No thanks" held it before.
- When a debate gives no spec, the summary says why. It pointed to warnings that are not shown there.

**Not solved**
- Codex, OpenCode, Copilot and Antigravity: KStack knows no model names there, so without `providers.models` one AI writes the spec.
- With one model in use, the older warning about the *review* still says "install a second provider". It is part of the run's record, which had to stay the same with the debate off.
- `no debate` is not understood at `rewrite`. A token cap that is too low for the debate shows only in the warnings afterwards.
- No real model was called: whether debates help, and whether real grades are right, is unknown.

**Conflicts to expect** (tried, not pushed; mostly neighbouring lines, keep both)
- `fix/first-real-run`: `test-tiers.json`, `fakes.test.ts`, `session.ts`, `main.ts` (keep `terminalDeps`), `tools/osa.ts`, `pipeline.ts`, `spec-discussion.ts`.
- `fix/costly-surprises`: `test-tiers.json`, `fakes.test.ts`, `tools/osa.ts` (keep its `research` and this `sizeStep`).
- `feat/better-cut`: `DEFAULT_CHANGES.md`, `session.ts`.

**Commit and tests.** Code: `872aa2b`. Types clean. Full suite here in two halves side by side, on `1f755b5`: 4,333 tests, 4,287 passed, 46 skipped, none failed; `872aa2b` adds only two tests and their timing entries. Fourteen deliberate breaks were each caught. Online on `872aa2b`: green on Ubuntu and Windows, Node 22 (the fast tests and those the change touches), [run 51963636768](https://github.com/Kaide-LABS/kstack/actions/runs/51963636768). macOS and Node 24 run only for a pull request or on main, so nothing waits for a Mac.
