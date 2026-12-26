# Review: plain words and models by chat

Reviewed: `origin/fix/after-join...origin/feat/chat-plain-words`. Fake AI tools only; the branch was not changed. "Real process" below means `harnessify acp` driven by my own throwaway tests.

## Blocker

1. **CONFIRMED. A planner or researcher named while a spec waits never runs, and KStack says it does.** Real process: plan, `go`, spec, then `opus for planning, haiku researches`. Reply: "claude-code (opus) plans and writes the spec · ... · claude-code (haiku) researches." Then `approve`. Apart from the two tiny trial calls, no call used either choice; the summaries after the build still ran on the old planner. Research and spec were already done, and the waiting build keeps its old planner (`sameBuildSeats` does not compare it, `src/mcp/tools/osa.ts`, seat check at the gate). Nothing says the choice had no effect. Fix: say which jobs are already done, or apply the planner to what is left. The cross-checker takes the same path (from the code, not tried).

## Fix later (all CONFIRMED)

- With `providers.modelOverrides`, a reply naming only a tool (`claude builds`) is answered "claude-code (its default model) builds"; it ran the config's `opus`. The spec's notes in the same chat say `(opus)`.
- A normal sentence can be taken for a model wish. "Users can post reviews; the reviewer is anonymous." stops with "does not know what to make of `anonymous`" (also "the builder is drag-and-drop", and a correction `correct 1: the planner is optional`). "Compare outputs, review with gemini, export CSV" loses that step and sets the reviewer; the plan does list it.
- An answer that names a model is mangled: `1: use haiku for the review` sends the answer `1` to the planner as a stated requirement.
- `use opus for planning and review` sets only the planner; "review" stays in the message.
- One yes-or-no question waiting: `yes` asks what was meant, but `yes please` and `yes, thank you` start research with the suggested answer.
- When the run's files cannot be read and `reject` leaves the run, its named models carry into the next request ("this run only"). The plan's line shows it.
- The plan's "Who does what" line leaves out a named researcher or cross-checker.

## What holds

- `go` and `approve` sent with the end of a turn, twice in a row, or just under the limit start nothing.
- A late enough `approve` builds, also after a restart. KStack cannot know when it was typed; the author's report says so ("What became weaker"). I did not count it as a blocker.
- A changed spec is not built, also after a role change. A plain `approve` with an open risk is refused.
- Named builder and reviewer ran in every builder and reviewer turn: two tools and one, several builders, after stop, restart and `continue`, and changed at the gate. Planner, researcher and cross-checker named before `go` ran.
- An unknown or unanswering model started nothing and was not swapped.
- "a page where users can go and approve orders" is taken as a request.

## Tests, as printed

- Full suite, first run: `# tests 4150` `# pass 4104` `# fail 1` `# skipped 45`. Red: "an idle child that finishes after more than a stall window..." (`src/dispatch/activity-idle-children.test.ts`, a timing test the branch does not touch). Alone, three times: `# pass 1 # fail 0`.
- Full suite, second run: `# tests 4150` `# pass 4105` `# fail 0` `# skipped 45`. I took the one red as load on a shared machine, not a blocker.
- Typecheck exit 0. `doctor --boundary`: `272 file(s) scanned, 0 violation(s)`. Test tiers: `manifest ok: 379 test files`.
- My probes: `# pass 12 # fail 0`, `# pass 7 # fail 1`, `# pass 5 # fail 0`, `# pass 2 # fail 0`. The one failure was my own wrong setup (I signed out a tool the config still needed).

## Not checked

Real models, real apps (T3 Code), Windows, macOS, the online CI jobs, the author's "11 damages", other languages.

MERGE VERDICT: NO
