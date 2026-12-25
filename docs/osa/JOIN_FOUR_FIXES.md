# Four finished branches, joined

Branch `join/four-fixes`, from `main` at `953724b`. Last code commit: `3ee74fb`. Only fake AI tools and made-up secrets were used. The one real AI tool on this machine was kept off the PATH, and so was its sign-in. Nothing was spent.

**Later:** the review of this branch found that a copied `.git` could still start a program when a file of its history is missing (`ext::`, an upload program). `JOIN_REPAIR.md` says how that is closed.

## Summary in plain words

- **All four branches are joined, and every repair their reports promise still holds.** One part, two lines for Windows, was only tested and not damaged.
- **The danger was real: four faults had come in without a conflict mark.** The worst: in a project that is a subfolder, a chat could throw away the unfinished work of a builder that had already started. All four are repaired, each with a test.
- **An ordinary run does the same as on `main`,** apart from intended changes.
- **All tests pass** on Linux and Windows. **The Mac was not tested:** no workflow can be started for it on this branch.
- **Still open, most important first:** project files of OpenCode, Copilot CLI and Antigravity may start programs before the approval.

## The conflicts

| Merge | Place | Solution |
|---|---|---|
| 1. `fix/planted-programs` | none | |
| 2. `fix/acp-after-review` | `exec.ts`, `taskkill` | Both: the full path of Windows' own program, and the note that a stop is in doubt |
| 3. `fix/status-and-settings` | `config-file.ts` | Both refusals. Later made one, see b. |
| | `exec.ts`, the watch over a builder | Both: a pause is no silence, and nothing is looked for below an ended tool |
| 4. `feat/stricter-limit-wins` | none | |

- I compared every line the four branches added or removed with the result. What differs was replaced by a newer commit on purpose. The older chat code inside branch 3 brought nothing back.
- `git add -A` in `git.ts` and `test-tiers.json` merged by themselves, as wanted.

## a. Do the repairs still hold?

I damaged each repaired place by itself and ran its test, which passes without the damage: 80 damages, all noticed in the end. Two were not at first (marked *), so I added tests. The test for a read-only file skips itself for the administrator account used here; I ran it with those rights removed.

| Branch | Repair | Tests in |
|---|---|---|
| Planted programs | Tools in the project are not started; children get a clean PATH; the missing `node` is named (H-4) | `planted-programs` |
| | Hooks find the project's environment after the approval (H-1); a hook that stages a file (H-6) | `planted-git` |
| | Before the approval: no hooks, filters, signing programs, text conversion, also for an AI tool's git (for programs of a remote only since `JOIN_REPAIR.md`); never a file monitor; git-lfs works; no note without its filter | `planted-git` |
| | Subfolder: only the project is committed; merges, a busy Git, links, the message for an open merge (H-2, H-3) | `git-subfolder` |
| | Claude Code's settings stop a run; only your own config allows a folder; the login question; hooks off | `claude-settings`, `provider-isolation` |
| Chat | Hidden sentences get no code; new marks are judged by themselves; `rewrite` | `hidden-meaning`, `approval`, `prompt` |
| | A stop reaches the whole group, never a number given away*, and says when it is unsure | `exec-tree-kill` |
| | The git lines lose nothing; `git add -N`; your own version of a file; KStack's own merge | `chat-text`, `ways-out` |
| | A run another process has is left alone*; changed specs; unused folders; folder claims; polite words | `osa-cancel-no-work`, `ways-out`, `unstarted-parts`, `folder-claim`, `prompt` |
| Status | A paused run is kept; a used number holds nothing; two computers; one winner for an old lock | `run-owner`, `lock` |
| | `cbm install` writes safely; Git may finish a branch; a pause is no stall | `install`, `worktree-cancel`, `exec-activity` |
| | The guard's new patterns and its length limit; control characters shown; where a run is open; `resume` of a closed window | `untrusted-disguise`, `tldr`, `test-command`, `osa-elsewhere` |
| | Settings that name a program are refused | `project-settings` |
| Stricter limit | Limits, defaults, zero, joined lists, pool, `worktreeRoot`; the line at the approval; three doors; `watch` ends | `project-settings`, `hostile-project`, `watch-status` |
| Join | The repairs under b. | see there |

**Not damaged:** the starts of `taskkill.exe` by its full path and its "in doubt" note. They need Windows; their existing tests ran there.
**Only the main point of each repair was damaged,** not every line of it.

## b. What the branches did not know of each other

| Found | Now | Test |
|---|---|---|
| **A chat looked for a builder's record at the top of its copy. In a subfolder project it lies deeper, so a started builder counted as never started and was made again** (its folder was moved aside, not deleted) | It looks in the right folder | `unstarted-parts`, `ways-out` |
| For the same reason the chat did not show which AI tool built which part | Shown | `ways-out` |
| `git stash` in a subfolder put the whole repository aside | Only the project's folder. If you had staged files both in it and beside it, the last line needs one word less, and the chat says so | `chat-text`, `ways-out` |
| An open merge in a subfolder has a new wording, which the chat did not know | Known | `chat-text` |
| `allowProjectSettings` was not in the table of settings | It has its rule there | `project-settings`, `claude-settings` |
| The names of entries in Claude Code's settings were printed raw and could hide text | Shown like other hidden signs | `claude-settings` |
| A test of a stop needs a hook, which is off before the approval; it waited forever | The test says that the build is approved | `worktree-cancel` |

Every new git call and program start goes through the protection. A new test shows it for the calls the chat makes itself. The chat, MCP and the terminal read the config through the same rules.

## c. A whole run, `main` against the join

Real `harnessify acp` with stand-in builders, once with one builder and once in parts. The start of a run was also compared in the terminal, with a project config; that stand-in stops in phase 2, on `main` too.

| | Result |
|---|---|
| Top of a repository | The same commits, files and events. Intended differences: hooks do not run for KStack's three notes before the approval; the approval says what the project's config set; the chat leaves out the command name; the claim on the folder is another file |
| Not counted | The order of events that happen side by side, and one search score that depends on the length of a file |
| Subfolder | `main` stops with an error, with one builder and in parts. The join finishes both, with the same commits and events as at the top, and leaves a changed file beside the project alone |

## d. README and docs

Corrected: several builders do work in a subfolder; what `resume` can carry on; `maxParts`; the seventh setting for your own config only. The README now names the open point about the other AI tools. The older reports have a line that points here.

## Tests

| Check, on `3ee74fb` | Result |
|---|---|
| Type, tier and boundary checks, build | clean |
| Full suite here | 4,109 tests: 4,063 passed, 0 failed, 46 skipped |
| GitHub, run 51758907022 | every job passed. Linux: 4,109 tests, 0 failed, 44 skipped. Windows, three parts: 4,136 tests, 4,083 passed, 0 failed, 53 skipped |
| Mac | not tested |

**Failures on the way:** two stash tests failed right after the merge, as you expected. The first full run here found the waiting test under b. Three online runs were cancelled because newer commits replaced them.

**One Windows test failed in run 51755280391:** the guard read 400,000 empty lines in 10.4 seconds, and the limit was 8. The guard's code is the same as on `fix/status-and-settings`, takes the same time there, and the time grows evenly with the length. So the machine was slow. I changed the test: above 8 seconds it now checks how the time grows. With the old fault put back it still fails.

## Still open

1. OpenCode, Copilot CLI and Antigravity, as above. `harnessify doctor` asks these tools for their version in the folder it is started in.
2. The rare ways listed in `PLANTED_PROGRAMS_FIXES_2.md`, points 3, 4, 6 and 7.
3. Real AI tools, the real T3 Code app and a Mac were not tried.
4. **The message of the first merge commit (`015ed46`) lacks the "Co-Authored-By" line.** I noticed after pushing, and a forced push was not allowed.

## What to look at first

1. `src/osa/unstarted-parts.ts`: what counts as "never started".
2. `src/util/exec.ts`: three branches meet there.
3. `STASH_PATHS` and the text around it in `src/acp/chat-text.ts`.
4. `src/util/config-file.ts` with `src/domain/setting-rules.ts`: one table decides now.
