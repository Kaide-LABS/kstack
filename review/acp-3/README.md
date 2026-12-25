# Scripts of the third review of `feat/acp`

Run them from the root of the repository with Node 22.18 or newer, after `npm ci`. They use the branch's own fake AI tools: no model, no network, no cost. They write only to the system's temp folder, unless noted.

| Script | What it tries |
|---|---|
| `01-monkey.ts <seed> <runs>` | A random person: right, wrong and old codes, remarks, stops, forced kills and restarts, in one or two chats. After every message it checks what was really paid for and built. |
| `02-random-stops.ts <one\|risky\|parts> <seed> <runs> [longest wait]` | Stops and forced kills at random moments from the approval to the end of the build |
| `03-ways-out.ts [case]` | Single situations, each followed by what KStack or `ACP.md` tells the person to do |
| `04-unstarted.ts` | Can clearing parts that never started delete a person's own files? |
| `05-ps.ts <checkout>` | Does a Stop work when the system's `ps` fails or hangs? Run it on `main` too. |
| `06-damage.mjs <checkout> <shard> <shards>` | Damages the code in 29 small ways and sees whether the tests notice. **It changes files in the checkout it is given**, and puts them back. |
| `07-spec-bytes.ts [bytes\|corrections\|research]` | Is the approved spec the one that is built? Are corrections kept? Stops during research |
| `08-words.ts` | What hostile text looks like, and which replies count |
| `09-compare-main.ts <checkout>` | The MCP way step by step, to compare `main` and the branch with `diff` |
| `10-lock-race.ts` | Two processes at the same leftover lock at the same moment |
