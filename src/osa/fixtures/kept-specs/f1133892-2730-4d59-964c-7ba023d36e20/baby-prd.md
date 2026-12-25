# Baby PRD -- Making OSA's parallel part build faster than its sequential build while keeping resume, verification and gate guarantees

## TL;DR
- OSA's side-by-side build mode will stop doing each half of the work twice, so each half is normally built once, at the same time, followed by one review.
- It will only run side by side when two builders can really work at once; otherwise it builds one step at a time and says why.
- Build plans will now say which files each half owns, or say the halves cannot be separated, so the mode can actually switch on.
- Practice runs with stand-in AI will show the behaviour and safety checks work, with a written estimate of the time saved.
- The real speed, cost and defect targets are not proven until someone runs a real comparison.

## Scope
narrow

## Baby PRD

### Problem
OSA's build swarm (parallel parts, SW5) is not faster than a sequential build. Each part runs both builder slots, so a 2-part phase takes 4 builder turns and 1 review against 2 and 1 sequential. The free-slot check overstates real concurrency, so on the default two-seat or same-provider setups parts can queue behind each other. The swarm also never engages in a real run, because no spec prompt asks for the per-part `Files:` line that the part splitter requires.

### Users / who it's for
The OSA operator who wants multi-part phases to build faster while keeping every existing safety guarantee.

### In scope
- Primary objective: a 2-part phase built with the swarm takes <= 75% of the wall time of the same phase built sequentially, on a medium real task, with tokens <= 115% of sequential and zero extra missed defects. Safety is a constraint on this, not the goal
- A paper estimate in the spec showing that today a 2-part swarm phase runs 4 builder turns and 1 review against 2 and 1 sequential, and that after the fix it runs 2 builder turns in parallel and 1 review, with turn and slot arithmetic for the chosen design for both a pooled config and the default two-seat config
- Only fix-plan steps 1-3 of the swarm audit (docs/swarm-audit.md, 'Fix plan for Opus')
- F2: plan exactly one executor turn per part; the part's letter index picks the seat
- F2: a second slot runs for a part only if its first turn ended blocked, with `secondPass: "when-blocked"` as the default (the audit's switch `build.parallel.secondPass`: "never" | "when-blocked" | "always")
- F3: compute the slot check (pipeline.ts:458, parallel-decision.ts:42) from the real scheduler limits and the per-part seat assignment
- F3: when the parts would queue behind each other (for example both parts' turns need the same provider with one slot and no pool), decide sequential with a clear reason instead of running a slower parallel build
- F3: with two distinct providers (the default pair) the two parts run on different seats at the same time
- F1: the phase spec prompts require, for each phase, either independent parts each with exactly one `Files:` line (comma-separated repo paths, non-overlapping across parts), or an explicit statement that the parts are not independent
- Deliberately re-record the parallel-off-baseline golden and check the diff is only the intended prompt change
- Tests for F2: parts-run.test.ts, combine-record.test.ts, turn-resume-parts.test.ts, parts-review.test.ts, parallel-pipeline.test.ts
- Tests for F3: parallel-decision.test.ts, run-loop-scheduler.test.ts, and a new case in parallel-fallback-pipeline.test.ts
- Tests for F1: spec.test.ts, spec-swarm-pipeline.test.ts, parallel-off-baseline.test.ts

### Out of scope
- Audit findings F4-F14
- The reviewer swarm
- Item 7
- Any change to Harness Anything
- Weakening any safety guarantee or the gate

### Acceptance criteria
1. A fake-provider run of a 2-part phase records exactly 2 builder turns and 1 review
2. In a fake run where a part's first turn ends blocked, that part gets its second slot
3. A part whose first turn does not end blocked gets no second turn under the default `secondPass` setting
4. The combine record verifies with one record per part
5. Part A and Part B are assigned seats by letter index, so with two distinct providers they use different seats
6. With a pair config of two distinct providers and fake providers, both parts start within 2 s of each other
7. With the same provider on both seats and no pool, the parallel decision is sequential and the recorded reason says the parts would queue
8. The free-slot figure used by the decision is derived from the scheduler limits and the per-part seat assignment, not from a sum of all pool seats
9. A scripted spec reply without `Files:` lines builds sequentially and produces a warning
10. A scripted spec reply with exactly one non-overlapping `Files:` line per part builds in parallel
11. Every prompt that asks for or rewrites a phase spec requires either one `Files:` line per independent part or an explicit statement that the parts are not independent
12. Resuming an interrupted part that has one planned turn reopens at that exact turn
13. With build.parallel.enabled false, the golden test passes after one deliberate re-record, and the golden diff contains only the intended spec-prompt text change
14. Git verification, continuity checks C1-C5, hashing, read-attestation, commit-neutrality, the turn ledger and exact-turn resume per part behave as before, shown by their existing tests passing
15. The gate record is still tied to the build stamp and no gate check is removed or loosened
16. The spec contains the before and after turn counts and the turn and slot arithmetic for both a pooled config and the default two-seat config
17. On a medium real task, a 2-part swarm phase takes <= 75% of the sequential wall time of the same phase
18. On that same comparison, swarm tokens are <= 115% of sequential tokens
19. On that same comparison, the swarm misses zero defects beyond those the sequential build misses
20. Typecheck passes
21. All tests named for the three fixes pass using fake providers only, with no real provider calls
22. `npx tsc -p evals/sw5/tsconfig.json` passes
23. The boundary scan passes
24. The full test suite is run no more than once per phase

### Constraints
- With build.parallel.enabled false, behaviour is byte-identical apart from the intended spec-prompt change (golden test)
- Git verification, continuity checks C1-C5, hashing, read-attestation, commit-neutrality, the turn ledger and exact-turn resume per part must hold exactly as today
- Resume of a part with one planned turn must still reopen at the exact turn
- The gate record stays tied to the build stamp; the gate must not be weakened
- Follow this repository's conventions and reuse what is already there
- Tests use fake providers only; no real provider calls
- Typecheck, the named tests, `npx tsc -p evals/sw5/tsconfig.json` and the boundary scan must pass
- Do not run the full suite more than once per phase
- The repository is OSA itself (TypeScript), on branch feat/swarm-speed-fixes

### Research plan
- Topic: Making OSA's parallel part build faster than its sequential build while keeping resume, verification and gate guarantees
- Time range: last 2 years
- Items:
  1. scheduler-concurrency-feasibility | Deciding whether parallel work can really overlap | How should per-provider slot limits and a fixed task-to-seat assignment be checked so that a run is called parallel only when all parts can hold a slot at once, including when provider fallback is on? | modules: general-web, github-debug
  2. independent-task-decomposition-prompts | Prompting for independent parts with declared files | What prompt wording and output format reliably make a planning model produce non-overlapping, independent file sets, or state that the work cannot be split? | modules: general-web, github-debug
  3. parallel-agent-speed-and-tokens | Speed and token cost of parallel coding agents | What determines wall time and token overhead when two coding agents build separate parts followed by one review, and what task size is needed to reach 75% of sequential time? | modules: general-web
  4. conditional-step-resume | Resuming a plan with a conditional second step | How can a step that runs only after a blocked result be recorded so that resume after an interruption reaches the same decision and reopens the exact turn? | modules: general-web, github-debug, stackoverflow
  5. concurrent-start-tests | Deterministic tests of simultaneous starts | How can Node tests with fake providers prove that two tasks overlap, or start within a time bound, without timing flakiness on Windows? | modules: general-web, stackoverflow
- Official docs to read:
  - Node.js
  - Node.js test runner
  - TypeScript
  - npm
  - Git
  - git worktree
  - Zod
  - Claude Code
  - OpenCode
  - Codex CLI
- Academic searches:
  - (none)
- Prior-art searches:
  - parallel coding agents git worktree orchestrator declared file ownership
  - genie multi agent worktree orchestration
  - Invoker parallel agent task runner worktree
  - parallel-code run AI coding agents in git worktrees

## Assumptions
- [risky] The 75% wall time, 115% token and zero-extra-missed-defect targets cannot be measured with fake providers. This build delivers the turn counts, overlap tests and paper estimate, and reports the three targets as unverified until a real comparison is run.
- [risky] A 'medium real task' means two independent parts of about 5 to 10 minutes of builder work each in a real repository with dependencies. The paper estimate states the break-even condition (builder turn at least half the review time plus twice the swarm overhead) and says where the 75% target would not be met.
- [risky] The changed build stamp makes the existing real gate record invalid, so the swarm will not engage until the gate is run again. Running the real gate and installing the new build are left to the person.
- [risky] The gate and comparison harness under evals/sw5 is updated only as far as one turn per part requires (expected turn counts, fake builders, kill and resume point). Its kill and resume check must still prove exact-turn resume, and the audit's harness improvements are not built.
- [risky] Part letter index picks from the seats allowed to build, wrapping around when there are fewer seats than parts. Extra pool providers outside the pair do not receive first turns; pool settings only change how many turns a provider can run at once.
- [risky] When a first turn ends blocked, the second slot goes to the other building seat (the same seat if there is only one) and may wait for that seat to be free. If the second turn is also blocked, the part stops as it does today.
- [risky] Dropping the routine second turn also drops its implicit check of the first turn's work. The single combined review and test-suite gate are relied on to catch defects, and no replacement pass is added.
- [risky] A resumed part follows the turn plan it started with. If the saved state cannot show that plan, including parts started by an older build with two planned turns, resume refuses without changing anything rather than guessing.
- [risky] Whether the parts would queue is judged from the first-turn seat assignment and configured limits only. Possible provider fallback, rate limits or a blocked second turn do not count as available concurrency.
- [risky] Phase specs keep the Part A and Part B headings in both cases. The current instruction that Part B holds work depending on Part A applies only when the parts are declared not independent.
- [risky] 'Phase spec prompts' covers the first-phase prompt, the architecture rewrite, the spec merge and any instruction for writing the next phase's spec. The prompt change applies even with parallel building switched off, so the golden is re-recorded once for it.
- [risky] Once specs carry `Files:` lines, the swarm can engage in real runs and reach the known unfixed faults F5 to F8 (parts that cannot be resumed, install output in commits, leftover worktrees, late dirty-tree refusal). The setting stays off by default, and turning it on is not advised until those are fixed.
- [safe] With `secondPass` set to "never" a blocked part stops, and with "always" each part runs two turns as it does now. The speed targets apply only to the default setting with no blocked turns.
- [safe] The 'not independent' statement is plain text in the spec with the `Files:` lines left out, so the existing missing-line fallback handles it. A missing or invalid declaration is a warning and never fails the spec stage.
- [safe] The new `secondPass` setting and the changed default behaviour are recorded in docs/osa/DEFAULT_CHANGES.md, following the repository's convention.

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
