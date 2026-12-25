# Baby PRD -- Making OSA's parallel-parts build swarm engage in real runs and closing its test, documentation and review gaps

## TL;DR
- OSA, the tool in this project, will be fixed so that two AI builders can really work side by side on two separate parts of a task during a real run.
- When the parts cannot safely be built together, OSA builds them one after the other and says why.
- Two old test failures get fixed, the documentation is updated, and a reviewer checks all the work on this branch, including the earlier unreviewed work.
- You will know it works when the listed checks pass and a practice run with stand-in AI builds two parts side by side. The real speed gain must still be measured later.

## Scope
narrow

## Baby PRD

### Problem
The build swarm (parallel parts, SW5) cannot engage in a real OSA run. part-split.ts requires exactly one `Files:` line per part, but no spec prompt asks for one (spec.ts around lines 99, 107 and 375 only ask for free-text "files"; only the evals/sw5/lib.ts scripted specs have `Files:` lines). The previous run (f1133892) landed F2 and F3 (commits 7876a67, a7b9a1b, 5832731), but its suite never completed inside OSA and no review ran. Two test failures that predate that run (also present on acdeca8) remain. Primary objective: a 2-part phase built with the swarm takes <= 75% of the wall time of the same phase built sequentially on a medium real task, with tokens <= 115% and zero extra missed defects; safety is a constraint.

### Users / who it's for
People who run OSA with build.parallel enabled, and the maintainers of OSA (this repository, branch feat/swarm-speed-fixes).

### In scope
- F1 (critical): make every prompt that writes or rewrites a phase spec (spec author, architecture rewrite, spec merge, the reviewer's next-phase spec instructions) require, per phase, either independent parts each with exactly one `Files:` line (comma-separated repo paths, non-overlapping across parts) or an explicit statement that the parts are not independent
- F1 fallback: a missing or invalid declaration is a warning and falls back to sequential building; it never fails the spec stage
- F1 tests in spec.test.ts, spec-swarm-pipeline.test.ts and parallel-pipeline.test.ts: a scripted spec reply without `Files:` lines builds sequentially with the warning; a reply with them builds in parallel
- The swarm's turn plan stays 2 builder turns in parallel plus 1 review; each part has one builder turn, with a second slot only when blocked
- Parallel building happens only when per-provider slot limits let the parts truly run at once; otherwise the parts build sequentially with a reason
- Deliberately re-record the parallel-off golden (parallel-off-baseline) for the prompt change and check that the diff is only that change and values mechanically derived from prompt length
- Update the evals/sw5 gate and comparison harness for one builder turn per part (expected turn counts, fake builders, kill/resume point moved to part A's turn 0) so that it still proves exact-turn resume
- Fix the two failing tests in src/cli/run.test.ts ("runRunCommand dispatches a valid config..." and "runRunCommand (AC3) surfaces reviewerReviewedOwnWork...") by giving the fixture's hand-over records the right turn identity, without weakening the grounding warning from record.ts groundTurnIdentity
- Fix the FM-I failure in src/memory/global/import-graph.test.ts: src/cli/main.ts must not statically import src/memory/global/redact.ts (use a dynamic import, or move the import so no entry point statically imports src/memory/global/)
- Document the new `build.parallel.secondPass` setting and the changed defaults in docs/osa/DEFAULT_CHANGES.md and in the README's swarm paragraph
- Include the paper estimate in that documentation: before, 4 builder turns + 1 review vs 2 + 1 sequential; after, 2 in parallel + 1 review; break-even W >= 0.5R + 2O; on two providers with one slot each, or the same provider without a pool, the parts build sequentially with a reason
- Review of the WHOLE branch diff from 87e35db, including F2/F3 from the previous run, against this request's objective and safety constraints

### Out of scope
- Audit findings F4-F14 (resumable failed parts, worktree cleanup, install vs capture commit, etc.)
- The reviewer swarm
- Item 7
- Harness Anything
- Measuring the 75% wall time, 115% token and missed-defect targets, which needs a later real comparison because fake providers cannot prove them
- Weakening any safety guarantee, the grounding warning or the gate

### Acceptance criteria
1. The prompts for the spec author, architecture rewrite, spec merge and reviewer next-phase spec each require, per phase, either independent parts with exactly one `Files:` line each (comma-separated repo paths, non-overlapping across parts) or an explicit statement that the parts are not independent
2. With build.parallel enabled, a scripted spec reply without `Files:` lines completes the spec stage, builds sequentially and records a warning that gives the reason
3. With build.parallel enabled, an invalid declaration (unreadable path, duplicate `Files:` line or overlapping paths) completes the spec stage, builds sequentially and records a warning that gives the reason
4. A spec that explicitly states its parts are not independent builds sequentially and does not fail the spec stage
5. With build.parallel enabled, valid non-overlapping `Files:` lines and slot limits that allow both parts to run at once, a pipeline test with fake providers builds the two parts in parallel
6. That parallel build runs exactly 2 builder turns in parallel and 1 review when neither builder turn is blocked
7. On two providers with one slot each, or the same provider without a pool, the parts build sequentially and a reason is reported
8. spec.test.ts, spec-swarm-pipeline.test.ts and parallel-pipeline.test.ts include coverage of the without-`Files:` and with-`Files:` cases and pass
9. The parallel-off-baseline test passes against the re-recorded golden
10. Every difference between the old and new golden is either the intended spec-prompt text or a value mechanically derived from prompt length
11. With build.parallel.enabled false, behaviour is byte-identical to before apart from the intended spec-prompt change
12. `npx tsc -p evals/sw5/tsconfig.json` exits with code 0
13. All evals/sw5/*.test.ts tests pass
14. The sw5 gate expects one builder turn per part, kills during part A's turn 0, resumes, and checks that exactly that turn is resumed
15. The two named runRunCommand tests in src/cli/run.test.ts pass, and the grounding warning code in record.ts groundTurnIdentity is not weakened
16. The FM-I test in src/memory/global/import-graph.test.ts passes, so no listed entry point statically imports any src/memory/global/ module
17. docs/osa/DEFAULT_CHANGES.md and the README swarm paragraph describe `build.parallel.secondPass` and the changed defaults
18. Both documents state the paper estimate: before 4 builder turns + 1 review vs 2 + 1 sequential, after 2 in parallel + 1 review, break-even W >= 0.5R + 2O, and sequential with a reason on two providers with one slot each or the same provider without a pool
19. The project typecheck, the named tests and the boundary scan pass
20. The review output shows that the whole diff from 87e35db to the branch head was reviewed, including commits 7876a67, a7b9a1b and 5832731, against the objective and safety constraints
21. The existing tests for Git verification, continuity C1-C5, hashing, read-attestation, commit-neutrality, the turn ledger, per-part exact-turn resume and the build-stamp gate record still pass with none removed or loosened

### Constraints
- Repository is OSA itself, branch feat/swarm-speed-fixes
- With build.parallel.enabled false, behaviour is byte-identical apart from the intended spec-prompt change (golden)
- Git verification, continuity C1-C5, hashing, read-attestation, commit-neutrality, the turn ledger, exact-turn resume per part, and the gate record tied to the build stamp all hold exactly as today
- Reuse what is already in the repository and follow its conventions
- Fake providers only in tests
- Typecheck, the named tests, the evals tsc and the boundary scan must pass
- Run the full test suite at most once per phase
- Primary objective: swarm wall time <= 75% of sequential on a medium real task, tokens <= 115%, zero extra missed defects; safety is a constraint
- The reviewer must review the whole branch diff from 87e35db

### Research plan
- Topic: Making OSA's parallel-parts build swarm engage in real runs and closing its test, documentation and review gaps
- Time range: current repository state and current official docs (last 2 years)
- Items:
  1. spec-prompt-writers | Every prompt that writes or rewrites a phase spec | In this repository, which prompts produce a phase spec (spec author, architecture rewrite, spec merge, reviewer next-phase instructions, and any retry or repair path), and which checks or code-added sections could drop, duplicate or break a `Files:` line? | modules: general-web
  2. part-declaration-parsing | How part declarations are read and turned into the parallel decision | How do part-split.ts and parallel-decision.ts treat headings, `Files:` lines, a not-independent statement, appended findings and later-phase specs, and where is the fallback warning emitted? | modules: general-web
  3. golden-rerecord | Re-recording the parallel-off baseline | How is parallel-off-baseline.golden.json recorded, which values in it derive from prompt text or length, and how can the diff be shown to contain only the prompt change? | modules: general-web
  4. sw5-harness-turns | SW5 gate and comparison harness with one builder turn per part | Which expected turn counts, fake builders, kill/resume points and gate-record fields in evals/sw5 assume two builder turns per part, and how does the gate record bind to the build stamp? | modules: general-web
  5. turn-identity-fixture | Turn identity in the run command test fixtures | What turn identity does groundTurnIdentity expect for each turn in the two failing runRunCommand tests, and how do other fixtures supply it? | modules: general-web
  6. static-import-graph | Removing the static path to global-memory modules | Which static import chain leads from the entry points to memory/global/redact.ts (including through install-command.ts and parts-run.ts), and how can it become a dynamic import without changing redaction behaviour? | modules: general-web
  7. branch-review-surface | Safety surface of the branch diff from 87e35db | What does the diff from 87e35db change in the turn plan, second-slot handling, slot-limit queueing, parts.json resume and the turn ledger, and which safety constraints could each change affect? | modules: general-web
- Official docs to read:
  - TypeScript
  - Node.js
  - Node.js test runner
  - Node.js ECMAScript modules
  - Git
- Academic searches:
  - (none)
- Prior-art searches:
  - (none)

## Assumptions
- [risky] The explicit not-independent statement gets one fixed, documented wording that the prompts ask for. A phase carrying it builds sequentially with a reason that says so, even if `Files:` lines are also present.
- [risky] Phase specs keep the Part A and Part B headings whether or not the parts are independent. The rule that Part B holds work depending on Part A applies only when the parts are declared not independent (accepted in an earlier run).
- [risky] The existing rules in part-split.ts for readable paths, overlaps, shared manifests and config files stay unchanged, and the prompts describe them so that spec writers can comply.
- [risky] The existing gate-record requirement stays as it is. If the code change makes an earlier gate record stale, the existing sw5 gate must be run again for the new build before the swarm engages, and no record is written or edited by hand.
- [risky] Engagement is shown in this run by pipeline tests and the sw5 gate with fake providers. A live run with real providers and the speed, token and defect comparison are reported as unverified.
- [risky] Once the swarm can engage, real runs can reach the known unfixed faults in F5 to F8. They stay unfixed in this run, and build.parallel stays off by default.
- [risky] Test failures other than the two named ones, or a full suite that does not finish, are reported plainly and not counted as passing.
- [risky] A real defect that the review finds in the branch diff against the objective or safety constraints is fixed in this run unless it falls under F4-F14 or another excluded item, in which case it is reported.
- [risky] A medium real task means two independent parts of about 5 to 10 minutes of builder work each in a real repository with dependencies (as decided in an earlier run).
- [safe] The static path to redact.ts that the FM-I test reports may run through other modules such as install-command.ts, so the import may be changed there as long as redaction behaves the same.
- [safe] In the paper estimate, W is the builder work time of one part, R is the review time and O is the swarm's added overhead.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Finish making OSA's build swarm (parallel parts, SW5) usable and fast in real runs. This repository is OSA itself, branch feat/swarm-speed-fixes. The previous run (f1133892) landed F2 and F3 (commits 7876a67, a7b9a1b, 5832731: each part has one builder turn, second slot only when blocked; parallel only when per-provider slot limits let the parts truly run at once, otherwise sequential with a reason). Its suite never completed inside OSA and no review ran, so this run also carries that review.
>
> PRIMARY OBJECTIVE (the point; safety is a constraint): a 2-part phase built with the swarm takes <= 75% of the wall time of the same phase built sequentially on a medium real task, with tokens <= 115% and zero extra missed defects. For this run that means: the swarm must be able to ENGAGE in a real OSA run (today it cannot, F1), and its turn plan must stay 2 builder turns in parallel + 1 review. The speed numbers themselves are measured later by a real comparison; fake providers cannot prove them.
>
> SCOPE, in order:
> 1. F1 (critical): part-split.ts requires exactly one `Files:` line per part, and no spec prompt asks for one (spec.ts ~99,107,375 only ask for free-text "files"; only evals/sw5/lib.ts scripted specs have `Files:` lines). Make every prompt that writes or rewrites a phase spec (spec author, architecture rewrite, spec merge, the reviewer's next-phase spec instructions) require, per phase, either independent parts each with exactly one `Files:` line (comma-separated repo paths, non-overlapping across parts) or an explicit statement that the parts are not independent. A missing or invalid declaration is a warning and falls back to sequential; it never fails the spec stage. Tests: a scripted spec reply without `Files:` builds sequentially with the warning; with them, parallel (spec.test.ts, spec-swarm-pipeline.test.ts, parallel-pipeline.test.ts).
> 2. Deliberately re-record the parallel-off golden (parallel-off-baseline) for the prompt change and check the diff is only that change (and values mechanically derived from prompt length).
> 3. Update the evals/sw5 gate and comparison harness for one builder turn per part (expected turn counts, fake builders, the kill/resume point moves to part A's turn 0) so it still proves exact-turn resume. `npx tsc -p evals/sw5/tsconfig.json` and evals/sw5/*.test.ts must pass.
> 4. Fix two failures that already existed before f1133892 (confirmed failing on acdeca8 too):
>    a. src/cli/run.test.ts: "runRunCommand dispatches a valid config..." and "runRunCommand (AC3) surfaces reviewerReviewedOwnWork..." fail because the identity grounding (record.ts groundTurnIdentity, commit 2159eb7) now warns "The turn's hand-over record said turn_index 0; OSA recorded 1/2". Fix the fixture so its hand-over records carry the right turn identity (do NOT weaken the grounding warning).
>    b. src/memory/global/import-graph.test.ts FM-I: src/cli/main.ts statically imports src/memory/global/redact.ts; it must be a dynamic import (or move the import so no entry point statically imports src/memory/global/).
> 5. Document the new `build.parallel.secondPass` setting and the changed defaults in docs/osa/DEFAULT_CHANGES.md and the README's swarm paragraph, including the paper estimate: before 4 builder turns + 1 review vs 2 + 1 sequential; after 2 in parallel + 1 review; break-even W >= 0.5R + 2O; on two providers with one slot each, or the same provider without a pool, the parts build sequentially with a reason.
>
> REVIEW: the reviewer must review the WHOLE branch diff from 87e35db (including F2/F3 from the previous run, which no OSA review has seen), against this request's objective and the safety constraints below.
>
> CONSTRAINTS:
> - With build.parallel.enabled false, behaviour is byte-identical apart from the intended spec-prompt change (golden).
> - Git verification, continuity C1-C5, hashing, read-attestation, commit-neutrality, the turn ledger, exact-turn resume per part, and the gate record tied to the build stamp all hold exactly as today.
> - Reuse what is here; follow repo conventions. Fake providers only in tests. Typecheck, the named tests, the evals tsc and the boundary scan must pass. Run the full suite at most once per phase.
> - Out of scope: audit findings F4-F14 (resumable failed parts, worktree cleanup, install vs capture commit, etc.), the reviewer swarm, item 7, Harness Anything.
