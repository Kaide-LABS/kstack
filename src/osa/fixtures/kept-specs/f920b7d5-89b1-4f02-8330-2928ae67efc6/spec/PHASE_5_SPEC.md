# Phase 5: B2, process level (light or full)

## Goal
OSA sizes its process to the task and its risk. Full stays today's process and the default. Light is earned only with positive evidence and gives capped research, fewer phases, and one executor turn plus one independent reviewer turn per phase.
- A deterministic classifier combines the locked PRD, the intake model's own assessment and configured risky-area patterns. Any risk signal, missing signal, uncertainty or disagreement gives full (AC21, AC22).
- The level and its reasons are shown before approval and recorded (AC20). The person can override in either direction; light for flagged work needs an explicit acknowledgement, which is stored (AC23).
- A light run uses one executor and one reviewer turn per phase and respects the research and phase caps (AC24).
- In a light run, a changed file in a risky area stops the run before that phase is accepted and asks the person (AC25).
- Older runs and runs with no level record are full (AC34). Carry-overs from the Phase 4 review are fixed here.

## Scope
- New `src/osa/process-level.ts`: the classifier (pure), the risky-path matcher (pure), and the decision record reader/writer.
- `src/domain/osa-config.ts`: a new optional `process` section.
- `src/osa/intake.ts`, `src/domain/intake.ts`: an optional `processAssessment` in the intake reply. It is stored only in the decision record, never in `baby-prd.md`, so the locked PRD format and its hash are unchanged.
- `src/osa/pipeline.ts`, `src/osa/tldr.ts`, `src/osa/resume-state.ts`, `src/cli/main.ts`, the MCP tool inputs in `src/mcp/tools/`: decide, show, override, acknowledge, record, carry on.
- Research (`src/research/outline.ts` or `src/research/stage.ts`) and the spec stage (`src/osa/spec.ts`): the light caps.
- `src/dispatch/plan.ts`, `src/domain/run.ts`, `src/dispatch/run-loop.ts`, `src/dispatch/driver-loop.ts`: the light slot plan and an injected risky-area check.
- Docs: `docs/osa/DEFAULT_CHANGES.md` (Phase 5), README, `docs/osa/MEASURING.md`.

Must not change: the full process (slot plan, retries, continuity, attestation, hashing, stall monitor, exact-turn resume, suite gate, spec mapping check), the locked PRD format, and existing tests (only fixtures that need the new optional fields may change, and no assertion is loosened). A run with no level decision behaves exactly as today.

## Interfaces and contracts (shared by both parts)

**Config.** `process` section, all optional, defaults shown:
```
process: {
  level: "auto" | "light" | "full"          // default "auto"; "auto" = the classifier decides
  riskyPaths: string[]                      // extra glob patterns; added to the built-in list, never replacing it
  light: { maxResearchItems: 3, maxDocsTargets: 3, maxSourcesPerTarget: 3, maxPhases: 2,
           maxCriteria: 10, maxInScope: 6 }  // integers >= 1
}
```
An existing config without `process` parses and means `auto` with these defaults. Classification never reads the config's risky list as a reason for light; the list can only add risk.

**Built-in risky areas.** From the original request: process control, resume, data safety, git history, security or authentication, money, migrations, concurrency, verification itself, anything hard to undo. Each has a keyword set (matched case-insensitively on word boundaries against the PRD text) and path patterns (for example `**/migrations/**`, `**/auth*/**`, `**/*lock*`, `.github/**`, `**/*.sql`, `package.json`, lockfiles, CI config). The two lists live in `process-level.ts` as data and are exported for tests.

**Intake assessment.** The intake reply may carry:
```
processAssessment?: { level: "light" | "full"; smallSize: boolean; easyToReverse: boolean;
                      riskyAreas: string[]; declaredPaths: string[]; reason: string }
```
It is model text: it can only contribute evidence and it can never by itself select light. A missing, malformed or partial assessment is treated as `level: "full"` with reason "no intake assessment". The intake prompt asks for it, says that when unsure the answer is full, and asks for `declaredPaths` (repo-relative globs of the files the work will touch). `reason` is truncated to 300 characters and is shown to the person only as quoted data.

**Classifier.**
```
classifyProcessLevel(input: {
  prd: BabyPrd; assessment: ProcessAssessment | null; riskyPaths: readonly string[];
  limits: LightLimits
}): { level: "light" | "full"; reasons: string[]; signals: ProcessSignal[] }
type ProcessSignal = { id: string; points: "light" | "full"; detail: string }
```
Light only when every one of these holds, else full:
1. The assessment exists, says light, and has `smallSize` and `easyToReverse` true, empty `riskyAreas`, and non-empty `declaredPaths`.
2. The PRD has no risky assumption, scope `narrow`, at most `maxCriteria` acceptance criteria and at most `maxInScope` in-scope lines.
3. No risky-area keyword appears in the PRD's TL;DR, in-scope lines, acceptance criteria or constraints, and no constraint asks for the full or risky process.
4. No declared path matches a risky path pattern (built-in plus `riskyPaths`), and no declared path escapes the repo (`..`, absolute, drive letter).
Every check that fails adds a `full` signal with a plain reason. A light result lists the evidence that earned it. The function is deterministic and does no I/O. The absence of risk keywords is never listed as evidence for light.

**Decision record.** `.osa/runs/<run-id>/process-level.json`, written with `writeDurably`, zod-validated:
```
{ schema_version: 1, run_id, classified: "light" | "full", level: "light" | "full",
  source: "classifier" | "config" | "flag" | "gate", reasons: string[],
  signals: { id, points, detail }[], acknowledgement: null | { at: string; by: "flag" | "gate" | "mcp"; signals: string[] },
  limits: LightLimits | null, decided_at: string }
```
- Written once after intake, before research. Updated only by an override at the gate or a carry-on choice after a light-risk stop (below), each time keeping `classified` unchanged.
- An existing file that does not parse is never overwritten; the run stops with an existing internal-error path naming the file.
- No file for a run (older run, or the decision was never written) means full. That is how AC34 holds with no new required state field.
- The record and `measurements.json` (new optional `process_level: { level, classified, source }`) hold IDs and fixed reason strings, never prompt text.

**Override and acknowledgement (AC23).**
- `--level light|full` on the CLI and a `level` field in the MCP start input override the classifier before research. `process.level` in config does the same, with the flag winning.
- Light over a classified full where any signal names a risky area, a risky assumption, a risky path or a risk keyword ("flagged work") needs an acknowledgement: `--accept-light-risk` (requires `--level light`), the MCP field `accept_light_risk: true`, or an explicit yes at the interactive gate to a question that lists the signals. Without it, the run refuses light before research with a usage error that names the signals, and nothing runs. Light over a full that was full only for missing evidence (no flagged signal) needs no acknowledgement but is recorded with `source`.
- Full can always be chosen, with no acknowledgement.
- At the approval gate the person can switch light to full or (with acknowledgement if flagged) full to light. Research and the spec are not redone: a switch to full after a light research keeps the capped research and the summary says so; a switch to light after a full spec keeps the spec's phase count. Only the build's slot plan and the risky-area stop follow the gate's level.

**Display (AC20).** After intake, the progress output prints `Process level: <light|full> (<source>)` and up to five reasons. The approval TL;DR gets a `**Process level:**` line with the level, source and reasons, and an acknowledgement line when one was given. `resume-state.json` gains optional `process_level` so a run resumed at the gate shows the same text. An event `process_level_decided` (appended to `OSA_EVENT_NAMES`) carries level, classified, source and signal IDs.

**Light caps (AC24).**
- Research: at most `maxResearchItems` free items, `maxDocsTargets` documentation targets and `maxSourcesPerTarget` sources per target. Caps cut the planned lists deterministically (first N in plan order) and the cut counts are recorded as a warning; they never add items. Full keeps today's limits (`research.maxItems` limits free items only).
- Spec: the spec-author prompt states at most `maxPhases` phases. A reply with more is rejected through the spec stage's existing single retry, then fails like any spec failure. The spec mapping check (Phase 4) still applies.
- Build: one executor slot then one reviewer slot. The reviewer is on the other seat from the executor wherever the full plan would place it on another seat, so independence is never reduced. Role pins apply as they do today. `reviewerReviewedOwnWork` warnings work the same.

**Run config.** `RunConfig.process_level?: "light" | "full"`; absent means full. `planTurnSequence` returns the light plan only for `"light"`. The suite gate's `before_review` point runs after the single executor slot exactly as after the second one today, and the one bounded fix turn targets that slot.

**Risky-area check (AC25).** A type in `src/dispatch/` (for example `src/dispatch/risk-check-types.ts`):
```
interface PhaseRiskCheck { check(input: { phase: number; baseSha: string; headSha: string }):
  Promise<{ ok: true } | { ok: false; paths: string[]; problem: string }> }
```
- Built by the pipeline only for a light build. It lists the files changed between the phase's first `head_before` and the reviewer's accepted `head_after`, ignoring `runs/` and `.osa/`. A path is risky when it matches a risky pattern or the intake's stated risky areas, or matches none of the `declaredPaths` (an unclassifiable path counts as risky).
- It runs after the reviewer record is `CONTINUED` and after the Phase 4 spec mapping check, before the `acceptance` suite call. On failure the phase is not accepted: exit code `LIGHT_RISK_STOP` (new, 28), all work kept, the problem names at most 20 paths (count for the rest). `plainStop` says the build stopped because a light run touched a risky area and asks the person to carry on with full or acknowledge.
- Carrying on: with `--level full` the record is updated (`source: "gate"`), the stopped phase is accepted on its existing review (it was independently reviewed, the stop was about process size), and the remaining phases run full. With `--accept-light-risk` the acknowledgement is stored with the paths and the run continues light. With neither, carrying on stops again at the same check, with no new provider turn. A full run never builds this check.

**Errors.** `LIGHT_RISK_STOP: 28` in `ExitCode`, with a doc comment. The refusal of unacknowledged light uses the existing usage-error exit code.

## Part A (first agent)

### Files
- `src/osa/process-level.ts` (new) with tests: data lists, `classifyProcessLevel`, `matchRiskyPath`, decision-record schema, read and write.
- `src/domain/osa-config.ts`: `process` section. `src/domain/intake.ts`, `src/osa/intake.ts`: the optional assessment and prompt wording.
- `src/osa/pipeline.ts` (decision after intake, flags, event, progress line), `src/cli/main.ts` (`--level`, `--accept-light-risk`), MCP start input fields, `src/osa/tldr.ts`, `src/osa/resume-state.ts`.
- Research and spec caps.
- Phase 4 carry-overs 1 to 3 (below).

### Tests (Part A)
Run the tests of the files you change and the modules that import them. OSA runs the full suite before the review.
1. Classifier: a fully evidenced small task gives light with its evidence listed; a prompt with no risk keywords and no assessment is full (AC21); each single failing condition (risky assumption, broad scope, too many criteria, a keyword such as "migration", a declared path under `migrations/`, a path with `..`, assessment says full, assessment light but `easyToReverse` false) gives full with a reason naming it (AC22); assessment light and PRD keyword present gives full (disagreement).
2. Config: an old config with no `process` parses; out-of-range limits are rejected by the schema.
3. Intake: a reply without `processAssessment` still parses and classifies full; a malformed one is ignored, not a failure.
4. Override: `--level light` over a flagged full without acknowledgement refuses before research, names the signals and records nothing as light; with `--accept-light-risk` the record stores the acknowledgement and its signals (AC23); `--level full` over light needs nothing; `--accept-light-risk` without `--level light` is a usage error.
5. Display: the TL;DR and the progress output contain the level and reasons before the gate's question (AC20); a resumed gate shows the same text.
6. Caps: a light run's research plan with 8 items, 6 docs targets and 10 sources per target is cut to 3, 3 and 3, with a warning; a full run is unchanged; a light spec reply with 3 phases is retried once and then fails.
7. Record: a missing record reads as full; an unreadable record is never overwritten.

## Part B (second agent)

### Files
- `src/domain/run.ts` (`process_level`), `src/dispatch/plan.ts` (light plan), `src/dispatch/risk-check-types.ts` (new), `RunDispatchDeps.riskCheck` and `DriveDispatchDeps.riskCheck` with forwarding, `src/dispatch/run-loop.ts` (the check, exit 28), `src/domain/errors.ts`.
- `src/osa/pipeline.ts`: pass the level to the run config, build the risk check for light builds, gate switch, carry-on handling, `plainStop`, summary line, `measurements.json` `process_level`.
- Phase 4 carry-overs 4 to 6. Docs.

### Tests (Part B)
1. Plan: light gives exactly `[executor, reviewer]` with the reviewer on the other seat; with role pins, the same pin rules as full; absent level gives today's three slots byte-identically.
2. Run loop, light (fake provider): exactly one executor and one reviewer attempt per phase (AC24); the suite gate's `before_review` runs once after the executor; a failing suite gets one fix turn on the executor slot.
3. Risky-area stop (AC25): a light phase whose executor changes `migrations/001.sql` stops with exit 28 before the `acceptance` suite call, all commits and an uncommitted file kept; a path outside `declaredPaths` also stops; a path only under `runs/` does not.
4. Carry-on: after the stop, carrying on with neither choice stops again with no provider call; with `--level full` the phase is accepted with no new reviewer attempt and the next phase uses three slots; with `--accept-light-risk` the acknowledgement and paths are stored and the run continues light.
5. No risk check given: existing run-loop tests unchanged, plus a spy test showing no call.
6. Pipeline e2e (pattern of `src/osa/phase3-e2e.test.ts`): a two-phase light run end to end with the caps observed; a legacy run directory with no `process-level.json` resumed through the pipeline runs full with three slots (AC34).
7. Measurements: `process_level` present, and a marker string placed in the prompt and the assessment reason never appears in `measurements.json` or `process-level.json`.

Finally: `npm run typecheck`, the full suite once (foreground with a timeout, or in chunks), and `node src/cli/main.ts doctor --boundary`. The adapter tests must pass unchanged.

### Docs
- `docs/osa/DEFAULT_CHANGES.md` `## Phase 5`, each entry with previous behaviour, new behaviour, justification and opt-out: process level (default `auto`, which still gives full unless earned); light caps; the light slot plan; the risky-area stop and exit 28; the new flags and MCP fields; the corrected Phase 4 entry 4 (carry-over 1).
- README: one section on light and full, how to override, and what the acknowledgement records.
- `MEASURING.md`: `process_level`, and that light and full runs must not be compared with each other in a before/after comparison.

## Carried over from the Phase 4 review
1. **`DEFAULT_CHANGES.md` Phase 4 entry 4 does not match the code.** On Windows `npm` itself is launched as `node <install>\node_modules\npm\bin\npm-cli.js <args>` (`npmLaunch` in `src/osa/test-runner.ts`), and only other bare names that resolve to a `.cmd`/`.bat` shim go through `cmd.exe`. Correct the entry to say both, and that an install without that layout falls back to the old launch.
2. **Pipeline-level legacy test missing.** Add a test in which a `fromSpec` run whose `context.md` has no mapping section produces exactly one warning ("This run's context has no acceptance-criteria mapping ...") and no reviewer-time check (Phase 4 Part B test 7).
3. **`spec_sizes` marker test missing.** Phase 4 asked for a marker string placed in a spec to be searched for in `measurements.json`. Add it. Also `recordSpecSize` keeps the first size seen for a phase, so a spec corrected by a `spec_fix` attempt keeps its pre-fix size. Record the newest size for a phase instead, and test it.
4. **Run-loop resume of a cut-off fix turn.** The planner case is tested in `turn-resume.test.ts`; add a `runDispatch`-level test that a stopped `purpose: "fix"` attempt with an extra commit is resumed exactly and the reviewer is not resumed over unreviewed code.
5. **Comments in `src/dispatch/run-loop.ts` and `src/domain/errors.ts`.** The doc comment "True when this phase already had its one fix turn ..." now sits above `slotsWithSpentRetry`'s comment and no longer describes `fixTurnRan`; move it back. `AC_MAPPING_INCOMPLETE: 27` has no doc comment, unlike its neighbours; add one.
6. **`src/dispatch/run-loop.test.ts` runs about 560 s alone** and timed out in one Phase 4 turn. Do not change its assertions. If a time limit is the cause, raise that file's limit or split it into two files with the same tests, and note which in the handoff.

## Acceptance-criteria mapping (this phase)
| AC | Check |
|---|---|
| AC20 | Part A test 5. |
| AC21 | Part A test 1. |
| AC22 | Part A test 1. |
| AC23 | Part A test 4; Part B test 4 (acknowledgement after a stop). |
| AC24 | Part A test 6; Part B tests 1, 2 and 6. |
| AC25 | Part B tests 3 and 4. |
| AC26 | Carry-over 2 (legacy path of the Phase 4 check); this spec keeps its mapping section. |
| AC3 | Part B test 7; carry-over 3. |
| AC34 | Part A test 7; Part B test 6. |
| AC35 | `DEFAULT_CHANGES.md` Phase 5 and carry-over 1. |
| AC36, AC37, AC38 | Adapter tests unchanged; typecheck, full suite and boundary scan; no new dependency. |

Planned for later phases (unchanged): AC28 to AC33 (Phases 6 and 7).

## Edge cases
- Both seats the same provider and model: the light reviewer is the same as the full plan's reviewer would be; the existing warning applies.
- `TOTAL_PHASES` 1 in a light run: no next spec, so the Phase 4 check does not run; the risky-area check still does.
- A light run where the executor changes no file outside `runs/`: the risk check passes.
- Glob patterns use POSIX separators; Windows paths from git are already POSIX. Matching is case-insensitive on Windows only.
- An interrupted light run resumed in a later OSA version keeps light from its record; a run interrupted before this change has no record and stays full.
- A gate switch to light in unattended mode needs `--accept-light-risk` when flagged; the interactive question is never asked unattended.
- `--spec-only` runs still classify and record the level, so a later build uses it.

## Out of scope for this phase
- Parallel parts (Phases 6 and 7).
- Any change to what a full run does.
- Light runs without an independent reviewer: never.
- Learning thresholds from measurements; the limits are config values.

## Spec assumptions
- The level is decided before research, because research caps must apply there; the gate is the person's approval point, so overrides at the gate change only the build.
- Accepting a light phase after a risk stop when the person chooses full needs no new review, because the stop is about process size and the phase already had an independent review on the exact diff.
- `declaredPaths` come from model text and are used only to make the check stricter (a path outside them stops the run), never to allow anything.
- Exit code 28 is new; 27 remains `AC_MAPPING_INCOMPLETE`.
