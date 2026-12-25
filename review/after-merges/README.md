# Review of `fix/after-merges`: scripts

They belong to `docs/osa/AFTER_MERGES_REVIEW.md` (code reviewed: `c3df187`). Not product code, not part of `npm test`. Fake AI tools only: no model, no cost.
Run `npm ci` in each checkout first. Linux; each script takes at most about a minute and a half.

`.ts` scripts take the code to test from `ROOT=<checkout>` (default: this one); add `2>/dev/null` to hide the seat list. `.mjs` scripts take the checkouts as arguments.
`HOLDS` / `BREAKS` is the outcome of the claim on that line; the exit code is always 0.

| Script | Question |
|---|---|
| `config-kinds.ts` | N-1: 15 kinds of unreadable config, both ways, stopped over MCP or in a terminal |
| `kill-steps.ts` (`die-at.mjs`, `carry-child.ts`) | N-1: kill -9 before and after every step on a run record |
| `race-order.ts` (`hold-rename.mjs`) | N-2: two processes, with the order forced |
| `races.ts` | N-2: two processes at once, timing left to luck, with and without a working AI tool; a late failure that puts a record back. `LATE=only`, `ROUNDS=<n>` |
| `approval.ts` | can an approved, declined, cancelled, failed or built run be carried on by mistake; is a yes ever skipped. `ONLY=<part of a name>` |
| `gate-words.ts` | N-4 and N-8: the messages; planted lines through the real spec check |
| `guard-shapes.mjs <branch> <main>` | P2: orders in the six allowed shapes, hidden characters, look-alikes, Markdown, several lines |
| `reader-blocks.mjs <branch> <main>` | P1: 170,000 replies with a diff or test-output block, the answer beside it or in it |
| `reader-callers.mjs <checkout>` | P1: the same through nine real callers |
| `kept-specs.mjs <branch> <main>` | P3: the copied files against the originals |
| `kit.ts`, `kit2.ts`, `reader-lib.mjs` | shared parts, from `review/token-cap-2` and `review/swarm-finish-3` |

The scripts of those two reviews were run again too, from their own branches.
