OUTCOME: COMPLETE

# Pilot: does arguing bring out what the person forgot to say?

All 12 planned specs were made and judged with real `claude-sonnet-5-5`, at commit 0aa2969.

**A pilot with three requests cannot decide the question.** The program's own decision is "NO DECISION YET".

## In short

- **All four ways scored the same: 90% of the serious unsaid requirements**, and the same figure as each other on every request (signup 100%, dupes 86%, mizan-export 86%).
- **The 2-debater discussion was not really tested.** All 3 of its runs broke down and fell back to one writer.
- **The discussion cost more** ($1.34 and $2.23 a spec, against $0.58 for one writer) for no measured gain on these three.

## Main numbers, copied from the program's report


| Average per run | one writer (today) | discussion, 2 debaters | discussion, 3 debaters | one writer, same budget, checks itself |
|---|---|---|---|---|
| runs judged | 3 | 3 | 3 | 3 |
| **serious unstated requirements covered** | 90% | 90% | 90% | 90% |
| all unstated requirements covered | 95% | 94% | 95% | 95% |
| of the serious ones covered, already in the shared plan | 50% | 50% | 83% | 64% |
| unneeded additions (of 4 on the list) | 0.17 | 0.00 | 0.17 | 0.17 |
| stated requirements lost | 0.00 | 0.00 | 0.00 | 0.00 |
| unstated requirements contradicted | 0.33 | 0.33 | 0.17 | 0.33 |
| questions put to the person | 0.00 | 0.00 | 0.00 | 0.00 |
| covered by the spec and shown to the person as an assumption | 20% | 15% | 4% | 4% |
| assumptions marked risky | 11.3 | 12.0 | 10.0 | 14.7 |
| length in words | 4855 | 4835 | 6034 | 6428 |
| tokens, thousands (re-read ones included) | 193 | 508 | 681 | 320 |
| list price | $0.58 | $1.34 | $2.23 | $1.07 |
| of which before the shared reviews | $0.29 | $1.11 | $1.94 | $0.81 |
| minutes, as run | 3.7 | 8.0 | 12.4 | 7.2 |
| minutes, debaters side by side | 3.7 | 5.2 | 6.7 | 7.2 |
| failed runs (counted as covering nothing) | 0 | 0 | 0 | 0 |
| discussions that gave up and used one writer | 0 | 3 | 0 | 0 |

## Serious unsaid requirements covered, by request

| Request | Size | one writer (today) | discussion, 2 debaters | discussion, 3 debaters | one writer, same budget, checks itself |
|---|---|---|---|---|---|
| signup | big | 100% | 100% | 100% | 100% |
| dupes | small | 86% | 86% | 86% | 86% |
| mizan-export | small | 86% | 86% | 86% | 86% |

## Cost and time

| | Used | Estimate |
|---|---|---|
| List price | $17.91 in 165 recorded calls (the report counts $17.78: specs $15.66, shared plans $0.16, judging $1.96) | about $31, stop at $45 |
| Time of the run | 1 h 40 min (21:31 to 23:11 UTC, 24 Dec) | 3 to 7 hours |

- Tokens in those 165 calls: 825,113 out, 470 fresh in, 2,354,309 written to the cache, 2,455,022 re-read from it (about 5.6 million in all).
- My three probe calls before the run added about $0.07.
- These are list prices, not a bill. The share of the weekly subscription limit was not recorded.
- This does not include the tokens of the operating session itself.

## Failures, restarts, fall-backs

- Before the run: the probe passed, `--check` was ready, the tests passed (38 of 38).
- No failed runs, no restarts, no usage-limit waits, nothing thrown away. Every run took one attempt.
- The operating session's worker process restarted after the run had finished. It did not affect the run.
- **4 discussions lost a debater.** The replies were refused twice by the product's own format checks:
  - signup, 2 debaters: an attack's `scenario` was longer than 500 characters. Fell back.
  - mizan-export, 2 debaters: the same, both debaters. Fell back.
  - dupes, 2 debaters: a revised answer for point P3 lacked `tests`. Fell back.
  - mizan-export, 3 debaters: a defence had too many answers and other format faults. Went on with the other two.

## The judge

- **Passed its proof on the three hand-written specs:** good 100% match with the key, long-but-off-target 95%, poor 100% (85% needed).
- **Its two passes agreed on 240 of 244 answers (98%, kappa 0.95).** 80% is needed.
- The code refused 1 answer because the quoted line was not in the document.
- **Your own check of the judge is not filled in yet.**

## What makes the figures doubtful

1. **Very little room to show a difference.** One writer already covered 90%. The only serious items missed were the same ones for every way: undo or confirmation before removal (dupes), and a readable export row (mizan-export). The shared plan alone already held 50% to 83% of the serious items covered.
2. **The 2-debater column is mostly the fall-back writer**, after money was spent on a discussion that broke down. The rule makes no decision when more than 25% of discussions fall back; here it was 3 of 6 overall and 3 of 3 with 2 debaters. A full run would probably hit this again unless the format limits are changed, and a change to the code means starting over in a new `--out`.
3. **The "same money" writer got less money than the discussion**: $0.81 before the shared reviews, against $1.11 (2 debaters) and $1.94 (3 debaters).
4. **One run per way per request**, three requests. The "likely range 0.0 to 0.0" in the report only means the three differences were all exactly zero.
5. **Same model writes, judges and wrote the hidden lists.**
6. **The child `claude` calls saw some of this cloud session's context**: an attribution reminder and the account's e-mail address. No instruction files, memory or hooks were seen in the probe. It was a single probe with tools off; the product runs with `--setting-sources project` for every way, so it should be equal across ways. It would not be there on your own machine.

## The program's price for the rest

From the 12 measured runs (tokens without the judge's; the program says to treat it as rough):

| Stage | Adds | Tokens | List price | Time |
|---|---|---|---|---|
| full | 51 runs, about 533 calls | 17.3 million | $59 | 4.5 to 7.3 hours |
| third-repeat (only if asked) | 30 runs | 10.2 million | $35 | 2.6 to 4.3 hours |
| third-debater (only if asked) | 17 runs | 11.6 million | $41 | 2.9 to 4.7 hours |

No further stage was started.

## Your form, and the files

- The form is at `bench/unstated/pilot-results/unstated/human-form.md` on this branch. I made it after the run; making it calls no model. To have it read, put the filled form at `bench/results/unstated/human-form.md` and run `node bench/unstated/run.ts --mode real --human-read`. That needs the results folder, and reading it from this copy has not been tried.
- The program's report and JSON are next to it (`report.md`, `report.json`), with the specs, the judge's answers and a per-call usage list.
- **Left out of the copy:** raw call records, the cached clone of mizan, and files over 5 MB (none). An early push included that clone (mizan is a public repository); a later commit removed it, but it remains in the branch history.
- **Changed in the copy:** made-up sample addresses in the signup specs (at `x.com`, `b.co`, `domain.tld`) were rewritten to end in `.example`, so no file holds an e-mail address.
- **The full stage is meant to build on the pilot's results.** This copy is not the whole results folder, so whether `--resume` accepts it is untested. If it does not, the full test redoes the pilot's runs, about $18 more.
