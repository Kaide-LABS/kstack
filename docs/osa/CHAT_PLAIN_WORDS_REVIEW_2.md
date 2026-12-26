# Second review: plain words and models by chat

Reviewed: `origin/feat/chat-plain-words` at `84ef7cc`. Real `harnessify acp` process, fake AI tools only. The branch was not changed.

## Blocker

1. **CONFIRMED. A builder named while the spec waits can be ignored for one of the two builder turns.** It happens when the name matches the tool or model already shown. Plan, `go`, then `claude builds`, then `approve`. The chat says "claude-code builds · codex-cli reviews". The turns run are `codex-cli` (builder), `claude-code` (builder), `codex-cli` (reviewer). So the reviewer's tool writes code and then reviews it, and nothing says so.
   - The same words before `go`, at the plan, after a restart, or after `reject` give `claude-code` both builder turns.
   - `continue` after a stop keeps the wrong order.
   - With no tools named in the config, `codex builds` at the spec still lets `claude-code` write a builder turn.
   - `codex reviews` alone at the spec also lets `codex-cli` write a builder turn. Before `go` it does not.
   - Likely cause (from the code): `namedSeatNotHeld` in `src/mcp/tools/osa.ts` compares only the seats. An equal seat means the waiting build, made without the choice, is used as it is. The promise is "Naming the builder gives it both builder turns". Compare what was named with what the waiting build was made with.

## Fix later (all CONFIRMED)

- While a spec cannot be approved, a reply naming models only shows the spec again. The names are dropped without a word, and `rewrite` uses the old ones. The new "used if you reply `rewrite`" sentence looks unreachable (from the code).
- At the plan, `hauku builds` or `zeus reviews` pays for a new plan and says nothing about the name. The repair report says the plan says so.
- "A journal. Haiku reviews. Weekly digest." and a list line "haiku reviews" are taken as a reviewer and leave the request. The plan says so.
- With nothing named, the line says `claude-code builds` although `codex-cli` writes the first builder turn.
- By design, worth knowing: a message marked as not typed can change who builds a waiting spec, `reject` it, or replace it with `new:`.

## What I checked

- **Models:** apart from the blocker, research, spec, builder, reviewer and summaries ran on what was last said. Tried at the plan, at the spec, after stop, `continue`, restart, `reject` and a change to the plan.
- **Nothing starts unasked:** about 50 go-ahead and approval shapes with two T3 Code marks, at both stops, plus other block layouts, attached files, quotes, plan text and a marked `continue`. No research or build started. A plain `approve` sent with the end of the turn started nothing.
- **Ordinary requests:** 30 of my own with builder, reviewer, plan or approve were all taken whole. Of 6 harder ones with a model name, 4 stayed whole and 2 did not (above).
- **Merges:** one conflict (`src/acp/fakes.test.ts`), both lines kept. `origin/main` and `origin/fix/after-join` are fully contained. I saw nothing lost.
- **Full suite:** first run `# tests 4230` `# pass 4184` `# fail 1` `# skipped 45`. The red test needs `dist/`, and I had not built. After the build: `# tests 4230` `# pass 4185` `# fail 0` `# skipped 45`.
- Typecheck exit 0, build exit 0. `boundary: 276 file(s) scanned, 0 violation(s)`. `manifest ok: 382 test files (302 fast, 80 slow, threshold 5s)`.
- **Three damages**, each on the three chat test files (36 tests), all noticed: marked message may decide (`# fail 2`); named seat not looked at (`# fail 2`); `continue` forgets the builder's model (`# fail 1`).
- **Online:** run 51920552313 on `84ef7cc`: `success`, all 7 jobs, Ubuntu and Windows.

## Not checked

Real models, T3 Code itself and its real mark wordings, macOS, Windows by hand, parallel parts and light runs with named models, the repair report's "12 fail on the old code".

MERGE VERDICT: NO
