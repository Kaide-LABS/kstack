# Phase 1: a phase has only the parts that will be built, and the swarm can engage

## Goal
Every phase spec contains exactly the parts the build will run. When parallel parts are possible, specs declare what `part-split.ts` needs, so the swarm can engage in a real run. The older failures are fixed, the docs are current, and the whole branch is reviewed.

## Scope
The items under Part A and Part B. Run the tests relevant to the files you change, and the tests of code that depends on them. OSA runs the full suite itself. All safety constraints in the context file apply.

## Part A (first agent)

### Files
New `src/dispatch/phase-shape.ts`; `src/osa/spec.ts`, `src/osa/spec-merge.ts`, `src/osa/pipeline.ts`, `src/osa/spec-swarm-stage.ts`; `src/dispatch/prompt.ts`, `src/dispatch/turn-rules-lines.ts`, `src/dispatch/run-loop.ts`, `src/dispatch/driver-loop.ts`, `src/dispatch/part-split.ts`; `src/domain/run.ts`; related unit tests and `src/osa/fixtures.test.ts`.

### Interfaces
```ts
export interface PhaseShape {
  readonly builderTurns: 1 | 2;
  readonly parts: 1 | 2;
  readonly requireFiles: boolean; // parallel enabled AND level is not light
}
export function phaseShape(input: { level: "light" | "full"; parallelEnabled: boolean }): PhaseShape;
export const NOT_INDEPENDENT_LINE = "Parts are not independent.";
```
- The spec stage, architecture decision and spec merge inputs receive the shape explicitly. Do not infer the level from `maxPhases`.
- RunConfig and DriveConfig carry what the reviewer needs about the **next** phase's shape, as optional fields. They are absent when they add nothing, so existing configs still parse.

### Behaviour: spec prompts
This covers the spec author, architecture rewrite, spec merge and reviewer next-phase instructions. The spec-fix turn reuses the reviewer prompt and must carry the same rule.

- **One builder turn:** ask for exactly one part describing the whole phase, with no `## Part A` or `## Part B` headings. Remove all wording about two agents, a Part A / Part B split, or "Part B must contain genuinely separate work". This includes the hard rules, the reply-format line, and the rewrite and merge "keep the sections" sentences.
- **Two builder turns or two swarm parts:** ask for `## Part A (first agent)` and `## Part B (second agent)`.
- **`requireFiles` true:** require EITHER independent parts, each with exactly one `Files:` line (comma-separated repo paths, non-overlapping across parts), OR an explicit statement that the parts are not independent, written as `NOT_INDEPENDENT_LINE` on its own line.
  - State what the parser refuses: absolute paths, drive letters, backslashes, `..`, globs and the repo root.
  - State that manifests, lockfiles, `tsconfig*.json`, `runs/` and `.osa/` paths force sequential building.
  - Independent parts do not depend on each other, and each holds its own tests and docs.
- The instruction that Part B holds work depending on Part A applies only to sequential builds or when the parts are declared not independent.
- `requireFiles` false: no `Files:` requirement.
- Where possible, keep the full-level, parallel-off wording byte for byte, to keep the golden diff small.
- The next-phase shape is that of the phase being specified. After a resumed light phase followed by full phases, the next spec gets two parts. A final phase has no next-phase spec.

### Behaviour: mechanical checks
- The check that today demands two parts becomes count-aware, in both the spec stage and the architecture rewrite and merge paths.
  - One builder: a newly authored spec with a Part A or Part B heading is rejected, with the same handling a missing part gets today (one retry, then failure).
  - Two builders: unchanged.
- `Files:` declarations are **never** checked at the spec stage. A missing or invalid declaration is a warning and falls back to sequential; it never fails the spec stage.
- `planPartSplit` returns sequential, with a plain reason, when the spec contains `NOT_INDEPENDENT_LINE`. All its other rules are unchanged.
- The warning is the existing build-time parallel-refusal warning, reported once per run. Add no second warning.

### Behaviour: builder and reviewer prompts
- The count follows the turns actually run, not what the spec author was told.
- **Sole builder (light phase, not a part worktree):**
  - It is assigned the whole phase: every item, deliverable and test, including every part section the spec has (both Part A and Part B if present).
  - No text mentions a second builder or leaves any part to someone else.
  - "completed" means the whole phase is done.
  - This applies to retries and fix turns too.
- The context file's `TWO_AGENT_RULE_LINE` says there are two agents. For a light phase, builder and reviewer prompts swap it for a one-builder line, in the same way `forPartWorktree` swaps it for parts. State the one-builder assignment positively in the turn's own instructions as well, so it is clear even if a customized context file did not hold that line.
- **Two builders with a split spec:** unchanged assignment. With a one-part spec, each is assigned the whole phase.
- **Part worktrees:** unchanged.
- **Reviewer:** states the same part count as the spec prompt for this level, and which turns were assigned which work. A sole builder was assigned everything, so no part counts as unassigned. The review still judges the whole phase, including the combined review of parts.
- The swarm turn plan stays 2 builder turns in parallel plus 1 review. Do not change seat assignment, slot limits, `secondPass` semantics, ledger or resume logic.

### Tests (Part A)
- `spec.test.ts`, `spec-merge.test.ts`: light and full, parallel on and off, for the author, rewrite and merge prompts, and the count-aware rejection (AC1, AC2, AC5).
- `prompt.test.ts` and `spec.test.ts`: the spec, builder and reviewer prompts agree on the count in all four combinations (AC3).
- Next-phase instructions for each shape.
- Level changes: a split spec with a sole builder assigns both parts; a one-part spec with two builders assigns each the whole phase.
- `part-split.test.ts`: the not-independent line, with and without `Files:` lines.
- Add a one-part scripted reply to the fixtures and use it in existing light-run tests that now need it. Do not weaken their assertions.
- Also run `builder-slot-prompts.test.ts` and the tests that depend on the files you changed.
- The parallel-off golden is expected to differ after Part A. Part B re-records it.

## Part B (second agent)

Start from Part A's commits.

### Files
`src/osa/spec-swarm-pipeline.test.ts`, `src/osa/parallel-pipeline.test.ts`, `src/osa/process-level.test.ts` or a sibling pipeline test, the golden JSON, `evals/sw5/*`, `src/cli/run.test.ts`, `src/dispatch/install-command.ts`, `docs/osa/DEFAULT_CHANGES.md`, `README.md`.

### Pipeline tests
- Light run: the single builder is assigned all of the phase's work, and the reviewer does not fail the phase for an unassigned part (AC4).
- A scripted spec reply without `Files:` completes the spec stage, builds sequentially and records a warning with the reason (AC6).
- Invalid declarations, including overlapping paths, do the same (AC7). Cover at least overlap, two `Files:` lines in one part and an unreadable path.
- A valid reply builds in parallel through the real path from spec reply to parallel decision (AC8).
- Exactly 2 builder turns whose intervals overlap, then 1 review (AC9). Prove the overlap with barriers or recorded start and end order, not timing thresholds.
- Cover these in `spec.test.ts`, `spec-swarm-pipeline.test.ts` and `parallel-pipeline.test.ts`, as the request names.

### Parallel-off golden
- Re-record deliberately, using the mechanism documented at the top of `parallel-off-baseline.test.ts`.
- The `light` scenario uses the one-part reply.
- Inspect the whole diff. It may contain only the intended spec, builder and reviewer prompt changes and values mechanically derived from them (see the spec assumption on the light fixture). Any other difference is a defect to fix, not to record.
- List the kinds of changed values in the commit message. The test must then pass (AC10, AC11).

### evals/sw5
- Move the gate and comparison harness to one builder turn per part: expected turn counts, fake builders, estimates and README where they state counts.
- The kill/resume point moves to part A's turn 0, and the gate still proves that resume continues at that exact turn.
- Keep every other gate check at its present strength.
- `npx tsc -p evals/sw5/tsconfig.json` exits 0, and all `evals/sw5/*.test.ts` pass (AC12-AC14).
- Run no paid real-provider gate or comparison.

### Older failures
- `src/cli/run.test.ts`: "runRunCommand dispatches a valid config..." and "runRunCommand (AC3) surfaces reviewerReviewedOwnWork..." fail with "The turn's hand-over record said turn_index 0; OSA recorded 1/2". Fix the fixture so each hand-over record carries its own turn's identity. Do NOT change or weaken `groundTurnIdentity` in `record.ts` (AC15).
- `src/memory/global/import-graph.test.ts` (FM-I): `src/cli/main.ts` must not statically import `src/memory/global/redact.ts`.
  - The edge seen at planning time is transitive, through `src/dispatch/install-command.ts`. Verify this and check for others.
  - Use a literal dynamic `import()` at the point of use, or move the import so that no entry point statically imports `src/memory/global/`. Do not change the test.
  - Masking behaviour is unchanged. If the module cannot load, withhold the output tail; never emit it unmasked. The install step still does not throw for this (AC16).

### Documentation
`docs/osa/DEFAULT_CHANGES.md` and the README's "Parallel parts" paragraph, which is stale today, describe:
- the part-shape rule, and the `Files:` or not-independent requirement;
- `build.parallel.secondPass` and its three values;
- the changed defaults (confirm each against the diff from 87e35db);
- the paper estimate: before 4 builder turns + 1 review vs 2 + 1 sequential; after 2 in parallel + 1 review; break-even W >= 0.5R + 2O;
- the request's sentence: "on two providers with one slot each, or the same provider without a pool, the parts build sequentially with a reason";
- the cases where parts build sequentially with a reason, as `parallel-decision.ts` and `part-split.ts` implement them, including its actual queueing rule. If that differs from the quoted sentence, say so plainly in the docs and in `open_questions`;
- parallel stays off by default; a person must re-run the swarm gate on the new build before real use; speed, token and defect targets are unmeasured; known F4-F14 faults can now be reached.

Run `parallel-parts-doc.test.ts` after these edits.

### Branch review and final checks
- Review `git diff 87e35db..HEAD`, including 7876a67, a7b9a1b and 5832731, against the primary objective and the safety constraints. Run the tests covering what those commits touched.
- Fix findings that break either, with tests. Only report findings that belong to out-of-scope items.
- Record what was examined and found in `work_done` and `open_questions`.
- Run typecheck and the boundary scan (AC18).

### Third pass (reviewer)
Review the WHOLE branch diff from 87e35db, including the three commits above, which no OSA review has seen. Record the review and its findings in the phase's completion record and the hand-over record (AC19).

## Acceptance-criteria mapping
- AC1: Part A, prompt tests
- AC2: Part A, prompt tests
- AC3: Part A, `spec.test.ts` and `prompt.test.ts`
- AC4: Part B, light pipeline test
- AC5: Part A, four spec-writing prompts
- AC6: Part B, missing declaration
- AC7: Part B, invalid declarations
- AC8: Part B, valid declarations build in parallel
- AC9: Part B, turn count and overlap
- AC10: Part B, golden diff check
- AC11: Part B, golden test
- AC12: Part B, evals typecheck
- AC13: Part B, evals tests
- AC14: Part B, kill at part A's turn 0
- AC15: Part B, `run.test.ts`
- AC16: Part B, import graph
- AC17: Part B, documentation
- AC18: Part B, typecheck and boundary scan (Part A also typechecks)
- AC19: Part B and the reviewer

## Documentation sources
- https://nodejs.org/docs/latest-v22.x/api/test.html
- https://nodejs.org/docs/latest-v22.x/api/typescript.html
- https://nodejs.org/api/esm.html
- https://www.typescriptlang.org/docs/handbook/release-notes/typescript-3-8.html
- https://www.typescriptlang.org/docs/handbook/modules/reference.html
- https://git-scm.com/docs/git-worktree

## Out of scope for this phase
- Audit findings F4-F14, the reviewer swarm, item 7, and any change to Harness Anything.
- The smoke run's other findings: light-risk refusals, misleading failure output, exit-code docs, CLI resume of terminal-started runs.
- Measuring wall time, tokens or missed defects.
- Turning parallel parts on by default, or changing provider seats or slot limits.
- Weakening any safety guarantee, the grounding warning or the gate.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] A light run's spec stage now rejects a Part A / Part B reply, so the golden's `light` scenario needs a one-part scripted reply. Its golden diff therefore also holds values derived from that fixture's spec text (such as spec hashes), which reads AC10 slightly more widely than "prompt length".
- [risky] The request says that "on two providers with one slot each, or the same provider without a pool, the parts build sequentially with a reason". At planning time `parallel-decision.ts` and its test let two different one-slot providers run in parallel. Behaviour is left unchanged; the docs quote the request's sentence, state the code's rule beside it, and the conflict is reported for a person to settle.
- [risky] A spec containing the line `Parts are not independent.` builds sequentially even if it also has `Files:` lines.
- [risky] A next-phase spec's part count follows the level of the phase it describes. It gets the new prompt wording but no new mechanical part check, because next-phase specs have none today.
- [risky] The whole-branch review from 87e35db is done by the Part B agent (which fixes qualifying findings) and again by the reviewer, who records it in the phase artifact and hand-over record.
- [safe] A newly authored single-builder spec is rejected if it has either a `## Part A` or a `## Part B` heading.
- [safe] For a sole builder, the context file's two-agent turn rule line is swapped for a one-builder line when the prompt is built. The stored context file is unchanged.
- [safe] If the redaction module cannot be loaded lazily, the install step withholds its output tail.
- [safe] New RunConfig and DriveConfig fields are optional, and their absence means two parts with no `Files:` requirement.
- [defaulted] The shared part-shape rule lives in a new module, `src/dispatch/phase-shape.ts`.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. A single-builder spec reply is rejected only for a line that is exactly a level-2 '## Part A' or '## Part B' heading outside code fences. A reply that mentions 'Part A' in prose, in a ### subheading or inside a code block passes the spec stage, as asserted by a test. _(user-impact: The new count-aware check rejects single-builder specs that contain a Part A or Part B heading. If it matches loosely (prose that mentions 'Part A', ### subheadings, or text inside code fences), valid light specs use their one retry and then fail. Light runs that pass today would start failing.)_
S2. When a single-builder spec is rejected for a Part A or Part B heading, the retry prompt states that exactly one part with no '## Part A' or '## Part B' headings is required, as asserted by a test using a scripted reply. _(cost: When a light spec is rejected for having Part A/B, the paid retry only helps if the model is told why. If the retry wording is generic, the model may repeat the split and the run fails after paying for two spec turns.)_
S3. Resuming a run whose saved light-phase spec has Part A and Part B, and whose RunConfig has none of the new optional fields, does not re-check that spec. The sole builder's prompt assigns both parts, and the reviewer does not fail the phase for an unassigned part, as asserted by a test. _(data: Runs saved before this change can hold light-phase specs that already have Part A and Part B. On resume, applying the new check to them, or assigning only Part A to the sole builder, would fail the run or leave Part B unbuilt again.)_
S4. Declarations where one part's path differs from the other's only in letter case, or where one part names a directory that contains a path from the other part, build sequentially and record the refusal warning, as asserted in part-split.test.ts. _(data: `Files:` lines now come from model output and decide whether two worktrees write at the same time. On Windows (this repo runs on win32), paths that differ only in letter case, or a directory in one part that contains a file in the other, could pass the overlap check. Both parts would then edit the same file, which causes merge conflicts or lost work.)_
S5. A spec line equal to NOT_INDEPENDENT_LINE apart from surrounding whitespace or wrapping * or _ emphasis forces a sequential build even when both parts also have valid `Files:` lines, as asserted in part-split.test.ts. _(maintenance: The not-independent statement is matched as one exact line. If a model writes a variation, such as with markdown emphasis or different wording, and also gives valid `Files:` lines, parts it meant to keep dependent could still build in parallel.)_

### Explicitly out of scope

- This run does not add any check that a part's builder edits only the paths in its `Files:` line. The existing combine and verification steps stay the only guard against overlapping edits. _(security)_
- Each phase's own reason for falling back to sequential is not shown to the user beyond the existing once-per-run refusal warning. Showing it per phase is left to a later run. _(user-impact)_

### Noted, no action

- Spec prompts get slightly longer only when parallel is on and the level is full. That extra cost is small next to the builder turns and is part of the token target measured later. _(cost)_
