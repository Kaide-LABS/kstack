# Review of `fix/acp-after-review`

Reviewed: `00c527d` (last code commit; the two after it add only a report), against `main` at `953724b`, on 25 December 2026. Only fake AI tools and made-up secrets were used; nothing was spent. Scripts: [`review/acp-after-review/`](../../review/acp-after-review/README.md).

## Summary in plain words

- **It should not be merged yet.** Most of it works and is better than `main`. But I found five faults that count as blockers under the rules for this review. All look small to repair.
  1. Some passwords that `main` hides are now shown, in the chat and in logs.
  2. The new `git reset --keep` lines can still delete a person's own changes, although the chat promises they cannot.
  3. The new `git stash` line fails in every project that ignores the folder `.osa/`. The build then stays blocked, however often the person follows the advice.
  4. Ordinary specs that speak of tokens or passwords can no longer be approved. The way out is to pay for the research and the spec again.
  5. On a slow Mac or Linux computer, Stop can say "The AI tools were stopped" while one still runs.
- **What holds:** nothing was built or paid for without a fresh yes. Two chats never got the same folder, except when one was paused for half a minute. A finished build is announced exactly once. Terminal and MCP runs behave as on `main`.
- **All tests pass,** also after a trial merge with `main`. They do not cover the five faults.

CONFIRMED means I reproduced it. SUSPECTED means I read or reasoned it.

## Blockers

### 1. The redactor lets passwords through that `main` hides. CONFIRMED

Scripts `01-redactor.ts`, `04-ways-out.ts passwordInTheChat`.

- **What happens:** when the text after `password:` or `password=` is one of about 60 words (random, shared, hidden, unique, changed and others), nothing is taken out any more.
- **In a whole chat:** a builder wrote `DB_PASSWORD=random` and `DB_PASSWORD=shared horse battery staple` into a file. Both went to the app as they were. Logs and records use the same function.

| Text | `main` shows | This branch shows |
|---|---|---|
| `DB_PASSWORD=random` | nothing of it | all of it |
| `password: shared horse battery staple` | `horse battery staple` | all four words |

- `main` hides only the first word of such a passphrase, so it is weak there too. But the branch is a step back.
- It happens with `=`, `:`, a line break after the name, YAML, headers, settings files and `--password=...`, and in capitals. Values in quotes, real JSON, and values that only begin with, end with or contain such a word are still hidden.
- *Fix:* leave the redactor as it is on `main`. Use the word list only for the question whether a spec gets an approval code.

### 2. The `git reset --keep` lines can delete the person's own work. CONFIRMED

Scripts `02-git-lines.ts`, `04-ways-out.ts keepOverIgnored`. The chat says "Changes of your own that are not committed stay", and `ACP.md` says `--keep` never overwrites them. Three cases where that is not so:

| Case | What is lost |
|---|---|
| The builder's commit stopped tracking a file and added it to `.gitignore` (a usual step for a settings file with passwords). The person then edited that file. | **The person's version.** Git puts the old one back without a word, and no copy is left. Tried in a whole chat. |
| Git refuses because of a change in the same file. The person commits that change instead of undoing it, and runs the lines again. The chat says it does not matter that the branch is there already. | **The person's new commit** is on no branch. Only git's own history of the folder (`git reflog`) still has it. |
| The person had staged one version of a file and then edited it further. | The staged version. The last version stays. |

- `main` still advises `git reset --hard`, which is worse. But "nothing of the person's may be lost" does not hold yet.
- *Fix:* before the reset, list files that the target commit has and that are now ignored, and say to copy them. Give the branch a new name each time, or stop when it exists.

### 3. The `git stash` line fails when the project ignores `.osa/`. CONFIRMED

Script `04-ways-out.ts stashWithOsaIgnored`, git 2.43.

- **When:** several builders (off by default), changes that are not committed, and `.osa/` in `.gitignore`. That entry is common; this repository has it too.
- **What happens:** git answers "The following paths are ignored by one of your .gitignore files: .osa". It has made a copy in the stash, but the changes stay in the folder. So `continue` is refused again with the same advice. I went round three times, and copies pile up in the stash.
- Nothing is lost. But the chat names no step that works; a person who knows git could commit the changes instead.
- When the project is a subfolder of a larger git folder, the line puts aside only what is in the subfolder. SUSPECTED that KStack then refuses again; I tried only the line itself.
- *Fix:* leave out the `":(exclude).osa"` part when git ignores `.osa`, and test both cases.

### 4. Ordinary specs about tokens and passwords cannot be approved. CONFIRMED

Scripts `06-words.ts`, `09-ordinary-spec.ts`.

- **What happens:** I wrote 36 ordinary sentences about sign-in and keys. 16 of them now take the approval code away; on `main` none does. I chose sentences likely to cause trouble, so this is not a rate for all specs.
- Examples: "Uses JWT tokens: access (15 min) and refresh (7 days).", "Password: between 8 and 64 characters.", "Tokens: signed with HS256.", "Set API_KEY=your-key-here in the .env file."
- **What it costs:** the spec is already paid for (ten AI calls in the test). The only way out is `reject` and a new request, which pays for research and a spec again. Nothing stops the new spec from saying the same.
- The same rule covers the plan, where the way out costs only one planning call.
- The rule itself is right against hidden risks. It is too strict for short, plain words.
- *Fix:* for this question only, do not count one plain word of letters, or an obvious placeholder. Or let the person have just that sentence rewritten without paying for the research again.

### 5. Stop can leave an AI tool running when the process list is slow. CONFIRMED

Scripts `03-slow-ps.ts`, `08-stop-slow-ps.ts`.

- **What happens:** KStack now waits 1.5 seconds for the system's list of processes, then stops only the tool it started itself. Some tools, such as Codex installed with npm, are only a starter for the real program. That program keeps running.
- **In a whole chat,** with a list that took 3 seconds: the Stop said "The AI tools were stopped", and one of two processes still ran 12 seconds later. On `main` both were gone.
- **Where:** Mac and Linux, during the plan, the research and the spec. Builders and reviewers are stopped in another way and are not affected. Windows does not use this list for a stop.
- When the list hangs for good (over 15 seconds) or fails, `main` leaves the program running too.
- How often a list takes over 1.5 seconds on a busy computer: not measured.
- *Fix:* start these calls as a group of their own, as builders are, and stop the whole group. That needs no list.

## Smaller findings

| # | Finding | State |
|---|---|---|
| 6 | **Polite words in other languages still pay for a new plan** (one planning call): danke, merci, gracias, "sieht gut aus", はい and all others I tried; in English also "cheers", "that's fine", "good plan" and "I like it". `main` does the same. | CONFIRMED |
| 7 | **An answer can be taken for politeness.** When one question waits, the chat says "Reply with your answer". To "Left or right?", the answer "right" is now refused; so are "fine" and "sure". The chat then explains `1: right`, so nothing is lost. | CONFIRMED |
| 8 | **A paused chat can lose its folder.** When KStack's process is paused for more than 30 seconds, but not the rest of the computer, another chat gets the folder. The builders of the paused chat ran on beside it until that chat woke up; they were stopped within 5 seconds of that. A sleeping laptop pauses both sides, and then nobody loses anything. | CONFIRMED |
| 9 | **An unused builder folder can still lose something in two rare cases:** a changed file that git was told not to look at (`skip-worktree`, `assume-unchanged`), and a commit without a branch when git's history of the folder was switched off before. | CONFIRMED |
| 10 | **Folder names with `$` or a backtick** break the shown lines on Mac and Linux. In my cases git found no such folder and did nothing. A name with a command in backticks would run that command. | CONFIRMED |
| 11 | **On a read-only disk** the reason is shown, but after a leftover claim only after half a minute. | CONFIRMED |

## What was checked and held

- **The yes and the money.** The random person: 24 runs, 336 messages, new seeds, 0 broken rules.
- **Random stops and kills:** 51 runs with 71 stops and 72 kills. 36 finished; 15 ended in a refusal `ACP.md` describes. One was reported as broken only because the script does not expect that a remark is now answered with "Finished". Nothing was paid for twice.
- **Mixed messages:** all 26 I tried that say something of their own, such as "ok but use blue" and "danke, aber in Blau", are read as a change.
- **A finished build** was announced exactly once in 21 of 21 kills around its end: 12 before the chat had told it, 9 after.
- **The folder claim.** Three processes at the same moment, 400 meetings: each time exactly one got the folder. A process number in use again, or a claim of a machine that is gone: free after 30 seconds. After a kill: at once. A full disk blocks only while it is full. 1,500 runs in one folder do not slow it down.
- **The git lines** in all other cases: unstaged, staged, untracked and ignored files, a subfolder, a detached head, spaces, `&` and brackets in the path. In a merge or a rebase git refuses and changes nothing.
- **A stop at a risky file that nobody saw** because KStack was killed: the second `continue` finishes the build.
- **Terminal and MCP.** A whole run, a cancel at the start, a cancel during the first builder, and several builders gave the same answers, events, commits and files as `main`. For the terminal I ran its tests; its own code is unchanged, and the shared code it uses has the new check of the spec before the first builder.

## Tests

| Run | Passed | Failed | Skipped |
|---|---|---|---|
| Type checks, test-tier check, boundary check | all | 0 | |
| Full suite on the branch, after a build | 3,891 | 0 | 38 |

- **The new tests on `d961285`:** 18 fail, as they should. Three of these are whole files that cannot start there, because the code they test did not exist yet.
- **No test was weakened.** The one list that changed asks for more than before.
- **Damage:** I damaged the code in 23 small ways. The tests noticed 18. The five gaps:
  - something taken out of an ordinary (not risky) assumption;
  - a run that must end when another process took its folder;
  - a lost folder that is still taken for one's own;
  - a stop while the folder is being looked at;
  - a process list that is given up too early (blocker 5).

## Trial merges

In scratch copies, not pushed.

| With | Conflicts | Tests after resolving |
|---|---|---|
| **`main` at `953724b`** | None | **Full suite: 3,891 passed, 0 failed, 38 skipped.** One test needs a build first; I ran it again after building. |
| `fix/planted-programs` at `4a3d8d9` | `scripts/test-tiers.json` (keep both) | 405 tests: 398 passed, 0 failed, 7 skipped |
| `chore/remove-dead-weight` at `5eb15d5` | `scripts/test-tiers.json` (keep both), `src/dispatch/parts-limits.test.ts` (take theirs), eight files under `runs/` (keep them deleted) | 394 tests: 387 passed, 0 failed, 7 skipped |

For the last two I ran the ACP, MCP run, git, redactor, process and changed tests, not the full suite. Type checks, the test-tier check and the boundary check pass on both.

## Not checked

- The real T3 Code app, a real AI model, a Mac, a real Windows computer. The git lines were run on Linux only; for Windows paths I only read them.
- A real network folder and a real restart: both were imitated with the files they leave behind.
- How often blockers 4 and 5 happen in practice.
- Two different runs in one folder, one from the chat and one from a terminal or MCP. `ACP.md` says that KStack does not prevent this.
- Other versions of git than 2.43.

## What must change before merging

Blockers 1 to 5, each with a test. Finding 6 can follow later.

MERGE VERDICT: NO
