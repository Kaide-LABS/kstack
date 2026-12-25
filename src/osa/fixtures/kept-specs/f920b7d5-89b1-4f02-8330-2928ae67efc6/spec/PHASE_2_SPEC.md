# Phase 2: B1a, the test command and its safe runner

## Goal
OSA knows the target project's test command, shows it to the person before the build, and can run it safely. This phase delivers the command; Phase 3 uses it to gate each phase.
- The command comes from config (an argv array) or is detected from project files. It is never taken from model-written text.
- It appears in the approval TL;DR. Nothing executes it until the gate is approved.
- It is pinned for the run and hashed together with the `package.json` script it calls. A change during the build is reported as a warning in the run record, and the pinned command keeps being used.
- It runs through `runProcess` with an argv (no shell text from any model), a scrubbed environment, and a configurable total timeout (default 30 minutes). On timeout or cancel the whole process tree is killed on every platform. No stall window applies.
- After approval, one baseline run on the starting commit records whether tests were already failing, or records an honest "cannot tell".
- A missing command is recorded as `none` and an undeterminable one as `unknown`, never as a pass.

The phase also finishes the Phase 1 measurement items that the Phase 1 review found missing (see "Carried over from Phase 1").

## Scope
- New `src/osa/test-command.ts`: detection, the pin file, drift checks.
- New `src/osa/test-runner.ts`: the runner and the durable suite-run store `.osa/runs/<osa-run-id>/suite-runs.json`.
- `src/domain/osa-config.ts`: a new optional `tests` section.
- `src/util/exec.ts`: an opt-in whole-tree kill for the fixed-timeout path.
- `src/util/safe-env.ts`: one new pure environment filter for test commands.
- `src/util/paths.ts`: path helpers. `src/osa/events.ts`: new event names, appended at the end.
- `src/osa/tldr.ts` and `src/osa/pipeline.ts`: the TL;DR line, approval, the baseline run, drift checks after each phase, and resume behaviour.
- `src/osa/measurements.ts`: `starting_commit`, a `baseline` stage, and backward-compatible reading.
- Docs: `docs/osa/DEFAULT_CHANGES.md` (Phase 2 entries), `docs/osa/MEASURING.md`, and the README config section.

Behaviour that must not change: provider turns, `runProcess` behaviour for every existing caller, turn scheduling, retries, continuity, attestation, the stall monitor, exact-turn resume, the spec/context templates (Phase 3 changes those), and every existing test.

## Interfaces and contracts (shared by both parts)

**Config** (`OsaConfig.tests`, a `strictObject` with `.prefault({})`, so `{}` and every existing config file stay valid):
- `command?: string[]`, at least one non-empty element. It is an argv: element 0 is the program, the rest are arguments. No shell parsing happens anywhere.
- `timeoutMs`: integer, 10_000 to 14_400_000, default 1_800_000 (30 minutes).
- `baseline`: boolean, default `true`.
- `detect`: boolean, default `true`. When `false` and no `command` is set, the status is `none`.

**Detection** `resolveTestCommand(repoDir, config): Promise<TestCommandResolution>`. It reads only config and files in `repoDir`. It takes no model text, PRD, spec, research or handoff content as input. That is how AC13 holds by construction, and a test proves it.
- When `config.tests.command` is set: `{ status: "configured", argv, source: "config" }`.
- Otherwise, the markers are:
  - `package.json` with a non-empty string `scripts.test` that is not npm's placeholder (`echo "Error: no test specified" && exit 1`, compared after trimming). This gives argv `[pm, "test"]`, where `pm` is `pnpm` when `pnpm-lock.yaml` exists, `yarn` when `yarn.lock` exists, otherwise `npm`. Source `package.json`, script key `test`.
  - `pytest.ini`, or `pyproject.toml` containing the line prefix `[tool.pytest`: argv `["python", "-m", "pytest"]`.
  - `go.mod`: `["go", "test", "./..."]`.
  - `Cargo.toml`: `["cargo", "test"]`.
- Exactly one ecosystem matched gives `{ status: "detected", argv, source }`.
- No marker matched, or `package.json` has only the placeholder or no `test` script, gives `{ status: "none" }`.
- More than one ecosystem matched, or an unreadable or invalid `package.json`, gives `{ status: "unknown", reason }`. The `reason` is a fixed OSA sentence, not file content.
- Detection never throws.

**Pin file** `.osa/runs/<osa-run-id>/test-command.json` (zod `strictObject`, `schema_version: 1`, written with `writeDurably`; a file that exists but does not parse is never overwritten). Fields:
- `run_id`, `status` (`configured | detected | none | unknown`), `argv: string[] | null`, `source: "config" | "package.json" | "pytest" | "go" | "cargo" | null`, `reason: string | null`, `timeout_ms`, `baseline_enabled`;
- `command_sha256`: the sha256 of `JSON.stringify(argv)`, or null;
- `script`: `{ file: "package.json", key: "test", sha256 }` (the sha256 of the script's string value), or null. Non-npm ecosystems give `script: null`, and the TL;DR says what is not monitored;
- `approved: boolean`, `approved_at: string | null`, `pinned_at`;
- `drift`: an append-only array of `{ kind: "config_changed" | "script_changed" | "script_unreadable", detected_at, phase: number | null }`.

**Approval rule.** Only a pin with `approved: true` and `argv !== null` may be executed. The runner checks this itself and returns `could_not_start` (without spawning) for any other pin. The pipeline sets `approved: true` only after `runGate` returns `locked`. It does not do so for `stopAfterSpec`, `build: false`, `refused` or `cancelled`.

**Suite-run result** (`SuiteRunResult`, the same enum as `measurements.ts`): `passed | failed | timed_out | cancelled | could_not_start | no_command`.
- Exit code 0 gives `passed`. A non-zero exit code, or a signal without a timeout, gives `failed`.
- `timedOut` gives `timed_out`. Cancellation (a `RunCancelledError` or an aborted cancel scope) gives `cancelled`.
- `exitCode: null` from a spawn error gives `could_not_start`. On Windows, a `cmd.exe` relaunch that reports exit code 9009 (command not recognised) also gives `could_not_start`.
- A pin without an argv gives `no_command`.
- Only `passed` is ever a pass.

**Suite-run store** `.osa/runs/<osa-run-id>/suite-runs.json`: `{ schema_version: 1, run_id, runs: SuiteRunEntry[] }`, append-only, written with `writeDurably`, and never rewritten if it does not parse. Each entry is:
- `id`: a UUID, one per attempt, never reused;
- `kind: "baseline" | "phase"`, `phase` (0 for the baseline), `phase_run_id | null`;
- `tested_commit` (the full HEAD SHA read immediately before the spawn), `result`, `exit_code | null`, `duration_ms | null`, `started_at`, `ended_at`;
- `command_sha256`, `output_log: string | null` (repo-relative path of the local output tail, see below).

The store, not `measurements.json`, is the authority for any later acceptance decision. Each entry is mirrored into the measurement record through `recordSuiteRun`, but no decision code may read the measurement record (Phase 1 rule R3).

**Output handling.** stdout and stderr stay in memory (`maxOutputBytes` 2_000_000). Only the last 16 KiB of the combined output is written to `.osa/runs/<osa-run-id>/suite-output/<id>.log`, which is local and never committed. Test output never goes into `suite-runs.json` fields other than that path, into events, into warnings, or into `measurements.json`.

**Environment.** Add `testCommandEnv(env)` to `safe-env.ts`. It applies `withoutOsaSecrets`, and also drops every variable that looks like a credential and belongs to a provider (matches both the provider-own pattern and the credential-looking pattern, for example `ANTHROPIC_API_KEY` and `OPENAI_API_KEY`). The test process is not a provider, so it gets none of OSA's or the providers' keys. Other project variables pass through unchanged, because a project's own tests may need them. It is a pure function.

**Process tree kill.** Add an opt-in `RunProcessOptions.killTree?: boolean` (default `false`; every existing caller is unchanged). When it is true on the fixed-timeout path:
- POSIX: the child is spawned `detached`, and timeout or cancel kills the whole process group (reuse `killTreeAndWait`).
- Windows: the existing `taskkill /T /F`.

The runner always sets `killTree: true`, never sets `activity` (so no stall window), and passes `timeoutMs` from the pin.

**Events** (appended to `OSA_EVENT_NAMES`):
- `test_command_pinned` `{ status, source }`;
- `test_command_approved` `{ status }`;
- `test_command_changed` `{ kind, phase }`;
- `test_suite_run` `{ kind, phase, result, duration_ms }`.

No argv, output or reason text goes into any event payload.

## Part A (first agent)

### Files
- `src/domain/osa-config.ts`: the `tests` section.
- `src/util/exec.ts`: `killTree`. `src/util/safe-env.ts`: `testCommandEnv`. `src/util/paths.ts`: `testCommandPath`, `suiteRunsPath` and `suiteOutputPath(repoDir, osaRunId, id)`, in the same style as `buildTurnsPath`.
- `src/osa/events.ts`: the four event names.
- `src/osa/test-command.ts` (new): `resolveTestCommand`, `TestCommandPin` schema, `createPin(resolution, config, now)`, `writePin`/`readPin` (`readPin` returns `null` when the file is absent and throws a typed error when it is present but unparseable), `approvePin`, `checkTestCommandDrift(repoDir, pin, config, phase)`, and `describeTestCommand(pin): string[]` (the TL;DR lines).
- `src/osa/test-runner.ts` (new): `runTestSuite({ repoDir, osaRunId, pin, kind, phase, phaseRunId, runProcessFn?, now?, env? })` returns a `SuiteRunEntry`, after appending it to the store and writing the output tail. Also `readSuiteRuns(repoDir, osaRunId)`. `runTestSuite` never throws for a test failure: every outcome is an entry. It throws only when the store itself cannot be written; the caller decides what that means.
- `src/osa/measurements.ts`: `starting_commit` and the `baseline` stage (see "Carried over").
- Unit tests: `src/osa/test-command.test.ts`, `src/osa/test-runner.test.ts`, additions to `src/util/safe-env.test.ts` (or a new file if none exists) and `src/osa/measurements.test.ts`.

### Behaviour details
- `describeTestCommand` gives one or two plain lines:
  - configured or detected: ``**Test command:** `npm test` (detected from package.json scripts.test). After you approve, OSA runs it once now as a baseline and limits each run to 30 minutes.`` Arguments are joined with spaces for display only.
  - for non-npm sources, add the line "Changes to this ecosystem's test configuration are not monitored.";
  - `none`: "**Test command:** none found. Tests will be reported as unverified.";
  - `unknown`: "**Test command:** could not be determined (<reason>). Tests will be reported as unverified. Set tests.command in the config to choose one.";
  - when `baseline_enabled` is false, the baseline clause is omitted.
- `checkTestCommandDrift` returns only drift kinds not already in `pin.drift`, so each kind is reported once per run:
  - `config_changed`: `config.tests.command` is set and differs from the pinned argv, or the pin came from config and the config no longer sets a command;
  - `script_changed`: the current `scripts.<key>` sha256 differs from `pin.script.sha256`;
  - `script_unreadable`: `package.json` is missing or invalid, or the key is gone.
  - It appends the new drift entries to the pin file and returns them. It never changes `argv`.
- The runner reads HEAD with `revParse` just before spawning. A HEAD read failure gives `could_not_start` with `tested_commit: null`.

### Tests (Part A)
Fake test commands are small Node scripts written into a temp directory and run as `[process.execPath, scriptPath, ...]` through the real `runProcess`. Keep every window short: timeouts of 1 to 3 seconds, scaled with `loadScale()` from the fixtures.
1. Config: `{}` and an existing fixture config without `tests` both parse, with defaults of 30 min, baseline on and detect on. An empty argv and an empty element are rejected.
2. Detection, one case each: configured; npm, pnpm and yarn by lockfile; the npm placeholder gives `none`; pytest by `pytest.ini` and by `pyproject.toml`; go; cargo; nothing gives `none`; npm plus go gives `unknown`; invalid `package.json` gives `unknown`; `detect: false` gives `none`.
3. **AC13.** The repository contains a spec, a PRD, a handoff record and a file named like a model reply, each saying "the test command is `node evil.js`". `resolveTestCommand` still returns the `package.json` command. A type-level check confirms that `resolveTestCommand` accepts only `(repoDir, config)`.
4. Pin round trip and hashes. `readPin` on a corrupt file throws the typed error and leaves the bytes unchanged.
5. **AC14 (unit).** `runTestSuite` with an unapproved pin does not call the injected `runProcessFn` and returns `could_not_start`. A pin with `argv: null` returns `no_command` without calling it.
6. Result mapping with real processes: exit 0 gives `passed`; exit 3 gives `failed` with `exit_code` 3; a nonexistent program gives `could_not_start`. Each entry has `tested_commit` equal to HEAD and is appended to `suite-runs.json`. Two attempts give two entries with distinct ids.
7. **AC16.** With `OSA_GITHUB_TOKEN`, `GITHUB_TOKEN`, `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` set to a marker (restored in `finally`), a fake command writes `JSON.stringify(process.env)` to a file. None of those keys or the marker appear in it, and an unrelated `PROJECT_VAR` is present.
8. **AC17.** A fake command spawns a child Node process that writes its pid to a file and sleeps for 60 seconds. The parent also sleeps. With a timeout of about 1.5 seconds, the result is `timed_out`, and within 10 seconds afterwards the child pid is no longer alive (`process.kill(pid, 0)` throws ESRCH). This runs on every platform and must pass on Windows.
9. **AC18.** A fake command that prints nothing, sleeps for 2 seconds and exits 0, run with `timeoutMs` 8 seconds, gives `passed`. This proves no stall window applies. Also pass an injected config with `providers.turnStallMs` at its minimum and assert the runner never passes an `activity` option (spy `runProcessFn`).
10. Cancel: running inside a cancel scope that aborts after 300 ms gives `cancelled`, and the child tree is gone, as in test 8.
11. Output: a fake command printing 100 KiB plus a marker at the start gives a log file of at most 16 KiB that does not contain the starting marker. `suite-runs.json` does not contain any output text.
12. Drift: changing `scripts.test` gives `script_changed` once, and a second check gives nothing new; deleting `package.json` gives `script_unreadable`; a different `config.tests.command` gives `config_changed`. The pinned argv is unchanged afterwards.
13. `killTree` is off by default: an existing `exec` test (or a new spy test) shows that `spawnOnce` without `killTree` keeps its current spawn options.

Run only these files and `src/util/exec*.test.ts` while working. Do not run the whole suite repeatedly. Part B runs it once at the end.

## Part B (second agent)

### Files
- `src/osa/tldr.ts`: `TldrInput.testCommandLines?: readonly string[]`, shown after the plan line when present. It is omitted otherwise, so existing TL;DR tests stay byte-identical.
- `src/osa/pipeline.ts`: wiring (below).
- `src/osa/test-command-e2e.test.ts` (new): fake-provider end-to-end tests patterned on `src/osa/measurements-e2e.test.ts`.
- Docs.

### Pipeline wiring
1. **Detect and pin.** In the spec branch, after `writeSpecGate` and before `buildApprovalTldr`: run `resolveTestCommand`, `createPin` (with `approved: false`), `writePin`, and emit `test_command_pinned`. Pass `describeTestCommand(pin)` as `testCommandLines`, so the saved TL;DR in `resume-state.json` already contains it.
2. **Resume paths** (`fromSpec` or reusable spec):
   - Read the pin. When it is present, use it as is (never re-detect). When it is absent, the run was started by an older OSA. It keeps that process: no pin, no baseline, no drift checks, and the summary says tests are unverified because the run predates the test command (Phase 3 reads this).
   - A pin that cannot be parsed is treated the same way, with one warning. The file is not overwritten.
3. **Approval.** After `runGate` returns `locked`, call `approvePin` and emit `test_command_approved`. For every other gate outcome, and for `stopAfterSpec` or `build: false`, the pin stays unapproved.
4. **Baseline.** After approval and before the first phase is dispatched, a new measurement stage `baseline` runs, but only when all of these hold:
   - the pin is approved, has an argv, and `baseline_enabled` is true;
   - `suite-runs.json` has no `baseline` entry yet (a resumed run does not run it again).

   Before it starts, run `checkTestCommandDrift`. Then call `runTestSuite(kind: "baseline", phase: 0)`, mirror the entry with `recordSuiteRun`, and emit `test_suite_run`.
   - A baseline that is not `passed` never stops the build. It is recorded, and one warning states it: "The test suite was already failing before the build (baseline at <short sha>)" for `failed`, or "OSA could not tell whether tests were failing before the build (<result>)" for any other non-pass.
   - A store write failure becomes one warning, and the build continues. Phase 3 will refuse acceptance without a stored result, so nothing is lost silently.
5. **Drift after each phase.** In `afterPhase`, inside the existing `try` and before step 14, when a pin exists: run `checkTestCommandDrift(repoDir, pin, config, ctx.phase)`. For each new drift, push the warning "The approved test command or the script it runs changed during the build (<kind>, phase <n>); OSA keeps using the approved command." and emit `test_command_changed`. Guard it so that a drift-check error never changes control flow.
6. **Measurements.**
   - Call `setStartingCommit` with the HEAD read at run start (the existing `revParse(opts.repoDir, "HEAD")` near the top of `runOsaCommandInner`). Only the first session sets it.
   - When the bounded flush in `closeMeasurements` times out, push one warning: "OSA could not finish writing this run's measurement record in time; the build itself was not affected." Do not push it when a write-failure warning already exists, so there is still at most one measurement warning.
   - Make sure warnings pushed during the final flush reach the returned report. Either flush before building the report object, or copy them into it.

### Tests (Part B)
`src/osa/test-command-e2e.test.ts`. Fake providers as in `measurements-e2e.test.ts`. The fake test command is `[process.execPath, <temp script>]` set through `config.tests.command`. The script appends one line to a marker file each time it runs, so runs can be counted.
1. **AC14.**
   - With `stopAfterSpec`, with a gate that cancels, and with an unattended gate that refuses risky assumptions: the marker file never exists, the TL;DR shown through the injected `gateIo` contains "**Test command:**", and the pin has `approved: false`.
   - With an approved run, the marker file has exactly one line (the baseline). `suite-runs.json` has one `baseline` entry whose `tested_commit` is a full SHA, and `measurements.json` `osa_suite_runs` mirrors it.
2. **AC12 (baseline part).** A fake command that exits 1 gives a `failed` baseline, exactly one "already failing before the build" warning, and `report.ok` stays true (Phase 2 does not gate). With `tests.baseline: false`, the marker file never exists and no baseline entry is stored.
3. **AC15.** An executor turn of the fake provider changes `package.json` `scripts.test` and commits. Afterwards: one `test_command_changed` event, one drift warning, the drift recorded in `test-command.json` with `phase: 1`, and the pinned argv unchanged.
4. **No command / unknown.** A repository without markers gives pin status `none`, the TL;DR line "none found", no baseline, and nothing executed. A repository with both `package.json` (with a test script) and `go.mod` gives `unknown`.
5. **AC34 (legacy).** Carrying on a run with `fromSpec` whose run directory has no `test-command.json` (create the state by running with `stopAfterSpec` and then deleting the pin): the build completes, nothing is executed, and no pin is created.
6. **Carried over.**
   - **S4**: `measurements.json` `starting_commit` equals the HEAD read before `runOsaCommand`.
   - **S3**: after a fake-provider build in a fresh `tempGitRepo`, `git ls-files` and `git status --porcelain` list no path under `.osa/`. If this fails because the target repository does not ignore `.osa/`, fix it by reusing the existing gitignore helper (`ensureChatLogGitignore` or the equivalent) in the measurement and suite-store writers. Do not weaken the test.
   - **R2**: with an injected measurement `write` that never settles, `runOsaCommand` returns `ok: true` and stage `done` within the flush bound plus a margin, with exactly one measurement warning. Inject a short flush bound through `OsaDeps.measurements` (add `flushWaitMs?: number` to the pipeline-side deps, default 5_000), so the test stays fast.

`src/osa/measuring-doc.test.ts` gains an assertion that `DEFAULT_CHANGES.md` has a `## Phase 2` heading that mentions `tests.timeoutMs` and the baseline run.

Finally, run `npm run typecheck`, the full suite once (`npm test`), and `node src/cli/main.ts doctor --boundary`. The existing `src/adapters/*.test.ts` must pass unchanged.

### Docs
- `docs/osa/DEFAULT_CHANGES.md`, `## Phase 2`. Each entry gives the previous behaviour, the new behaviour, a justification and an opt-out:
  1. The approval TL;DR shows the test command. Opt-out: none.
  2. After approval, the test command runs once as a baseline. Opt-out: `tests.baseline: false`.
  3. The test command is detected from project files. Opt-out: `tests.detect: false`, or set `tests.command`.
  4. Default timeout of 30 minutes per run, no stall window. Opt-out: `tests.timeoutMs`.
  5. The test command's environment drops OSA secrets and provider credentials. Opt-out: none.
  6. The new warnings and events.
  7. `measurements.json` gains `starting_commit` and the `baseline` stage. Older records still load.
- `docs/osa/MEASURING.md`: `starting_commit` (and use it for "same starting commit"), the `baseline` stage, and that `suite-runs.json` is the authority while `osa_suite_runs` is a mirror.
- README: the `tests` config keys in the configuration section, one short paragraph.

## Carried over from Phase 1 (review findings)
These were required by Phase 1's Implications and Red-team sections and are not yet done. Part A does the recorder side, and Part B does the pipeline side and the end-to-end tests listed above.
- **S4.** `MeasurementRecord.starting_commit`: optional (`.optional()`, so Phase 1 records without it still parse), with the value being 40 to 64 lowercase hex characters or null. Add `setStartingCommit(sha)`, which sets it only when it is absent.
- **R5.** Backward-compatible reading. Add `"baseline"` to `MEASUREMENT_STAGES`. Only optional fields and widened enums may be added; never remove or narrow a field. Add a unit test with a literal Phase 1 record fixture, exactly as Phase 1 writes it with no `starting_commit`. It must open without disabling the recorder, gain a session, keep every earlier stage, phase and turn, and accept `setStartingCommit`. This fixture is kept for every later schema change.
- **R4 (remaining).** Extend the unit test so that changes to `tested_commit`, `duration_ms`, `kind` and `phase` for an existing id are each rejected and the stored entry stays unchanged. Phase 1 tested only `result`.
- **R2, S3.** See Part B test 6.
- **S1/S2.** Already covered by `lstat` and the unit tests for a directory and an oversized file. Add a symlink case where the platform permits creating one (skip it when `symlink` fails with EPERM).
- **S5.** The fifth defect measure (a fixed post-run check) still has no artifact. It stays documented as "not yet defined". Do not invent one in this phase.

## Acceptance-criteria mapping (this phase)
| AC | Check |
|---|---|
| 12 (baseline part) | Part B test 2; the reporting part is Phase 3. |
| 13 | Part A test 3. |
| 14 | Part A test 5; Part B test 1. |
| 15 | Part A test 12; Part B test 3. |
| 16 | Part A test 7. |
| 17 | Part A tests 8 and 10. |
| 18 | Part A test 9. |
| 1 (suite-run part) | Part B test 1 (`osa_suite_runs` has result, duration and tested commit). |
| 3 | Part A test 11 (no output in the store); the existing marker test still passes. |
| 34 | Part B test 5; the Phase 1 fixture test (R5); config test 1. |
| 35 | The `DEFAULT_CHANGES.md` Phase 2 section and its doc test. |
| 36, 37, 38 | Adapter tests unchanged; typecheck, the full suite and the boundary scan; `package.json` dependencies unchanged. |

## Edge cases
- On Windows, `npm`, `pnpm` and `yarn` are `.cmd` shims. They run through `runProcess`'s existing escaped `cmd.exe` relaunch. The argv elements are OSA-built constants or values from config, never model text.
- A configured argv whose program does not exist gives `could_not_start`, never a pass.
- The baseline runs on HEAD after OSA's own `runs/` commits, which is the same code state as the starting commit. `tested_commit` records that HEAD. Phase 3 defines code-state equality (ignoring `runs/`).
- A project test suite that writes files: the baseline may leave changes in the working tree. Before spawning, the runner records `git status --porcelain`. When the run leaves new untracked or modified paths outside `.osa/`, it adds a warning naming how many paths changed (no file contents) and leaves them in place. OSA never deletes the person's files.
- A cancelled OSA run during the baseline gives `cancelled`, the tree is killed, and the cancellation propagates as it does today.

## Out of scope for this phase
- Running the suite after each phase, before the reviewer, staleness, fix turns, acceptance gating, "tests unverified" in the summary, and the spec/context/executor template changes (Phase 3).
- Shorter specs and the criterion mapping check (Phase 4); process levels (Phase 5); parallel parts (Phases 6 and 7).
- Changes to `HandoffRecord`, continuity, retry budgets, the stall monitor or resume semantics.
- New runtime dependencies, network calls, `npm link`/`npm install -g`, and any write to the `node_modules` junction.

## Spec assumptions
- The test command's environment keeps the project's own variables. It drops only OSA's secrets and provider credentials, so that project tests needing their own settings keep working (PRD: "OSA's secrets removed").
- The approval gate's `locked` outcome, which covers both interactive confirmation and unattended `--yes`, is the approval of the test command. There is no separate prompt, because the command is shown in the same TL;DR the person approves.
- The baseline is informational in Phase 2 and never stops a build. Phase 3 uses it to label failures as pre-existing.
- `suite-runs.json` is separate from `measurements.json` because acceptance (Phase 3) must not depend on a fail-soft side channel (Phase 1 rule R3).
- POSIX whole-tree kill uses the process-group approach the monitored path already uses. It is opt-in so that no existing caller changes.
