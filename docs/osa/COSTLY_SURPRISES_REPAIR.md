# Repair of the two costly surprises (branch `fix/costly-surprises`, 26 December 2026)

Fake AI tools only. Follows `COSTLY_SURPRISES_REVIEW.md` (on `review/costly-surprises`). main `ebdd51a` is joined.

## Repaired

1. **An older run with models per tool, or without `role-settings.json`, goes on** with the builder's and reviewer's own models. It is still refused when the record does not fit any way of seating them.
2. **The planner's model is gone while the spec is written** (also at the architecture decision that follows): the run can now be carried on, as the message says. No research topic is read again. After such a stop before a build, the chat says "carry this run on", not "build".
3. **Doubles** (`Node`, `node `) are taken out before the research limit is counted, also when a stopped research is carried on. One old test expected a target named twice to count twice; it now expects once.
4. **"model 'User' not found"** from a project no longer hides a usage limit or a missing sign-in: sign-in, network and limits are checked first.

## How it was shown

- New tests; 7 fail on `75d8c12`, as does the changed old test. (a): builds stopped in each builder turn and the review, then made into the old record; one guard for the refusal (passes on both). (b): through the real `acp` command, and `harnessify resume` in a terminal. MCP is the same functions the chat calls; it was not played on its own.
- Also, not kept as a test: runs made by the code from before the branch (`682c94a`), stopped in each of the three turns, finished on the right models.
- Types pass. Full suite in 4 parts side by side: 4,299 tests, 4,252 passed, 46 skipped, 1 failed because nothing was built (`dist/`); it passed after `npm run build`.
- Online: [run 51959345875](https://github.com/Kaide-LABS/kstack/actions/runs/51959345875) on commit `a3ab4ee` is green on Ubuntu and Windows (Node 22; the fast tests and those the change touches). macOS and Node 24 did not run: they run only for a pull request or `main`.

## Not solved

- A model that really is gone is now read as a sign-in, network or limit failure if the same output also holds such words, for example a tool that repeats the task ("add rate limiting") in its error output. With `providers.fallback: "auto"`, a backup tool could then take the turn. Not tried with real tools.
- A chat or MCP run stopped this way is carried on there; `harnessify resume` in a terminal does not take it up (read in the code, not tried).
- The rest of "Fix later" in the review, and the join with `fix/first-real-run`, are untouched.
