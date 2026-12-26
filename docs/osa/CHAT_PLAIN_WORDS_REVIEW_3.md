# Third review: plain words and models by chat

**No blocker.** The fault found last time is gone: a builder or reviewer you name while the spec waits now holds for both builder turns. What the chat says about who builds and reviews matched what ran, every time.

Reviewed: `feat/chat-plain-words` at `4c3a267` (code `3d74281`). Real `harnessify acp` process, fake AI tools only. No product code changed.

## Checked, all passed

- **Names, through the chat:** 70 cases: at the plan, with `go`, at the spec, before `go` or at the spec then stop and `continue`, after a restart, after `reject`; with two tools, one tool, and tools picked by KStack. Also two names one after the other, and a planner or researcher alone. The turns that ran matched the last "Who does what" line.
- **The line with nothing named:** also right with a light run, and with other configs (seats swapped, role pins, one tool with two models, a builder model).
- **Older saved runs** (made with the code before the repair, then carried on with the new code): three waiting at the spec and five stopped mid-build all finished. A turn already done stayed as it was.
- **Approval:** `approve` and `continue` sent with T3 Code's "not typed" mark built nothing. On a spec that cannot be approved, names with `approve` or `approve with risks` built nothing.
- **New tests on the old code** (`84ef7cc`): 12 of 42 fail (the 10 new ones and the 2 changed assertions); on the new code they pass.
- **Types and build:** pass. Boundary: 0 violations. Test manifest: ok.
- **Full suite:** 4242 tests, 4196 pass, 0 fail, 46 skipped.
- **Online:** run 51932143150 on `3d74281`: success (Ubuntu, Windows; the branch tier, not the full suite).
- **Joining:** `origin/main` (`b1c4299`) is already in the branch. `origin/fix/after-join` (`dc09058`) merges without conflict in a throwaway folder; types, build, and 313 tests (`src/verify`, the two chat files, roles) pass there.

## Fix later

- At the plan, a two-word reply such as `nobody reviews` or `admin reviews`, meant as a change, is asked about as an unknown name. Nothing is paid for, and putting it in quotes works as KStack says.
- A build that had begun under the faulty code of this branch keeps its first, wrongly seated turn when carried on. Only test runs of this unmerged branch can be in that state.
- Still open from before: "A journal. Haiku reviews. Weekly digest." takes a reviewer out of the request (the plan says so).
- By design, worth knowing: naming only a planner while the spec waits also moves the first builder turn to the builder (the line shows it). A message marked as not typed can still change who builds, `reject`, or start `new:`.

## Not checked

Real models, T3 Code itself, macOS, Windows by hand, builds that really ran parts in parallel, a light run that turns full part-way, the online run for the report-only commit `4c3a267` (still queued).

MERGE VERDICT: YES
