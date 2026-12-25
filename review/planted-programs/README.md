# Review of `fix/planted-programs`: scripts

They belong to `docs/osa/PLANTED_PROGRAMS_REVIEW.md` (code reviewed: `d8bb639`). Not product code, not part of `npm test`. Run `npm ci` in each checkout first.
Fake AI tools only. **Never put the folder of `node` itself on PATH in such a script:** a real AI tool may lie beside it (see "One mistake of mine" in the report).

| Script | Question |
|---|---|
| `start-probe.mjs <checkout>` | 1, 2: about 90 ordinary and 45 planted layouts, one line each; compare main and the branch with `diff`. `KSP_ONLY=ordinary` or `planted` runs one half |
| `win-managers.ps1` | 1: installs a tiny tool with npm, pnpm, yarn, bun, scoop and volta and makes an app alias; run by a temporary workflow, since removed |
| `refusal-words.sh <checkout>` | 1: what a person reads when a tool is refused; an account without a home folder |
| `env-node.sh <checkout>` | 2: a planted `node` started by the first line of an npm-installed AI tool, before any approval |
| `servers-planted.mjs <checkout>` | 2: the MCP server and the ACP chat (needs a checkout with `src/acp`) |
| `outside-files.ts` | 3: a person's files in another folder of the repository. `RETRY=1 EDIT=1`, `TOP=1` |
| `linked-project.ts` | 3: a project folder opened through a link |
| `interrupted.ts` | 3: stopped and carried on. `CASE=0..3` |
| `suite-in-subfolder.sh` | 3: the existing build tests with every project moved into a subfolder |
| `compare-runs.mjs <checkout>` | 3, 5: commits, files, events and time of whole runs at the top of a repository |
| `config-settings.ts` | 4: what a project's config starts or sends, and when |
| `speed.mjs <checkout>` | 5: time to start a program |
| `damage.mjs <checkout>` | 6: 29 small damages; do the tests notice |
| `trial-merge.py` | 7: settles the merge conflicts as the author advises |
| `kit.ts` | shared parts, from `review/follow-ups` |

The `.ts` scripts take the code to test from `ROOT=<checkout>`.
