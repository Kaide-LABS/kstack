# Baby PRD -- Making parallel coding-agent parts faster than a sequential build without weakening git, continuity and resume guarantees

## TL;DR
- OSA's option to build two halves of a job at the same time currently does double the work, so it is not faster. This work fixes that.
- Each half will be built once, side by side, then checked together once. If the two halves would have to wait for each other, OSA builds them one after the other and says why.
- OSA will also start asking its plans to say which files belong to each half. Without that, the side-by-side option never switches on.
- You will know the mechanics work from practice runs with stand-in AI models, plus a written estimate of the time saved.
- The real target (at most three quarters of the normal time) still needs a timed run with real AI models before it counts as proven.

## Scope
narrow

## Baby PRD

### Problem
The build swarm (parallel parts, SW5) is not faster than a sequential build. Each part reuses the whole phase runner and so runs both builder slots: a 2-part phase costs 4 builder turns + 1 review against 2 + 1 sequential (audit F2). The slot check overstates concurrency, so parts can queue behind each other on a default two-seat config (F3). The swarm never engages in a real run, because it needs one 'Files:' line per part and no spec prompt asks for one (F1).

### Users / who it's for
People who run OSA and want multi-part phases built faster with the same safety guarantees, and OSA's maintainer.

### In scope
- Primary objective: a 2-part phase built with the swarm takes at most 75% of the wall time of the same phase built sequentially on a medium real task, with tokens at most 115% of sequential and zero extra missed defects. Safety is a constraint, not the goal
- A paper estimate in the spec showing turn and slot arithmetic for the chosen design, for both a pooled config and the default two-seat config; after the fix a 2-part phase is 2 builder turns in parallel + 1 review
- Fix-plan step 1 (F2): plan exactly one executor turn per part, with the part's letter index picking the seat
- Fix-plan step 1 (F2): a part gets a second slot only if its first turn ended blocked, with secondPass "when-blocked" as the default
- Config switch build.parallel.secondPass with values "never", "when-blocked" and "always", as given in the audit's F2 fix
- Fix-plan step 2 (F3): compute the slot check from the real scheduler limits and the per-part seat assignment (part i on seat i mod seats)
- Fix-plan step 2 (F3): if the parts would queue behind each other (for example both need the same provider with one slot and no pool), decide sequential with a clear reason
- Fix-plan step 2 (F3): with two distinct providers (the default pair), the two parts run on different seats at the same time
- Fix-plan step 3 (F1): the phase spec prompts require, for each phase, either independent parts each with exactly one 'Files:' line (comma-separated repo paths, non-overlapping across parts) or an explicit statement that the parts are not independent
- This covers both the first phase spec prompt and the reviewer's next-phase spec prompt; a missing 'Files:' line is a warning, not an error
- Deliberately re-record the parallel-off-baseline golden and check that the diff contains only the intended prompt change
- Tests named for step 1: parts-run.test.ts, combine-record.test.ts, turn-resume-parts.test.ts, parts-review.test.ts, parallel-pipeline.test.ts
- Tests named for step 2: parallel-decision.test.ts, run-loop-scheduler.test.ts, and a new case in parallel-fallback-pipeline.test.ts
- Tests named for step 3: spec.test.ts, spec-swarm-pipeline.test.ts, parallel-off-baseline.test.ts
- Updates to the SW5 evaluation harness needed so it matches the new turn count and still type-checks

### Out of scope
- Audit findings F4 to F14
- The reviewer swarm
- Item 7
- Any change to Harness Anything
- Fix-plan steps 4 to 9 and the 'Later' row
- Real provider calls in tests

### Acceptance criteria
1. A fake 2-part run records exactly 2 builder turns and 1 review
2. Part A's builder turn runs on the first seat and Part B's on the second seat, chosen by the part's letter index
3. With the default secondPass setting, a part whose first turn ends blocked gets its second slot, and a part whose first turn completes does not
4. The combine record verifies with exactly one record per part
5. A part with one planned turn that is stopped and resumed reopens at the exact turn, and no completed turn runs again
6. With a pair config of two distinct providers, both fake parts start within 2 seconds of each other on different seats
7. With the same provider on both seats, one slot and no pool, the decision is sequential and the stated reason says the parts would queue for that provider
8. The slot decision is computed from the same per-provider limits the scheduler is built with and from each part's assigned seat
9. The first phase spec prompt and the next-phase spec prompt each require either one 'Files:' line per part with comma-separated, non-overlapping repo paths, or an explicit statement that the parts are not independent
10. A scripted spec reply without 'Files:' lines builds sequentially and logs a warning
11. A scripted spec reply with valid 'Files:' lines for both parts builds in parallel
12. With build.parallel.enabled false, behaviour is byte-identical to the re-recorded golden
13. The difference between the old and new parallel-off-baseline golden contains only the intended spec-prompt text change and values derived directly from that text
14. The spec contains turn and slot arithmetic for both a pooled config and the default two-seat config, showing 2 parallel builder turns + 1 review against 2 sequential builder turns + 1 review
15. On a medium real task, the 2-part swarm phase takes at most 75% of the wall time of the same phase built sequentially
16. On that same real task, swarm tokens are at most 115% of sequential tokens
17. On that same real task, the swarm build misses no defect that the sequential build catches
18. Git verification, continuity checks C1 to C5, hashing, read-attestation, commit-neutrality, the turn ledger and per-part exact-turn resume pass their existing checks unchanged in behaviour
19. The gate record is still valid only for the build stamp it was recorded on, and no gate check is removed or loosened
20. Typecheck passes
21. All tests named for steps 1 to 3 pass
22. 'npx tsc -p evals/sw5/tsconfig.json' passes
23. The boundary scan passes

### Constraints
- Off path unchanged apart from the intended spec-prompt change: with build.parallel.enabled false, behaviour is byte-identical (golden test)
- Git verification, continuity checks C1 to C5, hashing, read-attestation, commit-neutrality, the turn ledger and exact-turn resume per part must hold exactly as today
- Resume of a part with one planned turn must still reopen at the exact turn
- The gate record stays tied to the build stamp; the gate is not weakened
- Follow this repository's conventions and reuse what is already there
- Tests use fake providers only, with no real provider calls
- Typecheck, the named tests, 'npx tsc -p evals/sw5/tsconfig.json' and the boundary scan must pass
- Do not run the full test suite more than once per phase
- Scope is limited to fix-plan steps 1 to 3 of docs/swarm-audit.md

### Research plan
- Topic: Making parallel coding-agent parts faster than a sequential build without weakening git, continuity and resume guarantees
- Time range: last 2 years
- Items:
  1. independent-part-declarations | Getting spec authors to declare independent parts | How do multi-agent coding tools instruct a planner to split work into parts with non-overlapping file ownership, and how do they let it say the work cannot be split? | modules: general-web, github-debug
  2. slot-feasibility-check | Deciding whether parts can really run at once | How should per-provider concurrency limits and a fixed task-to-seat assignment be checked up front so that tasks which would queue are not started as parallel? | modules: general-web, stackoverflow
  3. conditional-second-pass | Running a second agent turn only when the first is blocked | How do resumable orchestrators keep a conditionally planned turn deterministic across stop and resume, including when the setting changes in between? | modules: general-web, github-debug
  4. provider-concurrency-behaviour | Concurrent sessions in the agent command-line tools | Do OpenCode, Claude Code and Codex CLI support two sessions at once in separate git worktrees, and what limits or shared state could make them wait or interfere? | modules: general-web, github-debug
- Official docs to read:
  - Git worktree
  - Node.js test runner
  - TypeScript
  - npm
  - Zod
  - Claude Code
  - OpenCode
  - Codex CLI
- Academic searches:
  - (none)
- Prior-art searches:
  - parallel coding agents git worktree file ownership orchestrator
  - multi-agent code orchestrator per-provider concurrency limit scheduler
  - resumable agent turn ledger parallel worktrees merge verification

## Assumptions
- [risky] The speed, token and missed-defect targets remain requirements, but this build cannot prove them because tests may not call real providers. You run the real timing comparison afterwards, and until then the targets are reported as not yet measured.
- [risky] A 'medium real task' means a real repository with dependencies and two independent parts, each needing roughly a 5 to 10 minute builder turn, on your usual two providers, compared over at least two alternating runs per arm.
- [risky] 'Zero extra missed defects' is judged by running the same hidden checks, including planted defects, against the results of both the swarm and the sequential builds.
- [risky] This change produces a new build stamp, so the existing gate record will not apply and the swarm stays off in real use until you run the real gate again. That run is not part of this work.
- [risky] The findings left out of scope stay unfixed, including failed parts that cannot be resumed, install output swept into commits, leftover worktrees and a late dirty-tree refusal. Any of these could stop a real swarm run or the timing comparison.
- [risky] Seats are counted among those allowed to build. If role pins leave only one building seat, both parts are assigned to it, and the build is parallel only if that provider has at least two slots.
- [risky] A part's second turn, when it runs, uses the other building seat, or the same seat if there is only one. A wait during that exceptional second turn does not change the earlier parallel decision.
- [risky] With secondPass set to "always", the queue check also takes the second turns into account.
- [risky] The slot check counts only the providers assigned to the parts. Extra pool providers and fallback providers are not counted as a way to avoid queuing.
- [risky] If a part's second turn also ends blocked, or secondPass is "never" and the first turn ends blocked, the part stops the way a blocked build does today and is not treated as built.
- [risky] A resumed part keeps the turn plan it started with, even if the secondPass setting was changed in between.
- [risky] Parallel runs left unfinished by the previous build are not migrated to the one-turn plan.
- [risky] The existing reviewer choice and own-work warning stay as they are. With one turn per part, the reviewing seat will usually have written one of the two parts, and that must still be reported as a warning.
- [risky] Every other prompt that rewrites a phase spec, such as the spec merge and architecture revision prompts, must also keep the 'Files:' lines or the not-independent statement.
- [risky] The evaluation harness's expected turn counts and its kill-and-resume point move to the single turn per part, still killing after a commit and applying the same pass checks.
- [safe] The paper estimate also states its limits: review, test run and merge stay one-after-another, so the 75% target may not be reachable when builder turns are short compared with the review.
- [safe] The not-independent statement is a single plain line in the phase spec giving a short reason. A phase carrying it builds sequentially with a warning.
- [safe] Instructions given to a part's builder are reworded where they assume two builder turns per part. Prompts on the sequential path are not changed by this.
- [safe] Fix-plan step 8 (new harness options and timing tables) is not added.
- [safe] The work is done on the current branch, feat/swarm-speed-fixes, which starts from the audited commit, and nothing is pushed, installed or merged without you.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Make OSA's build swarm (parallel parts, SW5) actually FASTER than a normal sequential build, without weakening any of its safety guarantees. This repository is OSA itself.
>
> PRIMARY OBJECTIVE (this is the point of the work; safety is a constraint, not the goal):
> - A 2-part phase built with the swarm must take <= 75% of the wall time of the same phase built sequentially, on a medium real task, with tokens <= 115% of sequential and zero extra missed defects.
> - Paper estimate required in the spec: today a 2-part swarm phase runs 4 builder turns + 1 review vs 2 + 1 sequential, so it cannot win. After the fix it must be 2 builder turns (in parallel) + 1 review. The spec must show the turn and slot arithmetic for the chosen design, for both a pooled config and the default two-seat config.
>
> SCOPE: fix-plan steps 1-3 from the attached audit (docs/swarm-audit.md, "Fix plan for Opus"), nothing else:
> 1. F2 (critical): each part currently runs BOTH builder slots because each part reuses the whole phase runner (plan.ts:119-121, parts-run.ts:99-107). Plan exactly ONE executor turn per part. The part's letter index picks the seat. A second slot runs for a part ONLY if its first turn ended blocked (`secondPass: "when-blocked"` as the default). Acceptance: a fake 2-part run records exactly 2 builder turns + 1 review; a blocked first turn gets its second slot; the combine record verifies with one record per part. Tests: parts-run.test.ts, combine-record.test.ts, turn-resume-parts.test.ts, parts-review.test.ts, parallel-pipeline.test.ts.
> 2. F3 (critical): the slot check (pipeline.ts:458, parallel-decision.ts:42) overstates concurrency. Compute it from the real scheduler limits and the per-part seat assignment. If the parts would queue behind each other (e.g. both parts' turns need the same provider with one slot and no pool), decide SEQUENTIAL with a clear reason instead of running a slower "parallel" build. With two distinct providers (the default pair) the two parts must run on different seats at the same time. Acceptance: pair config with two providers: both parts start within 2 s (fake); same provider and no pool: decision is sequential with the reason. Tests: parallel-decision.test.ts, run-loop-scheduler.test.ts, a new case in parallel-fallback-pipeline.test.ts.
> 3. F1 (critical): the swarm can never engage in a real run, because part-split.ts:120-123 requires one `Files:` line per part and no spec prompt asks for one (spec.ts:99,107,375 only ask for free-text "files"). Only the eval harness's scripted spec has `Files:` lines (evals/sw5/lib.ts:177). Make the phase spec prompts require, for each phase, either independent parts each with exactly one `Files:` line (comma-separated repo paths, non-overlapping across parts), or an explicit statement that the parts are not independent. Acceptance: a scripted spec reply without `Files:` builds sequentially with a warning; with them, parallel. Re-record the off-path golden (parallel-off-baseline) on purpose and check the diff is only the intended prompt change. Tests: spec.test.ts, spec-swarm-pipeline.test.ts, parallel-off-baseline.test.ts.
>
> CONSTRAINTS (must all still hold):
> - Off path unchanged apart from the intended spec-prompt change: with build.parallel.enabled false, behaviour is byte-identical (golden test).
> - Git verification, continuity checks C1-C5, hashing, read-attestation, commit-neutrality, the turn ledger and exact-turn resume per part must hold exactly as today. Resume of a part with one planned turn must still reopen at the exact turn.
> - The gate record stays tied to the build stamp; do not weaken the gate.
> - Follow this repository's conventions and reuse what is already here. Tests use fake providers only, no real provider calls. Typecheck, the named tests, `npx tsc -p evals/sw5/tsconfig.json` and the boundary scan must pass. Do not run the full suite more than once per phase.
> - Out of scope: audit findings F4-F14, the reviewer swarm, item 7, any change to Harness Anything.
