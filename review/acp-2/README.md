# Scripts behind docs/osa/ACP_REVIEW_2.md

All use the branch's own fake AI tools: no model, no paid API. Run from the repository root after `npm ci`, with Node 22.18 or newer, on Linux.
Each prints its results; none of them asserts. A case name after `01`, `02` or `10` runs only that case.

| Script | What it tries |
|---|---|
| `01-approval.ts` | Codes that are early, old, partial, quoted, of another chat; changed files; a stop right after the approval; the printed example copied as it is |
| `02-typing.ts` | Stop and typing in every phase, with one and several builders; the 3-second rule |
| `03-quote.ts <packages> [words]` | About 150,000 random texts through Markdown renderers; hidden characters; a planted key marker. First install the packages named in the file in a folder outside the repository |
| `04-writer.ts` | The background writer for Windows, taken from `server.ts` and run on Linux with a pipe that blocks |
| `05-no-reader.ts` | An app that stops reading: memory, Stop, lost or doubled messages |
| `06-early-stop.ts <ms ...>` | A stop some milliseconds after the approval, then `continue` |
| `07-window.ts <folder or ->` | How long the dangerous moment after the approval lasts in a project of some size, and what a stop in it does |
| `08-ac16-coverage.ts` | Which changed lines the test that failed once on Windows really runs |
| `09-ac16-disturb.mjs` | Writes a copy of that test which reproduces the failure (scratch copy only) |
| `10-exits.ts` | `reject` and `new:` with damaged files; files sent with replies |
| `11-t3-math.ts <words>` | T3 Code's own renderer with "Render math" on. `<words>` is the unpacked `apps/web/deps/pierre-words-*.tgz` of T3 Code |
