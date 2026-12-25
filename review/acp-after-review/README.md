# Scripts of the review of `fix/acp-after-review`

Run them from the root of the repository with Node 22.18 or newer, after `npm ci`. They use the branch's own fake AI tools: no model, no network, no cost. All secrets in them are made up. They write only to the system's temp folder, unless noted. The random person and the random stops are the scripts `01-monkey.ts` and `02-random-stops.ts` of branch `review/acp-3`, run with other seeds.

| Script | What it tries |
|---|---|
| `01-redactor.ts <main checkout> <branch checkout>` | About 500,000 texts with made-up secrets: where does the branch hide less than `main`? |
| `02-git-lines.ts` | The `git reset --keep` and `git stash` lines, run as they are, in many states of a person's folder |
| `03-slow-ps.ts <checkout>` | Stopping an AI call when the system's process list is slow, hangs or fails |
| `04-ways-out.ts [case]` | Whole chats, each followed by what the chat says to do |
| `05-folder-claim.ts [case]` | The claim on a folder with real processes. The case `disks` needs root on Linux: it mounts a small disk in a temp folder. |
| `06-words.ts <main checkout>` | Polite words, real changes, and ordinary sentences of a spec |
| `07-unused-folders.ts` | Can clearing a builder's unused folder lose something? |
| `08-stop-slow-ps.ts` | The whole chat: Stop while the spec is written and `ps` takes 3 seconds |
| `09-ordinary-spec.ts` | Ordinary risks that speak of tokens: is there an approval code? |
| `10-damage.mjs <checkout> <shard> <shards>` | Damages the code in 23 small ways and sees whether the tests notice. **It changes files in the checkout it is given**, and puts them back. |
| `11-finished-once.ts <seed> <runs>` | Is a finished build announced exactly once after a kill? |
| `12-paused-chat.ts` | A paused chat, and a second one that takes the folder |

To run 08 or 09 on `main`, copy this folder into a checkout of it.
