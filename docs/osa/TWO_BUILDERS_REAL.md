# PASS: two builders at the same time, with a real model (2026-12-26)

Code `8fd3d9a`, Linux cloud machine, Node 22; `node evals/sw5/gate.ts --real --yes-spend --keep`, one attempt, no failed build. Exact model:
`claude-haiku-5-5` for builders and reviewer, no other. The free check passed first.

**This shows** that splitting, joining, reviewing and carrying on work with a real model. **It does not show** that this is faster or better on a real
project: the project is tiny, the spec is fixed, and each part is one function with its tests.

| Build | Builder A | Builder B | Both at once | The two, as run | One after the other (sum) | Reviewer | Whole build | Whole, one after the other |
|---|---|---|---|---|---|---|---|---|
| 1 PASS | 18.2 s | 13.0 s | 13.0 s | 18.2 s | 31.1 s | 50.1 s | 70.3 s | about 83 s |
| 2 PASS | 16.7 s | 16.5 s | 16.5 s | 16.7 s | 33.2 s | 48.5 s | 66.9 s | about 83 s |
| 3 PASS | 16.1 s | 17.1 s | 16.1 s | 17.1 s | 33.2 s | 61.0 s | 79.7 s | about 96 s |
| 4 PASS, killed, carried on | 10.0 + 18.4 s | 9.9 + 10.8 s | 9.9 + 10.8 s | 28.4 s | 49.1 s | 55.8 s | 86.1 s | about 107 s |

**Really at the same time: yes, in all four builds.** The builders started within 2 ms of each other and their commands alternate in the session records.
The "one after the other" columns are sums, not measured builds. The reviewer takes over 70% of builds 1 to 3, which limits what a second builder can save.

**Reviewer:** found no defect and changed no code; it only added `BUILD_COMPLETE.md`. In builds 3 and 4 it noted that the spec does not say what `clamp`
does with "not a number". I read all the final code and found nothing it missed: 20,891 inputs per build gave 0 wrong answers, and the builders' tests
noticed all 8 faults I put into copies of each build. As there was nothing to find, this does not show that it would catch a real mistake.

**Money: $0.141 of $2** ($0.138 for the check, $0.002 for a test question). Per turn, with all tokens in thousands (mostly re-read from cache):

| Build | Builder A | Builder B | Reviewer | Sum |
|---|---|---|---|---|
| 1 | $0.0116 (241) | $0.0097 (165) | $0.0147 (298) | $0.036 |
| 2 | $0.0074 (204) | $0.0077 (237) | $0.0150 (337) | $0.030 |
| 3 | $0.0075 (203) | $0.0082 (272) | $0.0173 (363) | $0.033 |
| 4 | killed $0.0054 (132), then $0.0066 (221) | killed $0.0053 (131), then $0.0043 (129) | $0.0177 (497) | $0.039 |

This is my sum from the session records at list prices, which reproduce exactly the cost `claude` printed for the test question.

**What went wrong, or is weaker than it sounds**
- The check says it kills part A, but the kill stops the whole run: builder B was cut off at the same moment.
- Both builders had already committed their code by then, so carrying on meant little more than a check and the hand-over note. Not tried: a kill with
  half-written code, and a finished part that must stay untouched while the other carries on.
- The times builders write in their hand-over notes are made up: all 8 start times are wrong by 10 seconds or more, and 3 end times lay in the future.
  The check does not notice. The times above are KStack's own.

**Not known:** real one-after-the-other times; larger projects, parts that depend on each other, joining conflicts, more than two builders; Windows; other
models; whether the reviewer catches real mistakes. I did not see the account's bill, and a request cut off by the kill may be missing from the sum.

No product code or check was changed, the gate was not installed, and the record of the passed check is not committed.
