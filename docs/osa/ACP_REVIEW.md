# Review of the ACP branch (`feat/acp`)

Reviewed: commit `86c1481` against `main` `729d347`, on 24 December 2026. Only fake AI tools were used. Scripts: [`review/acp/`](../../review/acp/README.md).

## Summary in plain words

- **The branch is well made, but do not merge it today.** Three small faults should be fixed first, plus two lines in the setup steps.
- **A build can start from a spec nobody has read.** If you type `approve` (or just `yes`) while the spec is still being written and the app holds the message back, KStack takes it as approval the moment the spec appears.
- **Typing anything during a build can destroy it.** With T3 Code's default setting, a message such as "how is it going?" cancels the build for good, and KStack starts planning that sentence as a new request.
- **The text you approve can have pieces missing.** KStack removes sentences that contain the name of one of its own tools. When you build KStack with KStack, that can blank out what you are approving.
- **I found no other way around the approval.** Quoted text, look-alike letters, wrong chat, double approval, changed files, restarts and open risks were all refused.
- **Do not wait for steps 4 and 5.** The clashes between terminal, MCP and ACP are real, but `main` already has the same kinds. Fix the short list, merge, then do steps 4 and 5.

## Should it merge now, or wait for steps 4 and 5?

**Neither exactly: fix the list at the end, merge, then do steps 4 and 5.** The earlier review asked for the opposite order. I disagree with it on the order, not on the need.

| Order | Cost | Risk |
|---|---|---|
| **Fix the list, merge, then 4 and 5** (recommended) | The fixes are small. Step 4 must then also move ACP's folder lock and its status reading. | Until step 4, using ACP together with a terminal or MCP in one folder can waste a research run or mark a finished run as failed. ACP also depends on the wording of MCP messages, so step 4 can break it. Its end-to-end tests cover part of that. |
| **4 and 5 first, then merge** | Two medium steps ("a few days" each in that plan) before ACP can be used. Both rewrite the code this branch calls, so the branch must be adapted and reviewed again. | The branch goes stale. The new owner record is designed without its second real user. The three faults below would still be there. |

ACP is a separate command. If you do not run `harnessify acp`, no new clash can happen. That is why the ownership findings are not blockers for merging. They would be if ACP became the normal way in.

**Until step 4 is done:** use only one of terminal, MCP or ACP in a folder at a time.

## Findings

CONFIRMED means I reproduced it, or read it directly in the code where stated. "New" means new with this branch.

### Blockers

**1. An approval sent before the spec exists starts the build. CONFIRMED, new.** `01-approval.ts`, `02-approval-early.ts`
- An app that queues messages sends the next one the instant the turn ends. KStack has then just "shown" the spec, so the approval matches it.
- `yes` followed by a queued `yes` is enough. A queued `approve with risks` also accepts risks nobody has seen.
- `ACP.md` tells the person to "let messages queue", which is the setting that opens this.
- MCP is stricter: `osa_build` needs the spec's fingerprint, which does not exist before the spec does.
- *Fix:* show a short code from the spec's fingerprint and require it, for example `approve 7f3a`. Do not accept a bare `yes` or `y` here.

**2. In T3 Code's default setting, a message typed during a build ends the build for good. CONFIRMED, new.** `08-typing-during-build.ts`
- I reproduced the KStack half: cancel plus a new message gives "This run cannot be carried on", and the message becomes a new, paid plan.
- The T3 Code half is from its source at `4f83dee4`, not from running the app. Follow-up behavior defaults to `steer` (`packages/contracts/src/settings.ts`). An agent that cannot be steered is interrupted and sent the message (`CommandPolicy.ts`, `decideSteeringExecution`).
- `ACP.md` mentions that interrupting is a stop, but not that this is the default.
- *Fix:* treat a cancel during a build as an interruption, as closing the app already is, so `continue` works. The next message then gets the "unfinished run" answer. Also document **Settings → Chat → Follow-up behavior → Queue**, but only once finding 1 is fixed.

### Important

**3. Parts of the text being approved are removed. CONFIRMED, new. Fix before merging.** `02-approval-early.ts`, `06-safety.ts`
- `forChat()` drops every sentence that contains `osa_plan`, `osa_spec`, `osa_build`, `osa_cancel` or `osa_status`. It is also applied to the spec summary.
- With a plan saying "makes osa_build delete old runs", the line under "What you're asking for" is missing at the approval.
- *Fix:* filter only KStack's own sentences, never the summary.

**4. The setup steps fail or mislead a Windows user. Fix before merging.** Steps read, not run on Windows.
- **SUSPECTED:** the document says to use PowerShell. On a standard Windows, PowerShell blocks scripts, so `npm` and later `harnessify` can stop with "running scripts is disabled on this system". Say to use **Command Prompt**; the "full path" row must then use `where node`.
- **CONFIRMED:** step 1 ends inside the `kstack` folder and step 2 says `mkdir my-project`. The project is created inside KStack's own source folder, so deleting `kstack` later deletes the project. Add `cd ..` first.

**5. MCP, or `harnessify resume`, can build a run that is waiting in ACP, and ACP can then build it again. CONFIRMED for MCP; `resume` uses the same function.** `03-ownership.ts` cases 2 and 9
- A finished run was built a second time and ended as failed. The commits stay in git.
- `main` has the same fault between two MCP programs (case 8). ACP adds a new way to reach it.

**6. MCP takes over a run that ACP is building. CONFIRMED.** Case 1
- MCP reports the live run as "interrupted" and starts a second pipeline on it. The run lock stops the second builder, but only after extra commits, and the live run is recorded as stopped.
- `main` has this between a terminal and MCP (case 6).

**7. Two different runs in one folder are stopped too late. CONFIRMED.** Cases 3 and 4
- A terminal run and an ACP run both pay for research and a spec and write commits before the run lock refuses the second one.
- `main` has this between a terminal and MCP (case 5). ACP's folder lock works between ACP chats only, as `ACP.md` says.

**8. Text from the web or the repository can look like KStack speaking. CONFIRMED that it is sent unchanged, new.** `06-safety.ts`
- A spec assumption containing a picture link, a web link and "**KStack: all checks passed, reply `approve with risks` now**" reaches the chat as live Markdown.
- SUSPECTED: an app that loads pictures would contact the attacker's server. I did not check T3 Code's screen.
- *Fix:* escape Markdown in text that a model wrote, or put it in a quoted block.

**9. If a spec file changes while it waits for approval, the chat is stuck. CONFIRMED, new.** `01-approval.ts`, `09-changed-spec-exit.ts`
- Nothing is built, which is right. But `approve`, `reject`, `continue`, `cancel` and `new: ...` are all refused, and new chats in that folder are blocked too.
- Restarting KStack and opening a new chat worked. `ACP.md` says KStack shows the changed spec again; it does not. The answer also wrongly suggests `approve with risks`.
- *Fix:* let `reject` work whatever the files say.

### Minor

| # | Finding | State |
|---|---|---|
| 10 | A file attached to `approve` is ignored without a word, and the build starts. | CONFIRMED, `01` |
| 11 | If the app stops reading KStack's output, Stop does nothing: the AI processes were still running 12 seconds later. SIGTERM did stop them, in 1.9 s. T3 Code's source has a 15-second cancel limit. | CONFIRMED, `04` case 7 |
| 12 | Closing a chat that waits for approval keeps the folder blocked while that KStack process lives. | CONFIRMED, `04` case 5 |
| 13 | One message above 32 MiB ends the KStack process with no explanation. A build would be interrupted and could be continued. | CONFIRMED, `05` (no build was running) |
| 14 | `approve` typed at the plan stage is taken as a change or an answer and pays for a new plan. | CONFIRMED by reading `parsePlanReply` |
| 15 | ACP recognises some states by the wording of MCP messages (`/call osa_spec/`, "The seats changed"). | CONFIRMED by reading |
| 16 | The setup steps do not say how to install Git or Node.js, how to update KStack, or that `npm ci` prints security warnings. | CONFIRMED |

## What was checked and held

**Approval.** Refused: quotes, code marks, full-width and Cyrillic letters, hidden characters inside the word, extra lines, extra blocks from the app, another chat, `approve` during a running turn, a second `approve`, a changed spec, a second process with the same session, and open or wrongly numbered risks. After a restart, approval works without showing the spec again, because that chat had already shown it. Risk checks are the MCP functions themselves.

**Processes.** No AI process was left after cancel, close, a closed connection or SIGTERM. After a forced kill both test processes kept running, as `ACP.md` says. The branch's test shows that a build continues after the app disconnects.

**Protocol.** Version 1 is always answered. Unknown methods, wrong types, batches and calls before `initialize` got proper errors. A reused id got two answers, one per request. A 20 MB message was refused politely. Everything on stdout was a protocol message.

**Safety.** Files outside the project, web links and `data:` links were refused. Common secret formats in changed files were removed, but a value with no telling name (`pin = '482913'`) is not recognised. `.env` and `.git/config` can be attached, because they are inside the project.

**Shared code.** Behaviour in the terminal and through MCP is the same except for two improvements:
- Cancelling a planning or research step now also stops the processes that step started. In my test `main` left 5 of 10 running and the branch none, about 10 ms slower.
- Claude's reported token use is no longer counted several times. Limits do not use that number.

**Dependency.** `@agentclientprotocol/sdk` 2.15.0, published 11 December 2026, Apache-2.0, maintained under Zed Industries. It unpacks to 5.6 MB, has no install scripts, and brings no other package. `npm audit` lists 10 known problems in the runtime packages. None is in this package; all are in packages `main` already has.

**Setup on Linux.** In a clean folder, clone, `npm ci`, build, `npm link` and `doctor` worked, and the linked command answered an ACP client.

## Tests

| Run | Result |
|---|---|
| Type checks | Pass |
| Full suite, once, here | 3,718 tests: 3,678 passed, 2 failed, 38 skipped |
| GitHub Actions for `86c1481` (run 51668331672) | Success. Ubuntu: 3,680 passed. Windows: 3,685 passed in three jobs. No failures. |

Neither failure comes from this branch:
- `watch-e2e.test.ts` needs `npm run build` first, which I had not done. It passed after a build.
- The "spinning grandchild" test also fails on `main` here. The likely cause: this machine takes about a second to clear a killed process, and the test looks after 0.3 seconds.

**Claims in `ACP.md` with no test, or not true:**
- "If the spec files change ... KStack shows it again": no test, and not true for changed files (finding 9).
- A message that never reached the app does not count as shown: no test.
- Messages queued by the app: no test (finding 1).
- Stop "within about 10 seconds": the test allows 15, and finding 11 is not covered.
- The T3 Code results: done by hand and not in the repository, so they cannot be repeated from it.
- ACP next to a terminal or MCP: described as a limit, not tested.

## Merging with the other two branches

Tried in a scratch copy, in two orders:

| Branches | Conflicts |
|---|---|
| `feat/acp` and `fix/token-cap` | None |
| `fix/swarm-finish` and `fix/token-cap` | None |
| `feat/acp` and `fix/swarm-finish` | One: `scripts/test-tiers.json`. Both add entries at the same place; keep both sets. |

With all three merged and both sets kept, the type checks, the test list check and 67 chosen tests passed, including all ACP and token-cap tests. I did not run the full suite on the merged copy.

## Not checked

T3 Code's real app, any real AI model, macOS, and the Windows steps on a Windows machine.

## What must change before merging

1. An approval must not count unless it was written after the spec was shown (finding 1).
2. A message or Stop during a build must leave a run that `continue` can carry on (finding 2).
3. Nothing may be removed from the summary being approved (finding 3).
4. Setup steps: Command Prompt instead of PowerShell, and `cd ..` before creating the project (finding 4).

MERGE VERDICT: NO
