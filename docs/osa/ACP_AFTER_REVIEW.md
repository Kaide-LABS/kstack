# After the third review of the chat link

**Later changes:** this is a report of its time. The four branches of these days were joined since; what holds now is in `JOIN_FOUR_FIXES.md`. The older locks notice a restart now.

Branch `fix/acp-after-review`, started from `main` at `57ad6e9`, with `fix/follow-ups` merged in. Last code commit: `00c527d`. Only fake AI tools were used and nothing was spent.
The findings come from `docs/osa/ACP_REVIEW_3.md` (branch `review/acp-3`).

## Summary in plain words

- **All eight points are done.** What is left open is listed under "Not done".
- **Nobody is told to run `git reset --hard` any more.** After a forced kill the chat shows the exact lines to run, with the right folder. They never overwrite a change that is not committed.
- **A leftover claim on a folder no longer blocks it.** After a restart of the computer it ends by itself, after half a minute at most.
- **No approval code when anything was taken out of a text you must judge.**
- **A chat, a terminal and an MCP client never work on the same run.** The chat does not refuse its own runs after a stop, a kill or a restart.
- **All tests pass,** here and on GitHub, on Linux and Windows. No Mac was used: GitHub runs Mac tests only for pull requests and for `main`.

## Each point

"Fails before" means: the new test was run on the code before this change (`d961285`) and failed there.

| Point | What happens now | Evidence |
|---|---|---|
| **1. Reset** (finding 2) | The chat and `ACP.md` use `git reset --keep`, with the folder filled in: the project, or the builder's own folder. A first line shows your own changes and a second keeps the commits on a branch. | A test runs the lines exactly as the chat shows them, with one builder and with several, with unsaved changes of the person's own. With such a change in the same file git refuses and the file stays. Then the build finishes. Fails before. |
| **2. Folder lock** (1, 10) | The folder is claimed in the same way as a run: numbered files that only one process can make, touched while it works. No rename decides who came first. | A process number in use by another program: the build starts (fails before; about a minute of waiting). Three processes at 40 leftover claims at the same moment: each folder went to exactly one, also on Windows. |
| **3. Texts** (3) | Sentences that name MCP tools or terminal commands of KStack are left out. The chat names the step that works: the lines above, the token limit, undoing a change, `continue` or a new request. | Fails before, for one and for several builders. |
| **4. Hidden risks** (4) | Anything taken out of a risk, an assumption, the summary or a plan text: no code, the reason, and what to do. | Three disguised risks, for the spec, and one for the plan: fails before. Ordinary specs: see below. |
| **5. Finding 7** | A build that finished as KStack was killed is announced with your next message, once. | Fails before. |
| **5. Finding 9** | An unused builder folder is deleted only when nothing but the project's own files is in it. Otherwise it is moved aside. Commits without a branch get one. | Fails before. |
| **5. Finding 6** | A stop waits 1.5 seconds at most for the system's list of processes. | With a hanging `ps` it took 15 seconds before. |
| **5. Finding 5** | The approved spec files are compared once more right before the first builder starts. The code is shared, so this also holds for terminal and MCP. | A spec changed after the build was recorded as started: built before, refused now. After undoing the change, `continue` finishes the build. |
| **6. Polite words** (8) | "ok", "thanks", "looks good", a thumbs-up and the like get the reminder of what to type. `1: ok` still answers question 1. | No second plan is paid for. Fails before. |
| **7. Missing tests** | All four are there: a wrong code for the plan; spec and record changed together; a builder that started but has not committed; MCP commits still stopped as before. | Each was tried against code damaged in exactly that place, and noticed it. Four more damages, to the new code, were noticed too. |
| **8. Who owns a run** | See the next part. | |

### Point 8

- While a chat has a run, waiting for approval or building, `harnessify resume`, `osa_spec` and `osa_build` were all refused, with the process number. This was so already after the merge of `fix/follow-ups`.
- **One gap was found and closed.** Before a build is carried on, the chat clears what a stop left behind. It did that without asking whether another process had the run, so it could change a run in use. Now it takes the run
  first. Fails before.
- After a stop and after a kill the chat got its own run back at once. After a restart with a process number in use it got it after about a minute.
- When a terminal or MCP client finishes a run of the chat, the chat says so with the next message.

### Ordinary specs that speak of passwords

- I looked at all 793 lines in the repository's Markdown under `runs/`, `docs/`, `examples/` and `evals/` that mention passwords, tokens, keys or secrets. Six are changed by the redactor, all in documents about the
  redactor or this rule. None is in a spec.
- I also tried sentences of my own. "Passwords: stored as hashes" and "Password: minimum 8 characters" lost a word and would have been blocked. The redactor now knows such words (stored, minimum, expires, required and
  others). This holds for logs too. Real values are still taken out, also ones that begin like such a word.
- Still blocked: rare forms such as "The token is 32bytes of random data". The chat says what to do.

## Found on the way

- **Several builders and unsaved changes in the project:** KStack refuses to put the builders' work together, and the chat did not say what to do. It now shows the `git stash` lines. Tested.
- **A light build that stopped at a risky file** could not be carried on in the chat: the ways out existed only for MCP. `continue` now goes on with the full process, and the chat says so first. Tested.
- The installation steps in `ACP.md` still named the branch `feat/acp`; they now use `main`.

## Tests

| Check | Result |
|---|---|
| Type checks, tier check, boundary check, build | clean |
| Full suite here, last code commit | 3,929 tests: 3,891 passed, 0 failed, 38 skipped |
| GitHub, last code commit (run 51716209828) | Linux: 3,929 tests, 0 failed. Windows, three parts: 3,929 tests, 0 failed, 35 skipped |
| The review's random person | 20 runs, 262 messages, 0 broken rules |
| The review's random stops and kills | 63 runs. All finished or ended in a refusal `ACP.md` describes. One was reported as broken: the script did not expect that a remark is now answered with "Finished" |

The GitHub run for the commit before it was cancelled, because the last one replaced it.

**Existing tests that were changed:**

- One example list in `quote.test.ts` expected that a single real password does not withhold the code. Point 4 asks for the opposite, so two of its lines moved to the other list.
- Three checks for "the folder is free" look at the new claim instead of the old file `folder.lock`.
- One import follows a function that moved to another file.

## Trial merges (scratch copies, not pushed)

| With | Conflicts | After resolving |
|---|---|---|
| `main` at `953724b` (it moved on meanwhile) | none | not run |
| `chore/remove-dead-weight` at `5eb15d5` | `scripts/test-tiers.json` (keep both), `src/dispatch/parts-limits.test.ts` (take theirs), eight files under `runs/` (keep them deleted) | types, tiers, boundary and build clean; 189 tests near the changes, 0 failed, 7 skipped |
| `fix/planted-programs` at `d8bb639` | `scripts/test-tiers.json` (keep both) | types, tiers, boundary and build clean; 201 tests near the changes, 0 failed, 9 skipped |

The full suite was not run on the merged copies.

## Not done

- **Two older locks still go by the process number alone:** `.osa/run.lock` and the lock of a single builder. After a power cut during a build, and with that number in use again, the build can be refused. `ACP.md` says how to
  remove the first. They also still have the small gap of finding 10; the claims on the run and the folder come before them.
- **Two different runs in one folder,** one from the chat and one from a terminal or MCP, are still not kept apart. `ACP.md` says so.
- **If the list of processes hangs,** only the AI tool itself is stopped, not what it started.
- **An unused builder folder with ignored files stays on disk,** next to where it was. Nobody removes it.
- **The spec check before the first builder** leaves a gap of milliseconds.
- **Not tried:** the real T3 Code app, a real AI model, a Mac, a real Windows computer (only GitHub's), a real restart of a computer (it was imitated with the files one leaves behind).
