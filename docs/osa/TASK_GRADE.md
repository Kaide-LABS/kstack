# Every task gets a grade; only large ones get the debate

> Joined with `DEBATE_MODELS.md` since. Where the two differ from `LARGE_DEBATE.md` (the push with an explicit `true`, one provider, the sentences), that page holds.

**The rule** (`settleTaskGrade`, `src/osa/process-level.ts`). The intake call that writes the plan also grades the task small, medium or large and counts separate parts, open questions and outside services. No extra call. Code then checks it:
- **Large** needs the AI to say large **and** 2 points. One point each: 15+ acceptance criteria, 8+ things in scope, 10+ files, an open request, 4+ separate parts, 2+ outside services. Two points: 3+ open questions.
- A tiny plan (at most 5 criteria, 3 things in scope, 1 to 3 named files) is never large. An unsupported "large" becomes medium.
- Counts alone never make a task large; they raise small to medium. No usable grade: the plan is counted, giving small or medium, so no debate.
- When in doubt the lower grade wins: too high spends money unasked, too low is visible and one word changes it. Risk plays no part, and light/full does not read the grade.

**The setting.** `spec.discussion.enabled`: `"auto"` (new default: large and full), `true` (on), `false` (off). With auto, the push comes along unless `push: false`.

**The check.** 37 made-up requests (12 small, 12 medium, 13 large), written and committed before the rule. Their counts and facts are my guesses too, so this shows what the code does with an answer, **not how well a real model grades**.

| Stand-in AI | As expected | Debates (13 due) | Wrong |
|---|---|---|---|
| right grade, true facts | 37 of 37 | 13 | none |
| always "large", true facts | 24 | 14 | all 12 small become medium; `long-booking-form` gets a needless debate |
| always "large", invented facts | 13 | 25 | all 12 small become medium; **all 12 medium get a needless debate** |
| always "small", true facts | 13 | 0 | 11 medium (all but `long-booking-form`) stay small; all 13 large are missed, 4 of them as small: `offline-sync`, `flaky-crash`, `collab-editing`, `faster-queries` |
| right grade, no facts | 32 | 8 | missed: `offline-sync`, `multi-tenant`, `flaky-crash`, `collab-editing`, `faster-queries` |
| no grade | 24 | 0 | all 13 large become medium |

Print it with every name: `node scripts/task-grade-table.ts`. Proposed paid test, not run: the 37 requests through real intake, twice. At a guessed 2,500 tokens in and 4,000 out per call that is about $7 with Opus 5.6 or $3.50 with Sonnet 5.6 (list prices, 26 December 2026).

**What a person sees**, before the debate is paid for: "Task size: large (5 separate parts, 4 open questions, ...). 2 AIs will debate the plan before the spec is written; this costs more (about 6 more AI calls)." To change it:
- Terminal: `--discussion on|off`. There is no stop between plan and spec there, so when auto chose a debate KStack asks `Hold this debate? (Y/n)` and waits. With `--yes`, or without a terminal, it only prints the line.
- MCP: `discussion` on `osa_plan` or `osa_spec`. Chat app: `debate`, `no debate`, `go without debate`. (The chat has no word for light/full today, so these are new.)
- One provider only: one AI writes the spec, and the line names `spec.discussion.allowSingleProvider`.

**Decisions.**
- With `false`, no grade is asked for or shown, because the calls had to stay exactly as before. So a task is graded only on auto or on.
- A config with a `spec.discussion` block but no `enabled` was off and is now auto.
- The person's word for one run beats the config, is kept with the run, and brings the push too (unless `push: false`, or the config already says `true`).
- The grade is kept in `process-level.json`; an unreadable one counts as absent. Old runs carry on without a debate.
- I would let an explicit `true` bring the push as well, since you want the two together. Left as it is, as you asked.

**Commits.** Base `9558161` of `fix/ambition-push` (a docs-only commit, `14906de`, came later and is not in). Final code: `b542db2`.

**Tests.** Types clean. Full suite here, in four parts side by side: 4,305 tests, 4,259 passed, 46 skipped, none failed (on `e9cb586`; the one later commit changes one new test, rerun four times). Online on the final commit: green on Ubuntu and Windows, Node 22; that run holds the fast tests and those the change touches. macOS and Node 24 run only for a pull request or on main. Nothing was red on the base. The recorded baseline of prompts, events and summaries matches unchanged with `false`. Thirteen deliberate breaks of the new code were each caught by a new test.

**Not known.** How well real models grade; whether being asked for a grade shifts their light/full answer (the code that decides it is unchanged); whether a debate makes specs better; real cost. The thresholds are judgement: the 15 kept plans of real, large requests have 17 to 38 criteria and 8 to 19 things in scope.
