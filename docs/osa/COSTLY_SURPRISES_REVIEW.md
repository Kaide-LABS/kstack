# Review of `fix/costly-surprises` (code `75d8c12`, against main `ebdd51a`, 26 December 2026)

Fake AI tools only. About 60 stop-and-carry-on trials through the real `acp` command. The two reported faults are repaired for new runs. Two blockers remain, both with a small repair that worked.

## Blockers

1. **An older run with models set per tool (`providers.modelOverrides`) is now always refused** ("saved seats do not give the models … Start a new run").
   - Tried: made by the old code, stopped in builder turn 1, builder turn 2 and the reviewer turn. The old code carried on the last two with the right models (in the first it used a wrong one). Now all three are refused, and the paid work is lost. The same happens when `role-settings.json` is missing.
   - Cause: `settingsFromRecord` (`src/osa/pipeline.ts`) compares the turns with the recorded roles without the models per tool.
   - Repair tried: a second pass with `pinnedOverrides([builder, reviewer])` as the overrides, the builder compared through `resumingModelOf`, and no `builderModel`. All three then finish on the right models, also without the file.
2. **The planner's model is gone when the spec is written: the message says "When the model is available again, carry the run on", and the next line says "This run cannot be carried on".** `continue` does nothing once the model is back, so the paid research is lost. That loss is old; the false promise is new.
   - Cause: only `planRunSeats` sets `toolsGone`; the error of `src/osa/spec.ts` does not.
   - Repair tried: `spec.ts` adds `toolsGone: true` when the last failure is `model_missing`; `mcp/tools/osa.ts` and `cli/harnessify/control.ts` accept it from any `OsaError`. `continue` then works, and no topic is read again.

With both repairs, types and 148 related tests pass (not the full suite).

## What was checked

- **Research:** one place in the code starts a look-up, behind the limit. 40,000 random plans, each interrupted up to twice: never over the limit without doubles. The line before `go` gave the right number each time, and reads well for one topic, one side empty and long names. The terminal and MCP use the same function; I read those two paths and did not play them.
- **Models, new runs:** Ctrl+C and kill in the planner, both builders, the fix and the reviewer; one tool, two tools, `modelOverrides`, seat models, tools KStack picked, parts, and parts with a pool. Every turn that ran had the approved tool and model, also after the config was changed. Not every mix was played. One killed part was refused by the older rule for commits that cannot be shown to be its own. The second ask and backup tools were checked by their unit tests only.
- **Older runs:** one tool, two tools, seat models, no named model and self-picked tools go on rightly.
- **Model gone in a builder or reviewer turn:** the sentence comes, and `continue` works once it is back.
- **`role-settings.json`:** only tool names, model names and role pins. A damaged file stops the build with a clear sentence.
- **New tests:** on the old code 13 fail, among them all 6 chat tests. [Run 51951426123](https://github.com/Kaide-LABS/kstack/actions/runs/51951426123) is green on `75d8c12` (Ubuntu and Windows, Node 22).

## Joining

- **main `ebdd51a`:** no conflict. Types pass. Full suite in 4 parts: 4,291 tests, 4,245 passed, 46 skipped, 0 failed.
- **`fix/first-real-run` `56e0766`:** three conflicts. `scripts/test-tiers.json`: keep both entries. `mcp/tools/osa.ts`: this branch's sentence, with the name KStack. `osa/pipeline.ts`: this branch's `research:` line, the other's `warnings` and `technicalDetail`. Types pass.
  - Two things git does not show. The new chat tests need `## Finished` and a test command that prints `# pass 1`. And the chat no longer says that the model is gone: `plainStop` must return that sentence (tried). All 6 then pass.

## Fix later

- Doubles (`Node`, `node`) can go over the limit, but only if the plan was not cut when it was made (the limit was lowered since, or it is 1) and the research was interrupted: 7 topics at limit 3. Take doubles out first (not tried).
- A topic that the person named does not come first when its name holds more than they wrote (`React Router v7`, `PostgreSQL 17`) or is very short (`C#`, `R`). A light run ignores the rule.
- If all research fails because its model is gone, the run cannot be carried on either; no false promise there.
- A usage limit or missing sign-in is reported as a missing model, and no backup steps in, when the project's own output ends with words like `model 'User' not found`. Check those kinds first.
- After a damaged file the chat says "Start a new run" and also "Reply `continue`".

MERGE VERDICT: NO
