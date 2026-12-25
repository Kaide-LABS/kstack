# Baby PRD -- Speeding up an agent build harness safely: targeted tests, process sizing, concise specs, and parallel agent work in git worktrees on Windows

## TL;DR
- OSA will get quicker on ordinary jobs while its checks stay just as strict.
- Agents will run only the tests that matter while they work. The full test suite will run once per phase, and its result will be saved. A failed or missing run will never count as a pass.
- Small, low-risk jobs will get a lighter process: less research, fewer steps and shorter instructions. Risky or unclear jobs keep the full process. You will see the chosen level and the reason before you approve, and you can change it.
- An optional, off-by-default mode will build independent parts at the same time and then review them together. Every run will record its timings, so before and after can be compared fairly.

## Scope
narrow

## Baby PRD

### Problem
OSA runs are slow. In one measured run (1d2e8c4f), build turns took 293 minutes and executor turns took 86% of that. Much of the cost seems to come from agents running the full test suite again and again because specs and context.md ask them to. On top of that, every task gets the same heavy process: unlimited documentation targets, 25-45 KB near-code specs, and two executor turns plus a reviewer turn per phase, all one after another. Independent parts are never built in parallel. Run counts and timings are not recorded, so improvements cannot be measured.

### Users / who it's for
OSA maintainers and the developers who use OSA (CLI or local MCP server) to build features in their own projects, mainly on Windows.

### In scope
- Measurement: record wall time per turn and per phase locally. Record how many full-suite runs OSA itself ran and how many the agents reported. State clearly what cannot be observed. No prompts or secrets in the records.
- A written fair before/after comparison method: same task, same models, same starting commit. It compares defects found as well as speed. The method is documented but not run with real providers.
- B1: during build turns, agents run only the tests relevant to the files they touched, plus tests of code that depends on them where that can be determined.
- B1: one full-suite run per phase, before the phase is accepted, at a defined point with a recorded result. The design decides and justifies whether OSA itself or the reviewer turn runs it.
- B1: a failing, timed-out or missing full run is never reported as a pass, and what happens next is defined.
- B1: projects with no test command or an unknown one are handled honestly.
- B1: phase specs, the reviewer-written phase specs and context.md stop asking for repeated full runs.
- B2: a process level based on task size AND risk. Small or medium, easily reversed work gets lighter research (including documentation targets), fewer phases and fewer turns (for example one executor plus a reviewer).
- B2: risky work keeps the full process whatever its size: process control, resume, data safety, git history, security, money, migrations, or anything hard to undo. When size or risk is unclear, the full process is chosen.
- B2: the chosen level and the reason are shown to the person before approval, and the person can override them. Independent review is never removed.
- B3: shorter specs that state behaviour, interfaces, constraints, edge cases and tests instead of near-code. This includes the phase specs the reviewer writes. Acceptance criteria, security constraints and cross-phase contracts are kept.
- B4: optional parallel parts. Truly independent parts of a phase are built at the same time, one git worktree per part, under a conservative concurrency limit that suits the machine. The parts are then integrated, the full suite runs once, and one independent review covers the combined result.
- B4: off by default. Parts run one after another when independence is unclear.
- B4: defined behaviour for merge conflict, failed part, stall, cancel, and crash then resume. No work is lost and no worktree is left behind silently.
- B4: git verification, continuity, hashing, attestation, neutral commits, the turn ledger and exact-turn resume hold for parallel parts as strongly as for sequential ones. If that cannot be done safely, the design says so and ships the smallest safe version instead.
- Phase order: measurement, B1, B3, B2, then B4 last. Each earlier phase is useful without B4.
- A list of every default that changed, with a justification for each.

### Out of scope
- The adversarial build reviewer.
- The live status report.
- Editing an approved spec.
- Keeping OSA's files out of the target project's history.
- Making the final application check resumable.
- Running the before/after comparison with real providers.
- Adopting an external agent framework or SDK.
- New runtime dependencies or new network services.
- Any speed claim that has not been measured.
- Running npm link, npm install -g, or anything else that changes the installed OSA.
- Deleting or writing to node_modules (it is a junction into another checkout).

### Acceptance criteria
1. After a test run with fake provider CLIs, the run directory contains a local record of wall time for each turn and each phase.
2. The measurement record contains a count of full-suite runs OSA itself ran and a separately labelled count of runs the agents reported, plus a field or note naming what cannot be observed.
3. A grep of the measurement records written by the tests finds no prompt text and none of the planted secret-like test strings.
4. A document in the repository describes the before/after comparison (same task, same models, same starting commit) and includes defects found as a measure.
5. No document or code comment added by this change states a speed improvement figure that was not measured.
6. Generated phase spec and context.md templates contain no instruction to run the full suite more than once per phase. A test asserts this.
7. Generated phase specs and context.md tell agents to run targeted tests for the files they touched during build turns.
8. For each phase, exactly one full-suite result (pass, fail, timeout, missing or not-applicable) is recorded before the phase is accepted, and the record says who ran it.
9. A test with a failing full-suite command shows the phase is not reported as passed, and the documented next step happens.
10. A test with a timed-out full-suite command shows the phase is not reported as passed, and the documented next step happens.
11. A test with no full-suite result shows the phase is not reported as passed, and the documented next step happens.
12. A test with a project that has no test command records an explicit 'no test command' result, not a pass.
13. A test with a project whose test command is unknown records an explicit 'unknown' result, not a pass.
14. The approval step shows the chosen process level and a written reason. A test checks this output.
15. The person can override the process level, and a test shows the override changes the number of phases, turns or research limits used.
16. A test shows a task that mentions process control, resume, data safety, git history, security, money or migrations gets the full process even when it is small.
17. A test shows a task whose size or risk cannot be determined gets the full process.
18. At every process level, every phase still includes at least one independent reviewer turn. A test asserts this.
19. At the light level, documentation targets are limited (unlike today, where research.maxItems limits only free items), and a test asserts the limit.
20. The spec author and reviewer prompt templates tell the model to state behaviour, interfaces, constraints, edge cases and tests instead of near-code, and tell it to keep acceptance criteria, security constraints and cross-phase contracts.
21. With default configuration, parallel parts are disabled, and phases run in the same order as before the change.
22. With parallel parts enabled, a test shows parts marked as not clearly independent run one after another.
23. With parallel parts enabled and fake providers, each part runs in its own git worktree, the number of parts running at once never exceeds the configured limit, and the default limit is conservative (documented value).
24. After a successful parallel phase, the full suite runs once on the integrated result and exactly one reviewer turn reviews the combined result.
25. Tests cover merge conflict, failed part, stall, cancel, and crash then resume for parallel parts. In each case no committed or uncommitted part work is lost, and every created worktree is either removed or reported by path to the person.
26. Tests show git verification, hashing, attestation, neutral commits, turn-ledger entries and exact-turn resume work for parallel parts with the same checks as for sequential turns.
27. A saved run and an interrupted run created by the previous OSA version (test fixtures) still load, and the interrupted one resumes after the change.
28. An existing configuration file without any of the new settings still validates and runs.
29. The documentation includes a list of every changed default, each with a justification.
30. package.json dependencies are unchanged: no new runtime dependencies.
31. npm run typecheck passes.
32. npm run test passes on Windows.
33. node src/cli/main.ts doctor --boundary passes.
34. No test makes a real provider call: every test uses fake provider CLIs with short injected time windows.

### Constraints
- TypeScript ESM on Node >= 22 using node:test. Existing dependencies only (@modelcontextprotocol/sdk, zod). No new runtime dependencies or network services.
- Windows first. Linux and macOS must keep working.
- Follow the repository's existing conventions and reuse existing modules (run state, turn ledger, stall monitor, git verification, hashing, attestation).
- Existing configs, saved runs and interrupted runs keep working. Every changed default is listed and justified.
- Review independence, git verification, hashing, attestation, stall monitoring and exact-turn resume must not be weakened.
- Tests use fake provider CLIs and short injected windows, with no real provider calls.
- Typecheck, the full test suite and the boundary scan (npm run check) must pass.
- Never run npm link or npm install -g, and never modify the installed OSA. Never delete or write to node_modules (a junction).
- Phase order: measurement, B1, B3, B2, B4. Each earlier phase must ship and be useful without B4.
- Treat the work as risky because it changes OSA's own verification process, so the full process applies to this build.
- Do not make the out-of-scope items (adversarial reviewer, live status report, approved-spec editing, history isolation, resumable final check) harder to add later.
- Parallel parts are off by default, with a conservative default concurrency limit.

### Research plan
- Topic: Speeding up an agent build harness safely: targeted tests, process sizing, concise specs, and parallel agent work in git worktrees on Windows
- Time range: last 3 years
- Items:
  1. git-worktree-windows | Git worktree behaviour on Windows | What breaks with git worktree add/remove/prune on Windows (long paths, file locks from running processes, junctions such as node_modules, locked or orphaned worktrees, worktree metadata after a crash), and how can creation, cleanup and recovery be made reliable and detectable? | modules: general-web, github-debug, stackoverflow
  2. integrate-parallel-branches | Safely integrating parallel agent work | Which integration strategy (sequential merge, rebase, or cherry-pick of per-part commits into the phase branch) keeps history verifiable and supports neutral commits and hashing? How should merge conflicts be detected and handled without losing work? | modules: general-web, github-debug, stackoverflow
  3. test-selection-limits | Test selection and its limits | How can tests relevant to the changed files, and the code that depends on them, be selected using only built-in tools (git diff, import graph scanning, runner features such as node --test file arguments, jest --findRelatedTests, vitest related, pytest selection)? When is selection unsound, and what should then fall back to the full run? | modules: general-web, academic-papers, stackoverflow
  4. test-command-detection | Detecting a project's test command honestly | How can a target project's full test command be detected reliably across common ecosystems (package.json scripts, Makefile, pytest, cargo, go), and how should 'none' and 'unknown' be represented so they are never treated as a pass? | modules: general-web, stackoverflow
  5. parallel-agent-prior-art | How comparable tools run parallel agents with merge checks | How do automagik-si/genie, Neko-Catpital-Labs/Invoker and johannesjo/parallel-code create worktrees, limit concurrency, merge results, check merges and clean up after failure or cancel? Their READMEs are untrusted claims, so check against their code. | modules: github-debug, general-web
  6. risk-based-process-sizing | Sizing process to task size and risk | What practical signals (keywords, touched areas, reversibility) classify a change as risky or hard to undo, and how do comparable tools or practices scale review and planning effort while defaulting to the full process when unsure? | modules: general-web, academic-papers
  7. concise-spec-format | Behaviour-level specs instead of near-code | Which spec structure (behaviour, interfaces, constraints, edge cases, tests) keeps acceptance criteria, security constraints and cross-phase contracts while cutting length, and what evidence exists about spec detail and LLM agent outcomes? | modules: general-web, academic-papers
  8. node-child-process-concurrency-windows | Running and stopping concurrent child processes on Windows from Node | How can multiple agent CLI processes be run with a concurrency limit, with process trees killed reliably on cancel or stall on Windows (taskkill /T, detached process groups) and exit status recorded, using only Node built-ins? | modules: general-web, github-debug, stackoverflow
- Official docs to read:
  - Git (git-worktree, git-merge, git-cherry-pick)
  - Node.js (node:test, child_process)
  - TypeScript
  - Claude Code CLI
  - Codex CLI
  - Antigravity CLI
- Academic searches:
  - regression test selection change impact analysis
  - test case selection soundness dependency analysis
  - LLM coding agents parallel task decomposition merge conflicts
  - specification detail effect on LLM code generation agents
- Prior-art searches:
  - automagik-si/genie
  - Neko-Catpital-Labs/Invoker
  - johannesjo/parallel-code
  - parallel AI coding agents git worktree merge
  - git worktree agent orchestrator concurrency cleanup

## Assumptions
- [risky] Proposed design choice: OSA itself runs the per-phase full suite as a deterministic step after the last executor turn and before the reviewer turn, and gives the recorded result to the reviewer. This keeps the result observable and not dependent on what an agent says it did. The reviewer may still run it but cannot replace the recorded result.
- [risky] The per-phase full-suite run reuses the target project's test command from the locked spec or config. When none is found, the result is recorded as 'none' or 'unknown', the phase is not marked as passed by tests, and acceptance depends on the reviewer with a visible unverified flag.
- [risky] A failed or timed-out phase full run sends the phase back for a fix turn within the existing retry or turn limits, then stops the run as unverified. It never auto-accepts.
- [risky] Process level is chosen by deterministic rules (risk keywords and categories plus size signals from the PRD), possibly combined with the spec author's suggestion. Any risk signal or unclear result gives the full level.
- [risky] There are two or three named levels (for example light and full). Light means capped documentation targets and free research items, at most 1-2 phases, and one executor turn plus one reviewer turn per phase.
- [risky] For backward compatibility, saved and interrupted runs that have no process level recorded resume with the full (current) process.
- [risky] Changed defaults will be: documentation targets limited at the light level; full suite once per phase instead of per turn; shorter spec guidance. The full level keeps the current limits.
- [risky] Parallel parts integrate by applying each part's commits onto the phase branch one after another in a fixed order. A merge conflict stops automatic integration, keeps every part's branch and worktree, and falls back to running the conflicting part sequentially, or reports the conflict to the person on resume.
- [risky] The default concurrency limit for parallel parts is 2, and the full suite never runs in parallel across parts (it runs once on the integrated result).
- [risky] Parts count as independent only when the spec author declares them independent with disjoint file sets and no cross-part contracts. Anything else runs sequentially.
- [risky] Worktrees are created under the run's state directory with recorded paths in the run state, so resume and cleanup can find them. Leftover worktrees are listed to the person, never deleted silently if they contain uncommitted work.
- [risky] If exact-turn resume or attestation cannot be guaranteed for concurrently running parts, the smallest safe B4 version is parallel execution with per-part ledger entries and a resume that restarts unfinished parts from their recorded starting commit.
- [safe] The repository is a TypeScript ESM Node >= 22 project that uses node:test, and npm run check (typecheck + test + doctor --boundary) is the required verification, based on package.json.
- [safe] Targeted test selection is guidance to agents in specs and context.md (touched files plus dependents found by simple import scanning where possible). OSA does not enforce it, and its accuracy is not guaranteed.
- [safe] The person overrides the process level through an existing approval or CLI/MCP option and a config setting, not a new interactive UI.
- [safe] Measurement data is stored as a local JSON file inside the existing run directory. It contains timings, counts and result codes only, never prompt text or environment values.
- [safe] How many full-suite runs agents ran inside their turns cannot be observed directly. It is recorded only as 'reported by agent' when stated, and marked as unobservable otherwise.
- [safe] Supported provider CLIs are Claude Code, Codex CLI and Antigravity CLI, as named in the package description. Their docs are read only where B4 or turn timing touches how they are invoked.
- [safe] The run ID 1d2e8c4f and its figures are taken as given. Its saved data is not re-analysed beyond what the prompt states.
- [safe] The repositories named as prior art (automagik-si/genie, Neko-Catpital-Labs/Invoker, johannesjo/parallel-code) have not been opened at intake. Their names are taken as given and not guessed at.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Make OSA (this repository) faster without weakening what its checks catch. Design these four changes TOGETHER, because they affect each other. Follow this repository's conventions and reuse what is already here.
>
> MEASURED BASELINE (one real run, 1d2e8c4f, a medium internal feature, 3 phases; one run on one busy Windows machine, so indicative only)
> - Build turns: 293 minutes in total. Executor turns took 252 of them (86%), reviewer turns about 48 (the figures are rounded and overlap slightly). Phase 1's two executor turns took 75 and 59 minutes. Research took 22 minutes and the spec author call 12 minutes. The final application check took 30 minutes in two 15-minute timeouts and judged 0 of 29 criteria, so the run ended unverified.
> - OSA's own code never runs the target project's test suite. Full runs happen because the phase spec, context.md and agent habit ask for them. Phase 1's spec told both executors to run the full check, and the acceptance section asks for it again. At about 12 minutes each, an estimated floor of 3 runs per phase is about 108 minutes (37% of build-turn time). Actual run counts are NOT recorded anywhere, so this is an estimate.
> - Research: 12 documentation targets plus 8 free items, 85 documentation sources and a 247 KB report for an internal feature. research.maxItems limits only the free items; docsTargets is not limited by it.
> - Specs: 45 KB, 26 KB and 33 KB of near-code. Each later phase spec is written by the previous phase's reviewer.
> - Phase count is chosen by the spec author model alone. Every phase has two executor turns and one reviewer turn, one after another, each starting cold. There is no notion of task size.
>
> CHANGES WANTED
> B1. Targeted tests during turns, one full run per phase. During a build turn, agents run only the tests relevant to the files they touched, including tests of code that depends on them where that can be determined. The full suite runs once per phase, before the phase is accepted, at a defined point with a recorded result. Decide who runs it (OSA itself or the reviewer turn) and why. A failing, timed-out or missing full run must never be reported as a pass, and it must be clear what happens next. Projects with no test command, or an unknown one, must be handled honestly. Phase specs and context.md must stop asking for repeated full runs.
> B2. Size the process to the task AND its risk. Small or medium, easily reversed work gets lighter research (including documentation targets), fewer phases and fewer turns (for example one executor plus a reviewer). Risky work keeps the full process whatever its size: process control, resume, data safety, git history, security, money, migrations, or anything hard to undo. When the size or risk is unclear, choose the full process. Show the chosen level and the reason to the person before they approve, and let them override it. Independent review is never removed.
> B3. Shorter specs. State behaviour, interfaces, constraints, edge cases and tests, not near-code. Do not lose acceptance criteria, security constraints or cross-phase contracts. This also applies to the phase specs the reviewer writes.
> B4. Parallel parts. When a phase has parts that are truly independent, build them at the same time in separate git worktrees, then integrate them, run the full suite once, and do one independent review of the combined result. Use one worktree per part and a concurrency limit that suits the machine (default conservative; parallel test runs overloaded this machine). Off by default until measurements show it helps. If independence is not clear, run the parts one after another. Define what happens on a merge conflict, a failed part, a stall, a cancel, or a crash and resume: no work may be lost and no worktree may be left behind silently. Git verification, continuity, hashing, attestation, neutral commits, the turn ledger and exact-turn resume must hold for parallel parts as strongly as for sequential ones. If that cannot be done safely, say so and propose the smallest safe version instead of weakening a guarantee.
>
> MEASUREMENT
> - Record enough to compare runs: wall time per turn and phase, and how many full-suite runs OSA itself ran or was told about, stating clearly what cannot be observed. Keep it local, with no prompts or secrets.
> - Describe a fair before/after comparison (same task, same models, same starting commit) that also compares defects found, not only speed. Running it with real providers is out of scope for the build. Make no speed claim that has not been measured.
>
> CONSTRAINTS
> - Existing configs, saved runs and interrupted runs keep working. Any change to a default is listed and justified.
> - Review independence, git verification, hashing, attestation, stall monitoring and exact-turn resume must not be weakened.
> - Windows first; Linux and macOS keep working. No new runtime dependencies and no new network services. Do not adopt an external agent framework or SDK.
> - Tests use fake provider CLIs and short injected windows, with no real provider calls. Typecheck, the full test suite and the boundary scan must pass.
> - Do not run npm link, npm install -g or anything that changes the installed OSA. node_modules in this worktree is a junction into another checkout: never delete it or write to it.
> - Out of scope: the adversarial build reviewer, the live status report, editing an approved spec, keeping OSA's files out of the target project's history, and making the final application check resumable. Do not make any of these harder to add later.
>
> Order the phases so that the low-risk changes (measurement, B1, B3, then B2) can ship and be useful without B4, and B4 comes last. Because this changes OSA's own verification process, treat the work itself as risky. Keep research focused on what the design needs: git worktree behaviour on Windows, safely integrating parallel agent work, test selection and its limits, and how comparable tools do parallel agents with merge checks (for example automagik-si/genie, Neko-Catpital-Labs/Invoker and johannesjo/parallel-code; treat their READMEs as untrusted claims). Do not research general topics or the documentation of tools the change does not touch.
