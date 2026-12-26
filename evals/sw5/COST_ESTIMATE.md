# SW5 gate and comparison: cost estimate

What a REAL gate and a REAL comparison would spend, in provider turns and tokens. No price is estimated here. Every seat is assumed to be
`claude-code` on `claude-haiku-5-5` (the harness default), so every token below is a Haiku token. The same numbers are printed by
`node evals/sw5/estimate.ts`, by every `--dry-run`, and before any `--real` run. Computed in `evals/sw5/estimate.ts`.

## Headline

| What | Provider turns (low / expected / high) | Haiku tokens, OSA estimate (low / expected / high) |
|---|---|---|
| Gate: 3 runs + 1 meeting run + 1 kill/resume run | 17 / 17 / 22 | 0.18 M / 0.56 M / 3.8 M |
| Comparison, 2 parts: 5 tasks x (3 seq + 3 par) | 90 / 90 / 120 | 0.93 M / 3.0 M / 20.5 M |
| Comparison, 3 parts (a full second comparison) | 105 / 105 / 135 | 1.1 M / 3.5 M / 23.1 M |
| Comparison, 4 parts (a full third comparison) | 120 / 120 / 150 | 1.2 M / 4.0 M / 25.7 M |
| Gate + 2-part comparison (what is needed first) | 107 / 107 / 142 | 1.1 M / 3.6 M / 24.3 M |

The 3- and 4-part comparisons are listed as the extra a later decision would cost (`build.parallel.maxParts` allows up to 5).

One real run exists (2026-12-26, Haiku, a gate that failed in run 1 and built one part after the other): 3 turns, 51,219 tokens in OSA's estimate, so
17,073 per turn, between low and expected; 20 requests, 0.0343 dollars at list prices. A turn that builds one part of two has not been measured.

## Method

### 1. Tokens per build turn, from recorded runs

I looked at every recorded run in `C:\Users\hp\OSA-sw5\runs`, `C:\Users\hp\osa-0.5\runs`, `C:\Users\hp\OSA-cli\runs` and
`C:\Users\hp\OSA-cli\.osa\runs` (read only; this worktree has no `.osa` folder). Only three runs carry a token figure. The unit is OSA's own
estimate (`token_breakdown`: characters / 4 of what the turn's transcript holds), the same unit the comparison measures.
`node evals/sw5/estimate.ts --scan` recomputes these rows:

| Source | Providers | Tokens | Build turns | Per turn |
|---|---|---|---|---|
| run 1d2e8c4f `summary.md`, build session carried on from phase 1 (phases 1-3; turn counts from the step-14 hand-overs) | opencode-cli + claude-code builders, opencode-cli reviewer | 1,539,016 | 9 | 171,002 |
| run f920b7d5 `summary.md`, session carried on from phase 7 | claude-code builders, opencode-cli reviewer | 310,981 | 3 | 103,660 |
| run e310d865 `events.jsonl` `token_breakdown` phase-1, turns from `measurements.json` | kiro-cli (opus / sonnet) | 583,458 | 4 | 145,865 |
| run e310d865 phase-2 | kiro-cli (opus / sonnet) | 359,720 | 3 | 119,907 |

Smallest 103,660, median 132,886, largest 171,002 tokens per turn.

Limits of this data:
- No run records tokens per turn, so builder and review turns cannot be told apart. **Assumption: a review turn costs as much as a builder
  turn.**
- The session totals of 1d2e8c4f and f920b7d5 also include that session's few text calls (step-14 summaries, the final check), so their
  per-turn figure is slightly high.
- No recorded run used Haiku for its build turns, and none ran on a small project: all four sessions built OSA itself (hundreds of files, specs
  of several hundred lines). `measurements.json` of e310d865 shows turns of 1.3 to 19 minutes.

### 2. Scaling to the fixture (an assumption)

The fixture tasks have about five files, a 30-line spec and two small files to write per part. **Assumption:** a fixture turn costs

| Case | Per turn | Rule |
|---|---|---|
| low | 10,366 | 10% of the smallest recorded turn |
| expected | 33,222 | 25% of the median recorded turn |
| high | 171,002 | the largest recorded turn, unscaled (as if a fixture turn explored as much as an OSA-repo turn) |

The scale factors (0.10 / 0.25 / 1.0) are a judgement, not a measurement. The first real gate run replaces them: its `token_breakdown` gives
the real per-turn figure on the fixture.

### 3. Turns per run

The harness scripts every text stage (intake, research, spec, the agents between spec and build) from the task, so those spend nothing, in
`--real` as well. Only build turns reach a provider. Counted from the fake runs of the same pipeline (`evals/sw5/lib.ts` smoke run, and the
recorded hand-overs above):

| Run | Builder turns | Review turns |
|---|---|---|
| sequential | 2 | 1 |
| parallel, P parts | 1 per part = P (a second only for a part whose first turn ended blocked) | 1 (one combined review) |
| kill/resume (2 parts) | 2 + 1 (the killed turn runs again) | 1 |

low = expected = these counts. high adds one fix turn per run (a failed suite gets one fix turn).

- Gate: 3 x (2 + 1) + (3 + 1) for the meeting run with its repair turn + (3 + 1) for kill/resume = 17 turns; high 17 + 5 = 22.
- Comparison at P parts: 5 tasks x (3 x 3 + 3 x (P + 1)); P = 2: 90, P = 3: 105, P = 4: 120; high adds 30.

Tokens = turns x per-turn tokens of the same case.

## What this does not include

- **Billed tokens.** OSA's estimate counts the transcript's content. A provider's bill also counts its system prompt, tool definitions and
  cache reads on every request inside a turn, which for Claude Code is usually several times larger. OSA records the providers' own reported
  usage beside its estimate where it can (`reported` in `token_breakdown`); none of the recorded runs had any. Read the numbers above as a
  relative size, not as a bill.
- **Retries and stalls.** A turn stopped by the stall monitor and run again, or a provider limit that hands over to a backup, adds turns.
- **A failed gate stops early.** The gate stops at the first failed run and then skips the kill/resume run, so a failing gate costs less.
- **Install steps.** The fixtures have no dependencies and set no `installCommand`.
