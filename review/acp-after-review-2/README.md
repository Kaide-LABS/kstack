# Scripts of the second review of `fix/acp-after-review`

Run them from the root of the repository with Node 22.18 or newer, after `npm ci`. They use the branch's own fake AI tools: no model, no cost. All secrets are made up. Make sure that no real AI tool is on the PATH. To try `main`, copy this folder into a checkout of it.

| Script | What it tries |
|---|---|
| `01-approval-words.ts <main>` | 73 ordinary and 50 hostile sentences: which get an approval code, here and on `main`? |
| `02-hidden-approval.ts` | Whole chats: is something built whose meaning was hidden? |
| `03-rewrite.ts [case]` | What `rewrite` pays for, the fresh yes, old codes, stops, restarts |
| `04-terminal.py <branch> <main>` | Real terminals on Linux and Mac: Ctrl+C, Ctrl+Z, closed terminal, kills, no terminal, a sign-in question |
| `05-watcher.sh <branch> <main> [part]` | The watcher shell: cost, no `/bin/sh`, no free file handles, a process number used again. Linux, root |
| `06-git-lines.ts <shell> [part/parts]` | The shown git lines in 25 states of a folder and 13 orders; `sh`, `cmd`, `powershell`, `pwsh` |
| `07-stash-lines.ts <shell>` | The stash lines around a build |
| `08-monkey.ts`, `09-random-stops.ts`, `10-finished-once.ts` | The scripts of the earlier reviews, adapted to the new wording |
| `11-git-lock.ts <checkout> [tries]` | How often a stop leaves a `.lock` file of git |
| `12-damage.mjs <scratch checkout> <shard> <shards>` | 36 small damages. **It changes files in the checkout it is given**, and puts them back |
| `13-public-texts.ts <main> <folder>` | Downloaded public texts: which lines take the code away? |
| `14-redactor.ts <main> [folder] [seconds]` | Random texts: does the redactor show anything that `main` hides? |
| `15-lock-chat.ts` | What the chat says about a left-over lock file |

`stand.ts` and `kit.ts` are helpers.
