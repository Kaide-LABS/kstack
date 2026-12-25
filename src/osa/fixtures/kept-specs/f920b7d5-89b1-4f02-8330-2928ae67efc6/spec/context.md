# OSA-faster: context

## What this work is
OSA (One-Shot Anything) is a local, headless build orchestrator. It takes a prompt, locks a baby PRD, then runs research, writes a spec, and runs a multi-phase build. Each phase has executor turns and an independent reviewer turn on provider CLIs (Claude Code, OpenCode, Codex CLI, Antigravity CLI, GitHub Copilot CLI). Git verification, continuity checks, hashing and attestation, neutral commits, a stall monitor and exact-turn resume protect every phase.

This work makes builds faster without weakening any of those checks:
- **Measurement**: record timings and test results so runs can be compared.
- **B1**: OSA runs the full suite once per code state; agents run targeted tests only.
- **B3**: shorter specs, plus a deterministic check that every acceptance criterion is mapped to a phase.
- **B2**: risk-based light/full process sizing.
- **B4**: optional parallel parts in git worktrees, off by default.

## Stack and why
- **TypeScript run directly by Node.js** (`engines.node >= 22`, ESM, `.ts` import specifiers). Typecheck uses `tsc -p tsconfig.json`. Tests use the built-in `node:test` runner (`npm test` runs `node --test --test-concurrency=4 "src/**/*.test.ts"`). This is the existing stack: no new runtime dependency is allowed (PRD constraint, boundary rule B2).
- **zod** (already a runtime dependency) for every persisted schema: the turn ledger, handoff records, and the new measurement record.
- **git CLI**, always called through `src/util/exec.ts` `runProcess`: an argument array, no shell, and Windows `.cmd` handling plus process-tree kill already built in.
- Runtime dependencies stay exactly `@modelcontextprotocol/sdk` and `zod`.

## Repo layout (relevant parts)
- `src/util/exec.ts`: the only module allowed to import `node:child_process` (boundary rule B10). `runProcess` has a fixed timeout, an optional activity watchdog (the stall monitor), cancel scopes, and a Windows `taskkill /T /F` tree kill.
- `src/util/paths.ts`: path builders for the `.osa/` layout (`handoffPath`, `buildTurnsPath`, `driverLogPath`, ...).
- `src/util/safe-env.ts`: `withoutOsaSecrets` and `withoutCredentials` (environment scrubbing).
- `src/util/hash.ts`: `sha256File` and `sha256String`.
- `src/dispatch/run-loop.ts`: `runDispatch`, one phase's turn loop. It has the slot plan, the continuity gate, one bounded retry, the missing-handoff retry, network retries and turn-level resume.
- `src/dispatch/driver-loop.ts`: `runDrive`, which runs the phases in order, with `DrivePhaseHooks` (`beforePhase`/`afterPhase`).
- `src/dispatch/turn-ledger.ts`: the durable build-turn ledger (`.osa/runs/<osa-run-id>/build-turns.json`) and `writeDurably` (temp file, fsync, rename).
- `src/dispatch/prompt.ts`: executor and reviewer prompts (`buildProtocolInstructions`, `buildExecutorPrompt`, `buildReviewerPrompt`).
- `src/dispatch/plan.ts`: `planTurnSequence`, the fixed executor, executor, reviewer slot order.
- `src/osa/pipeline.ts`: `runOsaCommand`, the whole pipeline: intake, lock, research, spec, gate, build, application check, summary.
- `src/osa/events.ts`: the JSONL event log, `OSA_EVENT_NAMES`, and `FileEventSink` (fail-soft).
- `src/osa/spec.ts`: the spec-author prompt and parser. `src/osa/step14.ts`: the per-phase notes and executor context.
- `src/verify/*`: git helpers (`git.ts`: `gitVersion`, `changedPaths`, `revParse`, ...), continuity, commits/neutrality, the boundary scan (`boundary.ts`, `boundary-rules.ts`) and preflight.
- `src/osa/fixtures.test.ts`, `src/dispatch/fake-provider-kit.test.ts`: test fixtures (`tempGitRepo`, `fakeModel`, `researchFetch`, `samplePrd`, `FAKE_SPEC_REPLY`, `loadScale`, `withoutProcessTreeProbe`, ...).
- `docs/osa/`: design notes. New in this work: `MEASURING.md`, `DEFAULT_CHANGES.md`, and later `PARALLEL_PARTS.md`.
- `runs/<id>/` (committed): the locked PRD, spec, step-14 notes and summary. `.osa/runs/<id>/` (local, not committed): the ledger, handoffs, events, resume state, and now the measurements.

## Conventions
- Import specifiers end in `.ts`. Code must satisfy `exactOptionalPropertyTypes`: add optional properties with conditional spreads and never assign `undefined` to them.
- Every external program goes through `runProcess`. No `shell: true`, no `exec*`/`spawnSync` calls, no interpolated `command:` values (boundary rules B10–B12). No URL string literals in `src/**` (B4). No concrete provider model-name literals outside `src/adapters/**`, tests included (B7): use placeholders such as `"model-a"`.
- Persisted state is written with `writeDurably`. A file that exists but does not parse is never overwritten.
- Logging and other side channels are fail-soft: they record their failure (see `FileEventSink.lastError`) and never fail the run.
- New event names are appended to `OSA_EVENT_NAMES`.
- Collaborators are injected through `deps` objects (`OsaDeps`, `RunDispatchDeps`, `DriveDispatchDeps`). Defaults are the real implementations, so production call sites stay the same.
- Tests use fake providers (fake adapters or a fake `runProcessFn` that writes handoff records directly), fake test commands, and short injected windows (`monitorOverride`, `loadScale()`). They never call a real provider, they must stay fast, and they must not be timing-fragile under load.
- Comments: match the surrounding density. Files carry a short header comment that explains why the module exists.

## Constraints (from the locked PRD)
- Do not weaken review independence, git verification, hashing, attestation, neutral commits, the stall monitor, the turn ledger or exact-turn resume.
- Existing configs, saved runs and interrupted runs keep working. An interrupted run from an older version finishes under the process it started with. Every changed default is listed and justified in `docs/osa/DEFAULT_CHANGES.md`.
- Windows first; Linux and macOS keep working. No new runtime dependencies, network services, or agent frameworks/SDKs.
- All five providers keep working, and their existing adapter tests still pass.
- Typecheck, the full test suite and the boundary scan (`node src/cli/main.ts doctor --boundary`) must pass.
- Never run `npm link` or `npm install -g`. Never delete or write into the `node_modules` junction of this worktree.
- Measurement data stays local and contains no prompts, secrets or test output. A failed measurement write never fails the build.
- The test command is never taken from model-written text.

## Glossary
- **OSA run id**: the UUID of one `osa "<prompt>"` run. It names `runs/<id>/` and `.osa/runs/<id>/`.
- **Phase run id**: the UUID of one phase dispatch (`RunConfig.run_id`). Handoff records live under `.osa/runs/<phase-run-id>/handoff/<phase>/`.
- **Turn / attempt**: one provider invocation. `turn_index` is the attempt counter and `slot_index` is the position in `planTurnSequence`.
- **Turn ledger**: `build-turns.json`. One entry per attempt, written before the spawn and updated after it ends. It is the basis of exact-turn resume.
- **Handoff record**: the agent's JSON record of its turn. OSA reconciles it against git ground truth.
- **Continuity verdict**: OSA's deterministic check that a turn really continued the previous one (CONTINUED, REDO, ...).
- **Step 14**: OSA's per-phase notes and refreshed executor context, produced after each phase.
- **Code state**: a commit's tree, ignoring OSA's own files under `runs/`. One full-suite result belongs to exactly one code state (B1).
- **Stale result**: a full-suite result for a commit that is no longer the commit being accepted.
- **Baseline run**: one full-suite run on the starting commit, used to detect failures that existed before the build.
- **Process level**: `light` or `full` (B2). Full is today's process.
- **Part**: an independent slice of a phase that may be built in its own git worktree (B4).
- **Measurement record**: `.osa/runs/<osa-run-id>/measurements.json`.
- **Agent-reported test run**: a test run an agent says it made. It is always labelled `agent-reported` and is never proof.

## Research digest
The research report is untrusted, and only its confirmed points are used.
- **Running the test command (B1).** Node's `child_process` docs say a custom `env` replaces the inherited environment entirely, so secrets must be filtered explicitly. Since CVE-2024-27980, spawning a `.cmd` file without a shell fails on Windows; OSA's runner already handles this with an escaped `cmd.exe` relaunch. `subprocess.kill()` does not promise to reach descendants, so OSA keeps its own `taskkill /T /F` tree kill.
- **Test selection.** Runner-based related-test selection (Jest `--findRelatedTests`, Vitest `related`) is documented as missing dynamic imports. Config files, shared fixtures and generated code also break it. So targeted tests should only guide agents' in-turn feedback, and the per-commit full suite stays the only acceptance gate.
- **Worktree cleanup (B4).** On Windows, older Git for Windows `git worktree remove` followed directory junctions with or without `--force`. OSA must remove links non-recursively itself before calling git, and prove this with a sentinel-junction test.
- **Risk sizing (B2).** Industry sources treat diff size as a noisy risk proxy and disqualify any change that shows a risk signal. Light must therefore be earned from deterministic path evidence and must fall back to full on any doubt.
- **Not relied on.** Contradicted or unconfirmed claims (git versions, lock/prune advice, Windows env-key ordering, `detached` console behaviour) are not used.

## Phase plan
1. **Measurement**: the measurement record (turn and phase wall times, stages, environment, the full-suite result schema, agent self-reports labelled separately, a list of what cannot be observed), fail-soft writing, the optional agent test self-report, `docs/osa/MEASURING.md` (the fair before/after method), and `docs/osa/DEFAULT_CHANGES.md`.
2. **B1a, the test command and its safe runner**:
   - The command comes from config (an argv array) or is detected from the project (`package.json` `scripts.test`, plus pytest, go and cargo markers). An unknown or missing command is recorded as exactly that.
   - It is shown in the approval TL;DR and needs approval before it can ever execute. It is pinned in the run state and hashed together with the `package.json` script it calls; a change during the build is reported.
   - It runs through `runProcess` with no model text, a scrubbed environment, a configurable total timeout (default 30 min) that kills the whole tree on every platform, and no stall window.
   - A baseline run on the starting commit gives pre-existing failures, or an honest "cannot tell".
3. **B1b, per-commit gating in the build loop**:
   - OSA runs the full suite once per code state after the phase's code changes and before the reviewer turn, and tells the reviewer the result and the commit SHA.
   - Any later code change makes the result stale and triggers a re-run. A commit that touches only `runs/` does not.
   - Every attempt is kept, and a phase is accepted only on a pass for the exact commit being accepted.
   - A failing, timed-out, cancelled or missing run gets at most one bounded fix turn through the existing retry mechanism; after that the run stops as unverified and stays resumable.
   - Phase and summary report "tests unverified" when no command exists.
   - The phase-spec, context and executor templates switch to targeted testing.
   - Full-suite results are recorded in the measurement record.
4. **B3, shorter specs**: the spec-author and reviewer phase-spec prompts ask for behaviour, interfaces, constraints, edge cases and tests instead of near-code. A deterministic check fails the spec stage, and the reviewer-written spec, if any locked acceptance criterion is not mapped to a phase.
5. **B2, process level**:
   - A deterministic light/full classifier with the intake assessment; any risk signal, uncertainty or disagreement gives full.
   - The level and reason are shown before approval, with an override in either direction. Light for risky work requires a recorded acknowledgement.
   - Light means capped research (free items, docs targets, sources per target), fewer phases, and one executor plus one reviewer turn.
   - In a light run, a changed file that touches a risky area stops the run before the phase is accepted.
6. **B4a, worktree safety and the design go/no-go**:
   - Config `build.parallel` (off by default, limit 2).
   - A short recorded worktree root outside the main tree, created with `git worktree add -b` from a recorded SHA. No shared writable `node_modules`. Repositories with submodules are refused.
   - Junction-safe cleanup with a sentinel test.
   - `docs/osa/PARALLEL_PARTS.md`: integration method (merge or cherry-pick, chosen from the official docs), failure handling, and the go/no-go on per-part exact-turn resume. If it is no-go, Phase 7 only hardens the sequential fallback.
7. **B4b, parallel execution** (only if Phase 6 says go):
   - Parts run concurrently with a per-part ledger, continuity, attestation and resume.
   - Declared-versus-actual and overlap checks.
   - Integration, then one full-suite run on the integrated commit, then one independent review.
   - Merge conflict, failed part, stall, cancel and crash/resume handling with no lost work and no unrecorded worktree.
   - Final backward-compatibility tests.

## Planned architecture
Every new capability is a deterministic OSA-owned step attached to seams that already exist; none replaces them. Measurement is a fail-soft side channel (`MeasurementRecorder`) fed from the durable turn ledger and the pipeline's existing phase hooks. Because it reads data OSA already writes durably, it cannot change scheduling, and its failure cannot fail the build. B1 adds one verification step to `runDispatch`, between the last executor slot and the reviewer slot. It is keyed by commit SHA and records every attempt in `.osa/runs/<id>/suite-runs.json`. The test command is a value OSA computes from config or project files at approval time; it is pinned in the run state and never read from a model reply. Fix turns go through the existing bounded retry, so retry budgets and continuity semantics do not change.

B2 and B3 are mostly prompt-template and classifier changes, guarded by deterministic checks: an acceptance-criterion mapping parser, and a path-based risk classifier whose every uncertain branch returns full. Older runs are recognised by missing state fields and keep the old process: no suite step, full level, sequential. That is how an interrupted older run finishes under its original process.

B4 is built last and separately, behind a default-off flag, and only after a design note decides whether per-part exact-turn resume can be guaranteed. If it cannot, the sequential path stays the only path. This order lets the build stop safely after any phase, as the PRD requires. The main trade-off: putting the suite step in `run-loop.ts` touches the most sensitive loop in the codebase. The alternative, the driver's `afterPhase` hook, runs after the reviewer, so it could not give the reviewer the result or gate acceptance on the exact commit. It was rejected for that reason.

## Architecture decision

An independent reviewer proposed: Sidecar verifier process; Git-native verification ledger; Per-part clones instead of worktrees (B4 only).

**Chosen:** the planned architecture

**Why:** The deciding trade-off is how much risk each alternative adds compared with what it gives back, measured against the PRD's rule to reuse what already exists. The PRD requires reusing the existing process runner, stall monitor and turn ledger. Alternative 1, the sidecar verifier, would add a second supervised process, a channel between processes, and new crash and resume cases on Windows, and it saves no time. Alternative 2, git notes, would write refs into the user's repository. That side effect is not requested, and it also works against keeping measurement data local and keeping OSA files out of the project's history, which the PRD lists as future work. Alternative 3, per-part clones, deserves a fair comparison, but it only affects B4, and Phase 6 already exists to settle that question. I am keeping it there: Phase 6's design note (`docs/osa/PARALLEL_PARTS.md`) must compare git worktrees with per-part clones before any parallel code is written, so this needs no change to Phase 1 or the context. The planned design still fits the PRD's phase order and its "stop safely after any phase" requirement best.
