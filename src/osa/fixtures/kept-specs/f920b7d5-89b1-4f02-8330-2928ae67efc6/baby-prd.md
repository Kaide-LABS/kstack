# Baby PRD -- Making an AI build orchestrator faster through deterministic per-commit test verification, risk-based process sizing, shorter specs and safe parallel git-worktree execution

## TL;DR
- OSA will spend less time on each build while catching the same problems it catches today.
- Agents will run only the tests related to what they changed. OSA will then run the whole test suite once for each version of the code and show the reviewer the result.
- Small, low-risk tasks will get a lighter process, but only when there is clear evidence for it. Specs will get shorter, and building independent parts at the same time will be added last and left off by default.
- Every run will record timings and test results locally. You'll know it works when the new tests, typecheck and boundary scan pass and the recorded numbers can be compared between runs.

## Scope
narrow

## Baby PRD

### Problem
One measured OSA run of a medium feature spent 293 minutes in build turns, about 86% of it in executor turns. Agents repeatedly run the full target test suite because specs and context.md ask them to (an estimated 108 minutes, never recorded). Research is not capped for documentation targets. Specs are 26 to 45 KB of near-code. Every task gets the same three-turn-per-phase process, whatever its size. The work must cut this time without weakening review independence, git verification, hashing, attestation, stall monitoring or exact-turn resume.

### Users / who it's for
People who run OSA on their own projects, and the OSA maintainers who need trustworthy measurements to compare versions.

### In scope
- Measurement phase: record wall time per turn and per phase, OSA-run full-suite results (result, duration, tested commit) and agent-reported runs labelled separately; state clearly what cannot be observed; store it locally with no prompts, secrets or test output; a failure to write measurements must not fail the build
- A written fair before/after comparison method: same task, same models, same starting commit, repeated runs, and comparing defects found as well as speed
- B1: phase specs and context.md tell agents to run only the tests relevant to the files they touched, including tests of dependent code where that can be determined, and stop asking for repeated full runs
- B1: OSA runs the full suite deterministically once per code state, after each phase's code changes and before the reviewer turn, and gives the reviewer the result
- B1: each result is tied to the exact commit tested; any code change (fix, retry, reviewer change, resume) makes it stale and the suite runs again; commits that touch only OSA files under runs/ do not count as code changes; every attempt is kept; a phase is accepted only on the result for the commit being accepted
- B1: a failing, timed-out, cancelled or missing run is never reported as a pass; it gets at most one bounded fix turn through the existing retry mechanisms, then the run stops as unverified and resumable, with all work kept
- B1: tests that were already failing before the build can be detected (through a baseline run, or an honest 'cannot tell')
- B1 security: the test command comes from config, or is detected from the project, shown to the person and approved with the spec; it is fixed for the run; changes to it or to the project script it calls are reported; it runs through the existing process runner with no model-controlled shell text, with OSA secrets removed from its environment and a [OSA: truncated, the planner wrote 458 characters]
- B1: a missing or unknown test command is recorded as exactly that; the run may continue on the reviewer's verdict, but the phase and the final summary say its tests are unverified
- B2: light or full process level. Light means capped research (free items, documentation targets and sources per target), fewer phases, and one executor turn plus one independent reviewer turn per phase. Full keeps today's process
- B2: light must be earned with positive evidence of small size, easy reversal and no risky area; keywords alone never select light; any risk signal, uncertainty or disagreement selects full
- B2: the level and the reason are shown before approval; the person can override in either direction; choosing light for flagged work needs an explicit acknowledgement, which is recorded; independent review is never removed
- B2: if the files actually changed in a light run touch a risky area, OSA stops before accepting that phase and asks the person
- B3: spec and reviewer-written phase-spec prompts ask for behaviour, interfaces, constraints, edge cases and tests instead of near-code, keeping acceptance criteria, security constraints and cross-phase contracts; a deterministic check confirms every locked acceptance criterion is mapped to a phase; size is guidance only
- B4: optional parallel parts (off by default, limit 2) in git worktrees under a short, recorded path outside the main tree, then integration, one full-suite run on the integrated commit and one independent review of the combined result
- B4: parts run one after another when independence is unclear; no automatic integration if the files actually changed overlap or go outside what was declared; defined handling for merge conflict, failed part, stall, cancel and crash/resume, with no lost work and no worktree left behind silently
- B4: never recursively delete through a junction or symlink; no shared writable node_modules by default; git verification, continuity, hashing, attestation, neutral commits, the turn ledger and exact-turn resume hold per part, or parallel execution is not shipped and the reason is documented
- Backward compatibility: existing configs, saved runs and interrupted runs keep working; an older interrupted run finishes under its original process; every default change is listed and justified
- Tests using fake provider CLIs, fake test commands and short injected windows

### Out of scope
- The adversarial build reviewer
- The live status report
- Editing an approved spec
- Keeping OSA's files out of the target project's history
- Making the final application check resumable
- Running the before/after comparison with real providers
- Any speed claim that has not been measured
- New runtime dependencies, new network services, or external agent frameworks/SDKs
- Research into provider CLI docs, TypeScript or general topics
- npm link, npm install -g, or any change to the installed OSA

### Acceptance criteria
1. After a test run with a fake provider, the run directory contains a measurement record with wall time for every turn and phase, and each OSA full-suite run has result, duration and tested commit SHA
2. Agent-reported test runs appear in the measurement record with a label that is different from OSA-run results
3. The measurement record contains no prompt text, no secret values and no test output (verified by a test that injects marker strings into each and searches the record for them)
4. When writing measurements is made to fail (for example an unwritable path), the build still completes, as shown by a test
5. A document in the repository describes the before/after comparison: same task, same models, same starting commit, repeated runs, and defects found as well as time
6. The phase spec and context.md templates no longer instruct agents to run the full test suite repeatedly, and do instruct them to run tests relevant to the touched files and their dependents
7. With a fake test command, OSA runs the full suite exactly once per distinct code commit before each reviewer turn, and the reviewer prompt includes that result and the commit SHA
8. After a fix, retry, reviewer code change or resume changes the code, the previous result is marked stale and a new run happens on the new commit (verified by a test)
9. A commit that changes only files under runs/ does not trigger a new full-suite run (verified by a test)
10. Every full-suite attempt for a phase is kept, and the phase is accepted only when a passing result exists for the exact commit being accepted
11. A fake test command that fails, times out, is cancelled or is missing is never recorded as a pass; after at most one fix turn the run stops as unverified, can be resumed, and all committed and uncommitted work is still present
12. A failure that already existed at the baseline is reported as pre-existing (or as 'cannot tell' when there is no baseline), not as a new failure and not hidden
13. The test command is never read from model-written text: a test where the model output contains a test command shows OSA ignoring it
14. Before the build starts, the detected test command is shown with the spec and needs approval; a run without approval does not execute it
15. Changing the test command or the referenced package.json script during the build produces a reported warning in the run record
16. The test process runs with no OSA secret environment variables present (verified with a fake command that dumps its environment)
17. When the timeout expires, the whole process tree of the test command is killed, including a child process (verified on Windows by a test)
18. A fake test command that produces no output for longer than the stall window but less than the test timeout is not killed
19. With no test command configured or detected, the phase record and final summary both say 'tests unverified' and never 'passed'
20. Before approval, the intake output shows a process level (light or full) and a reason
21. A prompt containing no risk keywords but no positive evidence of small size and reversibility is classified as full
22. Any risk signal, uncertainty, or disagreement between signals results in full
23. Choosing light for work flagged as risky is rejected unless an explicit acknowledgement is given, and the acknowledgement is stored in the run record
24. A light run uses exactly one executor turn and one reviewer turn per phase and respects caps on research free items, documentation targets and sources per target
25. In a light run whose changed files touch a configured risky area, OSA stops before accepting the phase and asks the person, rather than continuing (verified by a test)
26. A deterministic check fails the spec stage if any locked acceptance criterion is not mapped to at least one phase (verified by a test)
27. The spec author and reviewer phase-spec prompts ask for behaviour, interfaces, constraints, edge cases and tests and explicitly discourage near-code
28. Parallel parts are off in the default config, and the default part limit is 2
29. With parallel enabled and two parts declared independent, a test with a fake provider creates two worktrees under the recorded short path outside the main tree, integrates them, runs the full suite once on the integrated commit and runs one review
30. When the files actually changed overlap or fall outside a part's declared files, automatic integration does not happen (verified by a test)
31. Tests cover merge conflict, failed part, stall, cancel and crash/resume for parallel parts; in each case no commit or uncommitted change is lost and no worktree remains unrecorded
32. Worktree cleanup never deletes recursively through a junction or symlink (verified by a test where a junction points at a sentinel directory that survives cleanup)
33. An interrupted part resumes at the exact turn, not by restarting from its starting commit; otherwise parallel execution is not enabled and a design note explains why
34. Loading a saved run and an interrupted run from before this change works, and the interrupted run continues under its original process
35. Every changed default is listed with a justification in the changelog or docs
36. The existing provider tests for Claude Code, OpenCode, Codex CLI, Antigravity CLI and GitHub Copilot CLI still pass
37. Typecheck, the full test suite and the boundary scan pass
38. No new entries are added to runtime dependencies in package.json

### Constraints
- Phase order: measurement, B1, B3, B2, B4; each phase must be shippable on its own, and the build can stop before B4
- Treat the whole work as risky (full process)
- Follow repository conventions and reuse existing code: process runner, retry mechanisms, turn ledger, hashing, attestation, stall monitor
- Windows first; Linux and macOS keep working
- No new runtime dependencies, no new network services, no external agent framework or SDK
- All five providers keep working: Claude Code, OpenCode, Codex CLI, Antigravity CLI, GitHub Copilot CLI
- Review independence, git verification, hashing, attestation, stall monitoring and exact-turn resume must not be weakened
- Existing configs, saved runs and interrupted runs keep working; every default change is listed and justified
- Tests use fake provider CLIs, fake test commands and short injected windows; no real provider calls; keep the added tests fast and robust under heavy load (the suite already takes 12 to 20 minutes)
- Typecheck, the full test suite and the boundary scan must pass
- Never run npm link or npm install -g; never delete or write to the node_modules junction in this worktree
- Measurement data stays local and contains no prompts, secrets or test output
- Out-of-scope features must not be made harder to add later

### Research plan
- Topic: Making an AI build orchestrator faster through deterministic per-commit test verification, risk-based process sizing, shorter specs and safe parallel git-worktree execution
- Time range: last 3 years
- Items:
  1. git-worktree-windows-cleanup | Git worktree behaviour and cleanup on Windows | How do git worktree add/remove/prune/lock behave on Windows, including long paths, junctions/symlinks inside worktrees, locked files and crash leftovers, and how can worktrees be removed safely without following junctions? | modules: general-web, github-debug, stackoverflow
  2. verifiable-integration | Integrating parallel work with verifiable history | Should parts be integrated with merge or cherry-pick, so that history stays verifiable (continuity, hashing, attestation, neutral commits), conflicts are detected without losing work, and the integrated commit can be tested once? | modules: general-web, github-debug, stackoverflow
  3. test-selection-soundness | Test selection and when it is unsound | How can agents pick tests relevant to the files they touched and their dependents, and in which cases (dynamic imports, config, shared fixtures, generated code) is that selection unsound, so that a full run is still required? | modules: general-web, academic-papers, stackoverflow
  4. test-command-detection | Detecting and safely running a project's test command | How can a test command be detected from a project (package.json scripts and common ecosystems), run without shell text with a cleaned environment and process-tree kill on Windows, and how can pre-existing failures be detected with a baseline run? | modules: general-web, stackoverflow, github-debug
  5. risk-based-sizing | Risk-based process sizing | What positive evidence (diff size, file areas, reversibility) can soundly justify a lighter change process, and how do change-risk classification practices avoid false 'low risk' decisions? | modules: general-web, academic-papers
  6. parallel-agent-prior-art | Prior art: genie, Invoker, parallel-code | In their code (READMEs treated as untrusted claims), how do automagik-si/genie, Neko-Catpital-Labs/Invoker and johannesjo/parallel-code create worktrees, check merges and overlap, handle failures/cancel/resume, and clean up? | modules: github-debug
- Official docs to read:
  - git worktree
  - git merge
  - git cherry-pick
  - Node.js child_process
  - Node.js test runner
- Academic searches:
  - regression test selection soundness dependency analysis
  - risk-based change classification software process
- Prior-art searches:
  - automagik-si/genie
  - Neko-Catpital-Labs/Invoker
  - johannesjo/parallel-code

## Assumptions
- [risky] 'What cannot be observed' covers at least: how many test runs agents actually make inside provider sessions (only self-reports are available), and time spent inside the provider waiting for tokens versus running tools
- [risky] Agents' targeted test selection is guided by prompt instructions (spec and context.md); OSA does not run or enforce the per-turn tests itself, and the per-phase full run is the guarantee
- [risky] A baseline full-suite run happens once on the starting commit before the first phase whenever an approved test command exists; this adds one suite duration to each run, and 'cannot tell' is recorded if it is skipped or fails to run
- [risky] Detecting a test command covers at least the package.json 'test' script and is executed as program plus argument list (for example the package manager binary with 'test') through the existing runner, without a shell
- [risky] The change check for the test command hashes the approved command and the content of the package.json script entry it calls (and any obviously referenced config file only if cheap to identify); other indirect changes are reported as not monitored
- [risky] Default full-suite timeout is 30 minutes and can be configured; the stall window is not applied to the test process, and only the total timeout applies
- [risky] If an interrupted run is missing the new fields in its saved state, it is treated as created by the old version and keeps its original process (no per-phase suite, full level, sequential)
- [risky] Process-level classification combines deterministic signals (declared file areas, risky-area path patterns, estimated size) with the intake model's assessment; any missing signal or disagreement yields full, and full is the default
- [risky] Risky areas are detected after a phase by matching changed file paths against a configurable list of patterns, plus the intake-stated risky areas; an unmatched path in a light run that cannot be classified counts as risky
- [risky] The acceptance-criterion mapping check relies on stable criterion IDs and requires each phase spec to list the IDs it covers; it runs both after the spec author and after each reviewer-written phase spec
- [risky] Parallel parts integrate through cherry-pick or merge onto the phase branch in a fixed part order, chosen after research; on conflict the integration is aborted, part branches/worktrees are kept and recorded, and the run stops for the person
- [risky] The worktree base path defaults to a short directory such as a drive-root-level or user-temp folder named after the run ID, recorded in run state; it is configurable
- [risky] Parts get their own node_modules only when the person configures an install step; by default parts run without installing, and tests needing dependencies run after integration in the main tree
- [risky] The default changes are: per-phase OSA full-suite run turned on when a test command is approved, and spec templates changed to targeted testing; parallel stays off and the process level defaults to full
- [safe] Measurements are stored as a JSON file inside each run's existing runs/<id>/ directory, using the repository's existing file-writing helpers
- [safe] The single bounded fix turn after a failing full-suite run counts against the existing retry budget, not a new separate budget
- [safe] Light-level caps default to small values (for example 3 free research items, 3 documentation targets, 3 sources per target, at most 2 phases); exact numbers are configurable
- [safe] The prior-art repositories are named but no URLs were given; they are reviewed through public GitHub search, and if any cannot be found that is recorded and not guessed at
- [safe] A design note for B4 (including the go/no-go decision on exact-turn resume for parts) is stored in the repository's existing docs location

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Make OSA (this repository) faster without weakening what its checks catch. Design these four changes TOGETHER, because they affect each other. Follow this repository's conventions and reuse what is already here.
>
> MEASURED BASELINE (one real run, 1d2e8c4f, a medium internal feature, 3 phases; one run on one busy Windows machine, so indicative only)
> - Build turns: 293 minutes in total. Executor turns took about 86% of that. Phase 1's two executor turns took 75 and 59 minutes. Research took 22 minutes and the spec author call 12 minutes. The final application check timed out twice (30 minutes) and judged 0 of 29 criteria, so the run ended unverified.
> - OSA's own code never runs the target project's test suite. Full runs happen because the phase spec, context.md and agent habit ask for them. At about 12 minutes each, an estimated floor of 3 runs per phase is about 108 minutes (37% of build-turn time). Actual run counts are NOT recorded, so this is an estimate.
> - Research: 12 documentation targets plus 8 free items, 85 documentation sources and a 247 KB report for an internal feature. research.maxItems limits only the free items, not docsTargets.
> - Specs: 45 KB, 26 KB and 33 KB of near-code. Each later phase spec is written by the previous phase's reviewer.
> - Phase count is chosen by the spec author model alone. Every phase has two executor turns and one reviewer turn, one after another, each starting cold. There is no notion of task size.
>
> CHANGES WANTED
> B1. Targeted tests during turns, one full run per accepted state.
> - During a build turn, agents run only the tests relevant to the files they touched, including tests of code that depends on them where that can be determined. Phase specs and context.md must stop asking for repeated full runs.
> - OSA itself runs the full suite once at the end of each phase's code changes, as a deterministic step before the reviewer turn, and gives the reviewer the result.
> - The result is tied to the exact commit tested. If code changes after that (a fix, a retry, a reviewer change or a resume), the result no longer counts and the suite runs again on the new commit. "Once" means once per code state, never reusing a result for different code. Keep every attempt's result; a phase is accepted only on the result for the commit being accepted. A commit that changes only OSA's own files under runs/ does not count as a code change.
> - A failing, timed-out, cancelled or missing run is never reported as a pass. It gets at most one bounded fix turn using the existing retry mechanisms, then the run stops as unverified and can be resumed, with all work kept. Tests that were already failing before the build must be detectable (a baseline run or an honest "cannot tell"), so that an existing failure is neither blamed on the build nor hidden.
> - SECURITY: the test command is executed by OSA, so it must never be silently taken from model-written text. It comes from config, or is detected from the project and shown to the person, who approves it before the build along with the spec. It is fixed for the run; if it or the project script it calls changes during the build, that is reported. Run it through the existing process runner with no model-controlled shell text, OSA's secrets removed from its environment, and a configurable timeout that kills the whole process tree. Do not apply the stall window if it would kill a long silent test run.
> - No test command, or an unknown one, is recorded as exactly that, never as a pass. The run may continue on the reviewer's verdict, but the phase and the final summary must clearly say its tests are unverified.
> B2. Size the process to the task AND its risk.
> - Light work gets capped research (including documentation targets and sources per target), fewer phases, and one executor turn plus one independent reviewer turn per phase. Full work keeps today's process.
> - Light must be EARNED with positive evidence of small size, easy reversal and no risky area. The absence of risk words is not evidence of low risk. Keywords alone must never select light. Any risk signal, uncertainty or disagreement selects full. Risky areas: process control, resume, data safety, git history, security or authentication, money, migrations, concurrency, verification itself, or anything hard to undo.
> - Show the level and the reason before approval, and let the person override it in either direction. Choosing light for work flagged as risky needs an explicit acknowledgement, which is recorded. Independent review is never removed.
> - If the files actually changed turn out to touch a risky area during a light run, stop before accepting that phase and ask the person; never continue silently at light.
> B3. Shorter specs. State behaviour, interfaces, constraints, edge cases and tests, not near-code. Do not lose acceptance criteria, security constraints or cross-phase contracts. This also applies to the phase specs the reviewer writes. Check deterministically that every locked acceptance criterion is still mapped to a phase. Use size as guidance, never as a reason to cut required content.
> B4. Parallel parts, LAST and separable. When a phase has parts that are truly independent, build them at the same time in separate git worktrees, integrate them, run the full suite once on the integrated commit, and do one independent review of the combined result.
> - Off by default until measurements show it helps. Default limit 2 parts at once. If independence is not clear, run the parts one after another. After the parts finish, check the files each one really changed: if they overlap or go outside what was declared, do not integrate automatically.
> - Put worktrees in a short, recorded path outside the main working tree (Windows path limits). Never recursively delete through a junction or symlink. Do not share a writable node_modules between parts by default.
> - Define what happens on a merge conflict, a failed part, a stall, a cancel, or a crash and resume. No committed or uncommitted work may be lost, and no worktree may be left behind silently.
> - Git verification, continuity, hashing, attestation, neutral commits, the turn ledger and exact-turn resume must hold for parallel parts as strongly as for sequential ones. Parts must keep exact-turn resume. If that cannot be done safely, do not ship parallel execution: stop after the design, say why, and leave the sequential path in place. Restarting an unfinished part from its starting commit is NOT an acceptable fallback.
>
> MEASUREMENT
> - Record enough to compare runs: wall time per turn and phase, OSA's own full-suite runs with their result, duration and tested commit, and agent-reported runs labelled separately. State clearly what cannot be observed. Keep it local, with no prompts, secrets or test output. A failure to write measurements must not fail the build.
> - Describe a fair before/after comparison (same task, same models, same starting commit, repeated runs) that also compares defects found, not only speed. Running it with real providers is out of scope. Make no speed claim that has not been measured.
>
> CONSTRAINTS
> - Existing configs, saved runs and interrupted runs keep working. An interrupted run from an older version finishes under the process it started with. Any change to a default is listed and justified.
> - Review independence, git verification, hashing, attestation, stall monitoring and exact-turn resume must not be weakened.
> - All FIVE supported providers must keep working: Claude Code, OpenCode, Codex CLI, Antigravity CLI and GitHub Copilot CLI.
> - Windows first; Linux and macOS keep working. No new runtime dependencies and no new network services. Do not adopt an external agent framework or SDK.
> - Tests use fake provider CLIs, fake test commands and short injected windows, with no real provider calls. Keep the tests fast: this repository's suite already takes about 12 to 20 minutes, and some tests fail only under heavy load. Typecheck, the full test suite and the boundary scan must pass.
> - Do not run 
> [... the rest of the request is not repeated here ...]
