# Report: plain words and models by chat (`feat/chat-plain-words`, made from `fix/after-join`)

## What a person types now

- After a plan: `go` (also `yes`, `ok go ahead`, `start`, `let's go`). After a spec: `approve` (also `yes, approve`, `approve and build`). No code. Old codes still work.
- Who does what, in the request or a reply: `haiku builds`, `use sonnet 5.5 for the reviewer`, `opus for planning`. For this run only; `continue` keeps it.
- With go: a change of models is applied and starts, with no new plan. A change of what is built makes a new plan that ends with "Say `go`".
- The plan is shorter: safe assumptions share one quote and cost notes are two lines. Summary, risky assumptions and questions are whole.

## Example (the real process, fake AI tools, shortened; the clock is set by the test)

```
you (0 s):   make me a word counter
KStack:      ## The plan ... Who does what: codex-cli plans and writes the spec · claude-code builds · codex-cli reviews. Say `go` ...
you (0 s):   go
KStack:      Nothing was started: that came at the same moment as the plan. Saying `go` again in a few seconds is enough.
you (20 s):  use sonnet 5.5 for reviewer and haiku for builder, go!
KStack:      Who does what: codex-cli plans and writes the spec · claude-code (haiku) builds · claude-code (claude-sonnet-5-5) reviews.
             Research has started ... Ready to build? ... To build this, say `approve with risks`.
you (70 s):  approve
KStack:      That was not done. ... risky assumption(s) that remain unaccepted: (both are named)
you (80 s):  approve with risks
KStack:      Approved. The build has started. ... FINISHED OK
```

## What became weaker

A plain word now counts by **time**: 5 s after a whole plan, 10 s after a whole spec, both also from the end of the last turn. ACP and T3 Code (commit `18a057ef`) send no message id, time or "queued" mark, so nothing better was found.

- A message typed early that the app delivers later than that (slow app, app closed in between) **now starts research or the build**. Before, it could not.
- Another agent or a scheduled task in the thread needs no code any more; before it had to read one.
- The rule trusts the computer's clock. Set back, it starts nothing.
- When you name a model, KStack uses exactly that and no longer picks another to make the review more independent. A weak review is still stated.
- The one tiny call that tries a named model is not counted in the token limit.

## What I decided

- A bare `ok` starts nothing. `yes` to a plan with one yes-or-no question asks which you meant.
- Naming the builder gives it both builder turns of a phase; other jobs stay. No list of model versions: a name is tried before anything starts.
- Words that name a job are taken out of what is built and listed in the plan. Quotes keep them.
- Outside the chat code: the MCP tools now check "the seats changed" after the risk decisions, so that a refusal over open risks does not throw away the waiting run.
- The flaky owner test: it looks again (at most 5 times) only when the system did not say in time when a process began. The assertions are the same.

## Tests, as printed

Full suite on this machine, with typecheck:

```
# tests 4150
# pass 4104
# fail 1
# skipped 45
```

The failure was `dist/cli/main.js is missing: run \`npm run build\` first`. After the build that test alone printed `# pass 1 # fail 0`; the full suite was not repeated. `doctor --boundary`: `272 file(s) scanned, 0 violation(s)`.

Online jobs for the last code commit (`865957e`, run 51883636857): `ci-tiered-ok` and every job before it, Ubuntu and Windows, `success`. This tier runs the fast tests and the affected slow ones, not all.

11 damages of my own, all noticed: end of last turn ignored; plan wait 0; spec wait 5 s; a missing shown-time counts; chosen models not saved; model words left in the build; named model not tried; reviewer's model on the first builder turn; `continue` loses the builder's model; quoted text read as models; `yes` to a question starts.

Found by these tests and repaired: with one provider in both seats, the first builder turn could run on the reviewer's model, also after `continue`. The second half exists on `main` too for `roles` in `osa.config.json` (seen in the code, not tried, not changed).

## Not tried

- No real AI model, so not whether real model names are accepted or how real plan writers obey "say nothing about models".
- T3 Code itself and any other app: whether 5 and 10 seconds suit a real held-back message.
- macOS. Role wishes in languages other than English are not read as such.
