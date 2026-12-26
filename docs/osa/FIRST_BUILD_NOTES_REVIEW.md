# Review of the first-build repairs

26 December 2026. Reviewed: `fix/first-build-notes` (code `970cc72`) against `main` `a1b6a6e`, which has not moved. **Verdict: as it was, no. With the repairs on `review/first-build-notes`, yes.** Only stand-in AI programs ran.

**Blockers, all repaired, each with a test that fails without the repair**
1. **Passwords made of words got through.** Beside `password`, `api key`, `| token |` and the like, a password such as four words and a number (32 to 39 characters) was taken for the name of a function. It is hidden again when such a word stands near it.
2. **Names of keys were not looked at.** `access_token = output_total` or `token: inputOutput` got through, because the value is made of counting words. Now only names of counts let such a value through.
3. **A cut-off line hid the next secret from the redactor.** The new rule for JSON inside JSON ran on over the next `password="..."`. The rule of `main` now runs beside it, unchanged.
4. **"`continue` cannot help here" was wrong for three stops** where the two builders' work was merged but not yet recorded. I played one through: `continue` finishes the build. It was also wrong after a full disk or a file in use. A folder or file that is gone can be put back, and the chat now says so.
5. **`new:` left work behind without a word.** The chat now says that the two builders' unfinished work is not in the project and that a new build does not begin with it.
6. **The summary dropped real warnings** that begin with "Nothing" or "None" ("Nothing was tested on a phone."). In a carried-on run it also listed the "Review:" line as uncertain.

**My own sets** (written before I read the rules)

| | `main` | Branch as it was | Now |
|---|---|---|---|
| Secrets of many shapes hidden (of 235) | 160 | 164, 2 lost | 166, none lost |
| Long passwords of words hidden (of 136; added after reading) | 136 | 43 | 133 |
| Harmless texts changed (of 101) | 10 | 6 | 6 |
| Names, values and forms combined, hidden (of 28,350) | 16,695 | 16,929, 690 lost | 17,353, 296 lost |

What is still lost against `main`, and no rule could tell: a long password of words with nothing around it (3), and a value that is exactly a field name, `tokens = max_tokens` (296). In 400,000 random texts, only counts, field names and words such as `required` were left. Many shapes escape both versions (see below). Long and hostile texts of up to 260,000 characters took at most 0.07 seconds.

**What else I tried**
- Summary: failed, red tests, stopped at a limit, a kept note, no choices: right. `choices.md`: 620 lines with secrets in them, none came through. Hidden keys take one line at most.
- Stops in the real chat program with stand-ins: a failing builder, a usage limit with one and with two builders, cancel and `continue`, another branch and back, red tests, a spec that fails. The advice was right. For stops nobody listed, "Reply `continue`" is safe: the reason stands above it and nothing is lost.
- The wait: told once, only after 3 seconds of silence (a living build touches its lock every 2). What decides about the lock is unchanged.
- Approvals: no line that reads them changed. Documents: three sentences corrected.

**Tests.** Types pass. Full suite on `45840d2` in 4 parts side by side: 4,544 tests, 4,497 passed, 46 skipped, 1 failed because I had not built the program first; after `npm run build` it passed. Online: [run 52016146401](https://github.com/Kaide-LABS/kstack/actions/runs/52016146401) is green on Ubuntu and Windows, Node 22 (the quick tests and those the change touches; macOS and Node 24 are not part of a branch run).

**Fix later**
- Secrets that escape `main` too: `api key: X` with a space, `token => X`, `:=`, Markdown and table cells, `password: string = "X"`, lists, XML, and phrases of several words without quotes.
- `design tokens: colors, ...` and `let token = tokens[i]` are still hidden by mistake.
- A builder's link or a file outside the project stops the joining each time, and `continue` is still offered; the reason is shown.
- With risky choices, the chat says "Reply `continue`", then asks for `continue with risks`.
- "What is uncertain" can show a short commit number.

**Commit to merge:** the tip of `review/first-build-notes`; its last code commit is `45840d2814769d2fb090b276ec717e5349c82d9e`, and only documents come after it.

MERGE VERDICT: YES
