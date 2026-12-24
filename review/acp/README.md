# Scripts behind docs/osa/ACP_REVIEW.md

All use the branch's own fake AI tools: no model, no paid API, no network. Run from the repository root after `npm ci`, with Node 22.18 or newer, on Linux
(some read `/proc`). Each prints its results; none of them asserts.

| Script | What it tries |
|---|---|
| `01-approval.ts` | Texts, blocks, chats, restarts and changed specs that must not start a build |
| `02-approval-early.ts` | An approval that was queued before the spec was shown; text removed from what is approved |
| `03-ownership.ts [case ...]` | Terminal, MCP and ACP on one folder or run. `[main]` cases use no ACP code |
| `04-processes.ts [case ...]` | Cancel, close, SIGTERM, SIGKILL, a client that stops reading |
| `05-protocol.ts` | Raw protocol input: versions, ids, batches, bad and very large messages |
| `06-safety.ts` | Planted Markdown, attachments, secrets |
| `07-shared-code.ts [other src]` | The changed process kill; give the `src` of a `main` checkout to compare |
| `08-typing-during-build.ts` | What T3 Code's default setting does to a build when the person types a message |
| `09-changed-spec-exit.ts` | Whether a person can get out after a spec file changed |

`kit.ts`, `peer.ts` (a second KStack process, terminal or MCP) and `cases.ts` are helpers.
