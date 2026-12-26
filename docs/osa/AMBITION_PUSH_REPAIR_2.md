# Ambition push: second repair

**In short:** the branch is joined with `main`, a surplus closing brace is now explained to the debater, and the slow-machine test is steadier. All tests pass here and online on Linux and Windows. **macOS did not run online** (see limits). No real model was called.

**Branch:** `fix/ambition-push`, not `feat/ambition-push`. The review gives no branch name, but the commit it reviewed (0ae1fdb) is the tip of `fix/ambition-push`; `feat/ambition-push` is older and already in `main`.

## What was joined

`main` at 682c94a, as the review tried it: this branch's version of the three conflicting files, and `main`'s `spec-discussion-push-off.test.ts`. In `src`, the merge differs from `main` in those three files only. With the push off, the debater prompts built from `main` and from this branch were compared as text: byte for byte the same.

## Before and after

| | Before | After |
|---|---|---|
| Debater's reply with one `}` too many | Refused; the retry note only said "more than one JSON value" | Still refused; the note says a surplus closing brace ended the object early, and quotes the place |
| Slow reading of a hostile text (over 8 s) | Each length timed once | Each length timed three times, best time counts; limit still 2.5 |
| `AMBITION_PUSH_TEST.md` | Two wrong or incomplete sentences | Corrected |
| Specs of the test | Stored twice | `spec.md` dropped, the raw reply `07-spec.txt` kept; `PAIRS.md` and `KEY.md` untouched |

**The quote** is at most 80 characters up to the brace and 60 after it. It is fenced as data, keys are redacted, and if its words read as an order only the brackets are shown. It goes into the retry note only, not into the run's files. The cause is named only if leaving out the surplus braces (at most five) makes the reply valid JSON. The four refused replies of the real test, shortened, are test cases. The new note appears with the push off too, because the fault does as well.

## Blank lines: the time grows in step with the length

Best of three, both readings together, on this machine:

| Blank lines | 50,000 | 100,000 | 200,000 | 400,000 | 800,000 |
|---|---|---|---|---|---|
| Milliseconds | 301 | 600 | 1226 | 2524 | 3209 |

Doubling the length doubles the time (2.0 to 2.1 times). The last value is lower because the guard reads only the first 500,000 characters. So there was no pattern to repair, and the guard is unchanged.

## Tests

- Here: 4272 tests, 4226 pass, 0 fail, 46 skipped. Types, build, test list and boundary check pass.
- Online (run 51946749137, commit 9558161): green at the first try on Linux and Windows, Node 22.

## Known limits

- The online run for a branch covers the fast tests and the affected slow ones, on Linux and Windows with Node 22. macOS, Node 24 and the full suite online run only for a pull request or on `main`, and this job was to open neither.
- Whether a real model repairs its reply after the new note is not known. A second refusal still drops the debater.
- The check for orders in the quote knows patterns, not meaning; the fence and the short length are the other guards.
- `spec.md` also held the final list of assumptions, put together by code. It is now only in the git history.
