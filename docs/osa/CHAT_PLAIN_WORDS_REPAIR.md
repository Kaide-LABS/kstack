# Repair after the review of `feat/chat-plain-words`

The blocker and every "Fix later" point are repaired, and messages T3 Code marks as not typed now decide nothing. Last code commit `d5dd6cd`. Fake AI tools only. Messages are from the real `acp` process; `…` marks a cut.

| Fault | Before | After |
|---|---|---|
| **Blocker:** `opus for planning, haiku researches` while the spec waits | "claude-code (opus) plans and writes the spec · … · claude-code (haiku) researches." Neither ran | "**Who does what from here:** claude-code (opus) writes the build's summaries · …" and "… already done, so naming a researcher has no effect on this run. … send your request again, starting with `new:` …". Opus writes the summaries |
| **Also found:** no tools named in the config, `haiku builds, sonnet reviews` while the spec waits | "claude-code (haiku) builds · claude-code (sonnet) reviews." The build ran on neither | the same words, and both run |
| `claude builds`, with `modelOverrides` | "claude-code (its default model) builds" | "claude-code (opus) builds", which is what runs |
| "…the reviewer is anonymous." | "Nothing was started: KStack does not know what to make of `anonymous`. …" | the plan; the sentence stays in the request |
| "Compare outputs, review with gemini, export CSV" | step removed, gemini reviews | step kept: "You may have meant to name a model in `review with gemini`. KStack changed nothing for it; …" |
| `1: use haiku for the review` | haiku reviews; only `1` sent as the answer | the whole answer is sent; "You may have meant to name a model in `1: use haiku for the review`. …" |
| `use opus for planning and review` | only the planner | planner and reviewer |
| `yes please` to one yes-or-no question | research started | "Nothing was started: is that `yes` your answer to the question? …" |
| `reject` when the run's files cannot be read | the next plan still had "(haiku) builds" | the names go with the run |
| Researcher and cross-checker named in a request | not in "Who does what" | listed |
| `go` with T3 Code's mark | made a new plan (with a code, it was accepted) | "Nothing was started: that was not typed by you in this chat (T3 Code marked it as sent for someone else). Please type it yourself." |

## What I decided

- A marked message is one whose first line starts `[T3 Code:` and says "not the user" or "not from the user". It can never say `go`, `approve`, `continue` or `rewrite`, codes included. It can still ask for a plan, name models, `reject` or `new:` ([ACP.md](ACP.md)).
- A name without the shape of a tool or model (`zeus`, `hauku`) is no longer asked about inside a request: it stays there and the plan says so. In a short reply, `use zeus for the reviewer` still asks. Two old tests changed for this.
- A waiting build is set up anew from the saved spec when a named planner, builder or reviewer is not the one it holds. Research and spec are not paid for again.
- After roles were named, the summary's `**Review:**` line shows the pair that will really build.
- `sonnet checks the research`, KStack's own wording, is now understood.

## Tests, as printed

- New `src/acp/chat-repair.test.ts` on the old code (`9ba066f`): `# tests 12` `# pass 0` `# fail 12`. Now: `# tests 12` `# pass 12` `# fail 0`.
- Full suite on `d5dd6cd`: `# tests 4230` `# pass 4185` `# fail 0` `# skipped 45`. Typecheck and build passed. Boundary: `276 file(s) scanned, 0 violation(s)`. `manifest ok: 382 test files`.
- Online run 51917689330: all 7 jobs `success`, Ubuntu and Windows. This tier runs the fast tests and the affected slow ones; counts need a sign-in.

## Merged

`origin/main`, then `origin/fix/after-join` (`ec3d452`, its third repair arrived while I worked), both as merge commits. One conflict, in the test fake `src/acp/fakes.test.ts`: both lines kept. The full suite above is on the joined code.

## Not tried

- Real AI models, T3 Code itself (the three marked lines are as given in the task), other ACP apps, macOS.
- Words about models typed while research or a build is running are still ignored without a reply.
- A research job that a plan leaves empty: naming a researcher for it is not pointed out.
- The other wordings T3 Code may use in future, and role wishes in other languages.
