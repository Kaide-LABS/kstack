# KStack inside an ACP app (T3 Code and others)

`harnessify acp` runs KStack as an agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP) version 1. An app that supports ACP starts the command itself and shows
the conversation. You type what you want built, read the plan, approve the spec, and watch the builders and the reviewer work.

The command is still called `harnessify` (`osa` is the same command). In the app, KStack introduces itself as "KStack".

## Tested, and not tested

| | State |
|---|---|
| The real `harnessify acp` process with the official ACP SDK's client and fake AI tools | Tested, on every push |
| The same process behind **T3 Code's own ACP adapter code**, headless, with fake AI tools | Tested by hand on Linux, 6 of 6 passed (see [below](#what-was-tried-against-t3-code)) |
| T3 Code's app or server: its screens, buttons and settings dialog | **Not tested** |
| Any real AI model through ACP | **Not tested** (no real model was called) |
| Other ACP apps, such as Zed | **Not tested** |

## Add KStack to T3 Code

You need Node.js 22.18 or newer, git, and at least one AI coding tool that is installed and signed in (Claude Code, Codex, OpenCode and others). The steps follow T3 Code's documentation and source of
24 December 2026.

### 1. Install KStack

There is no npm package yet, so install it from the source. Open a terminal (**Windows:** PowerShell; **macOS:** Terminal; **Linux:** your terminal) and run these lines one at a time:

```
git clone -b feat/acp https://github.com/Kaide-LABS/kstack
cd kstack
npm ci
npm run build
npm link
harnessify doctor
```

Leave out `-b feat/acp` once this branch is merged. `harnessify doctor` lists the AI tools KStack can use; at least one must be signed in. Keep the `kstack` folder: the command runs from it.

If `npm link` says "permission denied" on macOS or Linux, skip it and use the "full path" form in step 3.

### 2. Prepare the project folder

KStack only works in a git folder that has at least one commit. For a new project:

```
mkdir my-project
cd my-project
git init
git commit --allow-empty -m "start"
```

If git asks who you are, run the two `git config` lines it shows, then the last line again.

### 3. Add the provider in T3 Code

1. Open **Settings → Providers → Add provider**.
2. Choose **Show more**, then **Local ACP command**.
3. Fill in:
   - **Executable:** `harnessify`
   - **Arguments:** one row, `acp`
   - **Display name:** `KStack`
4. Save, open your project folder in T3 Code, start a new thread and pick **KStack**.

On a phone: **Add provider → Enter manually**, and set **ACP source** to **Local command**. The command always runs on the computer where the T3 Code server runs, so install KStack there.

**If T3 Code cannot find `harnessify`** (common when an app is not started from a terminal), use full paths:

| | Executable: the output of | Arguments, one per row |
|---|---|---|
| Windows (PowerShell) | `(Get-Command node).Source`, for example `C:\Program Files\nodejs\node.exe` | `C:\Users\you\kstack\dist\cli\main.js`, then `acp` |
| macOS | `which node`, for example `/opt/homebrew/bin/node` | `/Users/you/kstack/dist/cli/main.js`, then `acp` |
| Linux | `which node`, for example `/usr/bin/node` | `/home/you/kstack/dist/cli/main.js`, then `acp` |

Do not put quotes around a path, even if it has spaces. If KStack then cannot find your AI tools, start T3 Code from a terminal where `harnessify doctor` finds them.

### 4. Use it

| You type | What happens |
|---|---|
| Your request, in your own words | About a minute later you see a plan: summary, assumptions, cost notes, sometimes questions |
| `1: my answer` (one line per question), or a change in your own words | A new plan |
| `go` | Research and the spec, usually 15 to 20 minutes |
| `approve` | The build starts, usually 30 to 60 minutes |
| `approve with risks`, or `accept 1`, `correct 2: ...` and `approve` on lines of their own | The same, when the spec has risky assumptions |
| `reject` | Nothing is built. The spec is kept |
| `continue` | Carries on a stopped run, or shows a rejected spec again |
| `new: ...` | Leaves an unfinished run and asks for something else |

## How approval works, and why it is safe

KStack stops twice. After the plan it waits for `go`, because research costs money. After the spec it waits for `approve`, because that starts the build.

**A permission button is never used for this.** ACP has permission requests, but the app may answer them without asking you, and the answer does not say who gave it. T3 Code's code
(`packages/provider-acp/src/server/clientPolicy.ts`) answers a request like KStack's this way:

| T3 Code mode | Its answer |
|---|---|
| Supervised, Auto-accept edits | Asks you |
| Auto, **Full access** (the default for new threads) | **Says yes by itself** |

With a button, a build could therefore start with nobody having read the plan. So:

- Only a chat message counts, and only when the **whole** message is one of the phrases above. "Looks good", or "yes, but rename it", starts nothing.
- Text the app adds is removed first. T3 Code wraps the first message in its own instructions and adds a block about itself; neither can count as an approval or end up in your request.
- The approval holds for the exact spec you were shown. If the spec files change, or the message never reached the app, KStack shows it again.
- Every risky assumption needs a decision. A bare `approve` is refused while one is open.
- These checks are the ones the MCP tools already make; ACP calls the same functions.

**What this cannot protect against:** KStack sees text, not a person. If another agent or a scheduled task types `approve` into the KStack thread, KStack cannot tell. Do not let other agents write
in it. T3 Code's **Plan** mode also has no effect on KStack: it always plans first, and `approve` always builds.

The other rules are unchanged: the reviewer's independence, the token limit (`providers.maxRunTokens`), and secrets removed from everything sent to the app.

## What works

- Plan, questions, changes, approval, build, review and the final report, all in the chat.
- Progress: six stages as a checklist, and one entry per builder or reviewer turn. When several builders work at once there is one entry per part (Part A, Part B, ...), with that part's changed
  files as diffs beside it.
- Stop: ends the run and its AI processes, within about 10 seconds.
- Closing the app during a build: the AI processes are stopped and the run is kept. Open the thread again and reply `continue`.
- A spec waiting for approval survives a restart.
- Several chats at once in separate folders. One folder takes one run at a time, also between chats.

## What does not work

- **Stop during a build is final** once a builder has started; this is KStack's existing rule for a deliberate cancel. Finished commits stay. In T3 Code, a new message that *interrupts* the running
  turn is also a stop, so let messages queue.
- **If the KStack process is killed by force** (Task Manager, `kill -9`, a crash), its AI processes may keep running. Nothing is left to stop them.
- **Attached files** must be inside the project folder. Pictures, sound and web links are refused. T3 Code writes the location of its own attachments into the text; KStack does not open those.
- **No model picker.** Set models in `osa.config.json`; its seats and roles do not fit a single "model" choice.
- **Token usage** appears only when every AI call in the run reported its own numbers, which today means Claude Code and Codex only. Otherwise it is left out. KStack's own estimates are never sent.
- **Old messages are not replayed.** An app that can only `load` sessions, not `resume` them, cannot reopen one.
- MCP servers offered by the app are ignored.
- The one-run-per-folder rule covers ACP chats. It does not see a run started in a terminal or through MCP.
- Changing the process level (light or full) at the approval, and pausing after a phase, are not available in the chat.

## Protocol features used

- **Version 1 only.** T3 Code offers version 2 first; KStack answers 1 and T3 Code continues with it. Version 2 is still a preview that may change in any release, so it was left out.
- **From the app:** `initialize`, `session/new`, `session/resume`, `session/close`, `session/prompt`, `session/cancel`, `$/cancel_request`.
- **To the app:** `session/update` with message text, `plan`, `tool_call` and `tool_call_update` (status, diffs, file locations). `usage` on the last reply, when known.
- **Not used:** permission requests, elicitation forms, the app's file and terminal access, modes, config options, session list and load.
- stdout carries protocol messages only. Logs go to stderr.

The code is in `src/acp/`. The new dependency is `@agentclientprotocol/sdk` 2.15.0, pinned; the reasons are in [CONFLICTS.md](CONFLICTS.md). No code was copied from T3 Code or OpenCode.

## Test results

Results for commit `9623875`, the last code change (24 December 2026). Everything uses fake AI tools.

| Run | Passed | Failed | Skipped |
|---|---|---|---|
| CI, Ubuntu, Node 22 (whole suite) | 3,680 | 0 | 38 |
| CI, Windows, Node 22 (three jobs together) | 3,685 | 0 | 33 |
| Development sandbox, Linux, Node 22 (whole suite) | 3,679 | **1** | 38 |

- **The one failure** is "a spinning grandchild is killed with the turn's process group" in `src/dispatch/no-progress-stop.test.ts`. It fails the same way on `main` in that sandbox and passes in CI,
  so it is not caused by this work. The cause in the sandbox was not investigated.
- **An earlier run failed four more tests**, and those were caused by this work: two new fields in the `token_breakdown` event broke the recorded baseline in
  `src/osa/parallel-off-baseline.test.ts`. The fields are now written only when a provider reported usage. The baseline was not changed.
- **macOS was not tested.** Branch pushes run on Ubuntu and Windows only; the SIGTERM test is skipped on Windows, which has no such signal.

`src/acp/server.test.ts` and `src/acp/server-stop.test.ts` start the real process and cover: a full run; reject; risky assumptions; questions and answers; several builders; cancel during planning,
the spec and a build; malformed messages; the app disconnecting and coming back; SIGTERM; two sessions at once; two processes in one folder; files outside the folder; a secret in a changed file;
and a check that stdout holds only protocol messages.

## What was tried against T3 Code

T3 Code at commit `2fe9a2bc` (24 December 2026), on Linux with its own Node 26.15.1. The test used T3 Code's real local-command adapter, its process handling and its adapter test harness, started KStack
from source as a local ACP command, and used KStack's fake AI tools. It ran in a scratch copy and is not part of this repository.

| Check | Result |
|---|---|
| Whole run in Full access (built in two parts), Auto-accept edits, and Supervised: version fallback, nothing built before `approve`, "looks good" refused, no permission requests, T3 Code's own event checks | 3 of 3 passed |
| Stop during a build: the turn ends as interrupted, no AI process is left, the thread still works | passed |
| T3 Code closes the session during a build: no process left; a new T3 session resumes and `continue` finishes the build | passed |
| The check T3 Code's settings page makes of a local command | passed: ready, version 0.5.0, no models, no sign-in needed |

Not tried: T3 Code's server, web, desktop and mobile apps; Windows and macOS with T3 Code; the Auto mode in a whole run (its automatic yes was confirmed by calling T3 Code's policy function).

## What a branded KStack app could do that ACP cannot

- **A trustworthy approve button.** The app itself would know that a person pressed it.
- **Side-by-side builder columns**, live. ACP gives one list, and the app decides how it looks.
- **The spec as a document** with a decision next to each risky assumption, instead of typed replies.
- **Choosing AI tools per role** (planner, builder, reviewer), with the independence of the review shown.
- **Cost before and during a run**: limits, estimates marked as estimates, and usage per tool.
- **Runs that outlive the window**, with notifications. Here the run lives in the process the app started.
- **All runs in one place**, including those started in a terminal or through MCP, with their history.
- **KStack's own name, look, setup and sign-in checks.** Inside T3 Code it is one provider in a list.
