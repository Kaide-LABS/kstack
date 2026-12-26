# Review of the repairs after the first real build

Reviewed: `fix/first-real-run` at `6bd4ca9`. Builds were played through the real `acp` process with fake AI tools; repairs were tried in a throwaway copy.

## Blockers

1. **The last message tells the person to run things that are not commands. CONFIRMED.** A web app's README with `npm install`, `npm start` and a folder tree gives: "To try it ... run `my-app/`". Of 15 ordinary READMEs, 6 gave no command at all (`GET /todos`, `4`) and 7 one that lacks a needed step or only starts tests. Cause: `exampleOf` skips install lines, then takes any unlabelled block. Repair tried: only a block's first command, only from a known program, never a test; else "README.md says how". All 15 are then right or silent.
2. **A test program that is not installed is called failing tests, and the build stops. CONFIRMED** with pytest (the spec may name it; Python does not bring it), `go`, and `node --test tests/`, which Node 22 cannot run. `continue` runs the same command again. Before this branch the pytest project was finished and called unverified. Cause: "No module named pytest" counts as failed, and "could not start" stops the build. Repair tried: for a command the spec named, say "not installed, cannot say"; refuse a bare folder. All three then finish with a true message.
3. **A passing Python suite is called failed. CONFIRMED** with real unittest: `OK (expected failures=1)`, exit code 0, stops the build. Cause: `failures=` also matches there. Repair tried: `(?<!expected )failures=`; the build passes.
4. **A serious proven problem is set aside because of a word in its command. CONFIRMED.** "An ordinary 300 MB log makes the program crash", marked critical and ordinary but shown with `ulimit -v`, is not repaired; the summary calls it "unlikely or harmless", the chat is silent. `9>&-` and `/dev/full` do the same. Cause: `EXOTIC_SETUP` in `weigh` overrules the AI's answer. Repair tried: use it only without a stated likelihood and below high severity, and not for `9>&-`. The fix stage starts.
5. **"Its tests passed" when 9 of 10 were skipped. CONFIRMED.** Chat and summary never mention it. Cause: the skipped count is thrown away. Repair tried: keep it and say "The tests that ran passed ... 9 test(s) were skipped". I decided that this blocks, because the message is all such a person reads.

All repairs together: types clean; `# tests 1063 # pass 1053 # fail 0 # skipped 10`; `# tests 348 # pass 347 # fail 1` (it needs a compiled build, and passed after one).

## Fix later

- After a stopped build, changing command and `source` in `.osa/runs/<id>/test-command.json` makes `continue` run an unseen command. Needs a deliberate change: unlikely. Repair tried, works: once the spec named a command, run no other.
- No test protects the check of the saved command (see damages).
- A broken acceptance criterion marked unusual (medium), exotic or accepted reaches only the summary. Possible.
- Needless "cannot say": jasmine, ava, playwright, gradle, pytest subtests, a spec command in a code fence. Likely with those.
- Go tests whose sub-tests are all skipped count as passed. Rare.
- 200,000 blank lines of test output block KStack for 3 minutes. Rare.
- `main` is 39 commits ahead; a trial merge conflicts in 6 files, so the joined result needs its own check.

## Checked

- Full suite in four parts: `# tests 934 # pass 928 # fail 0 # skipped 6`; `# tests 1174 # pass 1173 # fail 0 # skipped 1`; `# tests 1072 # pass 1068 # fail 0 # skipped 4`; `# tests 981 # pass 947 # fail 0 # skipped 34`. Types and build clean.
- Test command: 65 hostile lines, none taken; 21 changes at the gate, by a builder or after a stop: 2 ran (first point of "Fix later").
- 29 test outputs; 24 findings of my own, 9 weighed lighter than expected.
- Keys: 36 made-up kinds, 15 places, 20 wrappings. None in an ordinary reply is lost. Lost: a bare commit-like id (intended), a key in a tool's own signature field, under a doubled JSON name, or glued to a drive path.
- Messages of finished, stopped, refused and half-tested builds: clear, and true apart from the blockers.
- Damages: "exit 0 is a pass" noticed (4 red); "data loss is not special" noticed (1 red); no check of the saved command NOT noticed (167 green, and no test file names it).
- Online: `93626c4`, the last code commit, all green. The run of `6bd4ca9` (adds only the report) was cancelled: no result.

## Not checked

Real AI tools; Windows and macOS by hand; real runs of pytest, go, cargo, jest and other runners missing here; GitHub Actions as test runner; the result of joining with `main`.

MERGE VERDICT: NO
