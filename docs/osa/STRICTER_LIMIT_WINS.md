# The stricter limit wins

**Later changes:** this is a report of its time. The four branches of these days were joined since; what holds now is in `JOIN_FOUR_FIXES.md`. The two Windows failures are repaired, and the files in `.git/` and Claude Code's project settings are dealt with. `allowProjectSettings` joined the settings that count only in your own config.

Branch `feat/stricter-limit-wins`, started from `fix/status-and-settings` at `0f54cd6`. Last code commit: `4cae2c2`. Only fake AI tools were used; the one real AI tool on this machine was taken off the PATH for every test and script.

## Summary in plain words

- **A project's config can no longer loosen your limits or checks.** It may ask for less, not for more than you allow, or more than the default where you set nothing.
- **No run is refused for that.** The stricter value is used, and one line says so. If the default was the limit, it also gives the line for your own config.
- **The approval has one new line** when a project chose commands, AI tools or weaker checks.
- **`build.parallel.worktreeRoot` is refused in a project,** like the program paths. Move it to `~/.osa/config.json`.
- **`harnessify watch` ends** when nobody works on the run any more.
- **The online tests are red:** Linux passed, but two Windows tests failed. Both are about several builders at once. I do not think this branch caused them, but only one of the two is proven to be older (see "The two Windows failures"). No Mac was used.

**What changes for ordinary projects:** `maxParts` above 2, several turns of one AI tool at once, and a test limit above 30 minutes now need a line in your own config.

## What the person reads

In the warnings, for example in the plan over MCP and ACP:

> osa.config.json asks for less strict values than your own config. Yours count: providers.maxRunTokens 50000 (not 900000000).

> osa.config.json asks for more than the default. The default counts: build.parallel.maxParts 2 (not 5). If you want more, put this into your own config, ~/.osa/config.json: {"build":{"parallel":{"maxParts":5}}}

At the approval:

> **Set by the project's config, not by you:** commands: tests.command; AI tools and models: roles.builder; less strict or costlier than usual: the final check of the finished project (agents.application = false).

A project that only writes out the defaults gets none of this, except that naming `providers.pair` counts as choosing the AI tools.

## The table

It is `src/domain/setting-rules.ts`: one line for each setting. A new setting without a rule fails `project-settings.test.ts`.

### Numbers

| Rule | Settings |
|---|---|
| The lower one wins | `research.maxItems`, `research.batchSize`, `trim.budgetTokens`, `index.topK`, `index.semantic.candidateLimit`, `index.semantic.timeoutMs`, `index.rewrite.timeoutMs`, `memory.readBudgetChars`, `memory.global.reuse.maxAgeDays`, `providers.maxRunTokens`, `providers.turnTimeoutMs`, `providers.turnStallMs`, `providers.textTimeoutMs`, `tests.timeoutMs`, `tests.queueWaitMs`, `tests.remote.waitMs`, `process.light.*`, `build.parallel.maxParts`, `spec.discussion.debaters`, `.maxTokens`, `.maxStageMs`, `.callTimeoutMs` |
| The lower one wins, and the approval says when a project lowered it, because a check gets weaker | `premortem.maxHypotheses`, `premortem.fixPhases`, `premortem.timeoutMs` |
| The lower one wins, but 0 means "no limit" and is the loosest | `providers.turnBusyChildMs`, `providers.turnChildChurnMs` |
| The **higher** one wins (seconds between two questions to GitHub) | `tests.remote.pollSeconds` |
| The project chooses the tools; how many turns run at once is the lower one (1 if you set none) | `providers.pool` |

`providers.maxRunTokens` has no default: if you set none, the project's counts.

### Checks and modes

If you set nothing, a project may choose the weaker side, and the approval says so.

| Weak to strict | Settings |
|---|---|
| off, on | `research.enabled`, `research.docsRequired`, `research.crossProviderCheck`, `agents.implication`, `agents.redTeam`, `agents.application`, `premortem.mode`, `tests.baseline`, `tests.detect`, `intake.quoteStatedRules`, `build.parallel.overlapReview`, `build.parallel.partReviewers` |
| on, off (on costs more or is less careful) | `intake.autoLockWhenNoRisky`, `build.parallel.enabled`, `build.reviewDuringSuite`, `spec.discussion.enabled`, `spec.discussion.allowSingleProvider`, `memory.global.capture`, `memory.global.reuse.enabled` |
| light, auto, full | `process.level` |
| warn, refuse | `level.lightRisk` |
| standard, adversarial | `agents.reviewer.style` |
| off, auto | `providers.independence` |
| auto, off | `providers.fallback` |
| github-actions, local | `tests.runner` |
| touched, full | `build.testScope` |
| always, when-blocked, never | `build.parallel.secondPass` |
| deterministic, model | `build.parallel.seamCheck` |

### Everything else

| Rule | Settings |
|---|---|
| Both lists count | `process.riskyPaths`, `level.hardPaths`, `level.hardKeywords` |
| Only your own config; a project that sets it is refused | `trim.binaryPath`, `index.cbm.binaryPath`, `index.cbm.workDir`, `index.semantic.baseUrl`, `index.semantic.apiKeyEnv`, `build.parallel.worktreeRoot`, `allowProjectSettings` |
| The project may set it, and the approval says that it did: commands | `tests.command`, `tests.remote.remote`, `tests.remote.branchPrefix`, `tests.remote.workflow`, `build.parallel.installCommand` |
| The same: AI tools, models and words for them | `roles.*`, `providers.pair`, `.seatModels`, `.models`, `.planner`, `.rolePins`, `.modelOverrides`, `.builderModel`, `.reviewerModel`; `research.researcher`, `.crossChecker`; `agents.*Provider`, `agents.*Model`, `agents.redTeamPrompt`; `premortem.provider`, `.model`; `index.semantic.model`, `index.rewrite.provider`, `.model`; `spec.discussion.seats`, `.writer` |
| The project may set it, nothing is said | `research.academic`, `.openalexMailto`, `.semanticScholar`, `.githubLookup`; `trim.enabled`, `.engine`, `.point`; `agents.lateralArchitecture`; `index.enabled`, `.embedder`, `.engine`, `index.semantic.batchSize`, `index.rewrite.enabled`, `index.cbm.indexMode`, `.abstain`; `memory.enabled`, `.maxFactsPerFile`; `build.parallel.tailOverlap`, `.handover`, `.similarSizedParts`, `.concurrentWorktrees`, `.sharedInstall`, `.partSpecFocus`; `monitor.stallSeconds`, `notify` |

Flags such as `--level` win as before. `OSA_USER_CONFIG` still names your own config for one run.

## Examples and README: what behaves differently

Every project config in the README, `docs/`, `examples/` and `scripts/` was read by the real loader, as a project's file with no own config.

| Where | Difference |
|---|---|
| `SWARM_STATUS.md`: `providers.pool` with `maxConcurrent: 4` | runs 1 at a time until it is in your own config. The page says so now |
| `SWARM_STATUS.md`: `maxParts` above 2; README: `providers.pool` above 1 | the same |
| README: `worktreeRoot` | refused in a project; the README says so |
| `bench/`: runs with `--max-parts` above 2 or several seats | would have been cut to the defaults. The benchmark now names its settings as the person's own. Not tried with real tools |
| README: swarm on, spec discussion on, tests on GitHub, `reviewDuringSuite`, reviewer style, `roles`; `PREMORTEM.md`: pre-mortem off; `REMOTE_TESTS.md` | work as before; the approval names them |
| README: the block with all defaults | nothing changes |
| `examples/toy-build` | has no project config |

`SEMANTIC.md` shows an address and a key name. It already says that they belong in your own config.

## `harnessify watch`

- It looks every 5 seconds whether somebody works on the run. After two looks in a row that say nobody, it prints how to carry on and ends with exit code 1. `--json` has the same text as `note`.
- An owner that was not closed but gives no sign of life is noticed after about half a minute more.
- A plan that nobody started, or a run of an earlier version, does not say who works on it. `watch` gives such a run up after three hours without an event.

## Tests

| Check | Result |
|---|---|
| Type checks, tier check, boundary check, build | clean |
| Full suite here, last code commit | 3,990 tests: 3,950 passed, 0 failed, 40 skipped |
| GitHub, last code commit (run 51730110033) | **failed.** Linux: 3,990 tests, 0 failed, 40 skipped. Windows, three parts: 4,011 tests, 3,972 passed, **2 failed**, 37 skipped |
| Mac | not run |

- **Hostile project, three doors** (`src/acp/hostile-project.test.ts`): the project asks for 900,000,000 tokens, the person allows 1,000. In the terminal, over MCP and over ACP the work stops at 1,000.
- **Every number and every check** is tried from both sides, with and without an own config. The lines for the own config are put there and work.
- **16 damages to the new code:** the tests noticed 14. A test was added for the other two, and it notices both.
- **Existing tests changed:** one in `config-file.test.ts` expected the project's higher `research.maxItems` to win. The lists in `project-settings.test.ts` became the table.

### The two Windows failures

Both tests passed here on Linux in every full run, and 4 of 4 times when repeated, with this code and with the code before. I did not start the online run again and changed neither test.

| Test | What happened | Older than this branch? |
|---|---|---|
| `server.test.ts`, "several builders: one entry per part" | Part B was listed before Part A. The two start side by side, and the test expects a fixed order | **Yes.** The same failure, word for word, in run 51709230268 on `review/acp-3` |
| `carry-on.test.ts`, "a stop between the approval and the first builder ...: several builders" | After a stop during `git worktree add`, Git's lock file `part-p1-a.lock` was still there, so carrying on failed | **Not proven.** Its sister test (a kill in place of a stop) failed in run 51711381600, but with another message. This branch does not change the code for stopping or for worktrees |

The second one may be a real fault: a Git that is stopped at that moment can leave a lock that KStack does not clear. It deserves its own look.

**Failures on the way:** one new test expected a report where a stopped run ends with an error; the cap had held. The check of the examples showed that a default written out was called a choice of the project; this is fixed.

## Worth knowing

1. **In a terminal the warnings come in the final report,** not before the approval, as with all warnings. A run that the cap stops early ends with the cap message only.
2. **A project can lower a limit until the work fails,** for example `providers.textTimeoutMs`. That was decided ("may lower it freely"). Only for the pre-mortem does the approval say it.
3. **My own reading, easy to change in the table:** sizes of text for the AI tools (`index.topK`, `trim.budgetTokens` and the like) count as cost limits. Saving and using facts across projects stays off if you switched it off. Your explicit `tests.runner: "local"` holds against a project that wants GitHub.
4. **A line for `providers.pool` in your own config counts for every project,** so its tools must fit the others too.
5. **After the approval** a project's config is read again when a run is carried on, as before. Limits hold then too, but the approval is not shown again.
6. The three protecting lists may now have 200 entries instead of 100, so that two full lists can be joined.
7. The two open points about `.git/` and `.claude/settings.json` in `STATUS_AND_SETTINGS.md` are not touched here.
