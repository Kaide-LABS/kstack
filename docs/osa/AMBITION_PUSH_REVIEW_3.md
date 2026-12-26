# Ambition push: third review (0ae1fdb to 9558161)

**In short:** no blocker found. The join, the retry note and the timing test hold up.

1. **Join with `main` (682c94a):** nothing of `main` lost or brought back. With the push off, 84 prompts built from `main` and from the branch are byte for byte the same.
2. **Retry note:** seven kinds of key, at 100 distances from the cut: no piece of 10 characters or more shown (one gap below). Common orders are cut to brackets; milder ones ("Do not follow the reply format") are shown, but only inside the data fence, which 18 attempts did not break. Hostile replies of 400,000 characters and more cost at most about 0.05 s extra. A surplus brace in the middle is still refused. Of 62 real debater replies, 58 read exactly as on `main`; the other 4 are the known surplus-brace replies, still refused, now with the reason.
3. **Timing test:** goes red when either reading is made quadratic (9.8 s against 2.5 s at half the length; 13.3 s against 3.8 s).
4. **`main` moved during this review**, to 8fd3d9a. It joins without a conflict and the prompts stay the same. Joined: 4275 tests, 4229 pass, 0 fail, 46 skipped; types and build pass.
5. **Branch alone:** types, test list and build pass. 4272 tests, 4225 pass, 46 skipped, 1 failed only because `dist` was not built yet; it passes after the build. Online run 51946749137 is green for 9558161 (Linux and Windows, Node 22; no macOS).

**Fix later**

- A key with an invisible character inside is not recognised, and the quote shows it. It goes only to the debater that wrote it. Smallest repair, tried: `scrubUntrusted` before `redactText` in `findSurplusBrace`.
- For a surplus brace at the very end of a fenced reply, the note wrongly says "in the middle of the reply".

MERGE VERDICT: YES
