# Last review before the merge: `join/four-fixes`

Code `3ee74fb`, head `29101d8`, against `main` at `953724b`. Only fake AI tools and harmless planted files; nothing was spent. Scripts and the tried repairs (`repair.diff`): `review/join-four-fixes/`.

- **One blocker, in two forms:** a copied `.git` folder can still start its own program before the approval, though the documents say this is closed. The repair is two lines.
- **The online run for the head is red** because of an unsteady test, not because of the program.
- **The four faults of the join are closed.** I found no new loss of work, and no limit that a project can raise.
- **Ordinary use at the top of a repository is as on `main`,** in result and time.
- `main` has the blocker too, and more doors like it, so the join is safer than `main`. By your rule it still stops the merge.

## Blocker

**1. A program of the project runs before the approval. CONFIRMED** in real `acp` runs: 6 starts before any approval was asked (`ext-run.ts`). When a file is missing in a copied repository, Git fetches it from the remote named in `.git/config`, for example when KStack commits its own notes. Two settings get past `src/util/git-switches.ts`:

| In the project's `.git/config` | Why the protection fails |
|---|---|
| a remote `ext::<program>` and `protocol.allow = always` or `user` | KStack sets `protocol.allow` to `user`, and that allows `ext::` |
| a folder as remote and `remote.<name>.uploadpack = <program>` | Of several values Git takes the first, the project's. The test only checks that KStack adds its own |

`PLANTED_PROGRAMS_FIXES_2.md` calls both replaced. **Repair:** with `protocol.allow` also set `protocol.ext.allow=never`, with an `uploadpack` also `protocol.file.allow=never`. Then nothing ran in either form.

## Repair together with it

**2. An unsteady test turns the online run red. CONFIRMED.** "Several builders in a folder of a larger repository" (`ways-out.test.ts`) failed online for the head, in my full run, and in 7 of 18 repeats under load. It may kill KStack between the second builder's commit and KStack's note of it; KStack then rightly asks the person. **Repair:** wait until the second builder is done. Then 21 of 21 passed, and it still notices the two damages it is for.

## Not blockers, most important first

| | Finding (all CONFIRMED, except 8) | On `main` | Smallest repair |
|---|---|---|---|
| 3 | **An approval can miss an install command.** The project's config changes while a run waits, KStack is restarted, the person approves with the old code: the new `installCommand` runs and was never shown. A new test command does not run. The documents name this only for changes after the approval | same | Save it with the run, as the test command is, or show the approval again |
| 4 | **A run in a folder, then one at the top.** One builder: KStack commits the 24 files of `pkg/.osa/`. Several: these files stop the build after the builders have worked. Runs in a folder finish now, so more people will meet this | same | Leave out `.osa/` at any depth |
| 5 | **A person's commit during a build in parts leads nowhere.** The parts are not merged ("not the base"), and `continue` is refused the same way again, though the chat offers it. Nothing is lost. Beside a project in a large repository such commits are ordinary | same | Say what helps; later allow commits in other folders |
| 6 | **When KStack throws a turn away, a commit the person made meanwhile leaves the branch.** In a folder the content stays, but the warning says the AI tool made the commit. At the top the content goes too; only Git's own log still has it | same at the top | "Commits made while X worked"; no reset over a foreign commit |
| 7 | **The guard's speed test has little room,** see point 6 below | new | 2.5 instead of 3 |
| 8 | A submodule's own filter runs in KStack's calls that look for changes. I saw none before the approval in a real run. **SUSPECTED** | not run | `--ignore-submodules=dirty` before the approval |

## The points of the task

1. **The four faults:** closed; each damage to them was noticed. One place still looks at the whole repository, `src/dispatch/activity.ts`: work beside the project counts as a sign of life, so a stuck builder may be noticed later.
2. **Loss of work:** 54 combinations of odd folder names, links and worktrees, with staged, changed and new files beside the project: nothing moved. Two projects of one repository built at once: with one builder each both finished; in parts one stopped as in 5. KStack's open merge, put aside with staged work beside it: all contents came back.
3. **Before the approval:** the ssh command, git proxy, credential helper and a submodule's file monitor did not run. Hidden signs and line breaks in commands are shown.
4. **Limits:** 6,000 random pairs of configs: none looser than allowed, every weaker check was announced. A token limit that the project raised before `continue` did not count, before and after the approval. The tests for terminal, MCP and chat pass.
5. **Ordinary use,** one builder and parts, straight and with stop and `continue`: the same commits and events, except which of two parallel builders was stopped. 2.0 to 2.8 seconds, `main` 1.9 to 2.5. `status` and `resume` of a run open in a chat take 2 seconds instead of 0.3 and now say where it is open. No new question or refusal.
6. **The guard:** it still catches the old fault. I put three back. Two took minutes and failed clearly. The third (comments without an end) failed in all 5 runs, but once the time grew 3.01 times, and the test asks for more than 3. So on a busy machine it can slip through.
7. **Damages:** 32, all noticed. For two (the folder claim, another process's builders) the first tests I chose did not notice; the tests made for them did.
8. **Trial merges:** `main` has nothing new. Then `chore/remove-dead-weight` (`5eb15d5`): 13 conflicts. Eight files under `runs/` (deleted there), `scripts/test-tiers.json`, `src/dispatch/parts-limits.test.ts`, `src/util/exec.ts`, `src/osa/terminal.ts`, `src/util/lock.test.ts`.

## Tests

| Check | Result |
|---|---|
| Types, tiers, boundary, build | clean |
| Full suite here, head | 4,109 tests: 4,062 passed, **1 failed** (finding 2), 46 skipped |
| Online, `3ee74fb`, run 51758907022 | all passed, Linux and Windows |
| Online, head, run 51762159675 | Windows passed, **Linux: 1 failed** (finding 2) |
| Full suite with `repair.diff` | 4,109 tests: 4,063 passed, 0 failed, 46 skipped |

## The first run on `main`: watch on the Mac

Read in the code, not run, so SUSPECTED:

- `exec-tree-kill`: a Mac can answer "not allowed" for a group that holds only ended programs. KStack takes that for "still there" and may keep its watcher longer.
- `run-owner`, `one-run`, `folder-claim`: the start of a process comes from `ps` in whole seconds. After a change of the clock a paused owner can look like a stranger.
- `git-subfolder`, `planted-programs`: `/var` is a link, `ä` can be stored in two forms, upper and lower case are the same file.

**Not checked:** real AI tools, the T3 Code app, a Mac. Blocker 1 was run through the chat only; terminal and MCP use the same function.

MERGE VERDICT: NO
