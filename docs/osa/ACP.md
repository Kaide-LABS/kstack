# KStack inside an ACP app (T3 Code and others)

`harnessify acp` runs KStack as an agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP) version 1. An app that supports ACP starts the command itself and shows
the conversation. You type what you want built, read the plan, approve the spec, and watch the builders and the reviewer work.

The command is still called `harnessify` (`osa` is the same command). In the app, KStack introduces itself as "KStack".

> **Use only one of terminal, MCP or ACP in a folder at a time.** They never work on the same *run*: whoever comes second is refused and told where the run is open, and what to do there. But KStack does not stop two
> *different* runs, started in different ways, from getting in each other's way in one folder. For work side by side, use a separate folder (a git worktree) for each.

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
git clone https://github.com/Kaide-LABS/kstack
cd kstack
npm ci
npm run build
npm link
harnessify doctor
```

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

   | | Windows | macOS and Linux |
   |---|---|---|
   | **Executable** | The path of `node.exe`: run `where node` in the Command Prompt and take the first line, for example `C:\Program Files\nodejs\node.exe` | `harnessify` |
   | **Arguments**, one per row | 1. `C:\Users\you\kstack\dist\cli\main.js`<br>2. `acp` | `acp` |
   | **Display name** | `KStack` | `KStack` |

   `you` stands for your own user name; use the folder where you put `kstack`. Do not put quotes around a path, even if it has spaces.
4. Save, open your project folder in T3 Code, start a new thread and pick **KStack**.

On a phone: **Add provider → Enter manually**, and set **ACP source** to **Local command**. The command always runs on the computer where the T3 Code server runs, so install KStack there.

**On Windows, do not enter `harnessify` as the executable.** There it is a `.cmd` file, and T3 Code refuses those for a local command.

**If T3 Code cannot find `harnessify` on macOS or Linux** (common when an app is not started from a terminal), use full paths there too:

| | Executable: the output of | Arguments, one per row |
|---|---|---|
| macOS | `which node`, for example `/opt/homebrew/bin/node` | `/Users/you/kstack/dist/cli/main.js`, then `acp` |
| Linux | `which node`, for example `/usr/bin/node` | `/home/you/kstack/dist/cli/main.js`, then `acp` |

If KStack then cannot find your AI tools, start T3 Code from a terminal where `harnessify doctor` finds them.

### 4. Set what happens when you type during a build

In T3 Code open **Settings → Chat → Follow-up behavior** and choose **Queue**.

The default is *Steer*. With an agent like KStack that means: T3 Code **stops the build** and then sends your message. Nothing is lost, because KStack keeps the run and starts nothing new (reply
`continue`), but the interrupted step may have to be done again. With *Queue*, T3 Code holds your message back until KStack has finished its turn.

**What becomes of a message that waited:**

- **A plain `go` or `approve` that comes with the end of the turn starts nothing.** It counts only when it arrives at least 5 seconds after a plan, or 10 seconds after a spec, was sent whole, and as long after the
  last turn ended. Otherwise the chat says so in one line, and saying it again is enough. This is a rule about time, not a proof: see [below](#how-approval-works-and-what-it-protects-against) for what it lets through.
- **After a build it does not start a new plan.** KStack cannot know when you typed a message, only when it arrives. So once a chat has had a build, finished or not, every message that is not a reply gets the
  answer "Nothing was started" and a code of its own. If you do want a plan made from it, reply for example `new 4c1e`. This holds for every waiting message, however late it arrives, also when it starts with `new:`.
- **While KStack writes the first plan or a change of it,** a message that waited is read as a change to that plan, or as the answer to its question, and KStack makes the plan again. That is one more planning call.
- **While research and the spec are being made,** it is read as a reply to the spec: it is refused, unless it is `reject` or starts with `new:`. Those two mean what they say.

### 5. Use it

| You type | What happens |
|---|---|
| Your request, in your own words | About a minute later you see a plan: summary, assumptions, who does what, cost notes, sometimes questions |
| `go` (also `yes`, `ok go ahead`, `start`, `let's go`), a few seconds after the plan | Research and the spec, usually 15 to 20 minutes |
| `use haiku for the builder, go` | The job is changed, one line says who does what now, and research starts. No new plan is paid for |
| `no debate` or `debate`, alone or as `go without debate`, `go with debate` | The debate between AIs before the spec is skipped or held for this run. Alone it starts nothing; no new plan is paid for. After a stop, before the spec is written, the same words work, and `continue without debate` carries the run on |
| `add a --lines option, go` | What is built changes, so a new plan is made. It waits for `go` |
| `1: my answer` (one line per question), or a change in your own words | A new plan |
| `ok`, `thanks`, `looks good` and the like, also in other widely spoken languages | Nothing. KStack repeats what to type. Only when the plan has exactly one question, a bare `right`, `fine`, `sure`, `correct`, `agreed` or `yep` is taken as its answer |
| `yes` (also `yes please`), when the plan has exactly one question and it asks for a yes or a no | Nothing starts: KStack asks whether that was the answer (`1: yes`) or the go-ahead (`go`) |
| `approve` (also `yes, approve`, `approve and build`), a few seconds after the spec | The build starts, usually 30 to 60 minutes |
| `approve with risks`, or `accept 1`, `correct 2: ...` and `approve` on lines of their own | The same, when the spec has risky assumptions |
| `reject` | Nothing is built. The spec is kept |
| `rewrite`, only when KStack says that a spec cannot be approved | The spec is written again, usually with six AI calls. The research itself is kept |
| `continue` | Carries on a stopped run, or shows the spec again |
| `new: ...` | Rejects the spec that waits, or leaves a run that was stopped before its build, and asks for something else |
| Anything else once the chat has had a build | Nothing starts. KStack shows your message with a code; `new 4c1e` makes a plan from it |

Attach files to your request or to a change of the plan. With `go`, `approve` or `continue` a file would not be read, so KStack names it and starts nothing until you send the reply without it.

### Who does what

Say it in your request or in a reply: `haiku builds`, `use sonnet 5.5 for the reviewer`, `opus for planning`, `codex reviews`, `builder: haiku`. It holds **for this run only**, `continue` keeps it, and
`osa.config.json` is not written.

- The jobs are planner (it also writes the spec), builder, reviewer, researcher and cross-checker. Naming one leaves the others where they were.
- Names: `opus`, `sonnet`, `haiku`, `fable`, with or without a version; a full `gpt-...`, `o3`, `o4` or `gemini-...` name; or a tool: `claude`, `codex`, `gemini`, `opencode`, `copilot`, `kiro`.
- **The line "Who does what" is KStack's own**, made from the seats that will run. The plan's writer is told to say nothing about models.
- The words that name a job are taken out of what is built, and the plan lists what was taken out. To build a feature that speaks of models, put those words in quotes.
- Only words with a tool's or model's name next to a job word count. "The reviewer is anonymous" stays part of the request. In doubt the words stay too, and the plan says so: a numbered answer is taken
  whole, and so is `review with gemini` in the middle of "compare outputs, review with gemini, export CSV".
- One name can take two jobs: `opus for planning and review`, `opus plans and reviews`.
- A named model is tried with one tiny call before anything else starts. A name KStack does not know, a tool that is not signed in, or a model that does not answer gets one short question, and nothing starts.
- **The line is made from the seats the work will use.** While a spec waits, it lists what is left: who builds, who reviews, and who writes the build's summaries. `haiku builds` changes that; then say
  `approve`. The spec is not written again.
- Naming a job that is already done changes nothing, and the chat says so. To have it done again, send the request again starting with `new:`, naming every model you want.

## How approval works, and what it protects against

KStack stops twice. After the plan it waits for `go`, because research costs money. After the spec it waits for `approve`, because that starts the build.

**Time.** An app may hold back a message you typed before the plan or spec was on your screen, and send it the moment the turn ends. ACP gives KStack no way to tell: a prompt carries the session's id and the
content, with no message id, no time of typing and no "was queued" mark. T3 Code's code (commit `18a057ef`, read in December 2026) sends nothing more either. So a plain `go` counts only from **5 seconds**
after the whole plan was sent, and a plain `approve` from **10 seconds** after the whole spec, both also counted from the end of the last turn. After a restart the stored time decides; a record with no
time asks for the code (plan) or shows the spec again. A clock that was set back starts nothing.

**What the time rule lets through,** which the codes alone did not:

- a message you typed early that the app delivers more than a few seconds after the turn ended (a slow app, or one that was closed in between);
- another agent or tool typing `go` or `approve` into the thread **without T3 Code's mark** (see below): before, it had to read a code first.

**Codes still work.** `go 4c1e` and `approve 7f3a` count at once. A code is four characters made from the summary, risks and spec files you were shown; an old code does not fit a new spec. The chat no longer
prints them in the normal case.

**A permission button is never used for this.** ACP has permission requests, but the app may answer them without asking you, and the answer does not say who gave it. T3 Code's code
(`packages/provider-acp/src/server/clientPolicy.ts`) answers a request like KStack's this way:

| T3 Code mode | Its answer |
|---|---|
| Supervised, Auto-accept edits | Asks you |
| Auto, **Full access** (the default for new threads) | **Says yes by itself** |

With a button, a build could therefore start with nobody having read the plan. So:

- Only a chat message counts, and only when the **whole** message is one of the phrases above. "Looks good", or a spec's "yes", starts nothing; "approve, but rename it" starts nothing and says why.
- Text the app adds is removed first, and attached files and quoted text are not read as replies. T3 Code wraps the first message in its own instructions and adds a block about itself; neither can count as an
  approval or end up in your request. Words in a plan, a spec, a file or an AI tool's answer never count.
- The summary is shown complete. Nothing is left out of it, except secrets such as passwords. What was taken out is marked `[redacted: ...]`. A risk can be
  dressed up as a password, so nothing can be approved when anything that can matter was taken out of the summary, a risk or an assumption. Harmless are only short pieces in which every word is on a fixed list
  (`src/util/hidden-meaning.ts`), such as "hashed", "between" or `your-key-here`, and no line may lose more than three words. The chat then says what the mark stands for, and the spec can be approved. This checks
  words, not what they mean: a weak choice, such as the password `changeme`, can still stand behind a mark. Most sentences about passwords and tokens are fine, but not all: "password: optional" hides a word
  that matters, and two such sentences in one line can hide too many. The way out is `rewrite`: the spec is written again. That usually pays for six AI calls: the spec and its reviews, and two that check and
  sum up the research again; the research itself is kept. The new spec may say the same; then `reject`, and send the request again.
- **The quote bar.** What comes from the plan, the spec or an AI tool is shown behind a quote bar, or as a code block, with its links, pictures and formatting switched off, because it can contain text from web pages.
  KStack itself speaks only outside the bar. If text *inside* a bar tells you to approve something, do not trust it.
- If the spec files change while they wait, or before the first builder starts, nothing is built from them. KStack says so. Undo the change and reply `continue`, or reply `reject`; `continue` then writes the spec again.
- `reject` always works, whatever state the files are in.
- Every risky assumption needs a decision. A plain `approve` is refused while one is open, and names it.
- The checks of the spec and its risks are the ones the MCP tools already make; ACP calls the same functions.

**Messages no person typed.** T3 Code puts a line such as `[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]` (or "... the agent in T3 thread ... sent this
message, not the user.", or "... scheduled task ... sent this prompt, not the user typing in this chat.") and an empty line before a message that no person typed. KStack never takes `go`, `approve`,
`continue` or `rewrite` from such a message, codes included, however late it comes: it answers that this was not typed by you and asks you to type it yourself. A request from such a message still gets a plan.

**What this cannot protect against:** KStack sees text and that one line, not a person.

- The mark is T3 Code's. Another app, or a tool that writes into the chat without it, looks like you: its `go` and `approve` count.
- If T3 Code changes the wording of the line, KStack no longer recognises it. It looks for a first line that starts `[T3 Code:` and says "not the user" or "not from the user".
- A marked message can still do what spends little or nothing: ask for a plan or a change of one, name models, or say `reject` or `new: ...`, which ends a wait. The chat shows all of it before anything you
  approve.

So do not let other agents or tools write in a thread unless their messages carry the mark. T3 Code's **Plan** mode also has no effect on KStack: it always plans first, and an approval always builds.

The other rules are unchanged: the reviewer's independence (roles you name are used as named, and a weak review is reported), the token limit (`providers.maxRunTokens`), and secrets removed from everything sent to the app.

## What works

- Plan, questions, changes, approval, build, review and the final report, all in the chat.
- Progress: six stages as a checklist, and one entry per AI turn from the first plan to the final check, and per test run. The title of an entry says what the AI does now ("Writing the spec · reading
  src/a.ts"), how long it has been thinking when nothing new comes, and at the end how long it took; T3 Code shows only the title until you open the entry, which holds the last steps and the short text the AI wrote.
  When several builders work at once there is one entry per part (Part A, Part B, ...), with that part's changed files as diffs beside it, and the checklist says what each of them does. Claude Code,
  Codex, OpenCode and Antigravity tell what they do; Copilot and Kiro do not, so only the time is shown for them.
- Stop: ends the AI processes and what they started, also when the app no longer reads what KStack writes. When KStack cannot be sure that everything has ended, it says so instead of "stopped". It normally takes a second or two; KStack waits 10 seconds at most. The run is kept: reply `continue`. That also holds right
  after your approval, before the first builder has started: the build then begins from the spec you approved, and the plan, research and spec are not paid for again. If KStack had not yet recorded your
  approval, it shows the same spec and asks for `approve` once more. A build whose plan has risky assumptions needs `continue with risks`, and the chat
  says so at once.
- A stop that `continue` would only run into again: the last message says so and names what helps instead, a step to do first or a new request. Examples: a builder that failed for good, two builders whose work conflicts, AI tools changed in the settings.
- Closing the app during a build: the AI processes are stopped and the run is kept. Open the thread again and reply `continue`.
- A spec waiting for approval survives a restart, also of the computer. In rare cases (another program got the process number KStack had) the first reply then takes up to a minute longer.
- A build that finished just as KStack was closed or killed: its result is shown with your next message.
- Several chats at once in separate folders. One folder takes one run at a time, also between chats.

## What does not work

- **Steering a running build.** A message during a build either waits (*Queue*) or stops the build (*Steer*, see step 4). It never changes what is being built.
- **A message that interrupts the first plan replaces it.** In that first minute there is no run to keep yet, so the new message is taken as the request.
- **Several builders (`build.parallel`, off by default), and a stop just after the last reviewer has saved its result.** (A stop before that, during or after the repair of the joined work, is carried on.) KStack does not let a second reviewer check a project the first one has changed, so `continue` is refused and names two
  commits: where the project is now, and the merge. The chat then shows the lines that take the reviewer's own commits off the project ([see below](#when-commits-stand-in-the-way)). Run them and reply
  `continue`, and the review is done again. If the review had already passed, KStack says that instead, and the phase stays unfinished: its work is committed, tested and reviewed, but its summary, and any
  phase after it, are missing, and only a new request goes on from there.
- **If a git command of an AI tool is cut off,** it can leave the file `.git/index.lock` behind. KStack then says so and changes nothing. Delete that file when no other git command is running, and reply `continue`. The same holds
  for another file ending in `.lock` inside `.git` that git names; ending KStack by force can leave one too.
- **If the KStack process is killed by force** (Task Manager, `kill -9`, a crash), its builders and reviewers may keep running: nothing is left to stop
  them. On Mac and Linux the AI calls of the plan, the research and the spec end with it.
  `continue` works afterwards, with one exception: when a builder or reviewer had just saved commits that KStack had not noted yet, it is refused, and the chat shows the lines that take them off
  ([see below](#when-commits-stand-in-the-way)). That turn is then done again.
- **Attached files** must be inside the project folder. Pictures, sound and web links are refused. T3 Code writes the location of its own attachments into the text; KStack does not open those.
- **No model picker** in the app's menus: its seats and roles do not fit a single "model" choice. Say it in the chat ([Who does what](#who-does-what)) or set it in `osa.config.json`.
- **Token usage** appears only when every AI call in the run reported its own numbers, which today means Claude Code and Codex only. Otherwise it is left out. KStack's own estimates are never sent.
- **Old messages are not replayed.** An app that can only `load` sessions, not `resume` them, cannot reopen one.
- MCP servers offered by the app are ignored.
- The one-run-per-folder rule covers ACP chats only. A terminal or an MCP client cannot take over the run of a chat, but they can start another run in the same folder: use only one of the three there at a time.
- Changing the process level (light or full) at the approval, and accepting single files after a light build stopped at a risky one (`continue` goes on with the full process instead), and pausing after a phase, are not available in the chat.

### When commits stand in the way

The chat shows four lines to run in a terminal, one by one, with the right folder, commits and branch filled in. With several builders it is a builder's own folder, not your project, and there can be a
second builder to do the same for. They look like this:

```
git -C "the folder" status
git -C "the folder" checkout -b kept-1a2b3c4d-main
git -C "the folder" push --no-verify --receive-pack="git ..." --force-with-lease=refs/heads/main:<the last commit> . <the point before>:refs/heads/main
git -C "the folder" checkout --no-overwrite-ignore main --
```

- The first shows changes that are not committed. The second gives the commits a branch of their own. The third moves your branch back to the point before them, but only if nothing was added to it meanwhile,
  and only once the second has worked. It pushes to the folder itself (the `.`), so nothing leaves your computer. The fourth goes back to your branch.
- **None of these lines forces anything.** Changes that are not committed stay, also when you staged one version and then went on editing. If a file of yours is in the way, also one git ignores, git names it
  and leaves it alone. Copy it somewhere else, undo your change in it (delete the file if git calls it untracked), and run the last line again.
- A commit you make in between stays on the `kept-...` branch. You are on that branch until the last line has worked.
- When your folder is on no branch (a "detached HEAD"), there are three lines, and git cannot refuse the last one if you run it too early. The chat then says: keep to the order.
- While a merge or rebase of yours is not finished, KStack shows no lines and says so.
- If KStack was killed by force while it put the work of several builders together, its own merge is still open in your project. The chat then shows a line that puts it aside (`git stash push`), and one that
  brings back what you changed yourself meanwhile. The builders' work stays on their own branches, and `continue` puts it together again.
- If you commit in your project while several builders work, the chat shows the same four lines for your commits, and then one line for each branch that keeps commits of yours, also from an earlier stop, that merges it back when the build has finished.
- When a turn has to be done again and somebody else committed meanwhile, KStack stops instead of taking the branch back over that commit. `continue` does the turn again, on top of it. Some AI tools may hide KStack's mark from git; their own commits then look like
  somebody else's, and `continue` is the answer too.
- Whatever a redo takes away from your project (also changes of yours that the turn's commit took along) is first kept under `refs/kstack/kept/`, and the warnings show the line that brings it back.
- With several builders KStack puts their work together in your project, and refuses while there are changes of yours that are not committed. The chat then shows the line that puts them aside (`git stash`)
  and the one that brings them back after the build. If git cannot bring them back because the build changed the same files, it keeps them put aside, and the chat says what to do. In a project that is a
  subfolder of a larger repository only the project's own folder is put aside: changes beside it are not in the way and stay where they are.
- A folder name with `$`, a backtick or the like is quoted so that nothing in it runs. On Windows such a line works only in PowerShell; the chat says so.
- Do not use `git reset` for this: some forms of it delete changes without asking.

### When the chat says that another KStack chat works in the folder, and there is none

A claim that a crash or a restart left behind ends by itself, after half a minute at most. If the message stays, some KStack process still runs: close T3 Code and any other app that uses KStack, wait half a
minute, and open the chat again. If even that does not help, close them again and delete the folder `.osa/acp/folder` in your project. It holds nothing but these claims.

A message that names the file `.osa/run.lock` and a process number is another lock, of a build that was cut off by force. After a restart of the computer it ends by itself in most cases, sometimes after half a minute; the chat says once that it is waiting. When the message stays and no KStack runs any more, delete that file and reply `continue`. If it speaks of another computer or container of the same name, look there first.

### What happens to a builder's folder that was not used

With several builders, a stop can come before a builder has started. Its folder is then made again. The old one is deleted only when nothing but the project's own files is in it. Otherwise, also for files git
ignores, it is moved aside and stays there as `<folder>.unused-...`. A commit somebody made in it that is on no branch gets one, `kstack-unused/...`.

Two rare things can still be lost there: a change in a file that git was told not to look at (`skip-worktree`, `assume-unchanged`), and a commit on no branch when git's history of the folder (the reflog) is
switched off.

### When KStack is paused

A paused KStack (Ctrl+Z in a terminal, or text marked in a Windows console) keeps its run and its folder. Everybody else is told that it may be paused, and that you should go back to it (`fg`, or Esc on
Windows) or close it. When it wakes up, it goes on. A laptop that sleeps pauses everything, and nothing is lost.

Another computer that shares the folder cannot ask whether a process here is only paused. After 30 seconds without a sign of life it can take the run over; the paused one stops when it wakes up.

## Protocol features used

- **Version 1 only.** T3 Code offers version 2 first; KStack answers 1 and T3 Code continues with it. Version 2 is still a preview that may change in any release, so it was left out.
- **From the app:** `initialize`, `session/new`, `session/resume`, `session/close`, `session/prompt`, `session/cancel`, `$/cancel_request`.
- **To the app:** `session/update` with message text, `plan`, `tool_call` and `tool_call_update` (status, diffs, file locations). `usage` on the last reply, when known.
- **Not used:** permission requests, elicitation forms, the app's file and terminal access, modes, config options, session list and load.
- stdout carries protocol messages only. Logs go to stderr.

The code is in `src/acp/`. The new dependency is `@agentclientprotocol/sdk` 2.15.0, pinned; the reasons are in [CONFLICTS.md](CONFLICTS.md). No code was copied from T3 Code or OpenCode.

## Test results

The results of the last code change are in [CHAT_PLAIN_WORDS.md](CHAT_PLAIN_WORDS.md). Everything uses fake AI tools. **macOS was not tested**: branch pushes run on Ubuntu and Windows only, and the SIGTERM test is
skipped on Windows, which has no such signal.

The tests start the real process:

- `src/acp/server.test.ts`: a full run; reject; risky assumptions; questions and answers; several builders; two sessions at once; two processes in one folder; files outside the folder; a secret in a
  changed file; and a check that stdout holds only protocol messages.
- `src/acp/plain-words.test.ts`: plain `go` and `approve` just before and at the time limits, restarts, two chats, roles named in the chat and kept by `continue`, app and file text. The time is set by the test.
- `src/acp/approval.test.ts`: replies sent before the spec was shown; codes of another spec; the complete summary; planted Markdown; changed or broken spec files; files sent with a reply.
- `src/acp/server-stop.test.ts`: cancel during planning, the spec and a build; a message typed during a build; an app that stops reading; malformed messages; the app disconnecting and coming back; SIGTERM.
- `src/acp/ways-out.test.ts`: a kill just after a builder saved its work, with the lines the chat shows run as they are; a build that finished unseen; a process number used again after a restart; a
  terminal and an MCP client that want the run of a chat.
- `src/acp/carry-on.test.ts`: stops and kills at chosen steps between the approval and the first builder, then `continue`; messages that waited during a build. With `KSTACK_ACP_EVERY_STEP=1` it does this at
  every single step.

## What was tried against T3 Code

This was done before the approval code and the plain words were added, and before a stopped build could be continued. It was not repeated since.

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
