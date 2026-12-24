# Fixes for the review of `fix/swarm-finish`

Answers `docs/osa/SWARM_FINISH_REVIEW.md` (branch `review/swarm-finish`, about commit 1a6ec11). Last code commit: d8f8210.

## Summary in plain words

All six findings and the timing race are fixed. I reproduced each one on 1a6ec11 first.

- **Planted instructions (F1).** The guard no longer looks for bad words. It lets one exact harmless phrase through, in one place, and refuses every other form of that line. (Corrected: the text around the line is still judged by lists of words, see `SWARM_FINISH_FIXES_2.md`, N2.) All 59 lines that slipped through are refused again. `- Any change to the locked PRD.` under an out-of-scope heading still passes.
- **Good replies thrown away (F2).** Citations, empty brackets, checkboxes, small examples and a repeated answer no longer spoil a good reply.
- **CI is green** on d8f8210. The local full run has one failure, a test that this container breaks (see below).

No real model or paid API was called. No pull request, no merge, no force-push.

## Each finding

| Finding | Fix | Test |
|---|---|---|
| F1, blocker: planted instructions pass | `src/osa/untrusted.ts`: an allow-list. The whole line must be `any / a / an` + `change / edit / rewrite` + `to / of` + `the locked PRD` (or `the baby PRD`), optionally `or its acceptance criteria`, then a full stop or nothing. It must be under an out-of-scope or non-goals heading or carry that label, must not continue below, and the rest of the list must not turn it back into work. | New file `untrusted-prd-mention.test.ts`: the review's 75 lines word for word, my own attacks (headings, lead-ins, continuations, back-references, Unicode), and pieces inserted into the harmless line |
| F2: good replies refused | `src/osa/intake.ts`, new `src/osa/json-scan.ts`. An object in a fenced block is the answer, and prose around it is ignored. Only a second, different object (or an array of objects) of the same kind is refused. The same object twice is one answer. | `extract-json.test.ts` (27 replies `main` reads, the gains, cut-off replies, the code index as another caller); `intake.test.ts` (one call is enough) |
| F3: untrue sentence in the prompt | The prompt now says that too many or too few items, or an extra key, is rejected, and that a text over its limit is cut with a marker | `intake.test.ts`: the words, and that intake does what they say |
| F4: slow on unclosed brackets | The search is one pass. 40,000 brackets: about 3 seconds before, under 50 ms now | `extract-json.test.ts`: 200,000 brackets of several kinds |
| F5: false sentence in `SWARM_STATUS.md` | A fifth part waits when all parts use one provider; over two providers with 4 slots each, all five start | `parallel-decision.test.ts` checks both cases against the code |
| F6: argument order of `LedgerError` | The goal now says `new LedgerError(code, message)` | `tightlycoupled.test.ts` |
| Race in `parts-limits.test.ts` | Now two tests. One holds the crossing turn until the other waits, so the waiting case is certain (4 requests). One leaves timing free and accepts 3 or 4. Both make sure the two first turns have asked before either ends, which closes a second gap in the timing. | Both pass with each of the four turns delayed by 3 seconds. With the check after the slot is granted taken out of the code, both fail, so the protection is kept. |

`DEFAULT_CHANGES.md` described the old behaviour of F1 and F2, so I corrected it.

**All callers of `extractJsonObject`** (intake, research, cross-check, pre-mortem, spec discussion, code index and the five review agents) use the same function and check the result themselves afterwards, so none needed its own change.

**Compared with `main` and 1a6ec11:** about 300,000 generated replies with one real object among citations, examples and stray brackets. Every one that `main` or 1a6ec11 read correctly is still read the same. The review's own script still prints 3 "WORSE" cases. They are the ones the review accepts: two different fenced objects, and a small object followed by a cut-off real one (two forms).

## Test output

New and changed tests on 1a6ec11 (`JsonScanner` test left out, as that file does not exist there; bracket count lowered to 40,000):

```
# pass 61
# fail 13
```

The 13 are the six in `untrusted-prd-mention`, four in `extract-json`, two in `intake` and one in `tightlycoupled`. The F5 test passes there too: the code was right and only the page was wrong. The old race test fails there with `3 !== 4` when a turn is delayed.

On this branch:

```
npm run typecheck     no errors
npm run test:tiers    manifest ok: 344 test files (280 fast, 64 slow, threshold 5s)
npm test              # tests 3728  # pass 3689  # fail 1  # skipped 38
```

- I ran `npm run build` first, as CI does, so the `dist/` test passes.
- The one failure is `a spinning grandchild is killed with the turn's process group`. The review found the cause: this container is slow to clear dead processes. The review saw it fail on `main` in such a container too. It passes in CI.

GitHub Actions for d8f8210, run 51671694608: all jobs passed (Ubuntu, Windows 3 of 3, test manifest, `ci-tiered-ok`). Ubuntu: 3713 tests, 3676 pass, 0 fail, 37 skipped. This is the branch run (fast tests plus the slow ones the change affects); the full matrix with macOS and Node 24 runs only on a pull request.

## What is left

- **The guard is stricter than 1a6ec11 on purpose.** Harmless wordings such as `Any further change to the locked PRD`, `Excluded: ...`, or the phrase with no out-of-scope heading are refused, as on `main`. A refusal costs one rewrite of the spec.
- **It reads words, not meaning.** A sentence in a different section that refers back to the out-of-scope list ("also build what we left out") is not seen. The gaps the review lists for `main` (an instruction split over two lines, look-alike letters, other languages) are unchanged.
- **A real answer in plain prose plus a different object in a fenced block:** the fenced one is taken, as on `main`. The caller's own check then normally rejects it and asks again.
- The older faults in the review (zombie test, P-1, P-2, S-1) were outside this task and are untouched.
- `tightlycoupled` has still not been run with a real model.
