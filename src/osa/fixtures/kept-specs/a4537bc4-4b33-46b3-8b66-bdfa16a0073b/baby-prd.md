# Baby PRD -- Matching OSA's phase-spec part shape and `Files:` declarations to the builder turns the build runs, without changing its safety guarantees

## TL;DR
- OSA's plan for each build step will list only the pieces that will really be built, so none is left undone and then marked as failed.
- The option to build two independent pieces at the same time will be able to switch on in a real run; when it cannot, OSA says why and builds one after the other.
- Two older failing checks get fixed, the written guides get updated, and all recent work on this branch gets reviewed.
- You will know it works when the named checks pass using stand-in AI services; whether it is actually faster is measured later in a real comparison.

## Scope
narrow

## Baby PRD

### Problem
The parallel-parts build swarm (SW5) cannot engage in a real OSA run and the spec's part shape does not match the build. (1) The spec prompt always asks for '## Part A (first agent)' and '## Part B (second agent)' (spec.ts ~107), but a light run has one executor turn plus one reviewer, so Part B is never built and the reviewer fails the phase (smoke run 2026-12-03, run 0287dcbe). (2) part-split.ts requires exactly one `Files:` line per part, but no spec prompt asks for one. (3) Two test failures predate run f1133892. (4) The previous run's F2 and F3 changes (7876a67, a7b9a1b, 5832731) never had a completed suite inside OSA or a review. Primary objective: a 2-part phase built with the swarm takes <= 75% of the wall time of the same phase built sequentially on a medium real task, with tokens <= 115% and zero extra missed defects. Safety is a constraint on that objective.

### Users / who it's for
People running OSA builds, especially those who enable parallel parts, and the maintainer of the OSA repository.

### In scope
- PART SHAPE: the spec prompts are told how many builder turns / parts the build will run and write exactly that many parts: one part with no A/B split when the build has a single builder turn; Part A and Part B only when two builder turns or two swarm parts will build them
- PART SHAPE: the builder prompt and reviewer prompt agree with the same part count; tests cover light and full levels and parallel on and off in spec.test.ts and prompt.test.ts, plus a pipeline test where a light run's single builder is assigned all the phase's work and the reviewer does not fail it for an unassigned part
- F1: when the build may run parts in parallel, every prompt that writes or rewrites a phase spec (spec author, architecture rewrite, spec merge, the reviewer's next-phase spec instructions) requires either independent parts each with exactly one `Files:` line (comma-separated repo paths, non-overlapping across parts) or an explicit statement that the parts are not independent
- F1: a missing or invalid declaration is a warning and falls back to sequential; it never fails the spec stage
- F1: tests in spec.test.ts, spec-swarm-pipeline.test.ts and parallel-pipeline.test.ts show that a scripted spec reply without `Files:` builds sequentially with the warning, and with them builds in parallel
- The part-shape change and the F1 change touch the same prompts and are designed together
- The swarm's turn plan stays 2 builder turns in parallel plus 1 review
- Deliberately re-record the parallel-off golden (parallel-off-baseline) for the prompt changes and check that the diff is only those changes and values mechanically derived from prompt length
- Update the evals/sw5 gate and comparison harness for one builder turn per part (expected turn counts, fake builders, kill/resume point moved to part A's turn 0) so it still proves exact-turn resume
- Fix the two src/cli/run.test.ts failures ('runRunCommand dispatches a valid config...' and 'runRunCommand (AC3) surfaces reviewerReviewedOwnWork...') by making the fixture's hand-over records carry the right turn identity, without weakening the grounding warning from record.ts groundTurnIdentity
- Fix the src/memory/global/import-graph.test.ts FM-I failure: src/cli/main.ts must not statically import src/memory/global/redact.ts (use a dynamic import, or move the import so no entry point statically imports src/memory/global/)
- Document the part-shape rule, the new `build.parallel.secondPass` setting and the changed defaults in docs/osa/DEFAULT_CHANGES.md and the README's swarm paragraph, including the paper estimate: before, 4 builder turns + 1 review vs 2 + 1 sequential; after, 2 in parallel + 1 review; break-even W >= 0.5R + 2O; on two providers with one slot each, or [OSA: truncated, the planner wrote 426 characters]
- Review of the WHOLE branch diff from 87e35db, including F2/F3 from the previous run, against this request's objective and safety constraints

### Out of scope
- Audit findings F4-F14
- The reviewer swarm
- Item 7
- Any change to Harness Anything
- The smoke run's other findings (light-risk refusals, misleading failure output, exit-code docs, CLI resume of terminal-started runs), which are a later run
- Measuring the wall-time, token and missed-defect targets: they are measured later by a real comparison, and fake providers cannot prove them
- Weakening any safety guarantee, the grounding warning or the gate

### Acceptance criteria
1. For a build with a single builder turn, every prompt that writes or rewrites a phase spec asks for exactly one part and does not ask for a Part A / Part B split, as asserted by tests
2. For a build with two builder turns or two swarm parts, the spec prompts ask for Part A and Part B, as asserted by tests
3. The builder prompt and reviewer prompt state the same part count as the spec prompt for light and full levels with parallel on and off, as asserted in spec.test.ts and prompt.test.ts
4. A pipeline test shows a light run's single builder is assigned all of the phase's work and the reviewer does not fail the phase for an unassigned part
5. When the build may run parts in parallel, the spec author, architecture rewrite, spec merge and reviewer next-phase spec instructions each require either one `Files:` line per independent part (comma-separated repo paths, non-overlapping across parts) or an explicit statement that the parts are not independent
6. A scripted spec reply without `Files:` lines completes the spec stage, builds sequentially and records a warning giving the reason
7. A scripted spec reply with invalid `Files:` lines, including paths overlapping across parts, completes the spec stage, builds sequentially and records a warning
8. A scripted spec reply with a valid `Files:` line in each of two independent parts builds in parallel with fake providers, through the real pipeline path from spec reply to parallel decision
9. A parallel two-part phase runs exactly 2 builder turns, which overlap in time, followed by 1 review, as asserted with fake providers
10. With build.parallel.enabled false, the diff of the re-recorded parallel-off golden contains only the intended spec, builder and reviewer prompt changes and values mechanically derived from prompt length
11. The parallel-off-baseline test passes against the re-recorded golden
12. `npx tsc -p evals/sw5/tsconfig.json` exits 0
13. All evals/sw5/*.test.ts tests pass, expecting one builder turn per part
14. The evals/sw5 gate kills at part A's turn 0 and shows that the resume continues at that exact turn
15. Both named src/cli/run.test.ts tests pass, and the turn-identity grounding warning logic in record.ts is not weakened
16. src/memory/global/import-graph.test.ts passes, and no entry point statically imports a file under src/memory/global/
17. docs/osa/DEFAULT_CHANGES.md and the README's swarm paragraph describe the part-shape rule, `build.parallel.secondPass`, the changed defaults, the before and after turn counts, the break-even W >= 0.5R + 2O, and the cases where parts build sequentially with a reason
18. Typecheck passes and the boundary scan passes
19. A review covering the whole branch diff from 87e35db, including commits 7876a67, a7b9a1b and 5832731, is completed and recorded

### Constraints
- Repository is OSA itself, branch feat/swarm-speed-fixes
- Primary objective: a 2-part swarm phase takes <= 75% of the sequential wall time on a medium real task, with tokens <= 115% and zero extra missed defects; the swarm must be able to engage in a real OSA run, and every phase spec must contain exactly the parts the build will run
- With build.parallel.enabled false, behaviour is unchanged apart from the intended spec, builder and reviewer prompt changes
- Git verification, continuity C1-C5, hashing, read-attestation, commit-neutrality, the turn ledger, exact-turn resume per part, and the gate record tied to the build stamp all hold exactly as today
- Reuse what is already here and follow repo conventions (TypeScript, Node.js >= 22, node --test)
- Fake providers only in tests
- Typecheck, the named tests, the evals tsc and the boundary scan must pass
- Run the full test suite at most once per phase

### Research plan
- Topic: Matching OSA's phase-spec part shape and `Files:` declarations to the builder turns the build runs, without changing its safety guarantees
- Time range: last 2 years
- Items:
  1. node-test-runner | Node.js test runner behaviour | How do node --test file selection, concurrency and filtering work on Node 22+ for running only the relevant tests, including on Windows? | modules: general-web
  2. node-dynamic-import | Dynamic import in TypeScript on Node | What is the correct way to turn a static import into a dynamic one in an ESM TypeScript entry point so types are kept and the module is not loaded at startup? | modules: general-web
  3. git-worktree-parallel | Git worktrees for parallel parts | Which Git worktree behaviours affect two builders committing at once and an interrupted part being resumed? | modules: general-web, stackoverflow
- Official docs to read:
  - Node.js
  - Node.js test runner
  - TypeScript
  - Git
  - git worktree
  - Zod
- Academic searches:
  - (none)
- Prior-art searches:
  - (none)

## Assumptions
- [risky] The builder turn count follows the process level of the phase: a light phase has one builder turn and gets one part; a full phase has two builder turns, or two swarm parts, and gets Part A and Part B. Light runs still never build in parallel, as the current code decides.
- [risky] The mechanical spec check becomes count-aware: a newly authored single-builder spec that still splits into Part A and Part B is rejected with the same handling a missing part gets today. This does not apply to `Files:` declarations, which only ever warn.
- [risky] If the process level changes after a spec is written (a level chosen at approval, or a light phase resumed before full phases), the spec is not redone. The builder and reviewer prompts follow the turns actually run and assign every part in the spec, so a single builder gets both Part A and Part B. Two builders given a one-part spec are each assigned the whole phase.
- [risky] 'The build may run parts in parallel' means build.parallel.enabled is true and the phase is not light. Later refusals, such as slot limits, a token cap or a closed gate, still apply at build time and fall back to two sequential builder turns for Part A and Part B.
- [risky] Provider seat assignment and slot limits are not changed. The swarm engages only where the existing configuration lets both parts' first builder turns run at once.
- [risky] Parallel parts stay off by default. Because the gate record is tied to the build stamp, a person must re-run the swarm gate on the new build before real use; this run does not run paid real-provider gates or comparisons.
- [risky] Once the swarm can engage, real runs can reach the known unfixed faults among F4-F14, such as parts that cannot be resumed or leftover worktrees. These stay unfixed in this run.
- [risky] Review findings in the diff from 87e35db that break this request's objective or safety constraints are fixed in this run; findings that belong to out-of-scope items are only reported.
- [safe] A one-part spec describes the whole phase with no '## Part A' or '## Part B' headings.
- [safe] The instruction that Part B holds work depending on Part A applies only to sequential builds or when the parts are declared not independent.
- [safe] The missing or invalid declaration warning reuses the existing parallel-refusal warning, which is reported once per run.
- [safe] The existing untracked runs/ folder in the worktree is not part of this work and is left untouched.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Finish making OSA's build swarm (parallel parts, SW5) usable and fast in real runs, and fix the spec's part shape so a phase only has the parts that will actually be built. This repository is OSA itself, branch feat/swarm-speed-fixes. The previous run (f1133892) landed F2 and F3 (commits 7876a67, a7b9a1b, 5832731: each part has one builder turn, second slot only when blocked; parallel only when per-provider slot limits let the parts truly run at once, otherwise sequential with a reason). Its suite never completed inside OSA and no review ran, so this run also carries that review.
>
> PRIMARY OBJECTIVE (the point; safety is a constraint): a 2-part phase built with the swarm takes <= 75% of the wall time of the same phase built sequentially on a medium real task, with tokens <= 115% and zero extra missed defects. For this run that means: the swarm must be able to ENGAGE in a real OSA run (today it cannot, F1), its turn plan must stay 2 builder turns in parallel + 1 review, and every phase spec must contain exactly the parts the build will run (no part left unbuilt). The speed numbers are measured later by a real comparison; fake providers cannot prove them.
>
> SCOPE, in order:
> 1. PART SHAPE (critical, found by a real smoke run 2026-12-03, run 0287dcbe on the Harness Anything build of this code): the spec prompt always asks for "## Part A (first agent)" and "## Part B (second agent)" (spec.ts ~107). A light run's build has ONE executor turn plus one reviewer, so Part B was never built and the reviewer correctly failed the phase ("Part B was never assigned"). Fix: the spec prompts must be told how many builder turns / parts the build will run and write exactly that many parts: one part (no A/B split) when the build has a single builder turn; Part A and Part B only when two builder turns or two swarm parts will build them. The builder prompt and reviewer prompt must agree with the same count. Cover light and full levels and parallel on/off with tests (spec.test.ts, prompt.test.ts, a pipeline test where a light run's single builder is assigned all the phase's work and the reviewer does not fail it for an unassigned part).
> 2. F1 (critical): part-split.ts requires exactly one `Files:` line per part, and no spec prompt asks for one (spec.ts ~99,107,375 only ask for free-text "files"; only evals/sw5/lib.ts scripted specs have `Files:` lines). When the build may run parts in parallel, make every prompt that writes or rewrites a phase spec (spec author, architecture rewrite, spec merge, the reviewer's next-phase spec instructions) require either independent parts each with exactly one `Files:` line (comma-separated repo paths, non-overlapping across parts) or an explicit statement that the parts are not independent. A missing or invalid declaration is a warning and falls back to sequential; it never fails the spec stage. Tests: a scripted spec reply without `Files:` builds sequentially with the warning; with them, parallel (spec.test.ts, spec-swarm-pipeline.test.ts, parallel-pipeline.test.ts). Items 1 and 2 touch the same prompts; design them together.
> 3. Deliberately re-record the parallel-off golden (parallel-off-baseline) for the prompt changes and check the diff is only those changes (and values mechanically derived from prompt length).
> 4. Update the evals/sw5 gate and comparison harness for one builder turn per part (expected turn counts, fake builders, the kill/resume point moves to part A's turn 0) so it still proves exact-turn resume. `npx tsc -p evals/sw5/tsconfig.json` and evals/sw5/*.test.ts must pass.
> 5. Fix two failures that already existed before f1133892 (confirmed failing on acdeca8 too):
>    a. src/cli/run.test.ts: "runRunCommand dispatches a valid config..." and "runRunCommand (AC3) surfaces reviewerReviewedOwnWork..." fail because the identity grounding (record.ts groundTurnIdentity, commit 2159eb7) now warns "The turn's hand-over record said turn_index 0; OSA recorded 1/2". Fix the fixture so its hand-over records carry the right turn identity (do NOT weaken the grounding warning).
>    b. src/memory/global/import-graph.test.ts FM-I: src/cli/main.ts statically imports src/memory/global/redact.ts; it must be a dynamic import (or move the import so no entry point statically imports src/memory/global/).
> 6. Document the part-shape rule, the new `build.parallel.secondPass` setting and the changed defaults in docs/osa/DEFAULT_CHANGES.md and the README's swarm paragraph, including the paper estimate: before 4 builder turns + 1 review vs 2 + 1 sequential; after 2 in parallel + 1 review; break-even W >= 0.5R + 2O; on two providers with one slot each, or the same provider without a pool, the parts build sequentially with a reason.
>
> REVIEW: the reviewer must review the WHOLE branch diff from 87e35db (including F2/F3 from the previous run, which no OSA review has seen), against this request's objective and the safety constraints below.
>
> CONSTRAINTS:
> - With build.parallel.enabled false, behaviour is unchanged apart from the intended spec/builder/reviewer prompt changes (golden).
> - Git verification, continuity C1-C5, hashing, read-attestation, commit-neutrality, the turn ledger, exact-turn resume per part, and the gate record tied to the build stamp all hold exactly as today.
> - Reuse what is here; follow repo conventions. Fake providers only in tests. Typecheck, the named tests, the evals tsc and the boundary scan must pass. Run the full suite at most once per phase.
> - Out of scope: audit findings F4-F14, the reviewer swarm, item 7, Harness Anything, and the smoke run's other findings (light-risk refusals, misleading failure output, exit-code docs, CLI resume of terminal-started runs), which are a later run.
