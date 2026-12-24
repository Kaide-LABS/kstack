# Spec discussion: sub-debates (design only, not built)

Status: **design only. Nothing in this file is implemented.** It belongs to `spec-discussion-v2.md` (section 14) and describes where a later change would plug into the code
of slices B and C, what it would need, and what could go wrong. Written for the owner's change 2: a debate may later be split over separate parts of the plan and the results
synthesised.

Words: a **scope** is one part of the plan that gets its own debate. The **top debate** is the debate of today (three points over the whole plan). A **sub-debate** is a debate
over the inside of one scope. The **synthesis** puts the top debate and the sub-debates together for the writer.

## 1. What it would be

1. The top debate runs first, but only on P1 (the parts) and P2 (the seams). Its result fixes the scopes (Part A, Part B, ...) and the contract between them.
2. One sub-debate per scope, with the contract as a binding input. Each settles what the part builds inside (its behaviour, its edge cases, its tests) with its own debaters,
   the same ring and the same settling rules.
3. A synthesis step: code merges the settled results of every scope, and the writer writes the spec from the top result plus every scope's result.

The reason to do it: one debate over a large plan makes every prompt large and every debater skim. A sub-debate keeps each prompt about one part.

## 2. Where it plugs in (the structure that exists now)

| Piece today | What a sub-debate does with it | What has to change |
|---|---|---|
| `runSpecDiscussion` in `spec-discussion.ts`: setup, three steps, settle, write | A sub-debate is the same three steps over other boards. The step runner `runStep` and the call function `debaterCall` take their inputs as arguments (prompt, parse, validate, check), so they can be called with a scope's prompts. | Pull the three steps into a function `runDebate(scope, ...)` that returns the boards, attacks and settlements of one scope. `runSpecDiscussion` calls it once now (scope "top"), and later once for the top debate and once per scope. The meter, the clock, the stats and the store stay shared (see 4). |
| Pure rules in `spec-discussion-rules.ts`: `attackTarget`, `settlePoint`, `settleAll`, `unlistedSharedNames`, `discussionCriteria`, `capDiscussionAssumptions` | They take arrays of boards and attacks, so they work on one scope's arrays unchanged. | `PointId` is `"P1" \| "P2" \| "P3"` and the settling rules read P1, P2 and P3 by name. A scope needs its own points (for example "what the part builds", "its edge cases", "its tests"). Make the point list a parameter of `settlePoint` and of the schemas; keep P1 to P3 as the default so today's replies and files are unchanged. |
| Reply schemas in `spec-discussion-schemas.ts` | A sub-debate needs a proposal shape for the inside of a part. | Add a second proposal schema per scope kind; the `point` ids stay inside the discriminating field. Do not change `ProposalSchema` (it would invalidate the replay files of finished runs, which are parsed against it). |
| Prompts in `spec-discussion-prompts.ts` | The shared prefix is the cost: every call repeats it. | A scope's prefix must be shorter than the top prefix, or sub-debates cost more than they save (see 4). Add `buildScopePrefix(scope, contract)`; the debate prompts take a prefix as an argument already. |
| Notes folder `runs/<id>/spec-discussion/` and the file names `step-<n>-<step>.d<k>.json` | A scope's files must not collide with the top debate's. | Add an optional scope segment: `step-2-attack.<scope>.d0.json`. A name without a scope segment stays the top debate, so files written by the version of today are still found on a rerun. |
| The ledger `ledger.json` | One ledger per scope plus a top ledger. | `ledger.json` keeps its place and gets a `scopes` list; per-scope ledgers go in `ledger.<scope>.json`. |
| `buildWriterSections` | It renders one set of settled points. | Render the top result first, then one block per scope, then the integration notes of 3. |
| `checkWrittenSpec` (C1 to C3) | C1 to C3 check the top contract and the `Files:` lines. | Add a check for every scope: its settled names appear in its part's section. Add an integration check (3). |
| The pipeline `if` in `pipeline.ts` and `appendDiscussionFindings` | None. | None. The discussion still returns one written spec and one list of criteria lines. |
| Events `spec_discussion_*` | Same events with a `scope` field. | Add the field; old consumers ignore it. |

The seats, the scheduler leases, the cancel check, the redaction, the token meter and the fallback are not per scope. They are per discussion and stay in `runSpecDiscussion`.

## 3. What it would need

1. **A rule for the scopes.** They come from the settled P1 (the parts). The number of scopes is at most `build.parallel.maxParts`, and a scope is only worth a sub-debate when the
   part is big enough: a setting `spec.discussion.subDebates` with a threshold (for example the part's `parts` text plus its tests above N characters) so a small part is not debated.
   With "Parts are not independent." there is one scope, and no sub-debate.
2. **The contract as a binding input.** A sub-debate may not change a name, shape or owner of the contract. It may only add a **request**: "the other part must also provide X".
   Requests are collected, not decided inside a sub-debate. The writer, or one more short debate over the requests only, decides them. This is the one rule that keeps a seam from
   being invented twice.
3. **Debaters per scope.** The same seats and the same N, reused: the ring and the three calls per debater are the same, so a sub-debate costs 3 calls per debater, like the top debate.
   Total calls are 3N for the top debate plus 3N per scope.
4. **A budget per scope.** `spec.discussion.maxTokens` is shared by the whole discussion. The meter is shared; each sub-debate gets a slice (an equal share of what is left when it
   starts), so the last scope is not starved. A scope that would pass its slice goes to synthesis with the plan it has, as the top debate does today.
5. **Synthesis in code first.** Merge the assumptions of all scopes with `mergeDebaterAssumptions` run over the boards of every scope, then `capDiscussionAssumptions` once (the cap of 5
   risky items and the cap of 5 criteria are global, not per scope: `discussionCriteria` takes the attacks of all scopes). Then an integration check in code: every backticked name that
   appears in two scopes' settled text is in the top contract (the rule of `unlistedSharedNames`, applied across scopes), and no two scopes settled the same assumption
   (same normalised text) with different tags.
6. **A reconciliation call only when the code finds a conflict.** One call to the writer's seat with the two conflicting results. Never by default.
7. **Resume.** Per-scope files make a half-finished scope replay as a top debate does now. The top result is a function of its files, so a rerun with the same run id and
   the same inputs rebuilds the same scopes.
8. **Cancel.** Unchanged: `currentRunCancelled()` before every call, and a `RunCancelledError` rethrown first, in every scope. Scopes that run at the same time must all be
   waited for (`Promise.allSettled`) before the cancel is rethrown, so no lease is left held (the step runner already does this inside a step).

## 4. What could go wrong

| Risk | Why | What to do |
|---|---|---|
| **Cost grows with the number of scopes, not with the size of the plan.** | Every call repeats the shared prefix (rules, PRD, report, 6k to 14k tokens). K scopes pay it K more times. | Give each scope a trimmed prefix (only its part of the PRD and the contract). If that cannot be done reliably, sub-debates are not worth it. Measure the prefix share of a debate call first; the estimate in `estimateDiscussionTokens` shows the prefix is most of each call. |
| **Seams are invented twice.** | Two sub-debates, each with local knowledge, name the same shared thing differently, or each decides a default the other depends on. | The contract is binding input; only requests may cross a scope (3.2); the integration check in code (3.5) catches shared names that are not in the contract. |
| **The top contract is incomplete, and sub-debates then settle details on top of a gap.** | The top debate has only P1 and P2, with no knowledge of the inside of a part. | Run the top debate's check C1 (completeness of the contract) before any sub-debate starts; if shared names are unlisted, stop and fix the contract (one repair call) first. |
| **Wall time.** | Sub-debates in parallel multiply calls in flight, but the scheduler gives one slot per provider by default (benchmark 5 lesson of section 4.3). In turn, K scopes multiply the time by K. | Read and log the slot limits as `spec_discussion_started` does; run scopes one after another unless the pool allows overlap; state both times on paper before building it. |
| **Replay files of the top debate stop matching.** | A change to the prompt text of the top debate changes its hash. Adding a scope parameter to prompts changes bytes. | Keep the top debate's prompts byte for byte; test that a run killed before the change replays after it. |
| **Assumption explosion and duplicates.** | Each scope raises its own "common sense" items, and the same item is raised in several. | One merge over all scopes, one cap, normalised-text dedupe (already how `mergeDebaterAssumptions` works). |
| **Criteria from several scopes pass the cap.** | `discussionCriteria` is called per scope. | Call it once over every scope's attacks; the S101 numbering is already global. |
| **A scope's sub-debate disagrees with the top result.** | A sub-debate proposes a different split of files. | Files are not a sub-debate's to settle (the top P1 is binding); a proposal that changes a `Files:` line is refused by its schema check. |
| **Prompt injection through a longer chain.** | More model-written text is passed from one debate to the next. | Every board and attack stays fenced as untrusted (`wrapUntrusted`) and redacted before reuse, as now. The writer's output still passes `assertNoPlantedDirectives`. |
| **The synthesis writer ignores a scope.** | A long writer prompt. | Check in code (as C1 to C3) that each scope's settled names appear in the spec; a failure goes to the ledger and a warning first, as now. |

## 5. What the code of today does so that this is not blocked

- The step runner, the call function, the settling rules, the checks and the criteria builder take their data as arguments and do not read module state.
- The notes file names can take a scope segment without changing any name in use.
- The point ids are used as data (`POINTS`, `POINT_TITLES`), in one place per module, so a scope can bring its own list.
- The ledger is a JSON object that can take new keys.
- The orchestrator's per-discussion state (meter, clock, stats, store, seats) is separate from the per-debate state (boards, attacks, active list), so a second debate can run beside the first one.
- Nothing in the pipeline depends on how many debates ran: it receives one written spec, one list of criteria lines, one notes folder.

What is **not** ready: `runSpecDiscussion` is one long function that holds the per-debate state in local variables. Moving it into a `runDebate` function is the first step and is
about 100 lines of moving code, with the existing tests as the check that nothing changed.
