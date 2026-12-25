# Second review of `fix/planted-programs`: scripts

They belong to `docs/osa/PLANTED_PROGRAMS_REVIEW_2.md` (code reviewed: `8456814`). Not product code, not part of `npm test`. Fake AI tools only.
**Run them with a PATH that holds no real AI tool, and use throwaway checkouts** (with `npm ci` done): `kill-child.ts` writes one file, `src/acp/fakes-review.test.ts`, into the checkout it tests.

| Script | Question |
|---|---|
| `commit-hooks.mjs <checkout> <folder with node_modules> <pre-commit>` | 1: real husky, lefthook, simple-git-hooks and pre-commit; do KStack's commits still work |
| `whole-runs.mjs` (`ROOT=<checkout>`) | 1, 4: whole runs with a hook and a virtual environment, with a formatting hook, through links |
| `installs.sh <main> <branch> <node>`, `probe-install.mjs` | 1: real nvm, fnm, volta, mise, asdf, Homebrew, conda, Nix, corepack, pixi. For throwaway machines |
| `node-in-project.sh <checkout> <node>` | 1, 6: node lies only in an environment inside the project |
| `planted-paths.mjs <checkout>` | 1: 11 (Windows: 16) spellings of a project folder in PATH |
| `kill-and-carry-on.mjs`, `kill-child.ts` (`ROOT=<checkout>`) | 2, 3: stopped and killed at random moments, with a person who works beside the project |
| `layouts.mjs <checkout>` | 2, 4: 17 kinds of repository |
| `busy-index.mjs`, `busy-index-run.mjs`, `open-merge.mjs` | 2: a second git command, or a kill, while the parts are merged |
| `formatting-hook.mjs`, `sparse-index.sh`, `big-repository.mjs` | 2: a hook that stages files, a sparse index, 60,000 files beside the project |
| `damage.mjs <checkout>` | 7: 32 small damages; do the tests notice |
| `new-tests-on-old-code.sh <d8bb639> <branch>` | 7: do the new tests fail without the fixes |
| `suggested-fixes.patch` | the small fixes I tried in a scratch copy for H-1, H-2 and H-3 |

A temporary workflow (`tmp-review-planted-2.yml`, now removed; see the history of this branch) ran them on GitHub's Windows, Mac and Linux machines.
