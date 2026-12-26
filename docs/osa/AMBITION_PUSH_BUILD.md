# The ambition push: what was built (slice E)

Branch `feat/ambition-push`, made from `join/four-fixes` (merge that one first). **Whether the push makes specs better is NOT shown.** No real model was called.

## Switch it on

```json
{ "spec": { "discussion": { "enabled": true, "push": true } } }
```

Off unless written. With `push` on and `enabled` off, the run warns that the push does nothing. There is no one-run switch, because the discussion has none.

## What it does to a run

- Every debater's first prompt (brainstorm) ends with the ambition text: name the obvious design, rule out three obvious answers, aim about 10 times better on one counted thing the PRD cares about, never add scope, and "the plain design wins" is a good answer. No other prompt gets it.
- Each proposal also carries `default`, `banned`, `axis`, `move`, `floor`, `firstCheck`, beside `invariant`, `proof`, `risk`.
- `runs/<id>/spec-discussion/moves.json` holds the moves and says where debaters took the same axis. These fields reach no later prompt and not the spec.
- A missing or bad push field, proof or invariant is asked for once more. Then the push fields are dropped and the debater stays (a missing proof or invariant reads `(none given)`). Planted instructions in a push field refuse the reply.

## Cost in tokens (on paper, nothing measured)

Per debater: about 560 more in the prompt (2,234 characters) and about 800 more in the reply. Two debaters: about 2,700 more, on a discussion estimated at 109,000 to 167,000. A retry for a missing field costs one more brainstorm call, about 12,000 to 20,000. Extra file reading by a debater that looks harder is not counted.

## Tests, as printed

| Run | tests | pass | fail | skipped |
|---|---|---|---|---|
| New push tests | 19 | 19 | 0 | 0 |
| Discussion, golden baseline, settings, domain | 283 | 283 | 0 | |
| Full suite on this machine | 4136 | 4088 | 3 | 45 |
| The three files with those failures, run alone | 32 | 32 | 0 | |

- The 3 failures were chat tests (`src/acp`, discussion off) while other jobs loaded the machine.
- Online: the first run failed in one job (Windows, part 3 of 3); Linux and the rest passed. Its log needs a sign-in, so **the failing test is unknown**. An empty commit (`347133b`, same code) then passed. The base branch has failed in that job before.
- 11 deliberate damages, all noticed: text also in the attack prompt; scope ban removed; push on by default; no warning; only one debater pushed; a fault drops the debater; no second asking; planted text let through; estimate ignores the text; replay broken; no `moves.json`.
- With push off, fake runs on the base commit and on this branch gave the same prompts, events, files and spec hash.

## Where it differs from the design

- The draft's free-text `DEFAULT:` / `MOVE:` lines are JSON fields, since a reply must be one JSON object.
- I added the `axis` field so that code can compare moves.
- `moves.json` records the first step only, not plans revised later.
- The rest is listed in section 13 of `spec-discussion-v2.md`.

## Not tried, and limits

- No real model: how often one returns the new fields correctly, and what they are worth, is unknown.
- The scope ban is only an instruction; no code can judge scope.
- A light run skips the discussion, and so the push, without a message.
- No online run on macOS or Node 24 (the branch workflow does not include them).

## One slip on the build machine

A comparison script of mine ran outside the test setup and wrote fake research and facts into the machine's KStack memory, in the home folder. I removed the four test projects it made (`memory forget`); the one research item went with them. Facts under the project `repo` were there too and were left.
