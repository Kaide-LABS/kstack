# Phase 4: B3, shorter specs and a deterministic acceptance-criterion mapping check

## Goal
Specs describe behaviour, not code, and OSA itself proves that no locked acceptance criterion gets lost between phases.
- The spec-author prompt and the reviewer's next-phase-spec instructions ask for behaviour, interfaces (signatures and data shapes), constraints, edge cases and tests, and explicitly discourage near-code (function bodies, step-by-step code, long code blocks). They keep acceptance criteria, security constraints and cross-phase contracts. Size is guidance only and never a reason to cut required content (AC27).
- Every locked acceptance criterion has a stable ID: `AC<n>` is the n-th item of the locked PRD's acceptance-criteria list (the numbering `collectCriteria` in `src/agents/application.ts` already uses).
- A deterministic check fails the spec stage when any `AC<n>` is not mapped to a phase (AC26). The same check runs after every reviewer-written phase spec. A failure there gets one bounded corrective reviewer attempt; after that the run stops, keeps all work, and can be carried on.
- Runs that started earlier keep their old process: no reviewer-time check when the run's `context.md` has no mapping section.
- Carry-overs from the Phase 3 review (below) are fixed in this phase.

## Scope
- New `src/osa/criteria-map.ts`: the mapping parser and the coverage check. Pure functions, no I/O apart from one reader helper.
- `src/osa/spec.ts`: prompt wording, the numbered criterion list in the prompt, and the check inside the existing one-retry loop of `runSpecStage`. Also after an adopted architecture alternative (`runArchitectureDecision`) that rewrote `context.md` or the Phase 1 spec.
- `src/dispatch/prompt.ts`: `buildArtifactProductionInstructions` for a non-final phase gets the shorter-spec guidance and the mapping requirement.
- `src/dispatch/run-loop.ts`, `src/dispatch/driver-loop.ts`: an injected callback for the reviewer-time check, the corrective reviewer attempt, a new exit code. `run-loop.ts` keeps importing only types from `src/osa/`.
- `src/dispatch/turn-ledger.ts`, `src/dispatch/turn-resume.ts`: the new `purpose` value and its resume handling.
- `src/osa/pipeline.ts`: build the callback, pass it through `deps.drive`, report problems.
- `src/osa/test-runner.ts`, `src/dispatch/run-loop.ts`, `src/dispatch/turn-resume.ts`: Phase 3 carry-overs.
- Docs: `docs/osa/DEFAULT_CHANGES.md` (Phase 4), README (one paragraph), `docs/osa/MEASURING.md` (spec sizes).

Must not change: continuity verdicts, the existing retry budgets, attestation and hashing, `assertNextPhaseSpecProduced`, the stall monitor, exact-turn resume, provider adapters, the suite gate's semantics, and every existing test (except text assertions on the two prompts, which are updated to the new wording without dropping any load-bearing substring). A run without the new callback behaves as today.

## Interfaces and contracts (shared by both parts)

**Criterion IDs.** `criterionIds(count: number): string[]` returns `AC1..AC<count>`. The count comes from the locked `BabyPrd.acceptanceCriteria` (already available in the pipeline as `outcome.prd`). It is never read from model text.

**Mapping sections.** A mapping section is a markdown heading (any level) whose text starts with "Acceptance-criteria mapping" or "Acceptance criteria mapping" (case-insensitive). It ends at the next heading of the same or a higher level. Inside it, only table rows and bullet lines are read.
- In a row, the first cell (or, for a bullet, the text before the first `:` or `|`) holds the criterion references. Accepted forms: `AC<n>`, a bare `<n>`, a range `AC<a>-AC<b>` or `<a>-<b>` (hyphen or en dash), lists separated by commas or "and". Trailing notes in brackets, such as "(suite part)", are ignored. A header or separator row yields nothing.
- In `context.md`, the second cell (or the text after the first `:` for a bullet) holds the phase numbers: integers, comma-separated, optionally prefixed by "Phase".
- A phase spec's rows need no phase cell: every reference in a phase spec's mapping section counts for that phase.

```
parseMappingSection(markdown: string, kind: "context" | "phase"): { found: boolean; rows: { ids: number[]; phases: number[] }[]; malformed: string[] }
checkCoverage(input: {
  criteriaCount: number;
  totalPhases: number;
  context: string;                       // context.md text
  phaseSpecs: { phase: number; text: string }[];  // every PHASE_<j>_SPEC.md written so far, j <= upTo
  upTo: number;                          // the newest phase spec's number
}): { ok: true } | { ok: false; unmapped: string[]; unknown: string[]; badPhases: number[]; missingSection: ("context" | number)[] }
```

**Coverage rule.** `AC<n>` is covered when it appears in the mapping section of any written phase spec `j <= upTo`, or when `context.md` maps it to some phase `> upTo` (and `<= totalPhases`).
- A reference to `AC0` or to an ID above the count is `unknown`.
- A context phase number outside `1..totalPhases` is a bad phase.
- A required section that is absent is `missingSection`. For the spec stage, `context.md` must also list every criterion at least once.
- The result names IDs only. It never quotes criterion text or model text.
- `malformed` lines are ignored for coverage, so a line the parser cannot read can only make the check fail, never pass.

**Spec stage (AC26).** Inside `runSpecStage`'s attempt loop, after `assertTwoParts`: `checkCoverage({ criteriaCount, totalPhases, context, phaseSpecs: [{ phase: 1, text: specMd }], upTo: 1 })`. A failure is a `StageError` naming the IDs, for example "The spec does not map these acceptance criteria to any phase: AC7, AC26." It goes through the existing single retry note. A second failure stops the spec stage as today's spec failures do. `SpecStageInput` gains `criteriaCount: number`. The prompt lists the criteria as `AC<n>: <text>` under a new `=== ACCEPTANCE CRITERIA (IDs) ===` section, so the author never has to count. The same check runs on the revised texts when `runArchitectureDecision` adopts an alternative; a failure there falls back the same way a malformed decision reply does today.

**Reviewer-time check.** A type in `src/dispatch/` (for example `src/dispatch/spec-check-types.ts`):
```
interface PhaseSpecCheck { check(input: { phase: number; nextSpecPath: string }): Promise<{ ok: true } | { ok: false; problem: string }> }
```
`RunDispatchDeps.specCheck?` and `DriveDispatchDeps.specCheck?` are forwarded to every phase. The pipeline builds it from `outcome.prd.acceptanceCriteria.length`, `totalPhases`, `context.md` and every `PHASE_<j>_SPEC.md` on disk. It is created only when `context.md` has a mapping section. Otherwise there is no callback and one warning: "This run's context has no acceptance-criteria mapping (it started before OSA checked it), so later phase specs are not checked."
- It runs only for a non-final phase, after the reviewer's record is `CONTINUED` and the existing next-spec checks pass, and before the Phase 3 `acceptance` suite call.
- On failure: one corrective reviewer attempt if the reviewer slot has not used its continuity retry in this phase (computed from the ledger, see carry-over 2) and the ledger has no `purpose: "spec_fix"` entry for this phase. The attempt has the same slot, provider and diff, the next turn index, `purpose: "spec_fix"` and a note: "SPEC MAPPING NOTICE: OSA checked <next spec path> against the locked PRD and these acceptance criteria are not mapped to any phase: <IDs>. Add them to the spec's 'Acceptance-criteria mapping' section, or to a later phase, and commit. Change nothing else." Its record is checked with `verifyContinuation` against the reviewer's accepted record, and with `assertNextPhaseSpecProduced`. Then the check runs again.
- Still failing, or no budget: `ok: false`, `exitCode: ExitCode.AC_MAPPING_INCOMPLETE` (new, 27), problem "Phase <n>: the next phase spec leaves acceptance criteria unmapped (<IDs>). The run stopped; all work is kept and it can be carried on." Carrying the run on re-runs the check (the person may have edited the spec) and never grants a second corrective attempt.
- The reviewer's suite paragraph (Phase 3) is passed to the corrective attempt unchanged. If the corrective attempt changes anything outside `runs/`, the `acceptance` suite call runs the suite again as Phase 3 already does.

**Prompt wording (AC27).** Both the spec-author rules and the non-final branch of `buildArtifactProductionInstructions` must say all of the following:
- State behaviour, interfaces, constraints, edge cases and tests.
- Do not write near-code: no function bodies or step-by-step code. Code blocks only for interface or type declarations and data formats.
- Keep every acceptance criterion, security constraint and cross-phase contract.
- Include an "Acceptance-criteria mapping" section using `AC<n>` IDs (the n-th item of the locked PRD's list); OSA checks it.
- Length is guidance only (aim for roughly 15 KB or less) and never a reason to drop required content.

The spec-author line "concrete enough that an agent with no other context can implement Phase 1: exact files, interfaces, behaviour, tests" becomes "files, interfaces, behaviour, edge cases and tests" with the no-near-code rule. The `CONTEXT.MD` marker description adds a required "## Acceptance-criteria mapping" table (criterion, phase). The existing load-bearing substrings of `buildArtifactProductionInstructions` stay. The final-phase branch is unchanged.

**Ledger.** `purpose: z.enum(["fix", "spec_fix"]).optional()`. Files without the field still parse. `planTurnResumeFromLedger` treats any `purpose` entry the way it now treats `"fix"`: set apart from the slot's ordinary attempts and, when finished and `CONTINUED`, used as the slot's record.

**Measurements.** Optional `spec_sizes: { phase: number; bytes: number }[]` in `measurements.json`: Phase 1 from the spec stage, and each reviewer-written spec at the check. Bytes only, never text. Older records without it still parse (R4). It is for the before/after comparison only; no decision reads it.

## Part A (first agent)

### Files
- `src/osa/criteria-map.ts` (new) with its tests.
- `src/osa/spec.ts`: prompt changes, `criteriaCount`, the stage check, the architecture-decision recheck.
- `src/dispatch/prompt.ts`: the reviewer wording.
- Phase 3 carry-overs 1 and 2 (below).

### Tests (Part A)
Run the tests of the files you change and the modules that import them (`src/osa/spec*.test.ts`, `src/dispatch/prompt*.test.ts`, the new tests). OSA runs the full suite before the review.
1. Parser: tables and bullets; `AC3`, `3`, `AC3-AC5`, `3–5`, "AC1, AC2 and AC4", "36, 37, 38", "1 (suite part)"; header and separator rows ignored; a heading at a deeper level stays inside the section; the next same-level heading ends it; no section gives `found: false`.
2. Coverage: everything mapped gives ok; one ID missing gives exactly that ID in `unmapped`; `AC0` and `AC39` (with 38 criteria) are `unknown`; context phase 9 with 7 total phases is a bad phase; an ID planned for phase 2 is covered at `upTo: 1` but becomes unmapped at `upTo: 2` when `PHASE_2_SPEC.md` drops it; an ID moved to a later phase in context stays covered; a malformed line never makes a failing input pass.
3. Spec stage (fake text provider, existing `runSpecStage` fixtures): a reply missing `AC26` from both files is retried once with a note naming `AC26` and no criterion text; a second identical reply throws `StageError`; a complete reply passes. A very long but fully mapped spec passes (size is never a reason to fail).
4. The spec prompt contains `AC1: <first criterion>` and every ID up to the count.
5. AC27 template test: the spec prompt and the non-final reviewer instructions both contain the behaviour, interfaces, constraints, edge cases and tests wording, the no-near-code rule, the mapping requirement, and the size-is-guidance sentence. The final-phase branch is byte-identical to today's. The existing substring tests still pass.
6. Architecture decision: an adopted alternative whose revised spec drops a criterion is treated as a rejected reply.
7. The `FAKE_SPEC_REPLY` fixture (`src/osa/fixtures.test.ts`) and every other spec fixture used by existing e2e tests gain mapping sections, so the existing pipeline tests pass. Fixture changes only: no assertion is loosened.

## Part B (second agent)

### Files
- `src/dispatch/spec-check-types.ts` (new), `RunDispatchDeps.specCheck`, `DriveDispatchDeps.specCheck`, forwarding in `driver-loop.ts`.
- `src/dispatch/run-loop.ts`: the check call, the corrective attempt, `AC_MAPPING_INCOMPLETE`.
- `src/domain/errors.ts`: `AC_MAPPING_INCOMPLETE: 27`. `plainStop` in `pipeline.ts` gets a plain sentence for it.
- `src/dispatch/turn-ledger.ts`, `src/dispatch/turn-resume.ts`: `spec_fix`.
- `src/osa/pipeline.ts`: build the callback (or the legacy warning), `spec_sizes`.
- Phase 3 carry-over 3 (below). Docs.

### Tests (Part B)
1. Run loop with a fake reviewer that writes a next spec missing `AC5`: one corrective attempt with `purpose: "spec_fix"` and the notice naming `AC5`; the fake fixes it; the phase is accepted. The ledger has the entry, and the suite gate (when present) is called at `acceptance` after the corrective attempt.
2. Corrective attempt that does not fix it: `AC_MAPPING_INCOMPLETE`, all commits kept, no third reviewer attempt.
3. Budget: when the reviewer slot already used its continuity retry, no corrective attempt is made.
4. Resume: a run stopped with `AC_MAPPING_INCOMPLETE` is carried on after the test edits and commits the spec by hand (with `accept_cut_off_head` if the resume rules need it). It is accepted with no new reviewer attempt. A carried-on run that is still unmapped stops again with no second corrective attempt.
5. Resume past a finished `spec_fix` attempt: the plan uses it as the reviewer slot's record (mirror of the Phase 3 fix-turn resume test).
6. No callback: existing run-loop tests unchanged, plus a spy test showing no check call.
7. Pipeline e2e (pattern of `src/osa/phase3-e2e.test.ts`): a two-phase fake run whose reviewer drops a criterion gets the corrective attempt. A legacy `fromSpec` run whose `context.md` has no mapping section gets one warning and no check. `measurements.json` has `spec_sizes` with byte counts and no spec text (search for a marker string placed in the spec).
8. Final phase: no check runs (no next spec).

Finally: `npm run typecheck`, the full suite once (foreground with a timeout, or in chunks), and `node src/cli/main.ts doctor --boundary`. The adapter tests must pass unchanged.

### Docs
- `docs/osa/DEFAULT_CHANGES.md` `## Phase 4`, each entry with previous behaviour, new behaviour, justification and opt-out:
  1. shorter-spec wording in both prompts;
  2. the spec-stage mapping check;
  3. the reviewer-time check with one corrective attempt and exit code 27;
  4. the Windows test-command resolution (carry-over 1);
  5. legacy runs without a mapping section;
  6. `spec_sizes`.
- README: one paragraph on criterion IDs and the mapping check.
- `MEASURING.md`: `spec_sizes`.

## Carried over from the Phase 3 review
1. **Windows `npm test` cannot run (verified).** On this machine, `runProcess({ command: "npm", args: ["test"] })` in a temporary project fails: npm's `.cmd` shim, relaunched through `cmd.exe`, resolves `%~dp0` to the working directory ("Cannot find module <cwd>\node_modules\npm\bin\npm-prefix.js"). So the most common detected command is never a pass on Windows. Fix in `runTestSuite` only: on Windows, resolve `argv[0]` through PATH and PATHEXT to an absolute path before the spawn. The Phase 2 lookup for a missing program already does this. The pinned argv, its hash and drift checks are unchanged, and a program that is not found is still `could_not_start`. Tests:
   - A temporary directory on PATH holding a fake `tool.cmd` that runs a sibling script through `%~dp0` passes when given as the bare name `tool`. Windows only.
   - A real `npm test` with `scripts.test: "node --version"` passes. Windows only, skipped when npm is not on PATH.
   - Revert the `runTestSuiteFn` stand-in added in `src/osa/test-command-e2e.test.ts` for the drift test, if it then passes with the real command.
2. **The continuity-retry budget survives a resume.** `continuityRetried` in `run-loop.ts` is held in memory, so a resumed phase may grant a fix turn the budget no longer allows. Derive it from the ledger: a slot that has more than one attempt without a `purpose` for this phase run has used its retry. Tests: a resumed phase whose last executor slot has two ordinary attempts gets no fix turn. The same rule applies to the reviewer slot for `spec_fix`.
3. **A cut-off fix turn on resume.** When the ledger has a `purpose: "fix"` entry that never finished and HEAD holds its commits, resume must not review code that is outside the reviewed diff, and must not grant a second fix turn. Required behaviour: the cut-off fix attempt is the unfinished turn and is resumed exactly (its `reconcile_from` is its own `head_before`, under the existing cut-off-work rules). Test: a ledger with a started fix entry and one extra commit resumes that attempt, not the reviewer.

## Acceptance-criteria mapping (this phase)
| AC | Check |
|---|---|
| AC26 | Part A tests 2, 3 and 6; Part B tests 1, 2 and 7. |
| AC27 | Part A test 5. |
| AC34 | Part B tests 4, 5 and 7 (legacy run); the ledger's `purpose` field stays optional. |
| AC35 | `DEFAULT_CHANGES.md` Phase 4. |
| AC7, AC10 (Windows) | Carry-over 1: the detected npm command can produce a pass on Windows, so per-phase acceptance is reachable there (PRD constraint: Windows first). |
| AC36, AC37, AC38 | Adapter tests unchanged; typecheck, full suite and boundary scan; no new dependency. |

Planned for later phases (unchanged): AC20 to AC25 (Phase 5), AC28 to AC33 (Phases 6 and 7).

## Edge cases
- A PRD with one criterion; a PRD with 40 (the intake maximum).
- `TOTAL_PHASES` 1: every criterion must be in the Phase 1 spec, because context cannot map anything to a later phase.
- A reviewer who moves a criterion to a later phase in its own spec: covered only if `context.md` maps it to that later phase or a later spec maps it. The corrective notice says so.
- A mapping section in a fenced code block is not a mapping section (skip fenced blocks).
- CRLF line endings.
- The corrective attempt touches no file: `assertNextPhaseSpecProduced` refuses it as today, and the phase ends with that error, not a silent pass.
- Old ledgers with `purpose: "fix"` only must still parse and resume.

## Out of scope for this phase
- Process levels and light runs (Phase 5), parallel parts (Phases 6 and 7).
- Rewriting existing specs in `runs/`; the check reads only specs produced by this run.
- Rejecting a spec for its size.
- Ignoring `.osa/` in target repositories.

## Spec assumptions
- `AC<n>` follows the locked PRD's list order. That order is fixed at lock time, so IDs are stable for the run.
- Bare numbers in a mapping row's first cell are accepted because this repository's own specs use them. The prompts ask for `AC<n>`.
- The reviewer-time failure gets one corrective attempt, as a failing suite gets one fix turn. It draws on the reviewer slot's existing continuity-retry budget, not a new budget.
- A legacy run is recognised by a `context.md` without a mapping section, which needs no new saved state field.
- The Windows command resolution happens at spawn time and never changes the pin, so approval and drift checks keep meaning the same command.
