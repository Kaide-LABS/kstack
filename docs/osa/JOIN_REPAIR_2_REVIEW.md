# Review of the second repair of `join/four-fixes`

Changes `7ec0d59..7a33a7d`; last code commit `7df24fe`. Fake AI tools and made-up data only.

**No blocker found** (none confirmed, none suspected). The branch can go to `main`, within the limits the README states. The local `origin/main` is an ancestor of this head.

## Later points

- The README says OpenCode, Copilot CLI and Antigravity project files may start programs before the approval. A plain `git clone` does bring those files. Stated limit, unchanged here, not tried.
- "A test's late sign of life" was the likely cause of the red Windows job; I did not read that old log either.

## Checked

- **Real `git clone`** (over `file://`) of a hostile project (`review/join-repair-2/clone.ts`): attributes, odd `.gitmodules`, programs named `git`, `node`, `claude` and so on, hook folders, `.lfsconfig`, MCP and Codex settings. **0 planted starts** during the clone and up to the approval, in chat, terminal and MCP, for: plain, `--recurse-submodules`, a checked-out submodule.
- Planted Claude Code settings, and KStack settings naming programs: all three doors refused, 0 starts.
- A bare repository committed as ordinary files, opened in that folder: 0 starts in all three doors (chat and terminal then stopped on `git add`; MCP showed the spec). Plain `git status` there does start its program.
- Control: each of the 5 clone variants added 7 starts when the programs were named or run directly.
- **Sign of life:** `run-owner` and `run-owner-lost` tests, 22 of 22, **20 of 20 repeats** with 8 busy loops on 4 cores (load about 8). A further 20 of 20 passed at load 4 to 11. With the product's catch removed, the new test fails (`ENOENT`). With the touch removed, 1 of 16 owner tests fails.
- **Guide:** the new README paragraph matches what I saw for a clone; it names the hand-copied folder as not covered.
- **Full suite:** 4117 tests, 4072 passed, 0 failed, 0 cancelled, 45 skipped. Types and build clean; `manifest ok: 376 test files`; boundary check passed.
- **Online:** run 51835814045 for `7df24fe`: all 7 jobs passed, Ubuntu and Windows (3 parts).

## Not checked

Real AI tools, so also not their own git; a Mac; Windows on this machine; an older Git than 2.56.1; a download from github.com itself; git-lfs; what happens after the approval.

MERGE VERDICT: YES
