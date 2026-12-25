Scripts of the last review before the merge. Results: `docs/osa/JOIN_REVIEW.md`. Only the repository's own fake AI tools are used; planted programs only write a mark.

Run each with a clean PATH, an empty HOME and `KS=<a copy of the repository with node_modules>`, for example `KS=/tmp/join node ext-run.ts`.

| File | What it shows |
|---|---|
| `ext-run.ts` (`DOOR=uploadpack` for the second door) | blocker 1 in a real `acp` run |
| `ext.ts`, `sub.ts` | the same and other doors, one git call at a time |
| `repair.diff` | the repairs, tried: blocker 1, the unsteady test, the guard's margin |
| `nested.ts` | a run in a folder, then one at the top |
| `loss.ts`, `redo.ts` (needs `redo-fake.diff`), `two.ts`, `names.ts` | a person's work beside a build; two projects at once; odd folder names, links, worktrees |
| `empty.ts` | whole runs in a new, empty folder and in one with odd signs |
| `gate-config.ts` | a config that changes while a run waits for its approval |
| `limits.ts`, `resume-limit.ts`, `resume-limit-build.ts` (`CAP=14000`) | random pairs of configs; a limit raised before `continue` |
| `ordinary.ts`, `terminal.ts` | ordinary use, for `main` and the join |
| `damages.mjs` | 32 damages: `node damages.mjs <copy> <copy> ...` |

For `main`, copy `src/acp/client-kit.test.ts` and `src/acp/fakes.test.ts` of the join into the copy of `main` first.
