# Plain words and models by chat: repair after the second review

Code: `3d74281` on `feat/chat-plain-words`.

## Cause

- A build waiting at the spec was made anew only when its **seats** differed. By default two tools take one builder turn each, so naming the builder or reviewer already shown changed no seat, and the old build was used.
- A second cause, for `continue` after a stop: the turns were rebuilt from the saved builder and reviewer alone, which gave the reviewer's tool the first builder turn. This happened also for names given before `go`.

## Rule

The waiting build holds only if it was made with every planner, builder and reviewer now named; each job records the names it was made with. A build whose roles were named gets the builder on both builder turns when carried on. So naming a planner while the spec waits also gives the builder both turns, as before `go`.

## Cases (builder, builder / reviewer)

`cl` = claude-code, `cx` = codex-cli. Tools shown by default: `cl` builds, `cx` reviews, `cx` writes the first builder turn.

| Case | Before | After |
|---|---|---|
| `claude builds` or `codex reviews`: at the plan, with `go`, after restart, after `reject` | cl, cl / cx | same |
| the same words at the spec | cx, cl / cx | cl, cl / cx |
| the same words before `go` or at the spec, stop, `continue` | cx, cl / cx | cl, cl / cx |
| `codex builds` at the spec, no tools in the config | cl, cx / cl | cx, cx / cl |
| nothing named (only the line changes) | cx, cl / cx | cx, cl / cx |

## The smaller points

- Spec that cannot be approved: names are used by `rewrite` and KStack says so; the sentence about the cross-checker is now reachable. If a spec is shown anew for another reason, KStack says the names were not used.
- At the plan, a reply that is only `<one word> builds` (reviews, plans, researches, codes) with an unknown word is asked about before a new plan. `add reviews` and longer sentences are changes as before.
- The line now reads `codex-cli ... and then claude-code ... build`. Only chat runs record this; other runs record what they did.

## Tests and results

- 12 tests added to `chat-repair.test.ts`. The 10 written first all failed on the old code; the 2 for plan, `go`, restart and `reject` passed on it.
- Changed: two assertions in `plain-words.test.ts` that expected `claude-code ... builds` although `codex-cli` writes the first builder turn.
- `npm ci`, build, typecheck, boundary (0 violations), manifest: pass. Full suite: 4242 tests, 4196 pass, 0 fail, 46 skipped.
- Online: run 51932143150 on `3d74281`: success (Ubuntu, Windows; the branch tier, not the full suite).

## Not checked

Real models, T3 Code itself, macOS. The new line with a light run or parallel parts. A spec that cannot be approved only because the whole message would be redacted (no `rewrite` there). Unknown names in other forms, such as `builder: hauku`.
