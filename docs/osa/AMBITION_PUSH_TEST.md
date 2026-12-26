# The ambition push: repair and a small blind test

**Read and answer [ambition-test/PAIRS.md](ambition-test/PAIRS.md) first.** Then read the totals below, then [ambition-test/KEY.md](ambition-test/KEY.md). The files in `ambition-test/raw/` also show which run was which.

**In short:** the prompt fault is fixed. The test was meant to give five comparisons and gave **three full ones**. It cost **$8.82** of the $15 allowed, at list prices.

## Repair

With the push on, the prompt said each proposal had 6 fields, then asked for 6 more that its own example left out. It now lists all 12 in one place, and the example shows them. With the push off, the prompts are byte for byte as on `main`. `main` had by then repaired the same fault in its own way; this repair replaces that one, and the test below ran with this branch's prompt, not with `main`'s.

Full test suite on this machine: 4137 tests, 4091 pass, 0 fail, 46 skipped. Typecheck, build, boundary check and test list passed. Online: green on Linux and Windows for the last commit before this report, on the second try. The first Linux run failed one timing test in a part this work does not touch; it passes here.

## The test

Five ideas, each planned with the push off and on: two debaters and one writer on the same model, KStack's own discussion code, nothing built. Of 10 runs, 7 produced a spec and 3 failed. Both runs of idea 1 failed, one run of idea 3 did. The descriptions and counts were made by separate model calls that were not told which run they were reading.

## Totals, for the three ideas where both runs worked

| | Without the push | With it |
|---|---|---|
| Model calls | 21 | 21 |
| Cost | $2.58 | $2.64 |
| Tokens: new input / re-read input / output (thousands) | 210 / 217 / 172 | 205 / 195 / 180 |
| Debater plans still standing at the end | 6 of 6 | 6 of 6 |
| Attacks that changed a plan | 27 of 28 | 28 of 29 |
| Things said to exist or be true that are not | 8 | 2 |
| Things in the spec that the idea did not ask for | 20 | 13 |
| Reply fields thrown away, or push fields dropped | 0 | 0 |

The two "things" rows are one model's judgement, not checked by hand. Several of the "not true" items are the spec contradicting its own list of assumptions.

All 10 runs: 69 calls, $8.13. Descriptions, counting and one trial call: $0.68. All 10 first replies sent with the push on had every new field at the first try.

## What this can and cannot show

A hint, not proof. Three comparisons are very few: if the push made no difference at all, you would still prefer the same side all three times about one time in four. One run each also means luck can outweigh the setting. Small everyday ideas may leave little room for a bolder design.

## What went wrong

- **My mistake cost idea 1.** My test script left research marked as on while giving none, so the spec writer refused. One of the two runs failed this way; the other failed for the reason below. I fixed the script and did not repeat the idea, as the plan said (about $1.54 spent).
- **Two runs failed in the discussion itself:** a debater, answering the attacks on its plan, twice sent a reply with one closing brace too many in the middle: one block of data, broken in two by that brace. With only two debaters, that ends the discussion. In normal use KStack would then write the spec with one agent.

## Not checked

Whether the descriptions match the specs; whether any spec builds into working software; a run with KStack's intake, research and later reviewers; more than two debaters; other models. macOS and Node 24 (the online run for a branch leaves them out). The old prompt was not tried against the real model, so it is unknown how much the fault mattered.
