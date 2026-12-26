# Two costly surprises (branch `fix/costly-surprises`, 26 December 2026)

Fake AI tools only. Both were seen in a real run (harnessify, `feat/install`, `docs/results/install-swarm/kstack-events.jsonl`).

## 1. Research read more than the limit allowed

**Cause.** `research.maxItems` cut only the free items, not the documentation targets.
**Repair.** It covers both (`src/research/limit.ts`), at intake and again where research starts. The rule: half of the places each, the odd one to documentation; what one side does not need goes to the other. Documentation named in the request, scope, checks or constraints comes first, then the plan's order. After a stop nothing is read twice.
**Before / after.** Limit 2, plan of 2 + 12: 14 look-ups, now 2.
**The person reads** this before `go`; `osa_plan`, the terminal and the summary say it too:

> Research reads 2 topics, and each one costs money. Question: Node CLI conventions. Documentation: Node.js.
> Research is limited to 2 of 5 planned topics (research.maxItems is 2). Not read: Tokenisation prior art; Zod (documentation); TypeScript (documentation).

**New default: 20 in all** (was 8 free items plus all documentation). The 15 plans in `runs/` hold 9 to 20 topics, 5 to 12 of them documentation. Six have a spec; "cited" means it holds a web address the topic found:

| | 1d2e8c4f | 3e4f9eec | a4537bc4 | e310d865 | f1133892 | f920b7d5 | all |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Documentation read / cited | 12 / 11 | 7 / 5 | 3 / 0 | 6 / 3 | 3 / 3 | 5 / 3 | 36 / 25 |
| Free items read / cited | 8 / 8 | 8 / 2 | 3 / 3 | 6 / 5 | 3 / 2 | 6 / 2 | 34 / 22 |

At 20 no real plan loses anything; at 16 four would. So it saves nothing on such plans and only stops larger ones.

## 2. After a stop, another model went on

**Cause.** The run's record does not say who writes the FIRST builder turn. On resume the first settings that fitted the builder and reviewer were taken, and they put Opus into turn 0.
**Repair.** The settings are kept with the run (`role-settings.json`) and used on every carry-on. For older runs the turn ledger shows them; if nothing fits, the build is refused.
**Before / after.** Ctrl+C in turn 0: Opus built on. Now Sonnet does both builder turns and the fix turn, and Opus reviews.
**Same class, also repaired:** models given per tool (`modelOverrides`), also in parts; the pre-mortem's model; the second ask for a part's record; the model of a backup tool; tools KStack picked itself, which were picked again after a restart.
**The person reads,** when a model or tool is gone (`continue` works once it is back):

> The AI model this work was approved with is not available to your account (any more). The run stopped, and no other model took over the work.

> This run was planned with claude-code and codex-cli, and now this does not answer: codex-cli (not signed in). The run stopped, and no other AI model took over the work.

## Tests

`src/acp/costly-surprises.test.ts` plays both through the real `acp` command: 6 tests, all failing on the old code. One old test changed: at limit 3 it expected 3 free items, now 2 and the documentation target. Full suite in 8 parts: 4,236 passed, 1 failed (a label in `DEFAULT_CHANGES.md`), corrected and passed when run again.
Online: [run 51951426123](https://github.com/Kaide-LABS/kstack/actions/runs/51951426123) on commit `75d8c12` is green on Ubuntu and Windows (Node 22; the fast tests and those the change touches).

## Known limits

- macOS and Node 24 are NOT tested: online they run only for a pull request or `main`.
- The summary of similar projects and the cross-check (one AI call each) are not counted as topics.
- A seat without a named model runs on its tool's own default, which can change. Kiro models are picked again if the run restarts before the build.
- A config changed before the build is approved still changes the seats. `providers.fallback: "auto"` still hands a turn to another tool.
- The words that show a missing model were not checked with real tools. Unknown words still stop the build, with a general message.
