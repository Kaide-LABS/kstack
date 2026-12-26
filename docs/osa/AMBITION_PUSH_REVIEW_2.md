# Ambition push: second review (repair of the prompt)

**In short:** the repair itself works, but the branch cannot be merged as it is. `main` (682c94a) has since repaired the same prompt fault its own way (e471bb9), and the two clash. The clash is easy to settle.

## Blocker

**1. Joining `main` stops with conflicts** in `src/osa/spec-discussion-prompts.ts`, `spec-discussion-push-text.ts` and `spec-discussion-push.test.ts`.
Simplest repair: merge `main` into the branch and keep the branch's version of those three files (on the branch: `git merge origin/main`, then `git checkout --ours` on them). Only e471bb9 touched them on `main`, so nothing else is lost. Keep `main`'s `spec-discussion-push-off.test.ts`.
Tried in a throwaway folder: 4266 tests, 4220 pass, 0 fail, 46 skipped; typecheck, build, test list and boundary check ran cleanly.

## The checks (on that joined code)

1. **Push off:** `main`'s test that holds a fingerprint of the debater prompts passes, so they are byte for byte as on `main`; the writer's prompt is not touched. **Push on:** the format counts 12 fields, names each new one once, and all three example proposals show them. A reply with them is accepted; one without is asked for once more, then accepted without them, as before.
2. **Nothing else in behaviour** differs. What the branch adds over `main` in the product: the example now shows the six fields as `<...>` placeholders instead of leaving them out. In the test files I searched for personal paths, email addresses, tokens and keys and found none (only made-up example addresses). Nothing loads them and the package does not ship them.
3. **The two ended discussions:** the reply is refused in `extractJsonObject` (`src/osa/intake.ts`, from line 361) and, after the second refusal, the debater is dropped in `spec-discussion.ts` (lines 324–347); the defend step is the same with the push off, so it happens there too. All four refused replies had exactly one `}` too many in the middle, so the smallest safe repair is to keep the reader strict and have the retry note say that a surplus closing brace ended the object early, quoting the text at that place.
4. Covered above. The branch alone, without `main`, was not re-run.

## Fix later

- `AMBITION_PUSH_TEST.md` should say that `main` already had a repair and this one replaces it; the test ran with this branch's prompt, not `main`'s.
- It also says a debater sent "more than one block of data"; in fact each reply was one block broken by a stray brace.
- The test files are about 1 MB, and the specs are stored twice (`spec.md` and `07-spec.txt`, about 120 KB each set). Drop one set.

MERGE VERDICT: NO
