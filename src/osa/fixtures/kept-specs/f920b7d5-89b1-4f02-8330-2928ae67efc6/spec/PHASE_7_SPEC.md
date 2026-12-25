# Phase 7: B4b under NO-GO, harden the sequential fallback and close the build

## Goal
Phase 6's design note (`docs/osa/PARALLEL_PARTS.md`) decided **NO-GO**: per-part exact-turn resume cannot yet be shown to hold as strongly as for a sequential phase. The PRD's rule for that case applies: do not ship parallel execution, say why, and leave the sequential path in place. This phase therefore builds no parallel execution. It:
- Makes the sequential fallback explicit and provable: `build.parallel.enabled: true` is shown before approval, says why it is not used, and provably builds exactly as with parallel parts off (same slot plans, no worktree, no registry) (AC28, AC33).
- Closes the PRD's backward-compatibility promise with end-to-end tests: a saved run and an interrupted run from before this work load and finish under their original process: no per-phase suite step, full level, sequential (AC34).
- Fixes the Phase 6 review findings (carry-overs below).
- Ends the build with the final checks: typecheck, the full suite once, the boundary scan, the five adapter test files unchanged, and no new runtime dependency (AC36, AC37, AC38).

## Scope
- `src/osa/pipeline.ts`, `src/osa/tldr.ts` (or wherever the approval TL;DR lines for the process level are built): the parallel-parts line and warning.
- `src/osa/light-risk-check.ts`, `src/osa/process-level.ts`, `src/mcp/tools/osa.ts`: Phase 6 carry-overs 1 to 4.
- `src/verify/worktree.ts`, `src/dispatch/worktree-registry.ts`: Phase 6 carry-overs 5 and 6. These modules stay unused by any build.
- New end-to-end test files under `src/osa/` (and `src/dispatch/` if a fixture needs the ledger) for the legacy-run checks.
- Docs: `docs/osa/DEFAULT_CHANGES.md` (Phase 7), README (a sentence each where behaviour changes), `docs/osa/PARALLEL_PARTS.md` (a short "Status after Phase 7" line only; the decision is not changed).

Must not change: the sequential build (slot plans, retries, continuity, attestation, hashing, stall monitor, exact-turn resume, suite gate, spec mapping check, light and full behaviour except the carry-over fixes), the locked PRD format, the `Decision: NO-GO` line, and existing test assertions (an assertion may change only where a carry-over below changes a message text, and the new assertion must be at least as strict). No new runtime dependency. Nothing in this phase may create a git worktree, a part branch or `worktrees.json` during a build.

## Interfaces and contracts (shared by both parts)

**Parallel-parts status shown before approval.** The approval TL;DR gains exactly one line when, and only when, `build.parallel.enabled` is `true`:
`Parallel parts: requested in config, not available in this version (see docs/osa/PARALLEL_PARTS.md); the build runs one phase at a time.`
With parallel parts off (the default), the TL;DR is byte-identical to today. The run warning (`SEQUENTIAL_BUILD_WARNING`) names the design note in the same way; it is still given exactly once per run, including a run carried on from its gate or from a stopped build.

**Sequential-fallback guarantee.** With `enabled: true`:
- Every phase's run config, slot plan and risk check are identical to the same run with `enabled: false` (same `process_level`, same slot roles and seats).
- No call to `createPartWorktree`, `resolveWorktreeRoot` or `ensureWorktreeRegistry` happens, so `.osa/runs/<id>/worktrees.json` never exists and nothing is created under the default worktree root.
- `maxParts`, `worktreeRoot` and `installCommand` are validated as in Phase 6 and otherwise ignored. `installCommand` is never run.

**Legacy-run contract (AC34).** A run is legacy for a feature when that feature's state file is absent. The rules, already stated across Phases 1 to 6, are checked together here:

| Missing state | Behaviour on load or carry-on |
|---|---|
| `test-command.json` (no pin) | No baseline, no per-phase suite step, no suite gate; phase and summary say tests unverified (legacy mode); nothing is detected or executed. |
| `process-level.json` | Full: three-slot plan, no risk check, no light caps. |
| `measurements.json` | Created fail-soft on first write; its absence never stops the run. |
| `suite-runs.json` | Treated as no attempts; never as a pass. |
| AC mapping section in `context.md` | Reviewer-written specs not checked; exactly one warning. |
| `worktrees.json` | Nothing to reconcile; no message. |
| New optional fields in `resume-state.json`, `process-level.json` (`declared_paths`, `risk_stop`), the ledger and handoffs | Parse as before; absent means the pre-change behaviour. |

An interrupted legacy run (a turn ledger with a cut-off turn) resumes at that exact turn under the process it started with. If any row above does not hold, fix the narrowest cause and list it in `DEFAULT_CHANGES.md`; do not change a test to fit.

**Errors.** No new exit code. Refusals in `osa_build` keep the shape `{ refusal }` ending with "Nothing was built."

## Part A (first agent)

### Files
- `src/osa/pipeline.ts`, the TL;DR builder: the parallel-parts line and warning text.
- Phase 6 carry-overs 1 to 4 (`light-risk-check.ts`, `process-level.ts`, `mcp/tools/osa.ts`, `pipeline.ts`).
- Tests for the above.

### Tests (Part A)
Run the tests of the files you change and the modules that import them. OSA runs the full suite before the review.
1. TL;DR: with `enabled: true` the approval output contains the parallel-parts line exactly once; with the default config the TL;DR text equals the text produced before this phase (compare against the same run with the section absent).
2. Sequential guarantee: a two-phase run through `runOsaCommand` with a fake dispatch, once with `enabled: true` and once without: the captured per-phase run configs are deep-equal apart from run ids and timestamps; `worktrees.json` does not exist afterwards; the warning appears once. Repeat for a light run (both phases `process_level: "light"` in both cases). This replaces Phase 6 Part A test 9's missing slot-plan comparison.
3. Carry-on from a stopped build with `enabled: true` gives the warning once, not once per carry-on step.
4. The carry-over tests listed below (1 to 4).

## Part B (second agent)

### Files
- New end-to-end legacy-run tests (AC34).
- Phase 6 carry-overs 5 and 6 (`src/verify/worktree.ts`, registry).
- Docs: `DEFAULT_CHANGES.md` Phase 7, README, a status line in `PARALLEL_PARTS.md`.
- The final checks.

### Tests (Part B)
1. **Saved legacy run.** Build a run directory the way the pre-change version left it: locked PRD, spec, `prd.lock.json`, `spec-gate.json`, `resume-state.json` without any field added by this work, and none of `test-command.json`, `suite-runs.json`, `measurements.json`, `process-level.json`, `worktrees.json`; `context.md` with no AC mapping section. Load it through `osa_status` and carry it on from its gate through `runOsaCommand` with a fake dispatch and a fake test command available in the project: every phase is dispatched with no `process_level` (three slots), no suite attempt is recorded and the fake test command is never executed (assert through a marker file the command would write), the summary says tests unverified, and exactly one mapping warning is given.
2. **Interrupted legacy run.** The same directory plus a turn ledger whose last entry is a cut-off executor turn of phase 1, slot 1, with its commit on the branch: the carry-on (`resumeBuild`) resumes at that exact turn (the first dispatched turn is that slot, not slot 0), runs full with three slots, and runs no suite step. Use the existing fake-provider kit and short injected windows; no real provider.
3. **Mixed record.** A Phase 5 `process-level.json` (light, no `declared_paths`, no `risk_stop`) with no `test-command.json`: it parses, the run resumes light, and no suite step runs.
4. Carry-over tests 5 and 6 below.
5. **Final checks**, in this order, each in the foreground with an explicit timeout (chunk the suite by directory if one pass does not fit): `npm run typecheck`; the full suite (every `src/**` test file at least once, recorded per chunk with pass, fail and skip counts); `node src/cli/main.ts doctor --boundary`; `git diff <phase-1 base>..HEAD -- src/adapters/*.test.ts` is empty (AC36); `package.json` `dependencies` keys are exactly `@modelcontextprotocol/sdk` and `zod` (AC38; the existing boundary rule B2 test counts if it asserts this, otherwise add a test).

### Docs
- `DEFAULT_CHANGES.md` `## Phase 7`, each entry with previous behaviour, new behaviour, justification and opt-out: the parallel-parts TL;DR line and warning text; each carry-over that changes behaviour (risk-stop message, gate-switch warnings, gate limits, worktree add failure state, tracked links). State that no default changed in this phase other than those listed.
- README: one sentence that `enabled: true` is shown at approval and builds sequentially.
- `PARALLEL_PARTS.md`: one line under section 6, "Status after Phase 7: not built; the sequential fallback is tested (see DEFAULT_CHANGES.md Phase 7).", leaving the decision line and its test unchanged.

## Carried over from the Phase 6 review
1. **The risk-stop problem text still names CLI flags that cannot carry on.** `buildLightRiskCheck`'s problem says "Carry on with full (--level full), or accept these paths (--accept-light-risk)". Phase 6 fixed `plainStop`, the CLI help and README to name `osa_build` (`level: "full"` or `accept_light_risk: true`); make this message say the same. Test: the problem text of a failing check names `osa_build` and does not contain `--accept-light-risk`.
2. **A switch to light without declared paths always stops the first code-changing phase.** A gate switch to light (and a start-time `--level light` or `level: "light"`) on a record with no `declared_paths` (or an empty list) makes every changed file "outside the declared paths", so the first phase that changes any file stops with exit 28. Keep the conservative check, but tell the person before the build: the switch (or start) adds one warning saying no paths were declared, so any changed file will stop the light phase. Tests: gate switch to light with no declared paths gives the warning and still builds light; with declared paths, no such warning.
3. **A gate switch to light does not apply the light phase limit.** The spec is not redone, so a spec with more phases than `process.light.maxPhases` is built light with all its phases. Keep that (redoing the spec is out of scope), but add one warning at the switch naming the spec's phase count and the limit when it is larger, and state it in README's gate-switch sentence. Test: a three-phase spec switched to light at the gate warns once and dispatches three light phases.
4. **Gate validation and application can use different limits.** `startOsaBuild` validates a switch with the record's limits or the schema defaults, while the pipeline applies it with `config.process.light`. Make both use the run's loaded config (`config.process.light`); a record's own `limits` are not used for a switch. Test: with a config that sets `process.light.maxPhases: 1`, a switch to light at the gate writes `limits.maxPhases: 1`.
5. **A failed `git worktree add` leaves an `intended` entry forever.** When git itself refuses (not a crash), the entry stays `intended`, and every later reconcile reports it as missing. On a non-zero exit, record the entry as `kept` with git's first stderr line as the reason if anything exists at the path, otherwise as `removed` with that reason; never delete anything. The crash case (no exit status recorded, process gone) is unchanged and still leaves `intended`. Test with a fake failing `git worktree add` (for example, a branch made to exist between the checks and the add through the existing `afterIntent` hook).
6. **Removing a tracked symlink alters the part's work before git is asked.** `removeLinksUnder` removes every link, including links that git tracks, after the clean-status check; git then sees a deleted tracked file and refuses without `--force`, so the worktree is kept with a change OSA made. Remove only links that git does not track in that worktree (read the tracked set once with `git ls-files -z` through `runProcess`); leave tracked links to `git worktree remove`. Junctions and untracked links are still removed one by one, never recursively. Tests: (a) a tracked file symlink in the part's commit is not touched by OSA and the worktree is removed (skip on a platform that refuses to create the symlink, and say so in the test name); (b) the existing sentinel junction tests still pass unchanged.

## Acceptance-criteria mapping (this phase)
| AC | Check |
|---|---|
| AC28 | Part A tests 1 and 2: off by default, limit 2 unchanged, `enabled: true` shown and sequential. |
| AC29 | Not shipped under the Phase 6 NO-GO, as the PRD requires when per-part exact-turn resume cannot be shown; `PARALLEL_PARTS.md` section 4 states why; Part A test 2 shows no worktree is created. |
| AC30 | Not shipped under NO-GO; the overlap and declared-versus-actual rule is specified in `PARALLEL_PARTS.md` section 5 for a later phase. |
| AC31 | Not shipped under NO-GO; the failure table is in `PARALLEL_PARTS.md` section 3 (tested by `src/osa/parallel-parts-doc.test.ts`). Carry-overs 5 and 6 keep the worktree module from losing work or leaving an entry unresolved. |
| AC32 | Phase 6 sentinel tests unchanged; carry-over 6 test (b). |
| AC33 | `Decision: NO-GO` with reasons; Part A test 2 (parallel execution is not enabled). |
| AC23, AC25 | Carry-overs 1 to 4. |
| AC34 | Part B tests 1 to 3; the legacy-run contract table. |
| AC35 | `DEFAULT_CHANGES.md` Phase 7. |
| AC36, AC37, AC38 | Part B test 5. |

## Edge cases
- `enabled: true` with `maxParts: 1`: same line and warning; still sequential.
- `enabled: true` in a run carried on from its gate whose config changed since the start: the config at carry-on time decides whether the line and warning appear; nothing else changes.
- A legacy run whose `resume-state.json` is missing or unreadable: the existing refusal ("There is no saved state for this run to carry on from") is kept; the test asserts it, nothing is redone.
- A legacy ledger whose cut-off turn's commits cannot be shown to be its own: the existing `accept_cut_off_head` refusal is kept, not bypassed.
- A gate switch to light where the record has declared paths but they match nothing the spec will touch: the check still stops the phase; carry-over 2's warning does not apply (paths were declared).
- `git ls-files` failing inside a worktree during removal: the entry becomes `kept` with the reason; no link is removed.
- A worktree whose path contains spaces or non-ASCII characters: passed as single argv elements.

## Out of scope for this phase
- Running parts concurrently, per-part ledgers, integration, the integrated suite run and the combined review (not built under NO-GO).
- Running `installCommand`.
- Redoing research or the spec after a gate level switch.
- Re-rendering the approval TL;DR after a gate switch (the switch is recorded in `process-level.json` and events).
- Any speed claim; the before/after comparison with real providers.

## Spec assumptions
- The NO-GO in `PARALLEL_PARTS.md` stands; this phase does not revisit it. Reversing it would need a per-part ledger and resume designed and tested first, which is a separate piece of work.
- AC29, AC30 and AC31 are satisfied by the PRD's explicit alternative ("otherwise parallel execution is not enabled and a design note explains why"), not by tests of parallel execution.
- The worktree module is kept, unused, so that a later phase can build on it; its carry-over fixes are made now because it is cheaper to fix a known defect than to rediscover it.
- A legacy run is recognised only by missing state files and fields, never by a version stamp.
