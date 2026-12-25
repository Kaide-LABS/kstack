# Phase 1: Measurement

## Goal
Every OSA run leaves a local, comparable measurement record. It holds:
- wall time per turn, per phase and per pipeline stage;
- the environment (platform, Node, git and OSA versions) and the provider seats;
- a schema for OSA's own full-suite results (filled from Phase 3 on);
- agents' self-reported test runs, labelled separately;
- an explicit list of what cannot be observed.

The record holds no prompt text, secret values or test output, and a failure to write it never fails the build. The repository also gains a written fair before/after comparison method and a list of changed defaults.

## Scope
- New module `src/osa/measurements.ts`: schema, recorder and parsers.
- New path helpers in `src/util/paths.ts`.
- A new event name in `src/osa/events.ts`.
- Pipeline wiring in `src/osa/pipeline.ts`: stages, sessions, phases, turn sync from the ledger, agent self-reports, and the failure warning.
- An optional test self-report paragraph in build-turn prompts (`src/dispatch/prompt.ts`, `src/dispatch/run-loop.ts`).
- Docs: `docs/osa/MEASURING.md`, `docs/osa/DEFAULT_CHANGES.md`, and a short README pointer.
- Tests for all of the above, using fake providers only.

Behaviour that must not change: turn scheduling, retries, continuity, attestation, the stall monitor, resume, and every existing test.

## Part A (first agent)

### Files
- `src/util/paths.ts`: add two path helpers.
- `src/osa/measurements.ts` (new): schema, constants, pure helpers, `MeasurementRecorder`.
- `src/osa/events.ts`: append `"measurements_write_failed"` to the end of `OSA_EVENT_NAMES`.
- `src/osa/measurements.test.ts` (new): unit tests.

### Interfaces and behaviour

**Path helpers** (`src/util/paths.ts`, pure, same style as `buildTurnsPath`):
- `measurementsPath(repoDir, osaRunId)` returns `<repoDir>/.osa/runs/<osaRunId>/measurements.json`.
- `agentTestReportPath(repoDir, phaseRunId, phase, turnIndex, role, provider)` returns `<repoDir>/.osa/runs/<phaseRunId>/test-reports/<phase>/<NNN>-<role>-<provider>.json`, where `NNN` is `turnIndex` zero-padded to 3 digits, as in `handoffPath`.

**Schema** (`MeasurementRecord`, zod `strictObject`, `schema_version: 1`). Fields:
- `osa_run_id`: UUID.
- `created_at`, `updated_at`: ISO-8601 UTC.
- `sessions`: array of `{ started_at, kind }`. `kind` is one of `"new" | "from_draft" | "from_spec" | "resume_build"`. Each OSA process that opens the record appends one entry.
- `environment`: `{ platform, arch, node_version, git_version: string|null, osa_version: string|null, cpu_count }`, or `null` until it is set.
- `seats`: `{ executor_providers: [ProviderId, ProviderId], seat_models: [string|null, string|null], builder_model: string|null, reviewer_model: string|null }`, or `null`.
- `osa_process`: `{ level: "full"|"light", per_phase_full_suite: boolean, parallel_parts: boolean }`. Phase 1 always writes `{ level: "full", per_phase_full_suite: false, parallel_parts: false }`. Later phases set the real values.
- `stages`: append-only array of `{ stage, started_at, ended_at: string|null, wall_ms: number|null, outcome: "ok"|"stopped"|null }`. `stage` is one of `"intake" | "research" | "spec" | "gate" | "build" | "application" | "summary"`.
- `phases`: append-only array of dispatch spans. Each span is:
  - `phase`, `phase_run_id`, `resumed: boolean`, `started_at`;
  - `dispatch_ended_at`, `dispatch_wall_ms`;
  - `ended_at`, `wall_ms`, `ok`, `exit_code` (all nullable).
- `turns`: array derived from the ledger. Each entry is `{ phase, phase_run_id, turn_index, slot_index, archetype, provider, state, failure_kind, started_at, ended_at|null, wall_ms|null }`.
- `osa_suite_runs`: array of OSA-run full-suite entries:
  - `source: "osa"`, `id: string` (unique), `kind: "baseline"|"phase"`, `phase` (0 for the baseline), `phase_run_id|null`;
  - `tested_commit` (40–64 lowercase hex) or `null`;
  - `result`: one of `"passed"|"failed"|"timed_out"|"cancelled"|"could_not_start"|"no_command"`;
  - `duration_ms|null`, `started_at`, `stale: boolean`.
  - Refinements: when `result` is `passed`, `failed`, `timed_out` or `cancelled`, `tested_commit` must be non-null and `duration_ms` must be a non-negative number.
- `agent_test_reports`: array of `{ phase, phase_run_id, turn_index, status: "present"|"absent"|"unreadable" }`.
- `agent_reported_test_runs`: array of `{ source: "agent-reported", phase, phase_run_id, turn_index, scope: "targeted"|"full"|"unknown", result: "passed"|"failed"|"unknown", duration_ms: number|null }`.
- `not_observable`: string array, always equal to `NOT_OBSERVABLE`.

**`NOT_OBSERVABLE`** (exported constant, exactly these four strings):
1. "How many test runs agents make inside their provider sessions, and their results: only the agents' own optional reports are available (agent_reported_test_runs), and OSA does not verify them."
2. "How a turn's wall time divides between waiting for the model and running tools or commands inside the provider."
3. "Time a provider spends queued or rate-limited on its own side."
4. "Work done before this measurement record existed (runs started by an older OSA version) and time between OSA processes (for example while a run waited to be carried on)."

**Pure helpers** (exported):
- `turnsFromLedger(entries: readonly TurnLedgerEntry[])` maps ledger entries to `turns`, keeping ledger order.
  - `wall_ms` is `Date.parse(ended_at) - Date.parse(started_at)` when `ended_at` is non-null, otherwise `null`.
  - Copied fields: `phase`, `phase_run_id`, `turn_index`, `slot_index`, `archetype`, `provider`, `state`, `failure_kind`. Nothing else, in particular not session ids or `handoff_path`.
- `parseAgentTestReport(text: string)` returns `{ status: "present"|"unreadable"; runs: { scope; result; duration_ms }[] }`.
  - The result is `unreadable` when the text is longer than 65,536 characters, is not JSON, or has no `test_runs` array.
  - Only the first 50 array items are used, and items that are not objects are skipped.
  - `scope` is kept only if it is `"targeted"` or `"full"`, otherwise `"unknown"`. `result` is kept only if it is `"passed"` or `"failed"`, otherwise `"unknown"`.
  - `duration_seconds` becomes `Math.round(x * 1000)` only when it is a finite number from 0 to 86,400, otherwise `null`.
  - All other keys are ignored and never copied, so no string from the file other than the enum values can reach the record.
- `readAgentTestReport(absPath)` returns `{ status: "absent", runs: [] }` on ENOENT and `unreadable` on any other read error. Otherwise it returns `parseAgentTestReport` of the content. It never throws.

**`MeasurementDeps`** (all optional; production uses the defaults):
- `now: () => Date` (default `new Date()`);
- `write: (absPath, content) => Promise<void>` (default `writeDurably` from `src/dispatch/turn-ledger.ts`);
- `read: (absPath) => Promise<string>` (default `readFile` with utf8);
- `onFailure: (message: string) => void` (called at most once per recorder).

**`MeasurementRecorder`**:
- `static open(repoDir, osaRunId, sessionKind, deps?)`. Never rejects.
  - It reads the existing file. If the file parses against the schema, the recorder loads it and appends a session. On ENOENT it starts a fresh record with one session.
  - If the file exists but does not parse, or any other read error happens, the recorder is **disabled**. `lastError` explains why, `onFailure` is called, and nothing is ever written, so the file stays byte-identical.
  - `open` itself writes nothing.
- Fields: `path` (from `measurementsPath`), `lastError: string|null`, `disabled: boolean`.
- Mutating methods. Each returns `Promise<void>`, never rejects, validates its input, updates the in-memory record, and then writes the whole record (`JSON.stringify(record, null, 2) + "\n"`, after `MeasurementRecord.parse`) through `deps.write`. Writes are serialised through one promise chain per recorder. If a write fails, `lastError` is set and `onFailure` is called (only on the first failure). Later calls still attempt to write the complete in-memory record.
  - `setEnvironment(env)` and `setSeats(seats)`.
  - `startStage(stage)` / `endStage(stage, outcome)`. `endStage` closes the most recent open span with that name and sets `wall_ms` from the injected clock. It does nothing if no such span is open.
  - `startPhase(phase, phaseRunId, resumed)`, `phaseDispatchEnded(phase, phaseRunId, ok, exitCode)`, `endPhase(phase, phaseRunId)`. Each acts on the most recent span with that `(phase, phaseRunId)` that is still open. Calls with no matching span do nothing.
  - `syncTurns(entries)` replaces `turns` with `turnsFromLedger(entries)`, so calling it repeatedly creates no duplicates.
  - `recordAgentReport(phase, phaseRunId, turnIndex, parsed)` upserts the `agent_test_reports` entry keyed by `(phase_run_id, turn_index)`. It replaces that turn's `agent_reported_test_runs` with `parsed.runs`, each labelled `source: "agent-reported"`.
  - `recordSuiteRun(entry)` upserts by `id` and never removes entries. If the entry is invalid (for example `passed` without `tested_commit`), it is not stored, `lastError` is set, and nothing is thrown.
- `flush()` awaits pending writes.
- If the recorder is disabled, every method is a resolved no-op.

The module must not import `node:child_process`, read `process.env` values, or store any string that was not listed above.

### Tests (`src/osa/measurements.test.ts`)
Use temporary directories, an injected clock and injected `write`/`read` where needed. No git and no providers, so the file stays fast.
1. A fresh recorder writes nothing until the first mutating call. After `setEnvironment`, the file exists, parses with `MeasurementRecord`, has `schema_version` 1, one session, and `not_observable` deep-equal to `NOT_OBSERVABLE`.
2. Reopening an existing valid file appends a second session and keeps all earlier stages, phases and turns.
3. An existing file with invalid JSON, and separately a valid JSON file with the wrong shape: the recorder is disabled, `onFailure` is called once, every method resolves, and the file bytes are unchanged afterwards.
4. An injected `write` that always rejects: every method resolves, `lastError` is set, and `onFailure` is called exactly once across five calls. When `write` is then switched to succeed, the next call writes a record that contains the data from all earlier calls.
5. Stage spans with the clock stepped by known amounts give exact `wall_ms`. `endStage` with no open span changes nothing. Two different stages can be open at once.
6. Phase spans: `startPhase`, then `phaseDispatchEnded`, then `endPhase` give exact `dispatch_wall_ms` and `wall_ms`, `ok`, `exit_code` and `resumed`. A second `startPhase` for the same pair appends a new span.
7. `turnsFromLedger`: finished entries get exact `wall_ms`; a `started` entry with `ended_at: null` gets `wall_ms: null`. Session ids and `handoff_path` are not present in the output. `syncTurns` called twice produces no duplicates.
8. `parseAgentTestReport`:
   - a valid report is parsed;
   - unknown enum values become `"unknown"`;
   - extra keys holding a marker string (`"command"`, `"output"`) do not appear anywhere in `JSON.stringify(result)`;
   - non-JSON, oversized text and a missing array give `unreadable`;
   - 60 items are cut to 50;
   - negative, `NaN` and too-large durations give `null`.
9. `readAgentTestReport` on a missing path returns `absent`.
10. `recordAgentReport` labels every run `source: "agent-reported"`. Upserting the same turn twice replaces its runs instead of adding to them.
11. `recordSuiteRun`: entries carry `source: "osa"`. Upserting by `id` updates `stale` without removing other entries. A `passed` entry with `tested_commit: null` is rejected without throwing and is not stored.
12. Ten concurrent mutating calls all end up in the final file (the writes are serialised).

## Part B (second agent)

### Files
- `src/osa/pipeline.ts`: wire the recorder in.
- `src/dispatch/prompt.ts` and `src/dispatch/run-loop.ts`: the optional test self-report instruction.
- `src/osa/measurements-e2e.test.ts` (new): fake-provider end-to-end tests.
- `src/osa/measuring-doc.test.ts` (new): checks the docs.
- `docs/osa/MEASURING.md` (new), `docs/osa/DEFAULT_CHANGES.md` (new), `README.md` (one short "Measurements" paragraph linking to `docs/osa/MEASURING.md`).

### Interfaces and behaviour

**Pipeline wiring.**
- Add `OsaDeps.measurements?: MeasurementDeps`.
- Open the recorder right after `events` is created, using the session kind from `opts`:
  - `resumeBuild` gives `resume_build`;
  - otherwise `fromSpec` gives `from_spec`;
  - otherwise `fromDraft` gives `from_draft`;
  - otherwise `new`.
- Its `onFailure` pushes this warning onto the run's `warnings` array: `OSA could not write this run's measurement record (<message>); the build itself was not affected.` It also emits `measurements_write_failed` with `{ reason: <message> }`. Store the recorder on the `StopTracker` and `flush()` it in `runOsaCommand`'s wrapper, also on the exception path, inside a catch that ignores errors.
- Right after opening:
  - Call `setEnvironment`. `git_version` comes from the existing `gitVersion(repoDir)`. `osa_version` is the `version` field of `packageRoot()/package.json`, or `null` if it cannot be read. `cpu_count` is `os.cpus().length`.
  - Call `setSeats` from `config.providers` (`pair`, `seatModels`, `builderModel`, `reviewerModel`; absent values become `null`).
- Stage spans:
  - **intake**: from opening until the PRD is written or the draft is read. Stopping after the plan ends it with `ok`.
  - **research**: around `runResearchStage`.
  - **spec**: from the spec stage start to `writeSpecGate`, including the advisory agents.
  - **gate**: around showing the TL;DR and running `runGate`.
  - **build**: from `build_started` until `runDrive` returns or throws.
  - **application**: around the application check, when it runs.
  - **summary**: around `plainChoices` and `writeRunSummary`.
  - A stage whose surrounding code returns early or throws is ended with `stopped`.
- Phase hooks:
  - `beforePhase` calls `startPhase(ctx.phase, ctx.runConfig.run_id, resumed)` first, where `resumed` is true when `turnResume` names this phase.
  - `afterPhase` calls `phaseDispatchEnded(..., result.ok, result.exitCode)` first.
  - In a `finally` around the existing `afterPhase` body (so a PRD violation is still rethrown afterwards), it then:
    1. reads the ledger with `readTurnLedger(repoDir, runId)` and calls `syncTurns`;
    2. for each entry with this phase run id and phase, reads `agentTestReportPath(...)` through `readAgentTestReport` and calls `recordAgentReport`;
    3. calls `endPhase`.
  - Every measurement call is guarded so that it cannot change control flow. Ledger read errors are ignored for measurement purposes.
- After `runDrive` returns, sync turns once more so a phase that ended by exception still has its turns.

**Optional test self-report instruction.**
- `ProtocolInstructionParams`, `BuildExecutorPromptParams` and `BuildReviewerPromptParams` gain an optional `testReportAbsPath?: string`.
- When it is present, `buildProtocolInstructions` adds one paragraph, placed after the commit paragraphs, with this wording (it must contain no `%` character):

  > Optional self-report of tests: if you ran any tests during this turn, you may write a JSON file to the exact path "<path>" of the form {"test_runs":[{"scope":"targeted","result":"passed","duration_seconds":12}]}, one entry per test command you ran, where scope is "targeted" (only some tests) or "full" (the whole test suite) and result is "passed" or "failed". Put no commands, test output, file contents or secrets in it. OSA keeps only these values, labels them as your own report, and never treats them as proof that tests passed. If you ran no tests, do not write the file.

- When the parameter is absent, the prompt is byte-identical to today's.
- `dispatchOneAttempt` in `run-loop.ts` computes `agentTestReportPath(config.repo_dir, config.run_id, config.phase, turnIndex, slot.archetype, slot.provider)` and passes it through `buildPromptForSlot`. Nothing else in `run-loop.ts` changes.
- A missing, invalid or hostile report never affects a turn's outcome. It is read only by the pipeline hook, after the phase.

**`docs/osa/MEASURING.md`** must state:
- where the record lives, and that it is local and never committed;
- every field and its meaning;
- the `NOT_OBSERVABLE` list, verbatim;
- that agent-reported runs are self-reports and never evidence;
- that a write failure gives one warning and never fails the build.

It must then describe the **fair before/after comparison**:
- **Same task**: the same prompt, `--file` inputs and answers/acceptances.
- **Same models**: the same provider pair, seat, builder and reviewer models, and provider CLI versions; compare `seats` and `environment` between records.
- **Same starting commit**: a clean checkout of one recorded SHA for every run.
- **Repeated runs**: at least 3 per variant on the same machine, interleaved A/B/A/B to spread machine load. Report the median and range of the turn, phase, stage and total wall times.
- **Defects found as well as speed**, each counted per run:
  - continuity retries and verdicts;
  - reviewer-reported problems;
  - OSA full-suite failures (from Phase 3 on);
  - application-check met/unmet;
  - defects found afterwards by one fixed post-run check applied identically to every run;
  - escaped defects.

  A variant that is faster but finds fewer defects is not an improvement.
- Running the comparison with real providers is out of scope for this work. No speed claim may be made without these measured numbers.

**`docs/osa/DEFAULT_CHANGES.md`** is a running list. Each entry has: change, previous behaviour, new behaviour, justification, and how to opt out (or "none"). Phase 1 adds:
1. "Every run writes `.osa/runs/<id>/measurements.json`." Justification: needed for trustworthy comparisons. It is local, holds no prompts, secrets or output, and cannot fail a build. Opt-out: none.
2. "Build-turn prompts include an optional test self-report paragraph." Justification: lets agents' own test runs be counted, labelled separately. It does not change what agents must do.
3. An explicit line: no existing config default value changed in Phase 1.

### Tests
`src/osa/measurements-e2e.test.ts`:
- Use `runOsaCommand` with deps patterned on `src/osa/build-stage.test.ts` `deps()`: `tempGitRepo`, `fakeModel` with a one-phase spec as in `turn-resume-e2e.test.ts`, `researchFetch`, `NoopTrimmer`, and `MemoryEventSink`.
- Set `drive.runDispatchFn` to the real `runDispatch` with fake adapters, `healthyPreflight` and a short `monitorOverride`.
- Set `drive.runProcessFn` to a fake that, per turn, commits a file and writes a valid handoff record. This copies the `World` pattern in `src/osa/turn-resume-e2e.test.ts`, simplified to the always-OK behaviour. No process is spawned and no real provider is called.
- Mark the file with a generous per-test timeout, like the existing pipeline e2e tests, but keep the work small.

1. **AC1/AC2.** After a successful run, `measurements.json` exists and parses:
   - every ledger entry has a matching `turns` entry with non-null `ended_at` and `wall_ms >= 0`;
   - `phases` has a span for phase 1 with non-null `dispatch_wall_ms` and `wall_ms`, and `wall_ms >= dispatch_wall_ms`;
   - the stages `intake`, `research`, `spec`, `gate` and `build` are closed;
   - `osa_suite_runs` is `[]`;
   - for the executor turn whose fake wrote a self-report, `agent_reported_test_runs` has `source: "agent-reported"` entries with the expected values, and `agent_test_reports` shows `present` for it and `absent` for the others;
   - the executor prompt captured by the fake contains the self-report path.
2. **AC3.**
   - Inject `PROMPT_MARKER` into `opts.prompt`.
   - Set `process.env.OSA_GITHUB_TOKEN` and a custom `X_SECRET_TOKEN` to `SECRET_MARKER`, and restore both in `finally`.
   - Make the fake provider's `stdout`/`stderr` and its handoff `work_done` contain `TEST_OUTPUT_MARKER`.
   - Make the self-report contain `"command"` and `"output"` keys holding `TEST_OUTPUT_MARKER` and `SECRET_MARKER`.
   - After the run, the raw text of `measurements.json` contains none of the three markers.
3. **AC4.** Before the run, create a **directory** at `.osa/runs/<RUN_ID>/measurements.json`. The run still returns `ok: true` and stage `done`. `warnings` contains exactly one "could not write this run's measurement record" warning. The event sink holds exactly one `measurements_write_failed`.
4. **Resume.** An existing valid `measurements.json` from an earlier session is kept and gains a second session.

Other test changes:
- Add a `prompt.test.ts` case: with `testReportAbsPath` the paragraph appears and contains no `%`; without it, the executor and reviewer prompts equal what they were before.
- If an existing test compares a whole prompt produced through `run-loop.ts`, update only that expected text to include the new paragraph. Never weaken an assertion.

`src/osa/measuring-doc.test.ts`:
- **AC5.** `docs/osa/MEASURING.md` exists and contains (case-insensitive) "same task", "same models", "same starting commit", "repeated runs" and "defects found".
- **AC35.** `docs/osa/DEFAULT_CHANGES.md` exists and contains a "Phase 1" heading and the word "Justification".

Finally, run typecheck, the full suite and the boundary scan. The existing adapter tests for all five providers must pass unchanged.

## Acceptance-criteria mapping
| AC | Phase | Concrete check |
|---|---|---|
| 1 | 1 (turn/phase timing and the suite-result schema), 3 (real suite runs recorded) | P1: `measurements-e2e` test 1 and unit test 11. P3: e2e asserts `osa_suite_runs` entries with result, `duration_ms` and `tested_commit`. |
| 2 | 1 | `measurements-e2e` test 1 (`source: "agent-reported"` versus `source: "osa"`). |
| 3 | 1 (re-checked in 3 with suite output) | `measurements-e2e` test 2 (marker search). |
| 4 | 1 | `measurements-e2e` test 3 (directory obstacle) and unit test 4. |
| 5 | 1 | `docs/osa/MEASURING.md` and `measuring-doc.test.ts`. |
| 6 | 3 | Template tests on the spec/context/executor prompt text. |
| 7 | 3 | Fake test command: one run per distinct commit before the reviewer; the reviewer prompt contains the result and SHA. |
| 8 | 3 | Fix, retry, reviewer change and resume each cause stale marking and a re-run on the new SHA. |
| 9 | 3 | A commit touching only `runs/` triggers no re-run. |
| 10 | 3 | All attempts are kept in `suite-runs.json`; acceptance needs a pass for the exact accepted SHA. |
| 11 | 3 | Fail, timeout, cancel and missing are never a pass; at most one fix turn, then unverified and resumable with the work intact. |
| 12 | 2 (baseline), 3 (reporting) | A baseline failure is reported as pre-existing; no baseline gives "cannot tell". |
| 13 | 2 | A model reply containing a command is ignored. |
| 14 | 2 | The detected command is shown in the TL;DR; an unapproved run never executes it. |
| 15 | 2 | Changing the command or the `package.json` script gives a warning in the run record. |
| 16 | 2 | A fake command that dumps its environment has no OSA secrets in it. |
| 17 | 2 | Windows test: on timeout, the child of the fake command is killed too. |
| 18 | 2 | A silent fake command longer than the stall window but shorter than the timeout is not killed. |
| 19 | 3 | No command gives "tests unverified" in the phase record and the summary, never "passed". |
| 20–25 | 5 | Classifier, gate, override/acknowledgement, light-turn and cap tests, and the risky-area stop test. |
| 26, 27 | 4 | The mapping check fails the spec stage; the prompt-text tests. |
| 28 | 6 | Config default test: parallel is off, limit 2. |
| 29–31 | 7 | Fake-provider parallel e2e; overlap/outside-declared tests; failure-mode tests. |
| 32 | 6 | Sentinel directory behind a junction survives cleanup. |
| 33 | 6 (go/no-go design note), 7 (per-part exact-turn resume test) | Design note in `docs/osa/PARALLEL_PARTS.md`; resume test. |
| 34 | every phase (final check in 7) | P1: unit test 2 and e2e test 4. Old runs without `measurements.json` still load. Later phases: saved and interrupted pre-change run fixtures. |
| 35 | 1 (file created), then each phase appends | `measuring-doc.test.ts` plus review of `DEFAULT_CHANGES.md`. |
| 36 | every phase | The existing `src/adapters/*.test.ts` pass unchanged. |
| 37 | every phase | `npm run typecheck`, `npm test`, `node src/cli/main.ts doctor --boundary`. |
| 38 | every phase | Boundary rule B2 and the review diff of `package.json`. |

## Documentation sources
- https://nodejs.org/api/test.html
- https://nodejs.org/api/cli.html
- https://nodejs.org/api/child_process.html
- https://git-scm.com/docs/git-worktree
- https://nodejs.org/en/about/previous-releases

## Out of scope for this phase
- Running any project test suite from OSA, test-command detection or approval, baseline runs, staleness and fix turns (Phases 2–3).
- Changing the spec, context or executor instructions about which tests agents run (Phase 3).
- Shorter specs and the acceptance-criterion mapping check (Phase 4); process levels (Phase 5); parallel parts and worktrees (Phases 6–7).
- Running the before/after comparison with real providers, and any speed claim.
- Changes to `HandoffRecord`, continuity checks, retry budgets, the stall monitor or resume behaviour.
- New runtime dependencies, network calls, `npm link`/`npm install -g`, and any write to the `node_modules` junction.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- The measurement record is stored at `.osa/runs/<osa-run-id>/measurements.json`. That is the OSA run's existing local run directory, next to `build-turns.json` and `events.jsonl`. `.osa/` is not committed, so measurements stay local and never create commits. The committed `runs/<id>/` directory was rejected because measurements would then end up in the target project's history.
- Measurement recording is always on and has no config switch. This is a new behaviour, so it is listed in `docs/osa/DEFAULT_CHANGES.md`.
- Per-turn wall times are taken from the existing durable build-turn ledger (`started_at`/`ended_at`), not from new timers inside `run-loop.ts`. The ledger is already written before each provider starts and updated when it ends, so it is the most reliable source.
- Per-phase wall time is measured in the pipeline's existing `beforePhase`/`afterPhase` hooks. It is split into the dispatch time and the whole phase time, which includes step 14.
- Agent-reported test runs come from an optional JSON self-report file that the agent writes to `.osa/runs/<phase-run-id>/test-reports/<phase>/<NNN>-<role>-<provider>.json`. The strict `HandoffRecord` schema (version 1) is not changed. OSA copies only enum and number values from the file, so no free text from the agent can reach the measurement record.
- The self-report file sits in its own `test-reports/` directory, not in `handoff/`, so the existing handoff directory scans (step 14, resume planning) are not affected.
- The measurement record keeps provider ids and the model names from config. Model names are not secrets and are needed for the "same models" comparison. Prompt text, environment values, test output and agent free text are never stored.
- An existing `measurements.json` that cannot be parsed is never overwritten. The recorder turns itself off for that run and reports one warning. This follows the ledger's "never overwrite an unreadable file" convention.
- A failed measurement write is reported once, as a warning and the new event `measurements_write_failed`. Later writes are still attempted, because the in-memory record stays complete.
- Phase 1 defines the full-suite result schema and the `recordSuiteRun` API. Phase 1 has no OSA full-suite runs yet, so `osa_suite_runs` is always empty after a Phase 1 build. AC1's full-suite part is completed in Phase 3.
- The before/after comparison method lives in `docs/osa/MEASURING.md`. The list of changed defaults lives in `docs/osa/DEFAULT_CHANGES.md`. The repository has no CHANGELOG file.
- The phase plan splits B1 into two phases (the test command and its safe runner, then per-commit gating in the build loop) and B4 into two phases (worktree safety and the design go/no-go, then parallel execution). This keeps each phase shippable on its own and keeps the PRD's order: measurement, B1, B3, B2, B4.
- The worktree locking advice and the routine prune advice are contradicted or unconfirmed in the research report. They are not used here. Phase 6 decides from the official git-worktree page alone.
- The "verifiable-integration" research topic was not completed. Phase 6 must choose between merge and cherry-pick from the official git-merge and git-cherry-pick pages and record the choice in the B4 design note.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. A self-report file larger than 65,536 bytes is reported as unreadable, and the reader checks its size before reading content; verified by a test with a file of more than 1 MiB that returns unreadable with the process memory staying flat. _(security: readAgentTestReport reads the whole file before checking its size, so an agent that writes a very large self-report file can exhaust memory inside the OSA process during the phase hook.)_
S2. A self-report path that is a directory, a symlink (where the platform permits creating one) or a named pipe is reported as unreadable, the phase completes, and the reader returns within 5 seconds; verified by a test for each case the platform supports. _(security: The self-report path is written by the model, so it can be a named pipe, directory or symlink. readFile on a named pipe blocks indefinitely, which would hang the afterPhase hook and the build.)_
S3. After a fake-provider build in a fresh target repository, git ls-files and git status --porcelain show no path under .osa/, including measurements.json. _(data: MEASURING.md and the spec say .osa/ is never committed, but this is only assumed. If the target project does not ignore .osa/, measurements.json (and the agent self-reports) can end up in git status or be swept into a commit by an agent's git add, which contradicts the local-only guarantee.)_
S4. The measurement record contains starting_commit as a 40-character lowercase hex SHA equal to the repository HEAD at run start; a fake-provider e2e test asserts equality with the HEAD read before the run. _(maintenance: The record does not store the starting commit, so the 'same starting commit' condition of the fair comparison cannot be checked from the records. Two runs could be compared on different commits without anyone noticing.)_
S5. docs/osa/MEASURING.md names, for each of the six defect measures, the existing artifact file and field it is counted from, and the measuring-doc test asserts that each named artifact file name appears in the code that writes it. _(maintenance: The comparison method counts six defect measures (continuity retries, reviewer problems, suite failures, application-check met/unmet, post-run defects, escaped defects), but the record holds only turns and suite runs. Without a stated source, each reviewer would count these differently and the comparison would not be repeatable.)_
S6. A failure_kind value that is not in the ledger's enumerated failure-kind list is stored as null; a test writes a ledger entry whose failure_kind contains a marker string and asserts the marker is absent from measurements.json. _(data: failure_kind is copied from the ledger without a check. If any writer puts provider error text into it, that text (possibly containing tokens or test output) would be stored, breaking the no-secrets and no-test-output rule.)_

### Noted, no action

- Concurrent OSA processes on one run id are not coordinated by the measurement record; last writer wins and this is stated in MEASURING.md. _(maintenance)_
- A later change to NOT_OBSERVABLE is a schema change: records written before it load with a warning, not a failure, and this is listed in DEFAULT_CHANGES.md. _(user-impact)_

## Red-team findings

Weaknesses found by an adversarial review of this spec before it is built. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

R1. A ledger entry with an unparseable timestamp, or with ended_at earlier than started_at, is stored with wall_ms null. Writes after it still succeed, and the final measurements.json holds every other stage, phase and turn. A unit test checks this by feeding such an entry to syncTurns and then calling setEnvironment. _(high, poisoned-in-memory-record: Every write runs MeasurementRecord.parse on the whole in-memory record. syncTurns copies ledger timestamps without checking them. One entry with a timestamp that does not parse gives wall_ms NaN, and zod rejects NaN. A clock that steps backward gives a negative wall_ms. Either way the in-memory record no longer validates, so every later write fails and the run loses all of its measurements.)_
R2. With an injected measurements write that never resolves, runOsaCommand still returns ok: true and the same stage as without the fault, within a bounded time after the build ends. It also gives exactly one measurement warning. A fake-provider e2e test checks this. _(high, flush-hang-blocks-build: runOsaCommand's wrapper awaits flush(), and writes are chained one after another. A write that never settles (a hung network drive, or an antivirus lock that stops the rename) makes flush wait forever. The build then never returns. That is a measurement failure stopping the build, which the PRD forbids.)_
R3. No code that accepts a phase, gates the reviewer, selects the process level or writes the summary verdict reads measurements.json or agent_reported_test_runs. A test or boundary check fails if anything outside src/osa/measurements.ts and its tests imports the record reader for such decisions. _(high, agent-reports-as-evidence: measurements.json sits next to state that OSA trusts, and it holds agent_reported_test_runs with result "passed". A later phase (B1b gating, B2 risk stop, summary) could read the record and count agent self-reports, or the measurement copy of suite results, toward acceptance. The record is fail-soft and can be disabled, so it is not an authoritative source.)_
R4. recordSuiteRun called again with an existing id may change only the stale flag. A call that changes result, tested_commit, duration_ms, kind or phase is rejected without throwing and leaves the stored entry as it was. A unit test checks this. _(medium, suite-attempt-overwrite: recordSuiteRun upserts by id and replaces the whole entry. If Phase 3 reuses an id for a re-run (for example, one id per commit), a later failed or cancelled attempt overwrites an earlier one. The record then loses attempts, which breaks the 'every attempt is kept' rule. A failure can also be overwritten by a pass for the same id.)_
R5. A measurements.json written by the Phase 1 schema, with not_observable different from the current constant, is opened by every later phase's recorder without being disabled. The new session is appended and the earlier data is kept. A fixture test is added whenever the schema changes. _(medium, schema-lock-in: The schema is a strictObject with a schema_version 1 literal, and not_observable must equal the constant exactly. Later phases will add fields or change osa_process values. When that happens, every record written by Phase 1 fails to parse, so the recorder turns itself off for resumed runs. Those runs silently lose measurements, which also blocks before/after comparisons across versions.)_
R6. An e2e run where the measurements file does not exist but the injected write always rejects returns ok: true with stage done. warnings has exactly one 'could not write this run's measurement record' entry, and the sink has exactly one measurements_write_failed event. _(medium, write-path-untested-e2e: AC4's e2e test puts a directory at measurements.json. Reading that path fails with EISDIR, so open() turns the recorder off and never takes the write-failure path. The pipeline's handling of a failed write (warning, event, flush) is therefore never tested end to end. AC4 could pass while a real write failure crashes or repeats warnings.)_

### Noted, no action

- MEASURING.md should state that a record whose first session is not 'new' (or from_draft/from_spec as appropriate) is incomplete and is left out of before/after comparisons. _(low, partial-record-comparability)_
