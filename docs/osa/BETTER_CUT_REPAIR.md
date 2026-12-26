# Repair of the better cut (2026-12-26, branch `feat/better-cut`, code `dd3b887`)

Answers `BETTER_CUT_REVIEW.md` (branch `review/better-cut`). `main` at `ebdd51a` is joined in. Fake AI tools only, no paid call.

**Repaired**
1. **Private paths and control characters in a plan's reason.** Colour codes and invisible characters are removed. A reason with a path that can lie outside the project (`~`, drive letter, network path, `file://`, `$HOME`, `%USERPROFILE%`, `../`, or a path from the root other than `/api/`, `/v1/`) is not quoted: only the named file or function is shown, or nothing. The review's patch missed a colour code just before a path and most folders outside its fixed list.
2. **Ordinary names count:** `SessionStore`, `RunLoop`, `.gitignore`, `Gemfile`; `xValue` still does (the patch would have lost it). `.NET`, `TypeScript` and the like do not.
3. **The three wordings** of the review are in the planner's text.
4. **ACP end report:** the sentence that quotes the plan stays whole when the reason names `osa_build`.
5. **The red Windows test.** The log shows that `continue` went on although a part set up before the kill had not been cleared away; the clearing swallowed every error. Runs 51794822816 and 51800490777 show the same, for one part or both. Now a failed step is tried again (6 tries, about 6 s; a try over 10 s is not repeated). If it still fails, KStack says which part and why, and builds nothing, so no builder is paid for. The test itself is unchanged.
6. The paid trial in `BETTER_CUT.md` is marked as dropped by the owner.

**How it was shown.** Nine tests fail with the old code and pass now (paths, names, wording, `osa_build`, a part branch that git will not delete, in the real ACP app too). Two more cover a folder or a lock held for a moment (not shown to fail on the old code). Twelve hostile reasons of 400,000 characters: under 0.1 s each. Types pass. Full suite in two halves side by side: 4297 tests, 0 failed, 46 skipped.

**Online:** run 51960037398 on `dd3b887` is **green**: Ubuntu, all three Windows groups and the test manifest. The kill test with several builders passed.

**Not solved**
- **Why Windows could not clear the part is not proven.** The log does not say which step failed. The reviewer's guess (the folder still held) fits less well than a part lock whose process number Windows had given to another program. One green run does not show the fault is gone; if it returns, the reply now names the reason.
- A path is recognised by its shape. A client's name written as plain words, or a relative folder such as `clients/acme/`, is still shown.
- Nobody has shown that a real model cuts better with these words.
