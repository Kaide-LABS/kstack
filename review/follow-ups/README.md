# Review of `fix/follow-ups`: scripts

They belong to `docs/osa/FOLLOW_UPS_REVIEW.md` (code reviewed: `8075f86`). Not product code, not part of `npm test`. Fake AI tools only: no model, no cost.
Run `npm ci` in each checkout first. Linux. `.ts` scripts take the code to test from `ROOT=<checkout>`; add `2>/dev/null` to hide the seat list.
`HOLDS` / `BREAKS` is the outcome of the claim on that line; the exit code is always 0.

| Script | Question |
|---|---|
| `win-claim-probe.mjs` | 1: which file operation proves who came first (run on Windows by a temporary workflow, since removed) |
| `races.ts` | 1, 2: two processes at the same moment, forced past every check, and 0.2 to 3 s apart; both get a yes |
| `pause.ts` | 2: a process paused for more than 30 s wakes up after another took the run |
| `odd-files.ts` | 2: damaged, planted and many owner files, wrong clocks, a failing touch, full and read-only disk, two containers with one host name (needs root) |
| `kills.ts` | 2, 3: kill -9 before and after every step on an owner file or run record. `PART=0/2`, `ONLY=osa_build/lost` |
| `busy.ts` | 2: how late the touch is on an overloaded machine |
| `first-run.ts` | 1: the first run in a terminal owns its run, gives it back and stops when it loses it |
| `server-exit.ts` | 3: does the MCP server end when its AI tool is closed |
| `sub-status.ts` | 3: what every command says about a run another process works on |
| `guard.mjs <branch> <main>`, `guard-real.ts` | 4: orders, disguised orders, ordinary lines, all text in the repository |
| `git-layouts.mjs <branch> <main>` | 5: 114 layouts with odd folder names, links, worktrees and submodules |
| `emails.py <checkout>` | 6: addresses, encoded ones too; prints file and line only |
| `damage.mjs <checkout> <scratch>` | 7: 33 small damages; do the tests notice |
| `acp-owner.ts` | 8: taking and giving back a run on a merge with `feat/acp` |
| `trial-merge.py` | 8: settles the merge conflicts as the author advises (run it in the conflicted checkout) |
| `kit.ts`, `kit2.ts`, `field.ts`, `worker.ts`, `preload.mjs` | shared parts; the first two come from `review/after-merges` |
