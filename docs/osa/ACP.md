# KStack inside an ACP app (T3 Code and others)

`harnessify acp` runs KStack as an agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP) version 1. An app that supports ACP starts the command itself and shows
the conversation. You type what you want built, read the plan, approve the spec, and watch the builders and the reviewer work.

The command is still called `harnessify` (`osa` is the same command). In the app, KStack introduces itself as "KStack".

> **Use only one of terminal, MCP or ACP in a folder at a time.** KStack does not yet stop them from getting in each other's way: a run started one way can be taken over, built twice or
> marked as failed by another. Finish or reject a run where you started it. For work side by side, use a separate folder (a git worktree) for each.

## Tested, and not tested

| | State |
|---|---|
| The real `harnessify acp` process with the official ACP SDK's client and fake AI tools | Tested, on every push |
| The same process behind **T3 Code's own ACP adapter code**, headless, with fake AI tools | Tested by hand on Linux, 6 of 6 passed (see [below](#what-was-tried-against-t3-code)) |
| T3 Code's app or server: its screens, buttons and settings dialog | **Not tested** |
| Any real AI model through ACP | **Not tested** (no real model was called) |
| Other ACP apps, such as Zed | **Not tested** |

## Add KStack to T3 Code

You need Node.js 22.18 or newer, Git, and at least one AI coding tool that is installed and signed in (Claude Code, Codex, OpenCode and others). The steps follow T3 Code's documentation and source of
24 December 2026. The Windows steps have not been tried on a Windows computer yet.

### 1. Install Node.js, Git and KStack

Open a terminal:

- **Windows: Command Prompt.** Press the Windows key, type `cmd` and press Enter. Do not use PowerShell: on a standard Windows it blocks `npm` and `harnessify` with "running scripts is disabled
  on this system".
- **macOS:** Terminal. **Linux:** your terminal.

Check what you already have:

```
node --version
git --version
```

If a command is not found, or Node.js is older than 22.18, install it, then **close the terminal and open a new one**:

| | Node.js | Git |
|---|---|---|
| Windows | The LTS installer from [nodejs.org](https://nodejs.org) | The installer from [git-scm.com](https://git-scm.com); keep its suggested settings |
| macOS | The LTS installer from [nodejs.org](https://nodejs.org) | Run `xcode-select --install` |
| Linux | [nodejs.org/en/download](https://nodejs.org/en/download); your system's own package is often too old | Your package manager, for example `sudo apt install git` |

There is no npm package of KStack yet, so install it from the source. Run these lines one at a time:

```
git clone -b feat/acp https://github.com/Kaide-LABS/kstack
cd kstack
npm ci
npm run build
npm link
harnessify doctor
```

- Leave out `-b feat/acp` once this branch is merged.
- `npm ci` ends with a list of known security problems ("vulnerabilities") in packages KStack uses. That is expected and does not stop the installation. Do not run `npm audit fix`: it changes the
  versions KStack was tested with.
- `harnessify doctor` lists the AI tools KStack can use; at least one must be signed in.
- Keep the `kstack` folder: the command runs from it.
- If `npm link` says "permission denied" on macOS or Linux, skip it and use the "full path" form in step 3.

**To update KStack later:** let running builds finish and close T3 Code. Then run these lines in the `kstack` folder, and start T3 Code again:

```
git pull
npm ci
npm run build
```

### 2. Prepare the project folder

KStack only works in a git folder that has at least one commit. For a new project, first leave the `kstack` folder (`cd ..`), so that your project is not created inside it:

```
cd ..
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
| Windows (Command Prompt) | `where node` (the first line, if there are several), for example `C:\Program Files\nodejs\node.exe` | `C:\Users\you\kstack\dist\cli\main.js`, then `acp` |
| macOS | `which node`, for example `/opt/homebrew/bin/node` | `/Users/you/kstack/dist/cli/main.js`, then `acp` |
| Linux | `which node`, for example `/usr/bin/node` | `/home/you/kstack/dist/cli/main.js`, then `acp` |

`you` stands for your own user name; use the folder where you put `kstack`. Do not put quotes around a path, even if it has spaces. If KStack then cannot find your AI tools, start T3 Code from a terminal where `harnessify doctor` finds them.

### 4. Set what happens when you type during a build

In T3 Code open **Settings → Chat → Follow-up behavior** and choose **Queue**.

The default is *Steer*. With an agent like KStack that means: T3 Code **stops the build** and then sends your message. Nothing is lost, because KStack keeps the run and starts nothing new (reply
`continue`), but the interrupted step may have to be done again. With *Queue*, T3 Code holds your message back until KStack has finished its turn.

A message that waited like this can never approve a build: see the code below. One that arrives the moment a build ends is not taken as a new request either: KStack asks you to send it again.

### 5. Use it

| You type | What happens |
|---|---|
| Your request, in your own words | About a minute later you see a plan: summary, assumptions, cost notes, sometimes questions |
| `1: my answer` (one line per question), or a change in your own words | A new plan |
| `go` | Research and the spec, usually 15 to 20 minutes |
| `approve 7f3a`, with **the code shown under the spec** | The build starts, usually 30 to 60 minutes |
| `approve 7f3a with risks`, or `accept 1`, `correct 2: ...` and `approve 7f3a` on lines of their own | The same, when the spec has risky assumptions |
| `reject` | Nothing is built. The spec is kept |
| `continue` | Carries on a stopped run, or shows the spec again |
| `new: ...` | Leaves an unfinished run, or rejects the spec that waits, and asks for something else |

Attach files to your request or to a change of the plan. With `go`, `approve` or `continue` a file would not be read, so KStack names it and starts nothing until you send the reply without it.

## How approval works, and why it is safe

KStack stops twice. After the plan it waits for `go`, because research costs money. After the spec it waits for `approve` and a code, because that starts the build.

**The code** is four characters made from the exact summary, risks and spec files you were shown, for example `7f3a`. It does not exist before the spec does. So an `approve` or `yes` that you typed
earlier and the app held back starts nothing, and `approve with risks` cannot accept risks nobody has seen. An old code does not fit a new spec.

**A permission button is never used for this.** ACP has permission requests, but the app may answer them without asking you, and the answer does not say who gave it. T3 Code's code
(`packages/provider-acp/src/server/clientPolicy.ts`) answers a request like KStack's this way:

| T3 Code mode | Its answer |
|---|---|
| Supervised, Auto-accept edits | Asks you |
| Auto, **Full access** (the default for new threads) | **Says yes by itself** |

With a button, a build could therefore start with nobody having read the plan. So:

- Only a chat message counts, and only when the **whole** message is one of the phrases above. "Looks good", "yes", or "approve 7f3a, but rename it", starts nothing.
- Text the app adds is removed first. T3 Code wraps the first message in its own instructions and adds a block about itself; neither can count as an approval or end up in your request.
- The summary is shown complete. Nothing is left out of it, except secrets such as passwords.
- **The quote bar.** What comes from the plan, the spec or an AI tool is shown behind a quote bar, or as a code block, with its links, pictures and formatting switched off, because it can contain text from web pages.
  KStack itself speaks only outside the bar. If text *inside* a bar tells you to approve something, do not trust it.
- If the spec files change while they wait, they cannot be approved. KStack says so. Undo the change and reply `continue`, or reply `reject`; `continue` then writes the spec again.
- `reject` always works, whatever state the files are in.
- Every risky assumption needs a decision. `approve 7f3a` alone is refused while one is open.
- The checks of the spec and its risks are the ones the MCP tools already make; ACP calls the same functions.

**What this cannot protect against:** KStack sees text, not a person. If another agent or a scheduled task reads the code and types the approval into the KStack thread, KStack cannot tell. Do not let other agents write
in it. T3 Code's **Plan** mode also has no effect on KStack: it always plans first, and an approval always builds.

The other rules are unchanged: the reviewer's independence, the token limit (`providers.maxRunTokens`), and secrets removed from everything sent to the app.

## What works

- Plan, questions, changes, approval, build, review and the final report, all in the chat.
- Progress: six stages as a checklist, and one entry per builder or reviewer turn. When several builders work at once there is one entry per part (Part A, Part B, ...), with that part's changed
  files as diffs beside it.
- Stop: ends the AI processes, also when the app no longer reads what KStack writes. It normally takes a second or two; KStack waits 10 seconds at most. The run is kept: reply `continue`.
- Closing the app during a build: the AI processes are stopped and the run is kept. Open the thread again and reply `continue`.
- A spec waiting for approval survives a restart.
- Several chats at once in separate folders. One folder takes one run at a time, also between chats.

## What does not work

- **Steering a running build.** A message during a build either waits (*Queue*) or stops the build (*Steer*, see step 4). It never changes what is being built.
- **A message that interrupts the first plan replaces it.** In that first minute there is no run to keep yet, so the new message is taken as the request.
- **If the KStack process is killed by force** (Task Manager, `kill -9`, a crash), its AI processes may keep running. Nothing is left to stop them.
- **Attached files** must be inside the project folder. Pictures, sound and web links are refused. T3 Code writes the location of its own attachments into the text; KStack does not open those.
- **No model picker.** Set models in `osa.config.json`; its seats and roles do not fit a single "model" choice.
- **Token usage** appears only when every AI call in the run reported its own numbers, which today means Claude Code and Codex only. Otherwise it is left out. KStack's own estimates are never sent.
- **Old messages are not replayed.** An app that can only `load` sessions, not `resume` them, cannot reopen one.
- MCP servers offered by the app are ignored.
- The one-run-per-folder rule covers ACP chats only. It does not see a run started in a terminal or through MCP: use only one of the three in a folder at a time.
- Changing the process level (light or full) at the approval, and pausing after a phase, are not available in the chat.

## Protocol features used

- **Version 1 only.** T3 Code offers version 2 first; KStack answers 1 and T3 Code continues with it. Version 2 is still a preview that may change in any release, so it was left out.
- **From the app:** `initialize`, `session/new`, `session/resume`, `session/close`, `session/prompt`, `session/cancel`, `$/cancel_request`.
- **To the app:** `session/update` with message text, `plan`, `tool_call` and `tool_call_update` (status, diffs, file locations). `usage` on the last reply, when known.
- **Not used:** permission requests, elicitation forms, the app's file and terminal access, modes, config options, session list and load.
- stdout carries protocol messages only. Logs go to stderr.

The code is in `src/acp/`. The new dependency is `@agentclientprotocol/sdk` 2.15.0, pinned; the reasons are in [CONFLICTS.md](CONFLICTS.md). No code was copied from T3 Code or OpenCode.

## Test results

The results of the last code change are in [ACP_FIXES.md](ACP_FIXES.md). Everything uses fake AI tools. **macOS was not tested**: branch pushes run on Ubuntu and Windows only, and the SIGTERM test is
skipped on Windows, which has no such signal.

The tests start the real process:

- `src/acp/server.test.ts`: a full run; reject; risky assumptions; questions and answers; several builders; two sessions at once; two processes in one folder; files outside the folder; a secret in a
  changed file; and a check that stdout holds only protocol messages.
- `src/acp/approval.test.ts`: replies sent before the spec was shown; codes of another spec; the complete summary; planted Markdown; changed or broken spec files; files sent with a reply.
- `src/acp/server-stop.test.ts`: cancel during planning, the spec and a build; a message typed during a build; an app that stops reading; malformed messages; the app disconnecting and coming back; SIGTERM.

## What was tried against T3 Code

This was done before the approval code was added and before a stopped build could be continued. It was not repeated since.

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
