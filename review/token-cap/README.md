# Token cap review: scripts

They belong to `docs/osa/TOKEN_CAP_REVIEW.md` (commit reviewed: `3c9d3da`). Not product code, not part of `npm test`. Fake providers only: no model,
no network, no paid API. Each runs in well under a minute (`02-kill.ts` in about one) with `node review/token-cap/<file>` after `npm ci`; add
`2>/dev/null` to hide the pipeline's own seat list. `ROOT=<another checkout>` runs the same script on other code, for example a worktree of `main`.

| Script | Question |
|---|---|
| `01-accounting.ts` | one budget over plan, spec, build, cancels and resumes; raised and lowered cap; parallel and throwing calls; saved total against the fakes' own meter |
| `02-kill.ts [write\|runs]` | kill -9 inside the write, and at spread moments of whole runs (children: `hammer-child.ts`, `kill-child.ts`) |
| `03-two-processes.ts` | two processes on one run. Timing-dependent: run it a few times |
| `04-files.ts` | damaged, missing, newer, read-only totals file (the read-only case needs root, it drops to an ordinary user) |
| `05-final-check.ts` | the final check stopped by the cap, resume from the pipeline and from the terminal, the skipped pre-mortem |
| `06-spec-stop.ts` | the cap reached in plan, research or spec, over MCP |
| `07-no-cap-parity.ts` | trace of a run with no cap; run on both checkouts and diff |
| `08-gate-and-save.ts` | cap changed at a live approval gate; a save that fails; the price of a save |
| `09-terminal-spec-stop.ts` | what the terminal says after a stop in the spec stage |

`HOLDS` / `BREAKS` is the outcome of the claim on that line; the exit code is always 0. The scripts that break do so on purpose: they are the findings.
