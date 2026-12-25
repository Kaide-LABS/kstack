# Scripts of the review of `fix/status-and-settings`

Fake AI tools and made-up secrets only. Run them with a PATH on which no real AI tool can be found. `<repo>` is a checkout with `node_modules`.

| Script | Question |
|---|---|
| `01-guard-time.ts` | How long does the guard take on hostile text? |
| `02-fetch-corpus.py`, `03-ordinary-text.ts`, `05-wrapped-text.ts`, `06-ordinary-specs.ts` | How much ordinary text is newly refused? |
| `04-disguised-orders.ts` | 108 orders in disguise |
| `07-settings.ts` | 46 ways to name a program or an address in a project |
| `08-cbm-write-config.ts`, `15-write-config-user.ts` | What `--write-config` does to the two files; read-only files, a full disk |
| `09-locks.ts`, `17-uptime.ts` | The old lock under every kind of holder, and races |
| `10-ctrl-z.ts`, `20-ctrl-z-first-run.ts`, `13-paused.ts` | A build stopped with Ctrl+Z |
| `11-stages.ts`, `14-elsewhere.ts`, `18-chat-elsewhere.ts` | What is said in every stage, and does the advice work? |
| `12-two-machines.sh`, `machine.ts` | Two computers of the same name and one folder (needs root on Linux) |
| `16-damage.mjs` | 33 small damages |
| `19-finished-once.ts` | Is a finished build told exactly once? |

`kit.ts`, `kit2.ts`, `field.ts`, `worker.ts` and `chat-kit.ts` are helpers from earlier reviews. The scripts that use them take the checkout from `ROOT` (default: this one).
