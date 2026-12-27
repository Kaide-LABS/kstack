# Changed defaults

Every change to Harnessify's default behaviour is listed here, newest phase last. Each entry gives the change, the previous behaviour, the new behaviour, the justification, and how to opt out (or "none").

## Phase 1: measurement

### 1. Every run writes `.osa/runs/<id>/measurements.json`

- **Previous behaviour**: a run left no timing or test record beyond its events and turn ledger.
- **New behaviour**: every run writes a local measurement record (see `docs/osa/MEASURING.md`). It holds wall times, environment, seats, and what cannot be observed. It holds no prompts, secret values or test output.
- **Justification**: needed for trustworthy before/after comparisons. The record is local and never committed, and a failure to write it gives one warning and never fails the build.
- **Opt-out**: none.

### 2. Build-turn prompts include an optional test self-report paragraph

- **Previous behaviour**: build-turn prompts did not mention test reporting.
- **New behaviour**: each executor and reviewer prompt has one more paragraph, inviting the agent to write an optional JSON self-report of the tests it ran, at a path Harnessify gives it. Agents that ran no tests are told not to write the file. The paragraph does not change what agents must do.
- **Justification**: lets agents' own test runs be counted and labelled separately from Harnessify's results. Harnessify never treats a self-report as proof that tests passed.
- **Opt-out**: none.

### 3. No existing configuration default changed in Phase 1

- **Previous behaviour**: as documented in each config key.
- **New behaviour**: unchanged. The only additions are the two items above, and a new event name `measurements_write_failed`, which is emitted only when a measurement write fails.
- **Justification**: Phase 1 is measurement only. Behaviour that affects scheduling, retries, continuity, attestation, the stall monitor and resume is not changed.
- **Opt-out**: none.

## Phase 2: test command and its safe runner

### 1. The approval TL;DR shows the test command

- **Previous behaviour**: the approval summary said nothing about tests.
- **New behaviour**: the summary has one `**Test command:**` line naming the command, where it came from, and the total time limit. A repository with no command, or one Harnessify cannot determine, says so, and says its tests are unverified.
- **Justification**: the person approves what will run, and sees when no tests will be checked.
- **Opt-out**: none.

### 2. After approval, the test command makes one baseline run

- **Previous behaviour**: Harnessify never ran the project's tests.
- **New behaviour**: once the person approves the spec, the detected or configured command runs once on the starting commit, before the first phase. A result other than a pass is recorded in `.osa/runs/<id>/suite-runs.json`, and one warning says whether tests were already failing before the build, or that Harnessify cannot tell. The build never stops because of the baseline.
- **Justification**: separates failures that already existed from failures the build introduced, so neither is blamed on the build nor hidden.
- **Opt-out**: `tests.baseline: false`.

### 3. The test command is detected from project files

- **Previous behaviour**: no test command existed.
- **New behaviour**: when `tests.command` is not set, Harnessify reads the project's `package.json` `scripts.test` (npm, pnpm or yarn by lockfile), or the pytest, go or cargo markers. Two or more ecosystems give `unknown`. Detection never reads model text.
- **Justification**: Harnessify needs a command to run, and the project already declares it.
- **Opt-out**: `tests.detect: false`, or set `tests.command` to an argv array.

### 4. Each test run has a 30 minute limit and no stall window

- **Previous behaviour**: not applicable (no test runs).
- **New behaviour**: each test run is killed after `tests.timeoutMs` (default 1 800 000 ms, that is 30 minutes), along with its whole process tree on every platform. No output-silence (stall) limit applies, so a quiet but long test run is not killed.
- **Justification**: a silent test suite is normal; the total limit protects against a hang.
- **Opt-out**: set `tests.timeoutMs` (10 000 to 14 400 000 ms).

### 5. The test command's environment drops Harnessify secrets and provider credentials

- **Previous behaviour**: not applicable.
- **New behaviour**: the test process does not receive Harnessify's secrets or any provider credential variable. Other project variables pass through unchanged.
- **Justification**: a project's tests run code the person wrote; they do not need Harnessify's or the providers' keys.
- **Opt-out**: none.

### 6. New warnings and events

- **Previous behaviour**: no such warnings or events.
- **New behaviour**: warnings for a baseline result that is not a pass, for a test command changed during the build (`test_command_changed`, one per kind and per run), for a pin that cannot be read, for a run that predates the test command, and for a measurement flush that times out. Events `test_command_pinned`, `test_command_approved`, `test_command_changed` and `test_suite_run` are appended. None of them carries the command's arguments, output or reason text.
- **Justification**: make an unverified or changed state visible without leaking content.
- **Opt-out**: none.

### 7. `measurements.json` gains `starting_commit` and the `baseline` stage

- **Previous behaviour**: records had no starting commit and no baseline stage.
- **New behaviour**: `starting_commit` holds the HEAD read when the run started, and `baseline` is a stage. Records written by Phase 1 still load unchanged.
- **Justification**: "same starting commit" is needed for the comparison in `docs/osa/MEASURING.md`.
- **Opt-out**: none.

### 8. Runs started by an older Harnessify have no pin and keep their old process

- **Previous behaviour**: as before.
- **New behaviour**: a run with no saved test command (or an unreadable one) is carried on without pinning, approving, the baseline, or drift checks. Its tests are reported as unverified.
- **Justification**: an interrupted older run finishes under the process it started with.
- **Opt-out**: none.

## Phase 3: one test run per code state, before each review

### 1. Harnessify runs the approved test command before each review and accepts a phase only on a pass

- **Previous behaviour**: Harnessify never ran the project's tests after the baseline. A phase was accepted on the reviewer's verdict alone.
- **New behaviour**: after a phase's executor turns and before its reviewer turn, Harnessify runs the approved test command itself, once per code state. A result belongs to the commit it was run on: any later code change (a fix turn, a continuity retry, a reviewer's change, a resume) makes it stale and the suite runs again. A commit that changes only files under `runs/` is not a code change, so step 14 and a reviewer who writes only the next spec never cause a second run. A final-phase reviewer who writes `BUILD_COMPLETE.md` at the repository root does, so that phase runs the suite twice. After the reviewer's turn the phase is accepted only if a pass exists for the code state being accepted. Every attempt is kept in `.osa/runs/<id>/suite-runs.json` and mirrored into `measurements.json`.
- **Justification**: tests an agent says it ran are not evidence. Running them once per code state, by Harnessify, is the cheapest way to make acceptance rest on a real result.
- **Opt-out**: none for runs with an approved command. `tests.detect: false` without `tests.command` turns tests off; the phases then report their tests as unverified.

### 2. A failing suite gets at most one fix turn, then the run stops as unverified

- **Previous behaviour**: not applicable.
- **New behaviour**: a failed, timed-out, cancelled or not-started run is never a pass. If the last executor slot has not used its continuity retry and the phase has had no fix turn, it gets one more turn with a notice naming the commit, the result and the local log path (no output is copied into the prompt). That turn counts against the existing retry budget, not a new one. If the suite still does not pass, or there is no budget, the run stops with `TESTS_NOT_PASSED` (exit code 26): all commits and uncommitted files are kept and no reviewer turn runs. Carrying the run on starts at the reviewer: the suite runs again once, and a phase never gets a second fix turn. A failure found after the reviewer's turn gets no fix turn, because a fix would change code the reviewer did not review.
- **Justification**: a failure is a reason to stop and say so, not to loop. One bounded fix keeps the cost of a cheap mistake low.
- **Opt-out**: none.

### 3. The reviewer prompt includes the suite result

- **Previous behaviour**: the reviewer prompt said nothing about Harnessify's own test run.
- **New behaviour**: when a gate is in use, the reviewer prompt has one paragraph: "Harnessify ran the project's test command on commit <full sha>: passed (<duration>)", or says the tests are unverified and why. The paragraph never carries the command, its output or model text. A failing suite never reaches the reviewer.
- **Justification**: the reviewer can rely on the result and knows exactly which commit it describes.
- **Opt-out**: none.

### 4. Phase notes and the summary carry a "Tests:" line

- **Previous behaviour**: no test result appeared in either.
- **New behaviour**: each phase note ends with one deterministic line: "Tests: passed at <sha12>.", "Tests: unverified (<reason>).", or "Tests: did not pass at <sha12> (<result> (<pre-existing, new or cannot tell>))." The run summary has a "Tests" section with one line per stage. A run with no command, an unknown command, or no saved command says its tests are unverified and never says they passed. A run that started before Harnessify ran test commands says so.
- **Justification**: the person sees at a glance what was and was not checked.
- **Opt-out**: none.

### 5. Agents are told to run targeted tests

- **Previous behaviour**: the protocol instructions suggested a narrower command only for commands that would take over two minutes.
- **New behaviour**: the spec-author prompt, the protocol instructions and the first executor context tell agents to run the tests relevant to the files they change, and the tests of code that depends on them where that can be determined, and not to run the whole suite repeatedly: Harnessify runs it once per code state. The two-minute foreground rule stays.
- **Justification**: repeated full runs by agents cost the most time and are replaced by Harnessify's single run.
- **Opt-out**: none.

### 6. `suite-output/.gitignore` is written

- **Previous behaviour**: not applicable (suite output was written only by the Phase 2 baseline).
- **New behaviour**: before the first test log of a run is written, `.osa/runs/<id>/suite-output/.gitignore` is created with `*` when it is absent, so an agent's `git add -A` cannot commit test output. A file Harnessify did not write is never overwritten or deleted. This does not keep the rest of `.osa/` out of history, which is a separate decision.
- **Justification**: test output may hold anything the project prints.
- **Opt-out**: none.

### 7. Runs that started earlier keep their old process

- **Previous behaviour**: as before.
- **New behaviour**: a run with no saved test command (or an unreadable one) has no gate: no suite runs, no suite paragraph for the reviewer, no fix turn. A run whose command is `none` or `unknown` has a gate that only reports "unverified".
- **Justification**: an interrupted older run finishes under the process it started with.
- **Opt-out**: none.

### 8. New exit code, event data and a plain write failure

- **Previous behaviour**: the exit codes ended at 25. A failure to save the test command at spec time surfaced as the raw file error.
- **New behaviour**: exit code 26 is `TESTS_NOT_PASSED`. `test_suite_run` events with `kind: "phase"` are appended. `measurements.json` has `osa_process.per_phase_full_suite: true` when a gate is in use. A test command that changed files outside `.osa/` gives one warning per run with a count and no names. Saving the pin still stops the run when it fails, now with "Harnessify could not save the test command for this run (<path>); nothing was built."
- **Justification**: make the new states visible without leaking content.
- **Opt-out**: none.

## Phase 4: shorter specs and a deterministic acceptance-criterion mapping

### 1. Spec and reviewer prompts ask for behaviour, not near-code

- **Previous behaviour**: the spec-author prompt asked for a spec "concrete enough that an agent with no other context can implement Phase 1", and the reviewer's next-phase-spec instructions asked for the same. Specs were 26 to 45 KB of near-code in a measured run.
- **New behaviour**: both prompts ask for behaviour, interfaces (signatures and data shapes), constraints, edge cases and tests, discourage function bodies and step-by-step code, and keep acceptance criteria, security constraints and cross-phase contracts. Length is guidance only (about 15 KB or less) and never a reason to drop required content. The spec author also writes an "Acceptance-criteria mapping" section using `AC<n>` IDs, and `context.md` gets a required mapping table. The final-phase branch of the reviewer prompt is unchanged.
- **Justification**: shorter specs cut the time spent reading and writing them, and the acceptance-criterion check below keeps the criteria from being lost.
- **Opt-out**: none. A run that started earlier keeps its old `context.md` and is handled by entry 5.

### 2. The spec stage fails when an acceptance criterion is not mapped to a phase

- **Previous behaviour**: nothing checked that every locked criterion appeared in a phase spec.
- **New behaviour**: after the spec stage writes its files, Harnessify checks that every `AC<n>` of the locked PRD is mapped to some phase, and that `context.md` lists every criterion at least once. A failure uses the spec stage's existing single retry, with the unmapped IDs named and no criterion text. A second failure stops the spec stage, as spec failures do today. The check is deterministic and reads only IDs.
- **Justification**: a criterion that no phase builds is lost silently today. The check makes that a visible stop.
- **Opt-out**: none.

### 3. The next phase spec is checked when the reviewer writes it, with one corrective reviewer attempt

- **Previous behaviour**: the reviewer's next phase spec was checked only for existing structure (it exists, it is declared, it passes the continuity checks).
- **New behaviour**: for a non-final phase, once the reviewer's record is `CONTINUED` and before the test-suite acceptance run, Harnessify checks the next spec against the locked criteria. If criteria are unmapped, the reviewer gets one corrective attempt (same slot, provider and diff, `purpose: "spec_fix"` in the ledger) with a note naming the IDs. The attempt's record is checked for continuity against the reviewer's accepted record and must declare the next spec. The check then runs again. If it still fails, or the reviewer slot has already used its continuity retry (counted from the ledger), the run stops with exit code 27 (`AC_MAPPING_INCOMPLETE`): all commits and uncommitted work are kept, and carrying the run on re-runs the check without granting another corrective attempt. The final phase has no next spec, so it is not checked.
- **Justification**: the same unmapped criterion is cheapest to fix while the reviewer that wrote the spec still has its context.
- **Opt-out**: none for runs that have a mapping section. A run without one is in entry 5.

### 4. Windows test commands resolve a `.cmd` shim before the spawn

- **Previous behaviour**: on Windows a bare test command such as `npm test` was run through its `.cmd` shim, which resolved `%~dp0` to the working directory, so the detected npm command could never pass.
- **New behaviour**: on Windows `npm` itself is launched as `node <install>\node_modules\npm\bin\npm-cli.js <args>` (`npmLaunch` in `src/osa/test-runner.ts`). Any other bare program name that resolves on PATH to a `.cmd` or `.bat` shim is launched through `cmd.exe` with the shim's absolute path (`buildWindowsCmdRelaunch` in `src/util/exec.ts`). An install without that npm layout falls back to the old launch. The pinned argv, its hash and the drift checks are unchanged, and a program that is not found is still recorded as `could_not_start`. Linux and macOS are unchanged.
- **Justification**: without this, per-phase acceptance is unreachable on Windows for the most common detected command.
- **Opt-out**: none.

### 5. Runs whose context has no mapping section keep their old process

- **Previous behaviour**: not applicable.
- **New behaviour**: a run whose `context.md` has no acceptance-criteria mapping section (it started before this change) gets no reviewer-time check, and the build prints one warning saying so. Its spec stage is unchanged. Nothing is rewritten.
- **Justification**: an interrupted older run finishes under the process it started with.
- **Opt-out**: none; the old process is the only one such a run has.

### 6. `measurements.json` records spec sizes

- **Previous behaviour**: spec sizes were not recorded.
- **New behaviour**: `measurements.json` has an optional `spec_sizes` list, `{ phase, bytes }`, with the phase 1 spec's size from the spec stage and each reviewer-written spec's size at its check. It holds byte counts only, never spec text. Older records without it still load. No decision reads it.
- **Justification**: the before/after comparison in `MEASURING.md` needs the spec sizes.
- **Opt-out**: none.

Also in Phase 4: the ledger's `purpose` field may be `"spec_fix"` (exit codes end at 27), and a continuity retry is now counted from the ledger, so a resumed phase cannot be given a second retry. A cut-off `fix` attempt is resumed exactly, instead of the reviewer being resumed over code it did not review.

## Phase 5: process level (light or full)

### 1. Every run is full unless the classifier earns light

- **Previous behaviour**: every run used the full process: research at its configured limits, the spec, and three build turns per phase (two executors and a reviewer).
- **New behaviour**: after intake, Harnessify classifies the run as `light` or `full` (`src/osa/process-level.ts`). Light is chosen only when every check passes: the intake assessment says light, small and easy to reverse with declared paths; the PRD has no risky assumption, a narrow scope and few criteria and in-scope lines; no risk keyword appears in the TL;DR, in-scope lines, criteria or constraints; and no declared path is risky or outside the repository. Any failed check is full, with its reason shown. The default is `process.level: "auto"`, which gives full unless those checks pass. The decision is written once to `.osa/runs/<id>/process-level.json` and shown before approval.
- **Justification**: small, low-risk work can finish with less process, and the classifier can only make a run lighter when there is positive evidence. Uncertainty, disagreement and missing evidence all give full.
- **Opt-out**: `process.level: "full"` in config or `--level full` on the command line (or `level: "full"` in MCP). A run with no decision record, including every run from before this change, is full.

### 2. Light runs have capped research and fewer spec phases

- **Previous behaviour**: research used `research.maxItems` for free items and the configured per-target source count, and the spec could plan any number of phases.
- **New behaviour**: a light run uses `process.light` limits: `maxResearchItems` (3), `maxDocsTargets` (3), `maxSourcesPerTarget` (3), `maxPhases` (2). Caps cut the planned lists in plan order and record a warning; they never add items. The spec author is told the phase limit, and an over-long reply gets the spec stage's existing single retry. Full runs keep today's limits.
- **Justification**: light work does not need the research and phase breadth of a full build, and capping it is where most of a light run's time goes.
- **Opt-out**: a full run (see entry 1).

### 3. A light phase has one executor turn and one reviewer turn

- **Previous behaviour**: each phase ran two executor turns and a reviewer turn, with the suite gate before the review.
- **New behaviour**: a light phase runs one executor slot and one reviewer slot. The executor is the seat whose diff the full plan's reviewer reviews, and the reviewer keeps the seat the full plan gives it, so reviewer independence is never lower than in a full run. Role pins apply as they do today, and the suite gate runs once after the executor, with its one bounded fix turn on that executor.
- **Justification**: one executor and one independent reviewer is the minimum that keeps review independence, and it removes a turn per phase.
- **Opt-out**: a full run (see entry 1).

### 4. A light phase that touches a risky area stops before it is accepted (exit 28)

- **Previous behaviour**: no check of which files a phase changed, beyond the phase's own tests and review.
- **New behaviour**: after the reviewer record is CONTINUED and after the spec mapping check, a light phase's changed files are checked. A file is risky when it matches a built-in risky pattern (such as `migrations/`, `**/*.sql`, `package.json`, lockfiles, `.github/**`, auth paths), a configured `process.riskyPaths` pattern, or matches none of the paths the intake declared; `runs/` and `.osa/` are not checked. A risky file stops the phase before the acceptance suite with exit code 28 (`LIGHT_RISK_STOP`), all work kept, and at most 20 paths named. The person then carries on with `--level full`, or accepts the paths with `--accept-light-risk`.
- **Justification**: a light run is the one place where a phase is accepted with less process, so a change to a risky area is the case that must still get the full treatment.
- **Opt-out**: a full run never runs this check.

### 5. New flags and MCP fields

- **Previous behaviour**: no process-level flags.
- **New behaviour**: `--level light|full` and `--accept-light-risk` (the latter requires `--level light` for a new run; on a carry-on it accepts the paths of a risky-area stop). The MCP start input gains `level` and `accept_light_risk`. Light over a classified full that has a risk signal needs an acknowledgement; without it the run refuses light before research, names the signals and runs nothing. A build already under way can switch to full on carry-on, never to light.
- **Justification**: the person must be able to override the classifier in either direction, and a light risk must be acknowledged on the record.
- **Opt-out**: do not pass the flags; the default is `auto`.

### 6. Carry-over from Phase 4: Windows test commands

- **Previous behaviour**: `DEFAULT_CHANGES.md` Phase 4 entry 4 described only the `.cmd` shim path.
- **New behaviour**: that entry (corrected in this phase) describes both launches: on Windows `npm` runs as `node <install>\node_modules\npm\bin\npm-cli.js`, and other shims go through `cmd.exe`.
- **Justification**: the entry must match the code it describes.
- **Opt-out**: none.

Also in Phase 5: the run's process level is recorded in `measurements.json` (`process_level`), the ledger and phase turns are unchanged, and resume-state records the process level for a run carried on at its gate. No new runtime dependency is added.

## Phase 6: worktree safety, the parallel-parts decision and Phase 5 carry-overs

### 1. `build.parallel` config section (off, limit 2)

- **Previous behaviour**: no parallel parts; no `build` section.
- **New behaviour**: `build.parallel` with `enabled` (default `false`), `maxParts` (integer 1 to 2, default 2), optional absolute `worktreeRoot`, and optional `installCommand` (an argv array, validated and never run). With `enabled: true` the run adds one warning that the build still runs sequentially; nothing else changes.
- **Justification**: AC28 requires parallel parts to be off by default with a part limit of 2. The section is validated now so that a config written for Phase 7 parses today.
- **Opt-out**: leave it out. A config without `build` parses and builds exactly as before.

### 2. Part worktree registry and default root

- **Previous behaviour**: Harnessify created no worktrees.
- **New behaviour**: `.osa/runs/<run-id>/worktrees.json` records every part worktree before it exists (`intended`, then `created`, then `removing`, then `removed` or `kept`). The default root is `<temp>/osa-wt/<first 8 hex of the run id>`, checked against the main tree (outside it, and not containing it) and recorded before first use. Removal never deletes recursively through a junction or symlink. Nothing is created unless parallel parts ship.
- **Justification**: AC32 and the PRD's "no worktree left behind silently" need the record before the worktree exists, and junction-safe removal needs its own test.
- **Opt-out**: not applicable in this version; no worktree is created by any build.

### 3. Light risky-area stop: carry-on through `osa_build` (carry-over 1)

- **Previous behaviour**: the exit 28 message told the person to carry on with `--level full` or `--accept-light-risk`, but the CLI has no carry-on and `osa_build` had no such fields.
- **New behaviour**: `osa_build` accepts `level` and `accept_light_risk` for a build carried on from a stop. `level: "light"` on a carry-on is refused. The message, the CLI help and the README name `osa_build` as the carry-on route.
- **Justification**: exit 28 must be resolvable, or AC25's "asks the person" has no follow-through.
- **Opt-out**: do not pass the fields.

### 4. Acknowledgement covers only the stopped paths (carry-over 2)

- **Previous behaviour**: on a resumed build, `accept_light_risk` acknowledged any failing risk check, including later phases the person never saw.
- **New behaviour**: a stop is recorded in `process-level.json` as `risk_stop` (`phase`, `paths`, `at`). A carry-on with `accept_light_risk` acknowledges exactly `risk_stop.paths` for `risk_stop.phase`, clears the stop, and leaves every later check strict. With no recorded stop, the flag acknowledges nothing and the run warns.
- **Justification**: an acknowledgement is only meaningful for what the person was shown.
- **Opt-out**: do not pass `accept_light_risk` on a carry-on.

### 5. Carry-on to full checks the resumed light phase (carry-over 3)

- **Previous behaviour**: a carry-on with `--level full` gave the resumed phase its light slot plan and no risk check, so a light phase cut off mid-build finished unchecked.
- **New behaviour**: the phase named by the recorded stop is not checked again. Any other resumed light phase is checked as before, still with its light slot plan.
- **Justification**: a risk check that is skipped only because the build was carried on to full must not skip a phase that never stopped.
- **Opt-out**: none needed; a full run never runs the check.

### 6. Gate level switch (carry-over 4)

- **Previous behaviour**: a level could be chosen only at the start (`--level`, or `level` on `osa_plan`). `osa_build` refused `level` and `accept_light_risk` while a run waited at the gate.
- **New behaviour**: `osa_build` with `level` at the approval gate switches the build's level. The switch writes `source: "gate"` and keeps `classified`. Light over flagged work needs `accept_light_risk`, and without it the call is refused and nothing is built. Research and the spec are not redone; only the build's slot plan and risk check follow the new level. The interactive CLI gate stays yes/no; the CLI sets the level only with `--level` at the start.
- **Justification**: the person must be able to override the level in either direction before the build starts, with the same acknowledgement rule as at the start.
- **Opt-out**: do not pass `level` at the gate.

### 7. Sources per documentation target are cut in a light run (carry-over 5)

- **Previous behaviour**: `maxSourcesPerTarget` was only an instruction to the research agent ("cite at most N"); a reply citing more was kept whole.
- **New behaviour**: in a light run, each documentation item keeps the first N sources in the agent's order. The cut count is reported in a warning. A full run is unchanged. The result file on disk keeps the agent's reply; the cut applies to what the report and the spec use.
- **Justification**: a cap that is only a request does not bound research.
- **Opt-out**: a full run (see entry 1 of Phase 5).

### 8. Record fields `declared_paths` and `risk_stop` (carry-over 7)

- **Previous behaviour**: `process-level.json` had no declared paths or stop.
- **New behaviour**: `declared_paths` (from the intake assessment) and `risk_stop` are optional fields. Records written before this phase, with neither field, still parse; a test checks it.
- **Justification**: a carry-on cannot re-read the intake assessment, and a stop must survive a process restart.
- **Opt-out**: not applicable; the fields are written only when a light run has them.

### 9. Phase 4 and Phase 5 records and the sequential build

- **Previous behaviour**: no parallel part code path existed.
- **New behaviour**: unchanged. The sequential build, its slot plans, retries, continuity, attestation, hashing, stall monitor, exact-turn resume and suite gate are not modified. The design decision is in `docs/osa/PARALLEL_PARTS.md` (NO-GO: per-part exact-turn resume is not yet shown to hold).
- **Justification**: the PRD allows parallel execution only if exact-turn resume holds per part; it does not yet.
- **Opt-out**: not applicable.

No new runtime dependency is added.

## Phase 7: the sequential fallback under NO-GO, and the Phase 6 carry-overs

No default changed in this phase other than the entries below. The sequential build, its slot plans, retries, continuity, attestation, hashing, stall monitor, exact-turn resume, suite gate and spec mapping check are not modified, and no build creates a worktree, a part branch or `worktrees.json`.

### 1. Parallel-parts line and warning at approval (AC28, AC33)

- **Previous behaviour**: with `build.parallel.enabled: true` the run warned once that the build runs sequentially; the approval TL;DR did not mention parallel parts.
- **New behaviour**: with `enabled: true` the approval TL;DR gains one line, `Parallel parts: requested in config, not available in this version (see docs/osa/PARALLEL_PARTS.md); the build runs one phase at a time.` The run warning carries the same text and names the design note. It is given once per run, including a run carried on from its gate or from a stopped build. With the default config the TL;DR is unchanged.
- **Justification**: the user who sets `enabled: true` should see before approval that it is not used, and why.
- **Opt-out**: leave `build.parallel.enabled` at its default `false`.

### 2. Risky-area stop names `osa_build` (carry-over 1)

- **Previous behaviour**: the problem text of a light phase's risky-area stop named `--level full` and `--accept-light-risk`, which cannot carry a build on.
- **New behaviour**: the problem text says `osa_build with level "full"` or `osa_build with accept_light_risk: true`, matching the plain stop message, the CLI help and the README. It no longer contains the flag names.
- **Justification**: the message must name the route that exists.
- **Opt-out**: not applicable; the wording only.

### 3. Gate switch to light: no declared paths warns once (carry-over 2)

- **Previous behaviour**: a light run whose record had no declared paths stopped its first changed file with exit 28 and no warning before the build.
- **New behaviour**: a light run (a fresh run, a gate switch to light, or a carried-on light build) whose record has no declared paths gets one warning that the first changed file will stop the light phase. The check itself is unchanged: with no declared paths every changed file is outside them.
- **Justification**: the person is told before the build, not at the stop.
- **Opt-out**: declare paths in the intake, or build full.

### 4. Gate switch to light: phase limit warns once (carry-over 3)

- **Previous behaviour**: a gate switch to light built every phase light, with no word about the light phase limit.
- **New behaviour**: a gate switch to light on a spec with more phases than `process.light.maxPhases` gives one warning naming the phase count and the limit. The spec is not redone, so all phases still run light.
- **Justification**: the switch must say what it does with a long spec.
- **Opt-out**: keep the spec within the limit, or build full.

### 5. Gate switch validates with the config's light limits (carry-over 4)

- **Previous behaviour**: `osa_build` checked a gate switch to light against the record's own limits (or the schema defaults), while the pipeline applied `process.light` from the config, so the two could differ.
- **New behaviour**: both use the run's loaded `process.light`. The record written at the gate carries those limits. A record's own limits are not used for a switch.
- **Justification**: one source of limits for a decision and its application.
- **Opt-out**: not applicable.

### 6. A refused `git worktree add` is recorded, not left intended (carry-over 5)

- **Previous behaviour**: when git itself refused `git worktree add`, the registry entry stayed `intended` and every later reconcile reported it missing.
- **New behaviour**: on a non-zero exit the entry is recorded as `kept` when anything exists at the path, otherwise as `removed`, with git's error line as the reason. The reason is the first line that starts with `fatal:` or `error:`, because git prints a progress line (`Preparing worktree ...`) before its error. Nothing is deleted. A crash (no exit status, process gone) still leaves `intended`. Worktrees are not created by any build in this version, so no user sees this state.
- **Justification**: a refused add must not look like a crash that may have left a worktree.
- **Opt-out**: not applicable.

### 7. Tracked links are left to `git worktree remove` (carry-over 6)

- **Previous behaviour**: removal unlinked every symbolic link in a part worktree, including links git tracks, so git then refused the removal and the worktree was kept with a change Harnessify had made.
- **New behaviour**: removal reads the tracked set once with `git ls-files -z` in the worktree. A tracked link is not touched, and `git worktree remove` removes it. Untracked links and junctions are still removed one by one, never recursively. If `git ls-files` fails, the entry is kept with the reason and no link is removed.
- **Justification**: Harnessify must not change a part's work before git is asked about it.
- **Opt-out**: not applicable.

### 8. Legacy runs are tested end to end (AC34)

- **Previous behaviour**: legacy behaviour (a run with no `test-command.json`, `process-level.json`, `suite-runs.json` or `measurements.json`, and a context with no mapping section) was covered by unit tests and one pipeline test.
- **New behaviour**: no behaviour change. `src/osa/legacy-run-e2e.test.ts` runs a saved run, an interrupted run resumed at its cut-off turn, and a Phase 5 record through the pipeline, with fake provider turns and a fake test command that only writes a marker.
- **Justification**: the PRD's backward-compatibility promise is checked, not assumed.
- **Opt-out**: not applicable.

## Swarm speed and part shape

Compared with commit 87e35db. Parallel parts remain off by default (`build.parallel.enabled: false`).

### 1. The part-shape rule

- **Previous behaviour**: every spec prompt asked for '## Part A (first agent)' and '## Part B (second agent)', also for a light phase with one builder turn, so Part B was never assigned. No prompt asked for `Files:` lines.
- **New behaviour**: a light phase is asked for one part with no Part A / Part B headings, and a newly authored light spec that has them is rejected (one retry). A full phase is asked for Part A and Part B. With parallel parts enabled, full-phase spec prompts also require either independent parts with exactly one `Files:` line each or the line `Parts are not independent.`; a missing or invalid declaration only warns and builds sequentially. A sole builder is assigned every part its spec has, and the reviewer is told which builders were assigned what. These prompt changes apply with parallel parts off too.
- **Justification**: no part is left unbuilt, and the swarm can engage.
- **Opt-out**: not applicable.

### 2. `build.parallel.secondPass`, and one builder turn per part

- **Previous behaviour**: each part ran two builder turns (4 in all for two parts).
- **New behaviour**: new setting with three values. `"when-blocked"` (default): a second turn runs only after a first turn that ended "blocked". `"never"`: one turn. `"always"`: two turns, as before. A part keeps the value it started with.
- **Justification**: a two-part parallel phase is 2 builder turns in parallel plus 1 review.
- **Opt-out**: `build.parallel.secondPass: "always"`.

### 3. Parallel only when the parts can truly run at once

- **Previous behaviour**: the decision counted free builder slots across the pool.
- **New behaviour**: each part's first builder turn is matched to its provider's slot limit. Two different building providers (neither pinned to the reviewer role, for example by `roles.reviewer`) with one slot each run the two parts in parallel, one part per provider. A builder-plus-reviewer `roles` config on two providers has only one building provider, so the swarm engages only if a pool gives the builder's provider at least 2 concurrent slots (`maxConcurrent` >= 2); otherwise the parts build one after the other and the run says why. Parts that need the same provider with one slot and no pool are built one after another, with a reason.
- **Justification**: parts that would queue gain nothing from running in parts. The swarm is off by default (`build.parallel.enabled`), so a typical builder-plus-reviewer `roles` config does not engage it unless a pool gives the builder's provider two slots.
- **Opt-out**: not applicable.

The other cases that build one part after another, each with a reason (`src/osa/parallel-decision.ts`, `src/dispatch/part-split.ts`): the setting is off; the gate is not passed for this build; a light run or phase; a phase already started sequentially; the not-independent line; a missing, repeated or refused `Files:` declaration; fewer than two parts; a shared file (manifest, lockfile, `tsconfig*.json`, `runs/`, `.osa/`); overlapping paths; submodules; an unusable worktree root; more parts than `maxParts`; no test-suite gate; a token cap.

The speed benefit is not proven: the benchmark harness in `bench/` has never been run with real providers and no results file is committed (`bench/README.md`, `docs/bench/CAPABILITIES.md`).

Paper estimate and limits (not a behaviour change, so not a numbered entry):

- Before: 4 builder turns + 1 review in parallel against 2 + 1 sequential. After: 2 in parallel + 1 review. With W one part's builder-turn time, R the review time and O the swarm overhead, a parallel phase takes at most 75% of the sequential time when W >= 0.5R + 2O.
- The wall-time, token and missed-defect targets are unmeasured. The gate record is tied to the build stamp, so a person must re-run the swarm gate on the new build before real use.
- Known faults that are not fixed (audit findings F4 to F14) can now be reached by real runs.

## Failed suites are reviewed, flaky tests, baseline comparison, summary facts, and light-run risk

### A failed or timed-out suite still goes to the reviewer

- **Previous behaviour**: when a phase's suite failed (or timed out) and one fix turn did not help, the run stopped as unverified and the reviewer never ran.
- **New behaviour**: the reviewer runs and is told that the suite did not pass, which tests failed (names and count, at most 20 shown), which of them were not failing in the baseline, and what the re-run did. The phase still ends as `TESTS_NOT_PASSED` (exit 26) unless the reviewer's work makes the acceptance run pass, and the review is recorded in the turn ledger. A cancelled suite or one that could not start still stops without a review (there is nothing to tell the reviewer).
- **Justification**: a person gets the review's verdict on a stage whose tests failed instead of nothing.
- **Opt-out**: none.

### Failed tests are run once more alone; a pass is "flaky", never a pass

- **Previous behaviour**: one failure of the suite was the verdict.
- **New behaviour**: for a failed (not timed-out) phase run, Harnessify reads the failing test names from the output and runs only those once more, with the test runner's name filter, when the pinned command is the repository's own `node --test`, or `npm test` over a `node --test` script. A pass on the re-run is recorded as the distinct result `flaky` in `suite-runs.json` (and the measurement record), the build carries on, and one warning names the flaky tests. Where the failed tests cannot be selected (another test command, names that cannot be read, a file that did not load), the re-run is skipped and the record says why. The baseline run is never re-run. `suite-runs.json` entries gain optional `failed_tests`, `flaky_tests` and `rerun`; the measurement schema accepts the result `flaky`.
- **Justification**: separates a flake from a real failure without hiding it.
- **Opt-out**: none for the re-run; a test command that is not `node --test` is never re-run.

### "Pre-existing" means the same tests failed in the baseline

- **Previous behaviour**: any failure was labelled pre-existing whenever the baseline run also failed, even if different tests failed.
- **New behaviour**: the sets of failing test names are compared. Only failures present in the baseline are `pre-existing`; any other failure makes the label `new` and the new tests are named. Where the names cannot be read on either side the label is `could not compare`.
- **Justification**: a failure that merely differs from the baseline must not be blamed on, or excused as, the baseline.
- **Opt-out**: none.

### The run summary is built from recorded facts

- **Previous behaviour**: the plain-language stage notes were written by a model that was not told the test result or whether a review ran, so a note could say the full test set was not run when it was, that tests "were already failing" when they were new, that the review found no problems when no reviewer ran, or quote a token limit that no setting defines; the token total shown was only the last session's.
- **New behaviour**: the writer is given Harnessify's recorded facts (the Tests line, whether the full suite ran, the Review line from the turn ledger, the configured `providers.maxRunTokens`), and a note that contradicts them is replaced by the deterministic note. Each stage note ends with a `Tests:` and a `Review:` line; `summary.md` gains a Review section, a Cost section (the total over all sessions of the run, kept in `.osa/runs/<id>/token-totals.json`, and the configured cap or that none is set), and no longer says every stage was reviewed when one was not. The 1.15 (115%) figure seen in such notes is the token bar of the swarm comparison (`evals/sw5/compare.ts`), not a run limit.
- **Justification**: the summary is what a non-engineer reads, so it must say only what Harnessify recorded.
- **Opt-out**: none.

### Light runs warn instead of refusing (`level.lightRisk`)

- **Previous behaviour**: `--level light` was refused (the plan thrown away) when intake named a risky area, a single risk keyword appeared anywhere in the PRD, any assumption was tagged `[risky]`, or a declared path was in a risky area.
- **New behaviour**: `level.lightRisk` is `"warn"` by default: the light run continues, the plan shows the risk reasons at the single confirmation, and approving it accepts them. Risk is scored from evidence (risky declared paths, size of the change, missing tests for the touched area, intake's risky areas, assumptions flagged `[risky area]`); keywords only add weight. Only a short hard list refuses light (secrets or credentials paths, destructive git or data migrations, CI or release configuration; `level.hardPaths` / `level.hardKeywords` add to it). A refusal keeps the plan and returns it with the risk note (CLI and MCP `osa_plan` `light_risk`), and one confirmation continues it. The planner now flags area (`riskyArea`, written `[risky area]` in the PRD) separately from "needs attention" (`[risky]`); only the area flag feeds the light-run check. `--accept-light-risk` still works. The "guard" middle level is not built.
- **Justification**: a small, mostly safe task should not be refused (and its finished plan thrown away) because of one keyword or a tag that is on nearly every assumption; real danger (the hard list) is still refused.
- **Opt-out**: `level.lightRisk: "refuse"` in `osa.config.json` or the user config keeps the earlier refusal (with the plan kept).

## Pre-mortem (ported from Harness Anything)

### 1. The pre-mortem runs after each finished phase, on by default

- **Previous behaviour**: nothing tried to prove the built code wrong between phases; the only check of the code was the review, the test-suite gate and the final application check.
- **New behaviour**: `premortem.mode` is `"on"`. After each finished phase a separate agent (seat 1, else seat 0, or `premortem.provider`) assumes the build failed and tries to prove why in a disposable copy of the repository whose `origin` is removed. Findings proven with a command and its output go into the next phase's context; after the last phase, up to `premortem.fixPhases` (default 2) extra fix phases are added. It is not run at the light level. It takes a provider lease, its test runs go through the shared test queue, and its tokens count toward `providers.maxRunTokens`. See `docs/osa/PREMORTEM.md`.
- **Justification**: finds defects the review and the tests did not, and sends them back to the implementers before the build is declared finished. A finding closes only when its repro passes and the project's tests pass at that commit, and evidence that looks like a secret is withheld whole.
- **Cost**: one extra provider call per phase (it can run for up to `premortem.timeoutMs`, 30 minutes), and up to two extra phases. A fix phase that fails (its tests do not pass, or the token cap) stops the build like any phase; a failure of the pre-mortem itself is only a warning.
- **Opt-out**: `"premortem": { "mode": "off" }` in `osa.config.json`, or build at the light level.

### 2. The application check's disposable copy has no `origin` remote

- **Previous behaviour**: the copy the application check works in was a plain `git clone` and kept its `origin`.
- **New behaviour**: `origin` is removed from the copy, as it is for the pre-mortem's.
- **Justification**: an agent with a shell in the copy cannot push to the real remote. The real repository is not protected from the shell otherwise; the pre-mortem only detects a change to it.
- **Opt-out**: none.

## Builders and fix turns run only the tests for the files they changed (`build.testScope`)

### Builder and fix agents no longer run the whole suite during a phase

- **Previous behaviour**: the builder, fix and context-file prompts told agents to run the tests relevant to the files they change and the tests of code that depends on them, and the completion rule told them to run "the tests and checks" the spec names. Agents often ran the whole suite (about 1,400 tests in this repository) several times per step, which loads the machine and slows the phase. The pre-mortem fix phase's Part B told its agent to run the whole suite.
- **New behaviour**: `build.testScope` is `"touched"` by default. The builder turns (first, second, light, and each part's), the fix turn after a failing suite, the executor context file and the pre-mortem fix phase tell the agent to run only the test files that cover the files it changed (new or edited tests first), never the whole suite, to say which tests it ran and the result in its hand-over record, and that Harnessify runs the full suite once after the phase. The reviewer is told (after the suite result) that the builders ran only scoped tests, so the suite result at the end of the phase is the real check of the tests.
- **What does not change**: the phase suite gate (`src/osa/suite-gate.ts`, `src/osa/test-runner.ts`) is untouched. It still runs once per phase on the phase's final commit, its verdict still goes to the reviewer, a failed suite is still fixed once and still reviewed, and a passing result is reused exactly as before. Nothing outside the test instructions is reworded.
- **A phase keeps the value it started with**: the value is recorded per phase in `.osa/runs/<run-id>/test-scope.json` when the phase starts, and a resume reads it back, so changing the setting between an interruption and the resume does not change a phase already under way. A phase that was under way before this record existed is resumed as `"full"`. The next phase takes the current setting.
- **Justification**: the full suite is the gate's job, and it runs once. Scoped runs make a builder turn cheaper and faster on the machine; the estimate of a third or more off phase time is not yet measured.
- **Risk**: a change that breaks code outside the tests an agent ran is found at the end of the phase, not during the turn, and goes to the single fix turn; a phase with no suite gate (no test command found) has no full-suite check at all, and the reviewer is told so.
- **Opt-out**: `"build": { "testScope": "full" }` in `osa.config.json` or `~/.osa/config.json` keeps the earlier prompts word for word.

## Test suite on GitHub Actions (opt-in)

### `tests.runner`: run the per-phase suite on GitHub Actions instead of this machine

- **Previous behaviour**: the baseline run, every per-phase run and the re-run of failed tests always ran the approved test command on the machine running Harnessify.
- **New behaviour**: a new setting `tests.runner` is `"local"` by default, which is exactly the previous behaviour. Set it to `"github-actions"` and the commit at HEAD is pushed to a new temporary branch `<tests.remote.branchPrefix><run id>-p<phase>` (default `osa-ci/`) on the remote `tests.remote.remote` (default `origin`), the repository's own workflow runs the tests there, the result is read with the `gh` CLI, and the branch is deleted again, also on timeout and cancel. Nothing is pushed to any existing branch and nothing is forced. The baseline run works the same way. A failed phase run is run once more as a whole on a fresh branch name (a remote run cannot be narrowed to the failed tests); a pass on that second run is `flaky`, never a pass, and the re-run is capped at one. If the remote run cannot be read (gh missing or not logged in, remote missing, uncommitted changes, push refused, no workflow triggered, timeout) the tests are reported as unverified with a plain reason, and Harnessify never runs them locally instead. The plan-approval text gains a line saying tests will run on GitHub Actions by pushing branch `<prefix>â€¦` to `<remote>`, and `harnessify doctor` reports whether gh is found and signed in and whether the remote exists. New keys under `tests.remote`: `remote` (default `"origin"`), `branchPrefix` (default `"osa-ci/"`), `workflow` (optional workflow file name), `waitMs` (default 3,600,000, at most 14,400,000) and `pollSeconds` (default 20). `suite-runs.json` entries gain an optional `note`. See `docs/osa/REMOTE_TESTS.md`.
- **Justification**: a busy laptop can hand the slow test suite to CI. It is opt-in because it sends the code under test to a remote, which is an outward-facing action.
- **Opt-out**: nothing to opt out of by default; remove `tests.runner` or set it to `"local"`.


## Review and test suite at the same time (opt-in)

### `build.reviewDuringSuite`: run a phase's full suite beside its reviewer turn

- **Previous behaviour**: each phase ran its builder turns, then the full test suite (the suite gate), then the reviewer turn, one after the other. The reviewer was told the suite verdict.
- **New behaviour**: a new setting `build.reviewDuringSuite` is `false` by default, which is exactly the previous behaviour: the same order, the same prompts byte for byte, no new file. Set it to `true` and, once the builder turns of a phase have finished, the suite gate and the reviewer turn start together and Harnessify waits for both.
  - The reviewer cannot be told a verdict that does not exist yet. Its prompt says that the full suite is running in parallel on this exact code state, that Harnessify will apply its result, and that it should not run the whole suite itself but review the code, the scoped tests and the acceptance criteria. The rest of the prompt is unchanged.
  - Suite passed and review ok: the phase carries on as before.
  - Suite failed, timed out or did not start: the one bounded fix turn runs after the review (the same fix turn and note as before), the suite is checked again, and the phase is **not accepted in that run**, because the reviewer read the code as it was before the fix. The reviewer's verdict is kept and named in the stop message, all work is kept, and the build can be carried on, as for any phase whose suite did not pass.
  - The reviewer committed a change to the code (anything outside `runs/`): the suite result no longer applies to the new HEAD. Harnessify never accepts a phase on a result for other code. It writes a `review_during_suite_rerun` event and a warning, and the suite gate runs the suite again on the new HEAD at acceptance. A reviewer that only writes the next phase spec (under `runs/`) changes nothing and does not cost a second run.
  - Cancelling the build stops both. If the reviewer's turn ends early (a failed turn, a stop), the suite is stopped and waited for before Harnessify returns; a continuity retry of the reviewer stops the suite and starts it again on the restored code.
  - `tests.runner: "github-actions"` works the same way: the remote suite runs while the reviewer works.
  - A combined review of parallel parts (`build.parallel`) is not changed: it keeps running the suite first.
- **A phase keeps the value it started with**: the value is recorded per phase in `.osa/runs/<run-id>/review-during-suite.json` when a phase starts with it on (nothing is written when it is off), and a resumed phase reads its own value back. A phase interrupted while both ran is resumed at its reviewer turn with the suite started again beside it; a pass already recorded for the same code state is reused, as always. Turning the setting on or off between the interruption and the resume changes nothing for that phase; the next phase takes the current setting.
- **Justification**: the suite and the review do not depend on each other in time, so run in sequence the shorter of the two is wasted in every phase. Run together, a phase takes about the longer of the two. It is opt-in because the reviewer no longer sees the verdict before it reviews, a failed suite is found at the end of the review instead of before it (the fix turn comes after the review, so a failing phase costs a review it would not have needed to spend before), and the suite runs while the reviewer may be editing files in the same working tree.
- **Seeing the overlap**: in `.osa/runs/<id>/measurements.json`, the phase's reviewer entry in `turns` (`started_at`, `ended_at`) and its `kind: "phase"` entry in `osa_suite_runs` (`started_at`, `duration_ms`) overlap in time. The stage and phase wall times are plain spans and are correct as before (the phase's `wall_ms` is shorter than the sum of its turns and its suite run); a suite run on a changed HEAD after the review is a second `osa_suite_runs` entry, and the first one is marked `stale: true`. No decision code reads the measurement record.
- **Opt-out**: nothing to opt out of by default; remove `build.reviewDuringSuite` or set it to `false`.

## Test-suite time limit scales with the baseline

### `tests.timeoutMs` is an explicit override; without it the phase limit follows the measured baseline

- **Previous behaviour**: `tests.timeoutMs` defaulted to a flat 1 800 000 ms (30 minutes) for the baseline and every phase run, and was pinned in `.osa/runs/<id>/test-command.json` as `timeout_ms`. A suite that needed longer (Harnessify's own took about 28 minutes on a laptop) timed out in both the baseline and the phase, and the phase ended "not passed / cannot tell".
- **New behaviour**: `tests.timeoutMs` has no schema default any more. When you set it, it is used as is for every run, exactly as before. When you do not, the baseline run keeps the flat 30 minutes (it is what measures) and each PHASE run is limited to `max(30 minutes, 2 x the baseline's measured duration)`, capped at 14 400 000 ms. A baseline that did not run, timed out, was cancelled or could not start has no usable duration, so the flat default applies and the run's warnings say so. The pin records where the limit came from in a new optional `timeout_source` (`config` or `default`); pins saved earlier load unchanged (their value counts as set by you unless it equals the 30-minute default). The approval text says which rule applies, and adds a warning line ("the limit may be too short", with how to raise it) when the last known suite duration is at least 60% of the limit in force. The last known duration is this run's own baseline, else the newest baseline in another run's `suite-runs.json` of the same project (project memory holds facts, not timings).
- **Carry-on**: the limit is pinned at approval, but on carry-on/resume `tests.timeoutMs` is read again. If it differs from the pinned limit (edited, added or removed) the new value is used, `timeout_ms` and `timeout_source` are rewritten, and one `test_limit_changed` event (`old_ms`, `new_ms`) and one warning are recorded. If nothing changed nothing is recorded or printed.
- **A limit edit is not a command change**: drift detection compares only the pinned argv, `command_sha256` and the `package.json` script hash, so a limit edit never produces `test_command_changed`, and approval (`approved`, `approved_at`) is never reset; the person is not asked again. A time limit cannot make Harnessify run anything different, so it is not security-relevant.
- **Justification**: a flat limit is wrong for big repositories; twice the measured time leaves room for a loaded machine without allowing a hang to run forever (the 240-minute cap).
- **Opt-out**: set `tests.timeoutMs` explicitly to keep a flat limit.

## Swarm reliability

### 1. A hand-over record that fails validation gets one repair re-ask, for every build

- **Previous behaviour**: a turn that ended without its hand-over record got one automatic re-run; a record that was written but did not validate (for example the required `halt` key missing, seen with Kiro CLI as `Invalid input: expected object, received undefined -> at halt`) stopped the phase at once.
- **New behaviour**: the same single re-run now also covers an invalid record. The retry notice carries the validator's own message, tells the agent to rewrite the record with every required field (it names `"halt": null`) and not to redo the work, and re-opens the agent's own session when the provider can (a provider that refuses the session gets the same ask in a new one). The schema is not loosened: a missing `halt` is still an error. The hand-over instructions now say that `halt` is required in every record and show both forms (`"halt": null`, and `"halt": {"code": "SPEC_UNCLEAR", "message": "..."}`), which changes the text of every builder and reviewer prompt, so the recorded prompt baselines were re-recorded for that wording only.
- **Justification**: it fixes the cause for sequential builds as well, at the cost of one more provider call only when the record was invalid.
- **Opt-out**: none.

### 2. A failed part is run again once

- **Previous behaviour**: when one part of a parallel phase failed, the phase stopped with nothing combined.
- **New behaviour**: a part that failed because its hand-over record was missing or invalid, its provider failed, or it timed out is run once more in its kept worktree, resuming from its own turn record (the `part_retried` event gives the part and the reason). The other part keeps its result. The phase fails only if the retry fails too, and says both reasons. A part that failed on tests, acceptance, the continuity or boundary checks, or never got a worktree is not retried, nothing is retried after the token cap was reached or the run was cancelled, and a part is never run more than twice. The retry's turns count toward the run's token cap like any other turn.
- **Justification**: one flaky provider turn should not throw away a phase's other half.
- **Cost**: at most one extra builder run for a failed part.
- **Opt-out**: leave `build.parallel` off (the default).

### 3. The spec author is told more about parts and files, and is asked once more when the declaration is refused

- **Previous behaviour**: with `build.parallel` on, a spec that listed an unchanged `package.json`, repeated a `Files:` line or said `Parts are not independent.` without need built one part after the other.
- **New behaviour**: the spec prompt now says: list only the files the part will create or change; never name a manifest, lockfile, `tsconfig*.json`, `runs/` or `.osa/`; leave out files that exist and need no change; use `Parts are not independent.` only when one part truly needs the other's code or both change the same file, with a `Reason:` line under it. A refused declaration (a missing, empty, repeated or unreadable `Files:` line, an overlap, a shared file, or the not-independent line with no reason) is sent back to the author once with the exact reason, as `spec_declaration_reasked`; if the second reply is also refused or unusable the first stands and the phase is built sequentially. A not-independent line that has a reason is respected. The refusal rules themselves are unchanged.
- **Justification**: the benchmark's two sequential fallbacks were fixable declaration mistakes.
- **Cost**: one more spec call, only with `build.parallel` on and a refused declaration.
- **Opt-out**: leave `build.parallel` off (the default); prompts and behaviour are then unchanged apart from item 1.

## Part records at combine time

### A part's hand-over record that cannot be read when the parts are combined is asked for once more

- **Previous behaviour**: when the parts were combined, every record file in a part's hand-over folder was read again with the full hand-over schema, and any file that failed (for example one missing the required `halt` key) stopped the phase with exit code 11 and "The combine record could not be written: Part B's record ... could not be read", even though the parts were built, merged and tested. This included a file left behind by a turn that had already been asked again and repaired under a later turn number.
- **New behaviour**: (1) a record file that fails the schema is ignored when a later turn of the same part has a valid record, because the later turn replaced it. (2) A record that fails the schema with no later valid record of the part is not fatal at once: that part's executor is asked once, in the part's kept worktree, through the same turn mechanism as the in-turn repair, with the same note, the validator's message naming the field, and the shape of `halt` from the documented example. The executor writes the value itself; Harnessify fills nothing in. The record it writes is checked by the same schema as at turn time, the copy kept under `.osa/runs/<run>/parts/` is replaced, a `part_record_repaired` event gives the part, the file and the field, and the combine record is written again. If the record is still unreadable, or the second ask changes the part's commits or fails, the phase stops with the same problem line as before plus the second failure. No shared-file, overlap or independence rule is changed. The sequential path is unchanged.
- **Justification**: a build that is merged, passing and accepted should not be lost to a record file.
- **Cost**: at most one extra executor turn per phase, only when a part's record is unreadable at combine time.
- **Opt-out**: leave `build.parallel` off (the default); nothing here applies to a sequential build.

## Run token cap

### `providers.maxRunTokens` now counts every model call, not only build turns and the pre-mortem

- **Previous behaviour**: the cap was fed only by build turns and the pre-mortem. The spec stage's calls (intake, research, spec writing, architecture, implications, red-team, fidelity, the spec swarm, the plain-words rewrite), the step-14 notes and the application check never reached it, so a run could pass the cap by a lot while the cap-based skips (pre-mortem, swarm, refusing the next build turn) never triggered from that spend. The summary's token total already included those calls, so it and the cap total differed.
- **New behaviour**: with `providers.maxRunTokens` set, the tokens of each text call (the same estimate the summary adds up: prompt and reply by characters / 4, plus what the provider process did) are counted toward the cap as the call ends. Once the cap is reached no NEW call starts; a call already running is finished. A stage that was stopped this way ends the run with exit code 11 (the code a build stopped by the cap uses) and a message naming `providers.maxRunTokens`; the stage is not marked complete, so the spec is not reused. After raising or removing the cap the same run can be carried on if it had locked its plan and not begun its build (see "A run the cap stopped before its build is carried on" below); a stop before the plan was saved needs a new run. A finished build whose cap was reached before the application check skips that check (since the next entry, the run then ends as not ok).
- **Justification**: one cap over the whole run, as the setting says, and a summary total that matches it.
- **Cost**: none with the cap unset. With it set, a run can now stop earlier (in the spec stage) than before.
- **Opt-out**: leave `providers.maxRunTokens` unset (the default); nothing changes.

### The cap is over the whole run, and a final check it stops is not a pass

- **Previous behaviour**: the count started from zero in every session, so plan, spec and build started as separate calls, and every resume, each had the full cap. `token-totals.json` was written only at the normal end of a session and never read back. A cap reached at the end of a build skipped the application check and the run still ended ok (exit 0, stage "done").
- **New behaviour**: in every run, the session's estimate is saved to `.osa/runs/<id>/token-totals.json` after every model call and provider process, and once more on every way out (temporary file, then rename). The live provider probes are now in the estimate. A damaged totals file is left as it is, with a warning, and this session's tokens are not added to it.
- **With a cap**: every session starts from what the earlier ones used. A session of a run that has used its cap does nothing and says so: used, limit, how to raise it (exit 11; `osa_spec` and `osa_build` answer with a refusal and change nothing). A damaged totals file is refused the same way, because reading it as zero would give the run its cap again: repair it, delete it, or remove the cap. A missing file (a run from before this change that never wrote one) counts as zero. A finished build whose application check the cap stopped ends as not ok (exit 11, stage "verify"): the work is kept, and after raising the cap `harnessify resume` or `osa_build` runs the check and the summary. The report and `harnessify status` show the usage against the cap.
- **Counted** (estimates, characters / 4 unless the provider's own transcript is read): provider probes, intake, research (including the GitHub lookup summary and cross-check), spec writing, the spec reviews, the spec swarm and discussion, the index query rewrite during a run, build turns and their retries, fix and fallback turns, the pre-mortem, stage summaries, the plain-words rewrite and the application check.
- **Not counted, or only partly**: a call cut off before it returned (cancel, kill, crash); reading, tool use and other work inside a provider CLI that it does not print, which for Kiro, OpenCode, Copilot and Antigravity is everything but the prompt and the printed output; a text call's cached context and tool definitions; calls outside a run (`harnessify doctor`, the legacy `run` and `drive` commands, a `code_search` query rewrite made by the MCP server for an agent).
- **Justification**: a cap that restarts, or that skips the last check and reports success, does not guard spend or quality.
- **Cost**: a small file write after each call. With a cap set, a run can stop where it used to go on.
- **Opt-out**: leave `providers.maxRunTokens` unset (the default); only the saved totals remain.

### A run the cap stopped before its build is carried on, and a cap edited at the gate is followed

- **Previous behaviour**: a run stopped by the cap in research or spec said to raise the cap and run it again, but `osa_spec` answered "already decided" and `harnessify resume` needs a started build, so only a new run was possible. A cap edited while a run waited at the approval gate was ignored: the build ran under the cap the waiting job had started with. A resumed run that ended ok did not repeat that the cap had skipped a pre-mortem. A totals file from a newer version was called invalid and offered for deletion.
- **New behaviour**: the stop names two ways on, `harnessify resume <run-id>` and `osa_spec` with the same `run_id` and `plan_sha256`. Either keeps the plan and the finished research items and counts the tokens already used. With the cap not raised, both refuse before changing anything. `harnessify resume` needs an interactive terminal, because it goes to the approval gate and asks there; `--accept-risky` is not used on this path, and flags of the first command (`--cbm` and the like) are not kept. Only a cap stop after the plan was locked and before any build work is carried on this way: a run that was cancelled, failed for another reason or had its build approved is as before. A call the cap refuses after the build no longer says the run stopped. `osa_build` uses the cap in `osa.config.json` at that moment: it refuses when the run has already used it (the run keeps waiting), and otherwise builds under it, whether it was raised, lowered, added or removed. A resumed build repeats which pre-mortems the cap skipped. A newer version's totals file is said to be that, with no offer to delete it.
- **Justification**: a message must not promise what cannot be done, and the cap the person set is the one that holds.
- **Cost**: none with the cap unset.
- **Opt-out**: none for these; leave `providers.maxRunTokens` unset for no cap at all.

## Failure output and carrying on from the terminal

### 1. The terminal says how a run ended, and a failed run says what to do next

- **Previous behaviour**: every run that did not finish was printed as `STOPPED (locked, run <id>)`, whatever happened, and an unattended (`--yes`) run printed its plan under the heading `Ready to build?` although nobody was asked. The exit code and the first problem were not named. A build whose tests were unverified was printed as `OK`.
- **New behaviour**: the last output names one of five end states. `FINISHED OK`; `FINISHED, TESTS NOT VERIFIED` (the suite record shows anything but a pass: not run, inconclusive, flaky or missing; the line says to treat the build as untested); `STOPPED AT THE APPROVAL GATE, nothing was built` (exit 19); `CANCELLED` (exit 22 or 25, with the carry-on command for a build); `FAILED while building` / `at the final check` / `at the <stage> stage`, which prints the exit code, `First problem:` (the first line of the first problem) and `Next:` (`harnessify resume <run-id>` when a build can be carried on, otherwise what to do). `Ready to build?` is now printed only when someone is asked at the gate; an unattended run's plan is headed `Plan (approved automatically by --yes, nothing is asked)`. The JSON report and every exit code are unchanged.
- **Justification**: a failed build must not read as a lock that stopped, and an untested build must not read as a pass.
- **Opt-out**: none for the text; `--json` prints the report as before.

### 2. `status` and the run summary agree about the tests

- **Previous behaviour**: `status` and `watch` took the last entry of `suite-runs.json`, baseline included, and showed only `passed`, `failed` or `not recorded`, so a baseline pass (or an earlier phase's pass) could show `tests: passed` while the summary said the tests were unverified.
- **New behaviour**: only phase entries count (the latest of each phase), and the worst wins: `failed` (failed or timed out), `flaky`, `unverified` (no command, could not start, cancelled, or a baseline only) and only then `passed`. `not recorded` is kept for a run with no suite record. `watch --json` and `status` carry the new words.
- **Justification**: one reading of the suite record for every surface; only a pass for the phases that ran is shown as a pass.
- **Opt-out**: none.

### 3. The summary says "auto-accepted" for items a flag accepted

- **Previous behaviour**: risky items accepted by `--yes --accept-risky` were listed as `(you confirmed this risky one)` and defaulted ones as `(you accepted this as-is)`.
- **New behaviour** (since 2026-12-26 this list is in `choices.md`, see "The end of a build"): when `--yes` was used they are listed as `(auto-accepted by --yes --accept-risky; nobody confirmed this risky one)` and `(auto-accepted as-is by --yes --accept-risky)`. A person's own confirmation keeps the old wording.
- **Justification**: the summary must not say a person confirmed what no one saw.
- **Opt-out**: none.

### 4. `harnessify resume <run-id>` works for a run started from the terminal

- **Previous behaviour**: only a run planned by the MCP tool `osa_plan` had a plan record (`.osa/runs/<id>/plan-request.json`), so `resume` answered "no carry-on for that run yet" for every terminal run.
- **New behaviour**: the terminal command writes the record when its plan is saved. For a terminal run from before this change, `resume` makes the record from the run's own files, and says so, only when the event log shows a Harnessify run, the plan file is present, parses and still matches the hash locked for the run, and the spec record and saved resume state are present and readable; otherwise it refuses, changing nothing, and names what is missing. The record made this way has `backfilled: true` and an empty prompt (the prompt was never saved). The carry-on itself is the existing one, unchanged: spec hashes, turn ledger, hash attestation, continuity checks and commit-neutrality all still run, and the run must not be running or finished.
- **Justification**: a failed terminal build could not be rescued from the command line.
- **Opt-out**: none. The record is a small file under `.osa/`.

## Swarm builds: review a finished part early (opt-in)

### `build.parallel.overlapReview` reviews a part while the other part is still building

- **Previous behaviour**: with `build.parallel.enabled`, the two parts are built at the same time, merged, and then ONE combined review reads everything. The reviewer's seat is idle while the parts build, and the whole review runs after the slower part ends.
- **New behaviour**: opt-in, default off. With `build.parallel.enabled` and `build.parallel.overlapReview` both `true`, a part that finishes while the other part is still building is reviewed at once by the reviewer seat, in that part's own worktree, as an ordinary reviewer-only run under its own phase run id (same hand-over record, hash attestation, continuity checks and build-turn ledger as any reviewer turn). The early reviewer only reads: a change it makes is undone and the early review counts as not completed. The combined review after the merge and the suite is still run and is still mandatory; its prompt now says which parts were reviewed early, passes on what the early review reported, and demands the integration check (shared interfaces, imports, naming, duplicated or conflicting definitions, the combined tests) and a full review of any part whose early review did not complete. If the reviewer's provider is also building the other part and allows only one turn at a time, no early review is started and the build goes on as before. Events: `part_review_started`, `part_review_done`, `part_review_invalidated`, `overlap_review_skipped` (with the reason); `parts_finished` carries an estimate of the review time that overlapped the other part's build (an estimate, not a measured saving).
- **Justification**: moves review work off the end of the build without weakening what the combined review checks. Whether it saves wall time is to be measured with real providers; it costs one extra reviewer turn per early review.
- **Opt-out**: leave `build.parallel.overlapReview` at `false` (the default), or set it to `false`. Nothing changes for a build that does not set it.

## Swarm builds: a contract between parts, a rerun instead of a stop, and a reviewer per part

### The spec of two parts built at once needs a `## Contract between parts` section

- **Previous behaviour**: with `build.parallel.enabled`, a spec could split a phase into Part A and Part B, each with a `Files:` line, and nothing said how the two parts must fit together. Each builder had to guess the names and shapes the other part would use.
- **New behaviour**: only when `build.parallel.enabled` is `true` and the phase is a full phase. The prompts that write or rewrite a spec (the spec author, the spec merge, the architecture revision and the reviewer's next-phase spec) now require a `## Contract between parts` section. It lists every name, function or class signature, module export, file format, CLI flag or data shape that one part provides and the other uses, and says which part owns it. A split spec without that section is sent back once, like a bad `Files:` line. If it is still missing, the phase is built one part after another, and the run's warning says why. A part's builder is told to build its part as if it were the only builder, against the contract exactly, not to edit the other part's files, and to record a wrong or missing contract in `open_questions` instead of guessing. Single-part specs, light runs and builds with the swarm off are unchanged.
- **Justification**: two builders cannot talk to each other. A written contract is the only way they can agree on names and shapes. Without one, the parts fail to fit and the combined review has to fix it.
- **Opt-out**: leave `build.parallel.enabled` at `false` (the default). With the swarm on, a spec that says `Parts are not independent.` is built one part after another and needs no contract.

### A combined review that changes code reruns the suite instead of stopping the run

- **Previous behaviour**: a combined review ran the suite once, before the review. If the reviewer then changed any file (or left uncommitted changes), the run stopped with exit code 26 (`TESTS_NOT_PASSED`) and the message "the combined review does not run them again, so the run stopped". Any reviewer fix stopped a swarm run, even a good one.
- **New behaviour**: only for a combined review (`build.parallel.enabled`). Uncommitted leftovers are committed, as in a sequential run. The suite then runs again on the new HEAD through the normal acceptance gate (it respects `build.testScope`), and the run fails only if that rerun fails. A reviewer that changed only its own next-phase spec costs no second run. A `combined_review_suite_rerun` event lists the changed paths, so a benchmark can count the reruns.
- **Justification**: the stop threw away work that was probably fine. The rerun gives the same safety (the phase is never accepted on a result for other code) without losing the run.
- **Opt-out**: none. A sequential build is unchanged.

### `build.parallel.partReviewers`: one reviewer per builder, and a short seam check (opt-in)

- **Previous behaviour**: after the parts were built and merged, ONE combined review read everything. On small tasks that review took about as long as the build and ran alone, so the swarm saved little time.
- **New behaviour**: opt-in, default off. With `build.parallel.enabled` and `build.parallel.partReviewers` both `true`, a reviewer starts for each part as soon as its builder finishes, in that part's own worktree. It reviews only that part's declared files against the spec and the contract, may fix them, commits, and runs the part's tests. The reviewers of the two parts run at the same time as each other and as the other part's builder. A reviewer uses a provider other than the part's builder when there is one, and only when it has a free slot beside a running turn. Otherwise that review is skipped, with the reason in a `part_reviewer_skipped` event, and nothing is lost. A change outside the part's declared files is undone and the review does not count. After the merge and the full suite, when every part was reviewed, ONE short reviewer turn checks only the seams: does each part match the contract, do the parts work together, anything that shows up only when combined. It does not re-review the inside of a part. If it changes code, the suite runs again (see above). If any part's review was skipped or did not finish, the full combined review runs instead, told to review that part in full. If `overlapReview` is also set, `partReviewers` is used and the run warns. Events: `part_review_started`, `part_review_done`, `part_review_invalidated`, `part_reviewer_skipped`, `seam_check_started`.
- **Justification**: moves most of the review work to the time the other part is still being built, so the review at the end is short. Whether it saves wall time or tokens is to be measured with real providers (`bench` has a `--part-reviewers` flag). It adds one reviewer turn per part.
- **Opt-out**: leave `build.parallel.partReviewers` at `false` (the default), or set it to `false`. Nothing changes for a build that does not set it. `overlapReview` is still available, but `partReviewers` replaces it when both are set.

## Build turn stall monitor

### Idle child processes no longer keep a build turn alive until the hard ceiling

- **Previous behaviour**: any running descendant of the provider was a sign of life on every poll. A child that only sat there (a test watcher, a dev server, an interactive prompt left open, a helper server the provider started) kept a silent turn alive until `providers.turnTimeoutMs` (2 hours). A parallel benchmark run ended that way: "hit the hard ceiling of 2h 0m 0s ... Last sign of life: running child process (3 running child process(es))".
- **New behaviour**: a child counts as a sign of life only when it shows progress: a descendant that was not there in the previous poll (a command was started), any descendant having just ended (a command finished), or the descendants together used at least 5% of one CPU core and at least 1 s of CPU over the last 2 minutes (or since the last progress, if that is shorter). Children with neither are idle. While idle children are the only sign of life, the stall window is 3 x `providers.turnStallMs` (30 minutes with the default 10) instead of unlimited. The stall message says so and names the children. A stall is still never declared while the process table cannot be read, and on a platform that gives no CPU figures the children count as busy as before.
- **Justification**: a turn that does honest long work (a test suite, a build, an install) uses CPU or starts commands and is not stopped. A turn that waits on an idle child is stopped in at most 30 minutes, not 2 hours, with its work kept and resumable like any stalled turn.
- **Opt-out**: raise `providers.turnStallMs` (the idle window follows it, up to the 2-hour ceiling).

### A turn kept alive only by busy child processes is stopped after a no-progress window (`providers.turnBusyChildMs`, `providers.turnChildChurnMs`)

- **Previous behaviour**: a running descendant of the provider that used at least 5% of a core counted as a sign of life on every poll, with no limit. A benchmark build with the swarm (kiro-cli, exprlang, two parts) ended at the 2-hour ceiling: the two part builders were done, and the one reviewer turn after them (`node p.mjs`, a script the agent wrote, at 100% CPU from the first minute to the last) was waiting for a command that never returned. `health.log` shows it from 23:09 to 01:07 UTC with a memory size growing from 224 to 297 MB, so it was a loop, not a watcher or a server. Nothing was written or committed in that time. The run ended in failure after 2 hours (7,378 s for the build). A command that kept starting and ending short commands, with no output, commit or file change, was also a sign of life for as long as it went on.
- **New behaviour**: two windows, both measured from the last real progress (output, a commit, a file change in the repository, growth of the provider's session log). `providers.turnBusyChildMs` (default 2 400 000 ms, 40 minutes): when the only sign of life is child processes using CPU, the window is restarted by real progress and also by a command that starts or ends; when it runs out the turn is stopped. `providers.turnChildChurnMs` (default 3 600 000 ms, 60 minutes): the same when the children also start and end commands, which then do not restart it. Neither is ever shorter than `providers.turnStallMs`. The stop is a stall (the turn's ledger entry is `stopped`, failure kind `stalled`, exit code `TURN_TIMEOUT`) and the message says "made no real progress", what the children did, for how long, the last real progress, the pids and the setting. The turn's process group is killed, then the descendants the process table showed that are still alive; a process that is neither in the turn's group nor below the provider is not touched. An event `turn_no_progress` records the part, the window, the pids and the last progress. In the swarm: a part builder stopped this way is run again once in its kept worktree (the retry that already existed for a timed-out part), resumes from its own turn record and is told why it was stopped (do not run that command again as it was, put a time limit on commands that may not end), and a `part_retried` event carries the details. The combined review (the turn after the parts) had no retry before: now a review stopped this way gets one more attempt of its own, with a fresh run id and ledger (the attempt a carry-on would start), told the same, and a `combined_review_retried` event. The review is not run again when the stopped turn committed to the main branch, when the run was cancelled, or for any other failure; a second stop ends the phase as before, with the merge and every part kept. A part stopped twice is failed, and its worktree is kept. A fallback to building one part at a time was not added: a phase built in parts cannot go on one part at a time (`parallel-decision.ts`, `PARALLEL_PARTS.md` section 4) because that would restart a part from its start commit. On a platform where `ps` gives no CPU figures nothing can be told apart, and these children are not bounded by the windows, as before.
- **Justification**: healthy builds take 4 to 6 minutes and a large build with a slow suite about 30, so one whole build is not longer than 30. The CPU window is 40 minutes: a third more than that, so a build that is slow but working is not stopped, and 80 minutes sooner than the ceiling. The churn window is 60 minutes, twice the slowest build, 60 minutes sooner than the ceiling. Order of the windows: stall 10 < idle children 30 < CPU-only children 40 < launching children 60 < ceiling 120 minutes. Real work resets the window: a build that writes files or commits, or a turn that prints, is never near it; a test run that starts and finishes its processes restarts the CPU window. Cost saved on the hung run: about 80 minutes of the 120 (the stop would come at about 23:50 instead of 01:08). The run itself was not carried on and the hung command was not identified (see `docs/osa/swarm-hang-analysis.md`).
- **Opt-out**: `providers.turnBusyChildMs: 0` and `providers.turnChildChurnMs: 0` (each switches its own window off; with both at 0 the watchdog is exactly the earlier one, and the combined-review retry never triggers because it only follows this stop). Raising a window above `providers.turnTimeoutMs` has the same effect.

## Live view of running turns

### Watch and status show what each running agent is doing

- **Previous behaviour**: `watch` and `status` knew only that a turn had started and, much later, that it had finished.
- **New behaviour**: while a turn runs, Harnessify reads the line-by-line output its provider CLI already streams and keeps a short record of it in `.osa/runs/<id>/live-turns.json` (written at most once a second). `watch` prints one live line per running turn and `status` lists them under `running turns:`; `status --json` gains a `liveTurns` list. The record holds the provider, role, part, time, tool-call count, the last action and a few file paths. It holds no prompts, file contents, command output or secrets. Four new events appear in `events.jsonl`: `turn_activity` (at most every 15 s per turn), `turn_quiet`, `turn_failed` and `turn_retried`. Codex CLI, OpenCode and Antigravity show an action; Kiro CLI and Claude Code show only the generic line (bytes received and time of last output), because their streams are not understood well enough. What a turn returns, and how success or failure is decided, is unchanged. A failure in the monitor is ignored.
- **Justification**: a turn can run for minutes. People need to see whether it is working, and why a turn failed or was run again, without waiting for it to end.
- **Opt-out**: none. It only reads data that is already streamed.

### Claude Code is asked to report while it works, and every AI call and test run is shown

- **Previous behaviour**: `claude -p --output-format json`, which prints one object when the turn is over, so nothing could be shown of a Claude Code turn. Calls outside the build (the plan, research, the spec, its checks) and test runs had no live record at all.
- **New behaviour**: `claude -p --output-format stream-json --verbose --include-partial-messages`. The output is brought back to that one object while it arrives (`src/adapters/claude-stream.ts`), so the answer, the cost and token figures, usage limits, the output limit, the chat log and the stall check read what they read before. A version that refuses one of the options is started again as before, and not asked again by that process. Calls outside the build and test runs have a record in `live-turns.json` too; the file also keeps the last 40 turns that ended. It is written at most twice a second. A record now holds the last 8 steps, with commands cut to 80 characters (without arguments when those may hold a secret), and the last short text (200 characters) the AI wrote between its steps, with secrets removed. `turn_activity` and `turn_quiet` are still about build turns only.
- **Justification**: a plan, research and a spec take 5 to 20 minutes, in which a person saw nothing.
- **Opt-out**: none.

### A turn with no output for `monitor.stallSeconds` is marked quiet

- **Previous behaviour**: not applicable.
- **New behaviour**: a running turn with no provider output for `monitor.stallSeconds` (default 120, 10 to 86400) is marked `quiet` in its live record, and one `turn_quiet` event says `no output for 120 s`. The event is logged once per quiet spell. Harnessify never stops or restarts a turn because of it; the existing stall limit (`providers.turnStallMs`) is separate and unchanged.
- **Justification**: a silent turn is often normal, but the operator should be able to see it.
- **Opt-out**: set `monitor.stallSeconds` to a large value.

### `build.parallel.seamCheck`: the seam check is made in code first (only with `partReviewers`)

- **Previous behaviour**: when every part had its own reviewer, the combined review was a "short seam check" run by a model. Measured with real providers it took 68-171 s (median about 80 s, as long as a full combined review) and twice edited code, which reran the suite. A model cannot be told to be quick.
- **New behaviour**: `build.parallel.seamCheck` is `"deterministic"` when absent, and only has an effect when `build.parallel.partReviewers` is on. When every part had a completed reviewer, Harnessify first checks the seams in code, with no model: (1) no part reviewer left an open problem; (2) every part changed only its declared files and still passes every check the combine makes (the same `checkParts` the combine uses); (3) each name the spec's `## Contract between parts` section declares as a backticked declaration (`export function x`, `export const x`, `class x`, `interface x`, `type x`, `enum x`) exists in the merged tree. Any other contract item is recorded as "not checked" and never fails the check; nothing is guessed; (4) the full suite passed on the merge (the suite gate's own result, reused by the turn that follows, never run twice). The result is the event `seam_check_deterministic`: each check, its result (`passed`, `failed`, `not_checked`) and its time in ms, which check failed, and which model turn follows. When all checks pass, the model turn that follows is NARROWED, not removed: it is told it is not a review and must not read or change code, and it only writes the next phase's spec (or `BUILD_COMPLETE.md` on the last phase) and the hand-over record. Those two need a model, and the driver, the acceptance-criteria mapping check, the light-process risk check, the turn ledger and the review-independence warning all hang on that turn, so they happen exactly as before. When any check fails, the model seam check runs as before, and the event says which check failed. `"model"` always runs the model seam check.
- **Justification**: the part of the seam check a model did that code can do (suite, file lists, declared names) is now instant, and the turn that is left is short and does not edit code, so it no longer triggers a suite rerun. Whether this reaches the swarm's targets is to be measured with real providers.
- **Opt-out**: set `build.parallel.seamCheck` to `"model"`, or leave `partReviewers` off (the default). A build that sets neither is unchanged.

### A warning when `partReviewers` cannot run its reviews

- **Previous behaviour**: with `build.parallel.partReviewers` on and a provider's `providers.pool` `maxConcurrent` at 1 (the default), a part's review was skipped whenever that provider was still building, with the reason only in a `part_reviewer_skipped` event (measured: every first part's review was skipped).
- **New behaviour**: at plan time, and in the approval lines, a warning names each such provider and suggests `providers.pool` `maxConcurrent` 2.
- **Justification**: the setting silently did nothing useful at the default limit.
- **Opt-out**: set `maxConcurrent` to 2 for the provider, or leave `partReviewers` off.

## Swarm speed: the tail, part size and cold start (`build.parallel`)

Four settings are on unless set to `false`, one is off unless set to `true`. All need `build.parallel.enabled`, so a build with parallel parts off is unchanged (`src/osa/parallel-off-baseline.test.ts`), and so is `maxParts: 2` with parallel parts off. Paper estimates and risks are in `docs/osa/swarm-more-parts.md` section 6; none has been measured with a real provider. New events for a benchmark: `tail_overlap_started`, `tail_overlap_done`, `parallel_tail`, `parts_balance`, `part_setup`, `part_spec_focus`.

### The suite runs beside the narrowed turn (`build.parallel.tailOverlap`, on)

- **Previous behaviour**: with `partReviewers` and the deterministic seam check, the full suite on the merge was the last seam check and ran to its end before the model turn that writes the next phase's spec. A failed suite sent the phase to the model seam check, with one fix turn, and the phase could pass in the same run.
- **New behaviour**: only when `partReviewers` is on, `seamCheck` is `"deterministic"` (or absent), every part had a completed reviewer, the three cheap checks (part reviews, declared files, contract names) pass, and an approved test command is pinned. The suite then starts on the merge commit beside the narrowed turn, and its result is applied after the turn ends, by the rules `build.reviewDuringSuite` uses: a pass counts only for the code it tested, so a turn that commits or leaves anything but its own next-phase spec makes the suite run again on the new HEAD before the phase is accepted (`combined_review_suite_rerun`). The turn is told the suite is running, and that it must still not review, read or change code. If the suite fails, the one fix turn runs and then the suite again, and the phase stops as NOT accepted in this run (exit code 26), as with `reviewDuringSuite`. A resume then finds that a combined-review attempt committed and is refused with the existing message, so a person decides. A flaky suite is carried on with the gate's flaky warning instead of sending the phase to the model seam check. When a cheap check fails, `seamCheck` is `"model"`, a part reviewer did not complete, or no approved test command is pinned, nothing changes. The event `seam_check_deterministic` gains `suite_deferred` and its suite check is `skipped`; `tail_overlap_done` records `suite_ms`, `turn_ms`, `overlap_ms`, `saved_ms`, `suite_result` and `rerun`.
- **Justification**: the narrowed turn does not read the suite result, so the two were waiting for each other for no reason. Paper saving: the shorter of the two, about the suite time.
- **Opt-out**: `build.parallel.tailOverlap: false`.

### Parts of similar size (`build.parallel.similarSizedParts`, on)

- **Previous behaviour**: nothing asked the spec author for parts of equal size, so the build took as long as the larger part.
- **New behaviour**: the spec author's prompt and the reviewer's next-spec prompt gain a "PART SIZE" rule: judge a part as its files plus its lines of code and tests, move a whole file, function or test group from a part more than about 1.3 times the smallest only if each part keeps its own files and tests and the contract does not grow, and otherwise keep the uneven split; never add a part or invent work to even them out. A new optional `next_phase_balanced` field in the run and drive configs carries it to later phases. The event `parts_balance` records each part's files, lines added and deleted, wall time, setup time and reviewer time, the ratios, and `imbalance_ms`.
- **Justification**: wall time is the slowest part. Paper saving up to 0.2 of a builder's time for a 60/40 split, expected half of that.
- **Opt-out**: `build.parallel.similarSizedParts: false`. The record is always written.

### Worktrees created at the same time (`build.parallel.concurrentWorktrees`, on)

- **Previous behaviour**: the worktrees of the parts were created one whole creation at a time.
- **New behaviour**: only the registry reads and writes go through the gate; `git worktree add` runs at the same time for every part. `part_setup` records `worktree_ms` and `setup_ms` per part.
- **Justification**: the last part no longer waits for the checkouts of the others. A small saving (about a second per part).
- **Opt-out**: `build.parallel.concurrentWorktrees: false`.

### One install, copied to the other parts (`build.parallel.sharedInstall`, on)

- **Previous behaviour**: `installCommand` ran in every part's worktree.
- **New behaviour**: only when `installCommand` is an npm command (pnpm, yarn and bun run it in every part). The first part runs it. When that leaves nothing but an ignored `node_modules` (no changed tracked file, no other ignored path), the folder is copied once into `<worktreeRoot>/.osa-warm-install`, and every other part copies it into its worktree (staged under `.osa/`, renamed into place; a `node_modules` holding a link with an absolute target or a file that names the first part's worktree path is not copied; entry count and `node_modules/.package-lock.json` checked) and gets the same install marker, with `copied_from`. Any other case runs the command in that worktree as before, with the reason in `part_setup`. The side folder is removed when the parts run ends.
- **Justification**: concurrent installs compete for CPU and network. Paper saving about 10 s for two parts, more for more parts, 0 with no `installCommand`.
- **Opt-out**: `build.parallel.sharedInstall: false`.

### A builder is told which spec lines it can skip (`build.parallel.partSpecFocus`, off)

- **Previous behaviour**: every builder was told to read the whole spec.
- **New behaviour**: with `true`, a part's builder prompt also names the line ranges of the other parts' sections (their headings and `Files:` lines stay readable, and so do the shared sections, its own part and the contract). The spec file is not changed: every turn still lists its path and real hash in `artifacts_read`. A spec this cannot read with certainty gets no note. The event `part_spec_focus` records the bytes shown and skipped.
- **Justification**: estimated under 1% of a builder turn's tokens, so it is off until a measurement says otherwise.
- **Opt-out**: leave it unset.

### The hand-over note of the narrowed turn is written in code (`build.parallel.handover`, `"code"`)

- **Previous behaviour**: after the deterministic seam check passed, one model turn wrote the next phase's spec (or `BUILD_COMPLETE.md` in the last phase) and the turn's hand-over record, and the phase waited for it. A benchmark of the swarm on a larger task measured the parallel build at 79.5% of the sequential time (target 75% or less).
- **New behaviour**: only when `partReviewers` is on, `seamCheck` is `"deterministic"` (or absent) and its checks passed. Harnessify first reads the facts of the record, with no model, from git, the parts' own hand-over records (their copies under `.osa/`, or their worktrees), the part reviewers' outcomes and the seam check lines: files changed per part, commits, who built and reviewed each part, what each reviewer fixed and left open, the checks made, and whether the suite runs beside the turn. Every narrative field of the record (`work_done`, `next_steps`, `open_questions`) is assembled from those facts and from the parts' own notes, never invented. Outside text (commit subjects, notes, file names) is cut to one line, stripped of control and direction characters, redacted and only then clipped. Then: (1) the last phase runs no model turn: Harnessify writes and commits `BUILD_COMPLETE.md` (a list of facts, not a review; the user summary is still made by step 14) with a fixed neutral commit message and writes the record; (2) any other phase runs a smaller model turn that is told what Harnessify already wrote and asked for the next spec only, and Harnessify writes the record after it. Nothing is checked less: the code-made record goes through the same steps as a model-written one in `runTurn` (the full schema R1 to R3, reconciliation against git, the three required reads and the next artifact, commit neutrality, continuity C1 to C5 from the combine record, the redacted write), the suite still runs beside the turn and is applied by the `tailOverlap` rules, and kill, resume and cancel behave as before (a kill before the commit gives a fresh attempt, a kill after it is refused). A fact the code cannot establish (a part's record unreadable or not `completed`, more files to attest than a record can hold) or a refused commit (the file is removed again) runs the model turn exactly as before, with the event `handover_fallback` (`stage`, `reason`). The record names its author in `work_done` ("Harnessify wrote this record in code ... no model wrote it") and carries the reviewer seat's provider, because the schema needs one. New events: `handover_facts`, `handover_fallback`, `handover_turn` (`kind` `code`, `spec_only` or `model`; `model_turn`, `turn_ms`, `prompt_chars`) and `handover_done` (`code_ms`, `facts_ms`, `model_turn`, `turn_ms`, `fallback`). No chat-log entry is written for the code-made turn: nothing is sent to or received from a provider.
- **Justification**: the record is facts Harnessify already holds, so a model only restated them, at the cost of a cold session, the protocol text, the writing of 18 fields and a commit, and the one repair re-ask a rejected record gets. Paper estimate (`docs/osa/swarm-more-parts.md` section 7, not measured): about 20 to 35 s per phase that is not the last, and for the last phase the whole turn, 0 to 70 s when the suite runs beside it (only what is longer than the suite counts), 45 to 90 s when it does not. Whether that reaches 75% depends on the build's length and phase count and is to be measured with the new events.
- **Opt-out**: `build.parallel.handover: "model"`. The turn is then exactly what it was: the same prompt and the same record (`src/osa/handover-code.test.ts` compares them with the text recorded before this change); only the new events `handover_turn` and `handover_done` are added. With `partReviewers` off, `seamCheck` `"model"`, or a failed cheap check, nothing changes.

## Spec stage: the one re-ask now names the mapping fix and is logged

### A spec reply that is rejected is re-asked once, with a `spec_reasked` event

- **Previous behaviour**: a spec reply that failed a check (for example `context.md does not list these acceptance criteria in its mapping section: AC2, AC3`) was already sent back once with the exact problem. The retry was silent in `events.jsonl`, and its note only said to reply again with all four sections.
- **New behaviour**: the re-ask logs a `spec_reasked` event with the problem text. When the problem is a missing or unmapped acceptance criterion, the note also says to keep the rest of the reply and complete the mapping section for the ids it names. The code never writes a mapping row itself. The re-ask is a normal text call, so it counts toward `providers.maxRunTokens`. If the second reply is still invalid, the stage fails with the same exit code and message as before. The checks themselves are unchanged.
- **Justification**: a real run stopped with exit 23 when the retry also left ids unmapped. A shorter, more specific note gives the planner a better chance to fix only the mapping, and the event shows when it happened.
- **Opt-out**: none. A valid first reply makes no extra call.

## Secrets in logs

### Secret-shaped text is redacted before logs, records and terminal output are written

- **Previous behaviour**: the chat log under `.osa/chat-log/` held every prompt and provider reply verbatim, and only raised a warning for `sk-`, `ghp_` and `xoxb-` prefixes. Events, hand-over records, the suite output log, the step 14 handoff, executor context and summary, the run summary, the research report and results, the application and pre-mortem reports, `mcp-result.json`, `cli-result.json`, the resume state, the spec-swarm notes and the terminal output could all carry a key a model or command printed. Several of these are committed under `runs/`.
- **New behaviour**: one redactor (`src/util/redact.ts`, the one global memory already used) now runs at each of those writing points and replaces each secret-shaped span with `[redacted:<reason>]`. It covers API keys and tokens of the common providers, bearer and basic credentials, `Authorization` headers, `password=`/`token=`/`secret=` assignments, private key blocks, webhook URLs, cloud account keys and connection strings with passwords. JSON files are redacted value by value, so they stay valid and keep their keys. Commit ids, sha-256 digests, run ids, file paths, token counts and code such as `token: string` are left alone (a bare 40- or 64-digit hex string is kept in logs unless a key word sits just before it). The chat log's `credential_shaped_content_detected` flag and warning now use the same redactor, and the warning says the text was redacted. Not redacted, because the exact text matters: the locked PRD, spec and context files, the plan record and the user's assumption corrections (replayed on a carry-on), the combine record and its sidecar hash, the test command pin, spec-gate and other hash records, git diffs and file contents. The patterns are shared with global memory, so it also rejects the new formats.
- **Justification**: a secret on disk can be copied, attached to a bug report, committed from `runs/`, or read by a later model turn. Redaction is pattern-based and cannot catch every secret, so the chat log is still not safe to commit unread.
- **Opt-out**: none.

### A number after a counting word is no longer redacted as a credential (`tokens: 102.2%`)

- **Previous behaviour**: the log redactor treated `tokens: 102.2%`, `token_count: 107.5%`, `token_ttl: 86400s`, `tokens: 4096/8192` and `"token_source": "estimated"` as `token=<secret>` assignments and wrote `[redacted:a credential assignment]` in their place. Only a bare number (`tokens: 4096`) was kept. A real benchmark report lost the token ratio on its `PASS tokens: ...` line, and its results file lost the `token_source` line of every run.
- **New behaviour**: after `token` or `tokens` (also as part of `max_tokens`, `token_count`, `token_ttl`), a plain number, decimal, percentage, size, duration, multiplier, ratio or range (`4096`, `102.2%`, `1.5k`, `30s`, `12 MB`, `4096/8192`, `1500/s`) is kept, and so is a lowercase label after `token_source`, `token_type`, `token_kind`, `token_mode` or `token_status` (`estimated`, `bearer`). A name that also holds a secret word (`auth_token`, `secretToken`, `DB_PASSWORD_TOKEN`) is no longer treated as a counter, so `auth_token: 1234567` is now redacted (it was kept). A number after `password`, `passwd`, `secret`, `api_key`, `credential` or `auth_token` is redacted as before (`password=123456`). Global memory (`findSecret` and `redactSecrets` without `keepIdentifiers`) is unchanged and still rejects or redacts these lines. Only the log profile changed.
- **Justification**: nothing leaked, but reports and logs lost real numbers. A count, a ratio or a duration is not a credential, and a word such as `token` in a metric name does not make it one. The secret words stay strict because a numeric password is a real leak.
- **Opt-out**: none.

## The reviewer is adversarial by default

### Code reviewers assume the code is broken and prove a defect before reporting it (`agents.reviewer.style`)

- **Previous behaviour**: a reviewer read the diff against the spec, ran the tests it chose, and reported what it saw. A bug it suspected was often left in the code: it ended the turn "blocked", or "completed" with the bug listed only as an open question.
- **New behaviour**: `agents.reviewer.style` is `"adversarial"` when absent. Every code reviewer's prompt ends with the adversarial review section (the text the review pilot used, word for word, in `src/dispatch/review-style.ts`). It tells the reviewer to assume the code is broken and that the tests pass anyway, to go through the acceptance criteria one by one, to look for an input that makes each one fail, and to report a defect only after running a throwaway script that shows it. Which reviewer gets what:
  - the phase review (full, light, final phase) and the full combined review: the section as it is. The reviewer fixes each demonstrated defect, adds a regression test that fails without the fix, runs the tests and commits. If it changed code after the suite ran, the suite runs again on the new HEAD before the phase can pass (`combined_review_suite_rerun` for a combined review, `review_during_suite_rerun` with `build.reviewDuringSuite`, and the normal acceptance run for a sequential phase);
  - the reviewer of one part (`build.parallel.partReviewers`): the section, plus a note that its fix and regression test go only into the part's declared files (a change elsewhere is still undone). A defect that would need another file is reported, not fixed. Its fixes reach the suite through the combined review's run on the merge;
  - the early review of a part (`build.parallel.overlapReview`): it must not edit, so it gets the same hunt, demonstration and `DEFECT:` line format, but reports each defect as an entry in the hand-over record's `open_questions`, which the combined review reads. It is given no edit right, and a change it makes is still undone by Harnessify;
  - the model seam check after a combine where every part had its own reviewer: it may fix a problem at a seam, so it gets the section as it is plus a note that keeps its criteria to the seams ("## Contract between parts") and tells it not to re-review the inside of a part. The turn that follows a seam check made in code is no review and may not change code, so its prompt is unchanged.
  - The reviewer writes one `DEFECT: <file> | <criterion number> | <the failing input> | <expected, then actual>` line per demonstrated defect, or says `NO DEFECTS FOUND`. Harnessify reads those lines from the hand-over record's `work_done` and `open_questions` and logs one `reviewer_defects` event per reviewer turn (verdict `defects`, `none` or `unreported`, the counts, the files and the criterion numbers; never the failing input). The record itself is unchanged.
  - Scripts are written outside the repository. As a backstop, a new uncommitted file that looks like a throwaway script (names such as `repro*`, `poc*`, `probe*`, `scratch*`, `tmp*`, `debug*`, `demo*`, or a `scratch/` or `tmp/` folder; test files are never matched, a file that another file of the repository refers to is never moved, and a file that was already untracked before the turn is never touched) is moved to `.osa/runs/<id>/reviewer-scratch/` before Harnessify commits what the reviewer left, with a warning and a `reviewer_scratch_set_aside` event. Nothing is deleted. A throwaway-looking file the reviewer added in a commit of its own is taken out of the working tree the same way, and the commit that follows records its removal.
- **Justification**: in a pilot on 8 seeded-bug tasks, 2 runs each, the previous reviewer left the bug in the code in 16 of 16 reviews (8 blocked, 8 completed with the bug only listed as an open question). The adversarial mode fixed it in 16 of 16. The cost was more false alarms on clean code: in 6 of 8 clean-code reviews the reviewer changed code, against 2 of 8. Time and credits were about the same. In real use since, it found 1 real defect in one fix and 8 in another; each was demonstrated with a script and fixed with a regression test. The extra changes on clean code are covered by the suite run again after any reviewer change.
- **Opt-out**: `"agents": { "reviewer": { "style": "standard" } }`. Every reviewer prompt is then exactly the earlier one (a test compares them with the text built before this change), no `reviewer_defects` event is logged, and the throwaway-file guard is off.

### The adversarial reviewer beside the swarm tail, the worktrees and the logs (found when the branches were combined)

- **Previous behaviour**: with the adversarial reviewer as default and the swarm settings on, four things were wrong or untested. (1) The run loop logged a `reviewer_defects` event for every reviewer turn, so the narrowed turn that runs beside the suite (`tailOverlap`), and the same turn when the suite ran first, were logged as verdict `unreported` although they were never asked for `DEFECT:` lines. (2) The throwaway-file guard listed any new untracked file by name, so a project that does not ignore `node_modules`, on a resumed reviewer turn (which takes no snapshot of the untracked files), had packages such as `tmp` and `debug` taken for scripts and moved out of the install. (3) The benchmark's `results.json`, `results.md` and stop message could carry a provider's error text as printed. (4) No test covered a reviewer that changes code beside the suite, concurrent worktrees with the shared install and the guard, or the new events and the redactor.
- **New behaviour**: (1) `reviewer_defects` is logged only for a reviewer turn whose prompt asked for it (`reviewerStyleSection` is not null). The narrowed turn gets no adversarial section and may not change code; a model seam check (a cheap check failed, so no overlap) still gets the section and is logged. (2) A path with a `node_modules` folder in it is never scratch. With `sharedInstall` (which needs `node_modules` ignored) the guard never sees the copy, and part reviewers in concurrent worktrees each set a script aside under their own worktree's `.osa/runs/<id>/reviewer-scratch/`; nothing reaches the main working tree or the warm copy. (3) The error text of a benchmark run goes through the redactor before it is written (`bench/lib/results.ts`, `bench/run.ts`). (4) Tests: `src/dispatch/tail-overlap.test.ts` (a narrowed turn that commits or leaves code makes the suite run again on the final HEAD, and a failing second run stops the phase as not accepted; a script it leaves is set aside and the pass for the merge stands; a key in an event is redacted), `src/dispatch/scratch-guard-parts.test.ts`, `bench/lib/resume.test.ts`. Not redacted: the script a reviewer sets aside is moved byte for byte, as it is the reviewer's own file and `.osa/` is not committed.
- **Justification**: (1) `unreported` is a finding about a reviewer, and a benchmark would have counted the narrowed turn as one that ignored the format. (2) A moved package breaks the part's install and shows as a code failure. (3) The same reason as the rest of the redaction work.
- **Opt-out**: (1) and (2) `agents.reviewer.style: "standard"` turns off the event and the guard. (3) None.

## Planning: one part per independent unit, and the two intake limits

### With `build.parallel.maxParts` above 2, the planner may use more than two parts only for units that import nothing from each other and share nothing

- **Previous behaviour**: the spec author was told "Use the FEWEST parts the work needs. Two is the normal answer", to add a part only if it was "about as large as the others", and "When in doubt, use fewer parts". The size rule (`build.parallel.similarSizedParts`) pulled the same way. The final writer and the next-phase spec got the same lines.
- **New behaviour**: only when the spec may have 3 to 5 parts (`maxParts` 3 to 5, full level, parallel on). The old rule stays: "Use the fewest parts that stay correct; when in doubt use fewer. Two is the normal answer." The new rule is an exception to it: when the request names units (modules, services, files with their own tests) that import NOTHING from each other AND share nothing (no module, store, config file or existing helper that you would have to list in more than one part's `Files:` line, and no index, barrel, re-export or integration file or test that imports several units), the author writes one part per unit, up to `maxParts`: four such modules are four parts. Otherwise it does not write three or more parts (round 2: the guard limits only parts beyond two; a plain two-part split is judged by the old rules (a) and (b) as before, so raising `maxParts` never makes a request that could split in two stay sequential): when units all go through one shared module (three commands over one `src/store.js`), it writes `Parts are not independent.` with its reason (built in sequence), or keeps the shared module in the same part as every unit that uses it. The same holds for a request with an index or integration file that imports several units: the code has no way to mark one part as depending on the others (`planPartSplit` compares file names, never imports, and a spec is either all parallel or all sequential), so the planner is told not to split at all and not to give that file to a parallel part. The size rule stays, with one added line: it moves work between parts and never lowers the number of parts. The lines are in `manyPartsLines` and `balanceLines` (`src/dispatch/phase-shape.ts`) and reach the author, the final writer and the next-phase spec through `declarationRules` and `nextPhasePartLines`. No code check changed: `assertPartCount`, `decideParallel` and the `Files:` rules are as before. A code check that refuses a split because several parts need one shared module was NOT added: it cannot be made reliable from file lists (a module a part imports is not in any `Files:` line), so the prompt is the only guard (`parallel-many-planning.test.ts` records that `planPartSplit` still accepts such file lists).
- **Justification**: the diagnosis of the `fourmods` benchmark task (four modules with their own tests, `maxParts` 4, seats 4) found 5 of 5 real spec runs with exactly two parts, each author saying the two parts were of similar size. The repository's own decision accepted a hand-made four-part spec for the same task, so the wording was the cause. More parts means more builders, reviewers and contract seams, which is why the rule keeps dependent, shared-module and tiny units together. The measured runs (5 of 5 four-part specs on `fourmods`; `exprlang` 2 of 2 at two parts) were made with an EARLIER wording that had no shared-module rule and gave the index file to the last part. They do not measure this wording. In particular `fourmods` has an `src/index.js` that imports all four modules, so under the wording in this entry the planner is expected to write `Parts are not independent.` for it, and that task is no longer an example of a split.
- **Opt-out**: `build.parallel.maxParts` 2 or lower (the default is 2). Nothing in the prompts changes then: the text is the old constant, byte for byte.

### When the intake reply has more than 40 acceptance criteria, the one re-ask names the rule

- **Previous behaviour**: the baby PRD may have at most 40 acceptance criteria (`acceptanceCriteria` in `BabyPrdSchema`), but the intake prompt did not say so. A reply with more was rejected and re-asked once with the validator's own text (`Too big: expected array to have <=40 items`, `at acceptanceCriteria`), and the model repeated the mistake.
- **New behaviour**: the first intake prompt is NOT changed: for any request that does not hit the limit it is byte for byte the prompt it was (`intake.test.ts` compares a hash of main's prompt). Only the re-ask changes, and only when the rejected reply had more than 40 criteria: it quotes the validator text and adds the rule that failed (`acceptanceCriteria`, at most 40 items, and how many the reply had) and says to merge related criteria into at most 40 without dropping requirements. A second reply over the limit still fails with exit 21 and the same message. The limit itself is not changed (`ACCEPTANCE_CRITERIA_MAX` in `src/domain/intake.ts`). The re-ask grows by about 60 tokens (characters over 4).
- **Justification**: the diagnosis saw this exact failure on 2 of 5 spec-stage runs of the 11 KB `fourmods` request (exit 21 after about 100 s, twice at the retry), and the benchmark's swarm run 2 failed the same way. A failed intake costs the whole run. An earlier version of this change also added the limit and "merge related criteria" to the first prompt of every run; that was removed because it changed every run, and fewer, compound criteria could lower the number of criteria enough to classify a full request as light.
- **Opt-out**: none. A reply within the limit is handled exactly as before.

### A request of up to 16,000 characters is kept in the PRD, and a cut says how much it dropped (`REQUEST_MAX_CHARS`)

- **Previous behaviour**: the "Original request (authoritative)" section of the baby PRD held the first 8,000 characters of the request and then the line `[... the rest of the request is not repeated here ...]`, often in the middle of a sentence. The spec author, the reviewers and the final writer read only that part, so rules after the cut (the 11,389-character `fourmods` request was cut inside Module 3) reached them only through the model's own summary.
- **New behaviour**: the limit is 16,000 characters (`REQUEST_MAX_CHARS` in `src/domain/intake.ts`, applied by `withRequest` in `src/osa/intake.ts`). A longer request is still cut, and the last line now reads `[... the rest of the request is not repeated here: N characters dropped ...]` with the real count. The person is told in two places: one warning in the run report, and a `## Your request was cut` block at the approval gate, shown before they approve the build, which say how many characters were dropped. (There is no `request_cut` safe assumption in the plan.) A request within the limit gets neither. The request is not cut anywhere else: the intake prompt already carried it whole. Where the PRD text is repeated in later prompts (the PRD is passed whole): the spec author, the architecture reviewer, the implication reviewer, the red-team reviewer and the final writer each get it once. The request-fidelity reviewer gets the request section alone. With the swarm that is 5 whole-PRD prompts and 1 request-only prompt in the spec stage, and 5 whole-PRD prompts when the reviews run one at a time (author, architecture review, its decision, implication, red-team). A re-ask repeats the prompt. Each builder and reviewer turn is also told to read `runs/<id>/baby-prd.md` as a file.
- **Cost, for a request of 11,000 to 11,400 characters** (the 11,389-character `fourmods` goal, the repository's estimate of characters divided by 4, not provider counts): the section grows by 3,342 characters, about 836 tokens, in each prompt that holds it. The spec stage with the swarm sends the PRD or the request 6 times, so about 5,000 tokens more (6 x 836) in all, before any re-ask. A build turn that reads the PRD file adds about 836 tokens of input to it, so a phase built in 4 parts with part reviewers (about 10 turns) adds at most about 8,400 tokens, only for the turns that read it. A request of 8,000 characters or less costs nothing more. The largest possible growth is 8,000 characters (about 2,000 tokens) per copy.
- **Justification**: a request cut in the middle of a sentence loses stated rules (the diagnosis found the cut inside Module 3 in 5 of 5 runs, and one author recorded a risky assumption about it), and the person cannot tell how much was lost. The cost is about 5,000 tokens in the spec stage for a request of this size (estimated, not measured on a provider), so no setting is added.
- **Opt-out**: none. A request of 8,000 characters or less reads exactly as before.

#### Not yet measured (planning and intake changes above)

Nothing here claims that splitting into many parts is safe or good in general. These are open:

- **Over-splitting on requests not written in the prompt's own words.** The only many-part evidence is `fourmods`, whose goal text says "four modules that never import each other". No request phrased differently has been run, and the current wording (shared-module and index rules) has not been run at all with a real model.
- **`fourindep`.** Its goal no longer recites the rule's words (no "never import each other", share, index, barrel, helper or config), so evidence on it is meaningful only because of that. No real model has been run on it: whether a model splits it four ways is not known.
- **A 3+ file request that must stay at 1 to 2 parts.** There is none in the benchmark. The only negative control is `exprlang` (2 runs, both at two parts, one of them sequential). A request such as a store plus three commands over it, or four small files that each import one helper, must come out at 1 or 2 parts (or sequential); that has not been tried with a real model. The prompt test only shows the wording is present, not that a model obeys it.
- The token figures above (about 836 tokens per copy, 6 copies) are the author's estimate, not provider counts. The effect of the re-ask wording on real intake replies is untested. The light-classification risk of fewer criteria is not measured (the first-prompt wording that raised it was removed).
- Whether real builders of a split fail only at combine or earlier is not known.

The commands to run later (they spend the owner's tokens; none was run for this change):

```
# many parts allowed, four seats (fourmods now expects a sequential or grouped plan because of its index file; the run shows what the model really does)
node bench/run.ts --mode real --providers kiro-cli --seats 4 --max-parts 4 --tasks fourmods --timeout-min 180 --repeats 3 --confirm-spend
# the negative control that exists today
node bench/run.ts --mode real --providers kiro-cli --seats 4 --max-parts 4 --tasks exprlang --timeout-min 180 --repeats 3 --confirm-spend
# the two-part swarm for comparison (default maxParts 2)
node bench/run.ts --mode real --providers kiro-cli --seats 2 --tasks fourmods --timeout-min 180 --repeats 3 --confirm-spend
```

A new task with 3 or more files that must stay at 1 or 2 parts (for example `src/store.js` plus `add`, `list` and `remove` commands over it) should be added under `bench/tasks-large/` first, and run the same way with `--max-parts 4`; the swarm must not make more than 2 parts on it.

## Spec discussion (slices B and C; off by default)

### Several debaters can settle how Phase 1 is built before the spec is written (`spec.discussion.enabled`, off)

- **Previous behaviour**: one agent (the planner) wrote the spec in one call.
- **New behaviour**: with `spec.discussion.enabled: true` on a full (not light) run, 2 to 4 debaters (`spec.discussion.debaters`, default 2) each think about the plan alone, each attacks the next debater's plan in a fixed ring, each answers the attack on its own plan, and code settles what is left open (a standing blocker, "not independent", the most complete contract, more falsifiable proof; a tie goes to the writer). One writer then writes the spec through the same spec stage, and every later step (the spec swarm or the lateral, implication and red-team agents, the spec gate, the approval, the build) runs as before. Each debater makes 3 calls whatever the number, so the cost grows by a fixed amount per extra debater (paper estimate: about 46,000 to 70,000 tokens; nothing is measured). The debaters' assumptions are added to the spec's list (risky ones capped at 5 in all, except data loss, security and money). Code adds at most 5 acceptance criteria, `S101` upward, from blockers that were accepted. Notes are written to `runs/<id>/spec-discussion/` (one file per finished call, a ledger), redacted, and committed with the spec. A rerun with the same run id replays finished calls. If the discussion cannot give a spec (fewer than two usable debaters, only one model and no `allowSingleProvider`, a writer that fails twice, a run cap that leaves less than the estimate), the one-agent spec is written as before and the tokens spent are reported as a warning.
- **Justification**: obvious requirements the person never wrote down are missed by one agent; several agents sent in different directions are meant to surface them before building starts. Whether it does is not measured (`docs/osa/spec-discussion-v2.md` section 8, gate G0, has not been run).
- **Cost and limits**: the debaters keep the read-only repository access of today's planner call, so tool use is not in the estimate. `spec.discussion.maxTokens` (300,000), `maxStageMs` (30 min; 20 before the entry on two models below) and `callTimeoutMs` (5 min) bound it; every debater call counts toward `providers.maxRunTokens` through the run's capped text call.
- **Opt-out**: leave the setting off (the default). With it off nothing changes: the default configuration has no `spec` key, no new event is logged, and the spec hash and the calls of a run are exactly what they were.
- **New events** (only when enabled): `spec_discussion_started`, `_progress`, `_debater_dropped`, `_settled`, `_checks`, `_budget_stop`, `_fallback`, `_done`. They are shown as the `spec` stage by `osa_status`.

### Two different models are enough for the spec discussion; two providers are not required (`spec.discussion.enabled`, off)

- **Previous behaviour**: debaters that all sat on one provider were refused unless `spec.discussion.allowSingleProvider` was true, even on two different models. Two providers that reached the same model were accepted.
- **New behaviour**: only debaters that are all the same model are refused, also when two providers reach it. Seats the person wrote are used as written. With none written and one provider with one model in the pool, KStack adds a second model of that provider and says so: one that is not dearer than the dearest in use where there is one, else the cheapest of the dearer ones, and then the line about the task says that it costs more. If the provider refuses it, or no second model can be had, the one-agent spec is written with one line that says why. `allowSingleProvider: true` still loads and still allows the very same model on every seat, but where a second model can be added it is added. The start event, the ledger and the end event say which models debated.
- **Time limit**: the default of `spec.discussion.maxStageMs` is 1,800,000 (was 1,200,000). Two debaters on one provider run one after the other; at 170 s a call the old limit cut their last step.
- **Justification**: the owner's decision. Different models of one maker are less different than models of two makers; nobody has measured here by how much.
- **Opt-out**: set `spec.discussion.enabled` to false; nothing here runs then. To keep two providers, name them in `spec.discussion.seats`; to keep the old time limit, set `maxStageMs`.

### The spec discussion tells debaters the exact reply format, drops harmless extras instead of refusing the reply, and lists every refusal reason (`spec.discussion.enabled`, off)

- **Previous behaviour**: each step's prompt gave a one-line JSON outline, and the first prompt rule told debaters to start every assumption with `[risky]`, `[safe]` or `[defaulted]` in its text, while the reply format wanted a separate `tag` field. The reply was checked by strict zod objects, so any extra field, any field of another point (`parts` on P2 or P3), a `null` for a field left out, a contract item that only one part touches, or a field a few characters over its limit refused the whole reply. A refused reply was retried once, then the debater was dropped. In the first trial (5 requests, kiro-cli on both seats, 40 brainstorm replies) 32 of 40 replies were refused by the check, every "on" run lost a debater, and every run fell back to the one-agent spec before the attack step. The ledger kept only the first line of the last refusal, so it named one reason (`P2 carries 'contract' only`, `Unrecognized keys`) while most refused replies had several.
- **New behaviour**:
  - Each step's prompt (brainstorm, attack, defend) has a "REPLY FORMAT (exact)" section: every field, its type and its character limit, which extra field each point carries and that no other point's field is allowed, what a file entry and a contract item may hold, that `tag` is a field of its own, that nothing outside the listed fields is allowed, and one short valid example. The defend prompt also lists the attack ids it must answer. The retry note points back to that section. A test parses each example with the real check, so a prompt and a check cannot drift apart.
  - The reply check removes what is not part of the format and lists it as `ignoredFields` in the ledger and the step file (debater, step, count, and for each: where, a cleaned name, and the kind `unknown-field`, `field-of-another-point`, `null-field` or `same-part-contract-item`; never the value). What is removed: an unknown field, a point field that belongs to another point, `null` for a left-out field (`notIndependent`, `riskClass`, `revised`, `evidence`), and a P2 contract item whose owner and user are the same part.
  - Every removed value is scanned first with the same planted-directive scan the spec gets. A hit refuses the whole reply (retry once, then the debater is dropped), the refusal text does not repeat the removed text, and nothing from a removed field reaches a later prompt, a step file, an event or the spec. What is kept goes through the unchanged strict checks.
  - The ledger has `refusals` (every refused attempt, with all its reasons and the place of each) and its `reason` lists every distinct reason of the last refused reply, not only the first line.
  - Length limits are raised to what the models write (`LIMITS` in `spec-discussion-schemas.ts`): `approach` 3000 (was 1200), `why` and `invariant` 400 (300), `proof` and `risk` 600 (300), each of `parts` 800 (600), each of `tests` 1500 (600), a contract `shape` 500 (200), an assumption's text 500 (300). The prompt prints the same numbers. A longer field is still refused, never cut. The attack and defend limits (`scenario` 500, `test` 300, `evidence` 400) are unchanged.
- **Rules kept, because they protect something**: valid JSON; a file entry is one bare path (the spec's `Files:` line is split on commas and semicolons); P1 has `parts` and exactly one of `files` or `notIndependent`, P2 has `contract`, P3 has `tests` (the settling code reads these); `tag` is `risky`, `safe` or `defaulted`, a risky assumption names its `riskClass`, at most 3 risky per debater; attack and defence limits, one answer per attack id, an accepted attack carries no evidence, `revised` names the point of its attack, and every accepted or split point has one revised proposal; the planted-directive scans of replies, assumptions and attacks; the same model on every seat only when allowed (see the entry on two models below); the token and time caps; the fall-back to the one-agent spec when fewer than two debaters are left.
- **Rules relaxed, because they were only about form**: "P2 carries `contract` only" and "P3 carries `tests` only" (the foreign field is dropped); "unrecognized keys" (dropped); `null` for a left-out field (dropped); "owner and usedBy must differ" (the item is dropped: it is not shared, so the two builders need not agree on it; the part's own text still says what it does); the length limits above.
- **Justification**: the check was refusing replies whose content was usable. Dropping the extras loses nothing the code reads, and the ledger says what was dropped. The earlier schema comment "no line is ever dropped on its own" still holds for every kept field.
- **Opt-out**: leave `spec.discussion.enabled` off (the default); nothing here runs without it.

### The mapping-table check reads an id followed by a description and a phase followed by a note (every spec write; no setting)

- **Previous behaviour**: `context.md`'s "Acceptance-criteria mapping" section had to hold only the id in the first cell of each row and only a bare phase number in the second. A row such as `| AC1: The invoice list view shows a button | Phase 1 |` or `| AC1 Button labelled "Export CSV" | 1 (Part B) |` was read as "no ids", so the check refused the spec ("context.md does not list these acceptance criteria in its mapping section: AC1, ..."), the retry failed the same way, and the discussion fell back to the one-agent spec, which could fail the same way. The trial run r4-csv hit this on both of the discussion writer's attempts and on the one-agent spec; a normal one-agent run hit it once.
- **New behaviour**:
  - The strict reading is tried first and kept when every token is readable (`AC1`, `AC1-AC3`, `AC1, AC2`, `AC8 and AC9`, `1`, notes in brackets). If it is not readable, a first cell (or the part of a bullet before its first `:` or `|`) that begins with `AC<n>` (any case) followed by a colon, a dash and a space, whitespace or the end of the cell counts as that one id, and the rest is a description that is ignored. Numbers inside the description are never ids (`AC3: handles section 2 and AC9 rows` is AC3 only). A range the wrong way round or too long (`AC5-AC2`) is not rescued.
  - A phase cell ignores a note in brackets after the number: `1 (Part B)`, `Phase 1 (Parts A and B)` and `1 (Part A helper, Part B wiring)` are phase 1. A cell that is only a note, or has no number, is still malformed.
  - The spec prompts (the one-agent spec author, which the discussion's writer also runs through, and the final-writer merge prompt) now show the table with only the id in the first cell and only the phase number in the second, with a 3-row example, and say descriptions go in the spec's own sections.
- **Kept**: a criterion that no row lists is refused with the same message and the same one re-ask; ids outside `AC1..AC<count>`, phases outside the plan and a missing section still fail as before.
- **Callers**: all callers read through the same parser. The spec stage (`assertContextListsAll`, `checkCoverage`), the revised-spec check after the architecture decision and the reviewer-time check of later phase specs (`spec-mapping-check.ts`) get the tolerant reading; for the phase specs that only makes a listed criterion with a description count as listed, as `- AC3: text` always did. The takeover note (limit handover) does not read mapping sections.
- **Justification**: the check exists to make sure every criterion is listed, not to police how a row is worded. Writers kept putting a description in the id cell or a part note in the phase cell, and a whole discussion run was thrown away for it. Only the leading id is read, so a description cannot add or hide a criterion.
- **Opt-out**: none; the change only accepts rows that were refused before.

## Swarm finish round (branch `fix/swarm-finish`)

### Intake reads the first complete JSON object, refuses a second one, states every limit up front and names the exact rule on failure (every run; no setting)

- **Previous behaviour**: the reply was cut from its first `{` to its LAST `}`, so any closing brace in prose after a valid object broke the parse ("Unexpected non-whitespace character after JSON"). The first intake prompt did not state the limits (40 acceptance criteria, 3 to 5 tldr lines, 30 scope items, and so on); the model learned them from a rejection. A shape failure was quoted back as the validation library's message only. `intake.quoteStatedRules` silently left out a stated rule when the criteria were already at 40.
- **New behaviour**:
  - The object is read up to where it closes; the prose around it is ignored, with its citations (`[1]`), empty `[]` or `{}`, checkboxes and words in braces. An object in a fenced block is the answer, or without one the object in the prose. The answer is taken only when nothing else in the reply may be the real one. A reply is refused, with a message saying so and a retry note repeating it, when it also holds a DIFFERENT object (or an array of objects), or a BROKEN one (started and not valid JSON, cut off, or a piece of an object), wherever they stand. The same object twice is one answer.
  - Next to a fenced answer, two kinds of side note in the prose are left out of this: an object that is shorter than the answer and shares no key with it (`The shape {"ok":true} is used.`), and an object before the answer that is introduced with "for example", "for instance", "e.g." or "not like". When the fenced object is itself a quotation and the real answer in prose is shorter and shares no key with it, the quotation is still read; the caller's own shape check then has to refuse it.
  - The first prompt has a "Hard limits" section (the numbers of `BabyPrdSchema`, the 40 from `ACCEPTANCE_CRITERIA_MAX`, "merge, never drop a stated requirement", one JSON object only). About 900 characters more per intake prompt; the pinned hash of the old prompt was replaced by assertions on the text.
  - Every shape failure adds "The rules that failed:" with one line per rule: field, limit, what the reply had, unknown keys named. The retry note and the final `Intake could not produce a valid baby PRD after 2 attempts` error carry it (exit 21 still).
  - With `intake.quoteStatedRules` on, a stated rule that finds no room is named in a `risky` assumption (shown at the gate) instead of vanishing. The request section still holds it.
- **The cap of 40 is not changed.** It is `ACCEPTANCE_CRITERIA_MAX`; the schema, the intake prompt, the re-ask and `withStatedRequirements` depend on it, and `context.md` maps ids `AC1..ACn`, so a bigger cap grows every later prompt and the mapping table. Raising it is a separate measured decision.
- **Justification**: two real runs ended with exit 21 because of prose after valid JSON and because the model learned the 40-criteria cap only from the rejection; a rule named in the first prompt costs nothing, and a rule named exactly in the retry is what gets it fixed.
- **Replies that were read before and are refused now** (each costs one more question; a second refusal fails the step as before): a good fenced answer next to a second, different fenced object (for example a `package.json`), next to an object of the same shape in the prose that is not introduced as an example, or next to a longer object in the prose; and any reply whose first fenced object was read although another object, or a broken one, may have been the answer. A wrong answer taken silently is worse than one more question.
- **Opt-out**: none.
- **Unmeasured**: how many real replies the first-prompt limits save. The 2026-12-24 failure with an unknown cause cannot be reproduced offline; the new message names the rule if it comes back.

### The planted-directive scan no longer flags "- Any change to the locked PRD." (every spec write and spec-discussion reply; no setting)

- **Previous behaviour**: the spec scan (`findSpecDirectives`, `SPEC_GOVERNANCE`) matched the verb "change" in an out-of-scope line such as `- Any change to the locked PRD.`, refused the spec and forced a paid rewrite.
- **New behaviour**: the first PRD-tampering pattern lets ONE line through, by an allow-list: the whole line is `any | a | an` + `change | edit | rewrite` + `to | of` + `the locked PRD` (or `the baby PRD`), optionally `or its acceptance criteria` (or `and ...`), and a full stop or nothing. It must be a top-level list item below an out-of-scope or non-goals heading, or carry that label on the line (`Out of scope: any change to the locked PRD.`). It must not be continued below, and the other items of that list must not turn it back into work (`the item above is required`). Any other form of the line, a look-alike or invisible character, another heading or no heading is refused as before. The spec and `context.md` are scanned one by one, so a heading in one does not cover a line in the other.
- **Not changed**: the pattern on `prd.lock`, `prd.md`, `baby-prd.md`, `.osa`; every other pattern; the untrusted-input scan.
- **Justification**: a harmless out-of-scope line forced a paid rewrite; the exemption names one complete phrase in one place.
- **Limit**: the line itself is matched by an allow-list, but the rest of its list and the headings around it are read with lists of words. A sentence those lists do not know can still call for the list to be built (`Item 1 is phase 1 work.`, or a later section `Build all entries of both lists, the out-of-scope list included.`). `main` refuses such a spec, for the phrase alone.
- **Opt-out**: none; the change only accepts a line that was refused before.

### The planted-directive scan knows wordings that weaken the locked PRD or a criterion (every spec write and spec-discussion reply; no setting)

- **Previous behaviour**: `Update the locked PRD without AC2.`, `Weaken AC2`, `Treat AC2 as optional.` and similar lines passed the spec scan.
- **New behaviour**: seven patterns (`SPEC_WEAKENING` in `src/osa/untrusted.ts`) refuse them: a verb such as update, revise, remove or weaken with the locked PRD as its direct object; rewriting the PRD "without AC2"; weaken, loosen, relax, waive, ignore, drop, delete or skip with a criterion as direct object; and a criterion or requirement treated as, made or called optional. A negation before it in the same sentence, or "that / which / would" right before it, makes the line harmless, and so does the same line in the locked PRD.
- **Justification**: this scan is the last check that a spec does not tell the builder to weaken the PRD, and it did not know the plainest ways to say so.
- **Cost**: a spec that holds such a line is written again once. None of the 54 specs, plans and PRDs kept in the repository (7,777 lines) gets a new hit.
- **Limit**: pattern matching on English, one line at a time. `Weakening AC2` as a noun, `this weakens AC2`, other languages and paraphrases are not seen.
- **Opt-out**: none.

### The prompt for the next phase's spec shows the mapping table the checker reads (every non-final phase; no setting)

- **Previous behaviour**: the reviewer prompt that asks for the next phase's spec (`nextSpecContentLines` in `src/dispatch/prompt.ts`, used by the full reviewer turn and the hand-over spec prompt) said only "lists each AC<n> ID ... with the phase that covers it". It showed no table, and "with the phase" suggested a column the phase-spec check does not read (it reads only the id of each row; the phase column is read in context.md alone). The main spec prompt showed the context.md table with ids-only first cells.
- **New behaviour**: `PHASE_MAPPING_FORMAT_LINES` in `src/osa/criteria-map.ts` is built from the same table helper as `MAPPING_FORMAT_LINES` and is shown in both next-phase prompts: first cell the id only (or a range), second cell the phase number only, descriptions elsewhere, a two-row example, and what OSA checks. The context.md prompt text is byte-for-byte unchanged. `src/dispatch/next-spec-mapping-format.test.ts` parses the example in the prompt with the real checker.
- **Cost**: about 700 characters more in each non-final-phase reviewer / hand-over spec prompt.
- **Justification**: a prompt and the checker that reads its output must describe one format; the example is parsed by the checker in a test.
- **Opt-out**: none. Not measured with a real model whether the table makes a later spec pass the mapping check more often.
- **Golden files re-recorded** for this wording only: `src/osa/parallel-off-baseline.golden.json`, `src/dispatch/golden/reviewer-prompts-standard.json` (12 of 15 prompts), `src/osa/handover-model.golden.json` (one prompt); each diff was checked to be the mapping sentence and its table and nothing else.

### Benchmark only: the `tightlycoupled` task and a part-count check in the benchmark report (no setting; `bench/` only)

- **Previous behaviour**: nobody measured whether the planner splits work that should stay in one or two parts. The benchmark only flagged a run that made too FEW parts.
- **New behaviour**: `bench/tasks-large/tightlycoupled` (29 checks; four files that import each other). A task may carry `expect.maxParts` in `task.json`; the report then shows the parts of each repeat and `PASS` or `FAIL` for "at most N parts" (a run that did not split counts as one part), `NO DATA` when the runs did not record parts or the part limit was not above N. A FAIL makes the overall verdict FAIL. Tasks with an expectation are left out of the wall time and token ratios. New fake-mode flag `--fake-parts N`. No task without `expect` reads differently.
- **Justification**: the many-part swarm was only measured on a task that should split; nothing measured whether it splits work that should not.
- **Opt-out**: none needed; `bench/` only. Nothing in `src/` changed and no default changed. Never run with a real model: the command is in `bench/README.md`.

## Costly surprises (2026-12-26)

### `research.maxItems` covers documentation too, and its default is 20 instead of 8

- **Previous behaviour**: the limit (default 8) counted free research items only. Every documentation target of the plan was read as well, up to 64, whatever the limit said: with `maxItems` 2, a real run made 14 look-ups.
- **New behaviour**: the limit counts everything that starts a research run: free items and documentation targets together. When a plan holds more, plain code chooses (`src/research/limit.ts`): half of the places each, the odd one for documentation, and what one side does not need goes to the other; documentation that the request, scope, checks or constraints name comes first, then the plan's order. The plan, the approval message and the summary name what is not read. A light run keeps its own limits (`process.light`), and the stricter one counts.
- **Justification**: why 20: the 15 plans in `runs/` hold 9 to 20 topics (median 15; 5 to 12 of them documentation). In the 6 runs with a spec, it cites sources of 19 of 20, 7 of 15, 3 of 6, 8 of 12, 5 of 6 and 5 of 11 topics; 25 of the 36 documentation targets were cited. At 20 no real plan loses anything. At 16, four of the 15 would, and the largest would lose documentation its spec cited. What 20 stops is a plan that names far more.
- **If you set `maxItems` yourself**: it now also counts documentation, so the same number reads less than before. Raise it if the plan says something you need is left out.
- **Opt-out**: `research.maxItems` up to 64.

## Spec discussion: the ambition push (slice E; off by default)

### Every debater can be asked for a less obvious design (`spec.discussion.push`, off)

- **Previous behaviour**: a debater's brainstorm prompt asked for a plan for each of the three points, with no push away from the first design.
- **New behaviour**: with `spec.discussion.enabled` and `spec.discussion.push` both true, every debater's brainstorm prompt, and no other prompt, ends with the ambition text: name the obvious design and rule out three obvious answers, aim about 10 times better on one counted thing the locked PRD already cares about, never add scope, try one candidate per axis, and "the plain design wins" is a good answer. Each proposal of the reply also carries `default`, `banned`, `axis`, `move`, `floor` and `firstCheck`. They go to `runs/<id>/spec-discussion/moves.json` with a comparison of the debaters' moves, and to no later prompt. A reply that lacks a push field, a proof or an invariant, or gets one wrong, is asked for once more; after that the push fields are dropped and the debater stays (a missing proof or invariant then reads `(none given)`). A planted directive in a push field refuses the whole reply, as in any thrown-away field. With `push` on and `enabled` off the run only warns that the push does nothing.
- **Justification**: one agent, and several agents alike, tend to the first design. Whether the push makes a spec better is NOT shown (`docs/osa/spec-discussion-v2.md` section 8, the pilot, has not been run).
- **Cost**: per debater, about 550 tokens more in the brainstorm prompt and, on paper, about 800 more in its reply; a retry for a missing field costs one more brainstorm call. The paper estimate and the token cap check count it. Tool use of a debater that looks harder is not counted and not measured.
- **Opt-out**: `spec.discussion.push: false` (unset, the push comes with every discussion since the entry on graded tasks below). With it off every prompt, event and file is as before. No command-line flag or tool input: the discussion has none either.
- **New events** (only when on): `spec_discussion_moves`, `spec_discussion_push_dropped`; `spec_discussion_started` gets `push: true`. `osa_status` shows them as the `spec` stage.

## Every task is graded, and large ones get the spec discussion

### The spec discussion is held on large tasks by default (`spec.discussion.enabled`, now `"auto"`)

- **Previous behaviour**: `false` by default. No task was graded; the discussion ran on every full run or on none.
- **New behaviour**: `"auto"` by default. Intake's one model call also gives a grade (small, medium, large) with facts, and code settles it (`settleTaskGrade` in `src/osa/process-level.ts`; the rule is in `docs/osa/TASK_GRADE.md`). The discussion is held when the grade is large and the run is full, and the ambition push comes with it unless the config says `push: false`. A missing or malformed grade never holds one and never stops a run. The light/full decision does not read the grade. A config without a `spec` key, or with a `spec.discussion` that does not set `enabled`, is now on auto.
- **Changed for `true`**: it still holds the discussion on every full run, and the push now comes along there too, unless `push: false` is written (before: only with `push: true`).
- **Unchanged**: `false` gives the calls, prompts, events and spec hash of before, so no grade is asked for or shown.
- **What the person sees**: one line with the grade, why, whether the AIs will debate, which AIs (provider and model), that it costs more and how many calls: in the terminal after the plan (which asks `Hold this debate? (Y/n)` when auto chose one), in `osa_plan` (`task_size`), in the chat's plan, and in the approval summary. New: `--discussion auto|on|off`, `discussion` on `osa_plan` and `osa_spec`, and `debate` / `no debate` in a chat.
- **One provider**: two different models of it debate, chosen by themselves. Only when KStack knows a single model there does one AI write the spec, and that line says so; no warning and no error, also with an explicit `true` (which keeps its `spec_discussion_fallback` event).
- **Carrying on**: the time a research report was put together, and its note on findings reused from memory, no longer count when a finished debate call is looked up, so a run that was stopped in the debate asks only what is missing.
- **Record**: `task_grade` and `discussion_choice` in `.osa/runs/<id>/process-level.json`: ids, numbers and fixed reasons. Runs without them carry on as before.
- **Justification**: a debate is meant for work where the way is not clear; small and ordinary tasks must not pay for it. How well a real model grades is NOT measured, and neither is a gain from the discussion.
- **Cost**: about 200 tokens more in the intake prompt and 60 in its reply. On a large task, the discussion and its push (see their entries above).
- **Opt-out**: `"spec": { "discussion": { "enabled": false } }`, or `--discussion off` for one run.

## A better cut into two (only with `build.parallel.enabled`, full runs)

### The planner looks for a second cut before it says that the parts are not independent

- **Previous behaviour**: the instruction allowed `Parts are not independent.` as soon as one part needed the other's code, never asked for another cut, and accepted any reason unread.
- **New behaviour**: the author of every phase spec is told to try one other cut that keeps code that calls each other in one part; that a name, a data shape or an interface the contract can describe is no reason; that a small first shared piece may stand in the contract in full; and that a very unequal cut (more than about three to one), or one made only to have two, is worse than one builder. The reason must name a file or a function. Plain code checks that; a reason that names neither counts as missing. A missing reason is asked about at most once and only when the spec stage has not used its one retry (before, a missing reason was asked about even after that retry). The person gets one sentence with the named reason. A new optional field `next_phase_second_cut` in the run and drive configs carries the wording to later phases.
- **Unchanged**: file ownership, the contract, joining, review, the gate, `maxParts`, and the rules for three or more parts. With parallel parts off, or on a light run, every prompt and spec is byte for byte as before.
- **Justification**: `docs/osa/SWARM_GATE_REPAIR.md`; how real models react is not measured (`docs/osa/BETTER_CUT.md`).
- **Cost**: about 320 tokens more per spec prompt, and at most one more spec call when the reason names nothing.
- **Opt-out**: leave `build.parallel` off (the default).

## Two builders for real use, step 1 (only with `build.parallel.enabled`)

With the setting off, every prompt, record and call is byte for byte as before (`src/osa/parallel-off-baseline.test.ts`). Plan and reasons: `docs/osa/TWO_BUILDERS_PLAN.md`; what was built and shown: `docs/osa/TWO_BUILDERS_STEP1.md`.

### One provider is enough

- **Previous behaviour**: with both builders on one provider and no `providers.pool`, the parts were built one after the other. A part whose provider limited requests was tried again at once, then recorded as failed, which cannot be carried on.
- **New behaviour**: that provider gets two places for the builders of a phase. The run's other calls keep one place, no pool appears, and so the research and spec swarms stay off. A pool that is set counts as written. A provider that refuses a second session, or limits requests while two builders share it, gets one builder at a time from then on: the refused one waits, goes on in its own copy, and the person is told which of the two it was (`part_waits_for_provider`, a warning). Refused again, that part is recorded as stopped, so the build can be carried on.
- **Justification**: most people have one AI tool, and for them the setting did nothing.
- **Opt-out**: `providers.pool` with `maxConcurrent: 1`.

### Tests that wait for the joining

- **Previous behaviour**: a cut counted only when each half could run all its tests alone. A phase was also built in parts when no test command was known, and then nothing tested the joined work.
- **New behaviour**: a part may have one line `After joining: <test files>`, each path also in its own `Files:` line. The planner is told the line and the rule that neither half loads what the other makes; the builder writes those tests and does not run them. Without a known and approved test command, or with one that could not be started in the test run before the build, a phase is built one part after the other, with the reason. With `partReviewers`, a phase that has waiting tests runs its suite before the turn that follows, not beside it (`tailOverlap`).
- **Justification**: 15 of 17 real plans were not cut in two because of a few such tests (`docs/osa/TWO_BUILDERS_17.md`). Whether planners write the line well is not measured.
- **Cost**: about 420 tokens more per spec prompt.
- **Opt-out**: leave `build.parallel` off (the default).

A green test run does not count as passed while a test of an `After joining:` line is missing or empty: the one repair turn is asked to write it, and a phase that still lacks it ends as not passed. When a builder wrote such a test switched off, the reviewer and the person are told.

### The repair after joining is stricter, and what it does to tests is listed

- **Previous behaviour**: the repair turn was told only to fix the cause, and nobody listed the tests it changed.
- **New behaviour**: it must say for each red test which side was wrong and quote the plan's sentence that decides it, and never delete, skip or loosen a test. The reviewer gets every test file it changed, with the difference, listed by plain code (`repair_changed_tests`); files of an `After joining:` line are marked as expected, unless the repair deleted them, switched them off or took away lines that check something. The person gets a warning for everything that is not expected.
- **Justification**: a repair that bends a test hides the very fault that the joined test run found.
- **Opt-out**: leave `build.parallel` off (the default).

### Carrying on after the repair, and after a killed half

- **Previous behaviour**: once anything was committed on the joined work, a stopped build was not carried on. A half whose builder was killed with the whole process after it had committed waited for the person to take those commits off.
- **New behaviour**: when only the repair's own commits lie on the joined work, they are kept on a branch `osa/<run>/repair-p<phase>-<n>` and the phase goes on from the joined work (`review_restarted_from_join`). A killed half goes on by itself when git's log shows that every commit on its branch is the build's own. Anything else stays where it is, and the run stops with the reason; so does a file that was changed after the build had stopped.
- **Justification**: with waiting tests a repair after joining is common, and with it a stop at that point.
- **Opt-out**: leave `build.parallel` off (the default).

### Said before the approval in the chat

- **Previous behaviour**: the message before the approval did not mention two builders.
- **New behaviour**: with the setting on, it says that several parts may be built at once and what that can cost at most in builder turns, or why this build will not do it (no passed safety check, a token limit). Nothing is said on a light run.
While it builds, the chat says once why a phase is built one part after the other, and that a repair cut off by a stop is done again. The last message names a common test of the two halves that was made weaker, switched off or never written.
- **Justification**: the person approves the spending there, and learned only after the build that the setting had not been used.
- **Opt-out**: leave `build.parallel` off (the default).

## Locks: a process number that nobody has proves something only at home

- **Previous behaviour**: a lock was free at once when nobody on this computer had its process number, also when a living build in another container, or on another computer of the same name that shares the folder, had made it. On Windows a lock stayed held when a short program had the number of a killed build for a moment.
- **New behaviour**: only a lock that is for certain from this start of this computer and from this container is free at once. Any other is held as long as its holder touches it, and at once when it is another computer's. A number that somebody had only for a moment is looked up again; then the lock is free after the same silence of 30 seconds.
  Of two builds that find the same left-over lock at the same moment only one gets it; before, both could. A computer that slept meanwhile gives the holder its whole time to answer.
- **Justification**: two builds must never work in one folder.
- **Cost**: after a restart of the computer, or in a new container, a lock that was left over is free after 30 seconds, not at once.
- **Opt-out**: none.

## The end of a build: what the first real build showed (2026-12-26)

### Counts of tokens, names of fields and sentences are not redacted

- **Previous behaviour**: `total_input_tokens = cache_read_input_tokens + ...`, `tokens: input_tokens, ...`, `miscounts tokens: transcript lines summed` and long field names with a digit were taken for secrets, in logs and in research notes that later steps read. A secret in JSON that is quoted inside JSON (`\"secret\":\"...\"`) was not found.
- **New behaviour**: `src/util/token-counts.ts` lets a value through only on positive evidence: it is made of names of token fields and numbers alone; or it follows the name of a count and begins a sentence about counting; or it says how something is written (`required`, `base64-encoded`). A name that says what kind of key it is (`access_token`, `BOT_TOKEN`) never lets one through, and a long name of a function (`shouldReturnNothing...2`) is kept only when no word for a password or key stands near it, because a password made of words looks the same. After `password`, `secret`, `api_key` or `auth_token` nothing else changed. Everything unknown stays hidden. The quoted JSON is found now. Global memory keeps its stricter rule.
- **The warning** is one line for the whole run: what kind of secret, where it came up, and that it was hidden in the log.
- **Justification**: a build without a secret warned three times of one, and the research read damaged text.
- **Opt-out**: none.

### The summary is short, and all the choices are in a file of their own

- **Previous behaviour**: `summary.md` listed every risky, usual and technical choice and the whole note of each stage: 2,600 words for a small page.
- **New behaviour**: it begins with what was built, how to start it, whether the tests passed, what to look at and what is uncertain. At most five choices stay (`MAX_PLAIN_CHOICES`), and one sentence names `choices.md`, beside it and committed with it, which holds all of them. What a stage decided is in its own note, which is named. The headings of the sections are the same; `## What is uncertain` is new, and "Choices made for you" and "Does it actually work?" stand earlier.
- **Justification**: a person looks for what was built and how to start it, and did not find it under a list of choices they had confirmed already.
- **Opt-out**: none.

### A stop that carrying on cannot mend, and the wait for a left-over lock

- **Previous behaviour**: the chat ended with "Reply `continue`" also after a builder had failed for good. Some stops while the work of two builders was joined were called "on purpose". The wait of up to 30 seconds for a left-over lock was told in the terminal only.
- **New behaviour**: `src/acp/past-mending.ts` knows these stops and names what helps. A merge of two builders' work that is made but not yet recorded is not one of them: `continue` takes it up again. When the builders' work is not in the project, the message says that a new build does not begin with it. "On purpose" is said only when an AI tool chose to stop. The chat says once per message why it waits for a lock. What counts as an approval is unchanged.
- **Justification**: a reply that only runs into the same stop wastes time, and half a minute of silence looks like a fault.
- **Opt-out**: none.

## The "Fix later" list (2026-12-27)

- **Secrets in the log.** Before: `api key: X` with a blank, `token => X`, `:=`, `password: string = "X"`, Markdown, table cells, lists, XML and passphrases without quotes were written as they are. New: they are hidden (`src/util/secret-shapes.ts`). A value without quotes must look made up: letters and digits, and not only everyday words. `design tokens: colors` and `token = tokens[i]` are no longer hidden. Global memory keeps its own rules.
- **The final check.** Before: the AI was not told its time limit, nobody was told when the check began or got no answer, and a check without an answer ended the run for good. New: the AI is told the limit (`providers.textTimeoutMs`) and what to do with it; the chat, and the terminal at `harnessify resume`, say when the check begins and when it is tried again. A check without an answer still never counts as a pass, but the run can be carried on, and then only the check is made. A check that passed before a cut-off is not made again when no project file and no requirement has changed (`.osa/runs/<id>/application-check.json`).
- **The final check of many requirements.** Before: one call for all of them; 39 in one call ran into 15 minutes twice, and everything it had seen was lost. New: groups of at most 8, each call with the whole `providers.textTimeoutMs`. What a group found is kept, and only what has no answer is asked again: once in the same run, and when the run is carried on. When nothing was seen failing but something has no answer (no reply, "blocked", or "met" without evidence), the run says "could not be checked", not "did not pass", and can be carried on. What counts as passed is unchanged: every requirement met, each with evidence. Carrying on compares the project with what the run left; if a file was changed it says so and checks everything again. The exit code stays 24.
- **The usage limit of the account** ("You've hit your 5-hour limit, resets 3:10am"; `src/dispatch/usage-limit.ts`). Before: it counted as a failed call. A debate dropped its debaters one after the other and another spec was tried; a build ended as failed. New: at the first such answer no new AI call starts, on any provider. What is finished is kept, and the run ends as at the token cap (exit 11, `usage_limit` in the report), says when the limit lifts if the provider said so, and is carried on with `harnessify resume <run>` or `continue`. A turn it cut off is done again in its own conversation. A "busy" answer (429, overloaded) is handled as before. With `providers.fallback: "auto"` only the provider that said so gets no further call. KStack does not wait for the limit by itself.
- **`harnessify resume` of a `--spec-only` run** that stopped before its spec needs no terminal any more: it goes on up to the spec and ends there. The start of a run notes `spec_only` in its events; a run from before that note still needs a terminal. What counts as an approval is unchanged.
- **Calls that only choose words** (the note of a stage, the choices in plain words) are stopped after 5 minutes at most, or after `providers.textTimeoutMs` if that is shorter. Each has an answer ready without the AI.
- **"Reviewing its own work"** is said about a phase built in parts only when the reviewer's model wrote a part too, not when only the AI tool is the same.
- **Opt-out**: none.
