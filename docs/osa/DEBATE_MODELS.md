# The debate needs two models, not two providers

> Joined with `TASK_GRADE.md` since. Where the two differ from `LARGE_DEBATE.md` (a dearer second model, the sentences), that page holds.

**Rule.** The spec discussion runs when its debaters are at least two different models, on one provider or more. Seats you wrote are used as written. Two providers that reach the same model count as one model. If no second model can be had, or the provider refuses the one KStack added, one agent writes the spec and one line says why.

**Pair on a single provider, when you wrote no seats.**
- Claude Code: Opus and Sonnet. If the run has one model only, KStack adds one: Opus for Fable, Sonnet for Opus, Haiku for Sonnet or an unnamed default, none for Haiku (all others cost more).
- Kiro: two models from its own list. Codex, OpenCode, Copilot, Antigravity: two you listed in `providers.models`, otherwise none.

**Decisions.**
- An unnamed default beside a named model of its provider is accepted, with a warning that KStack cannot tell them apart.
- "Not dearer" goes by the order of Claude's models, or by size class inside one family; prices are not looked up.
- `allowSingleProvider: true` still allows one model twice, but a second model is added where possible. `allowSameModel` would be a better name, worth it only at the next change that breaks configs anyway.
- The stage's time limit is now 30 minutes by default (was 20): two debaters taking turns at 170 seconds a call lost their last step.

**Commits.** From `9558161`: `237458f` (rule, tests, docs), `730d2fe` (seat choice in one file).

**Tests.** Types and the full suite pass locally (4,238 tests, 0 failures). The online tests on `730d2fe` are green: Ubuntu and Windows, which run the fast tests and those this change touches. Nine deliberate breaks of the new code were each caught by a test.

**Join with `feat/task-grade` (`7834d14`), tried, not pushed.** Conflicts: `README.md` (its opening, this text on seats and time), `spec-discussion-config.test.ts` (its `"auto"`, these 30 minutes), `spec-discussion.ts` (this side). Git does not flag that `debaterSeats` in its `discussion-choice.ts` must return `debaterSeatsFor(config, specDiscussionOf(config))`; its `ONE_PROVIDER` sentence and the two tests quoting it change too. Then types and 179 related tests pass.

**Not known.** Whether two models of one maker debate well enough to help, and how much less they differ than models of two makers. No real model was called.
