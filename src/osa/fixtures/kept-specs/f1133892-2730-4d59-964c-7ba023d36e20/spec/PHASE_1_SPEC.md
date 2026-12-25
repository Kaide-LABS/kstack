# Phase 1: make the build swarm faster than a sequential build

## Goal
Primary objective (safety is a constraint, not the goal): a 2-part phase built with the swarm takes <= 75% of the wall time of the same phase built sequentially, on a medium real task, with tokens <= 115% of sequential and zero extra missed defects.

## Scope
Fix-plan steps 1-3 of the swarm audit and nothing else:
1. **F2**: Plan exactly ONE executor turn per part. The part's letter index picks the seat. A second slot runs for a part ONLY if its first turn ended blocked (`secondPass: "when-blocked"` as the default).
2. **F3**: Compute the slot check from the real scheduler limits and the per-part seat assignment. If the parts would queue behind each other (e.g. both parts' turns need the same provider with one slot and no pool), decide SEQUENTIAL with a clear reason instead of running a slower "parallel" build. With two distinct providers (the default pair) the two parts must run on different seats at the same time.
3. **F1**: The phase spec prompts require, for each phase, either independent parts each with exactly one `Files:` line (comma-separated repo paths, non-overlapping across parts), or an explicit statement that the parts are not independent.

## Paper estimate (turn and slot arithmetic)
W = one builder turn (equal halves, illustrative), R = review, O = swarm overhead (worktrees, combine, startup skew).

**Before:** each part reuses the full builder plan, so a 2-part phase runs 4 builder turns + 1 review, against 2 + 1 sequential. It cannot win.
**After:** 2 builder turns (in parallel) + 1 review.

| Config | Today (A and B both: seat 1, then seat 2) | After (A: seat 1, B: seat 2) |
|---|---|---|
| Default two-seat, distinct providers P and Q, 1 slot each | A1 on P 0..W; B1 waits for P, W..2W; A2 on Q W..2W; B2 on Q 2W..3W. Wall 3W+R | demand P=1, Q=1; both 0..W. Wall W+R+O |
| Pooled, P and Q with 2 slots each | both first turns on P 0..W, both second turns on Q W..2W. Wall 2W+R | both 0..W. Wall W+R+O |
| Same provider on both seats, no pool (1 slot) | 4 turns in a queue | demand 2 > limit 1: **sequential**, 2 turns, 2W+R |
| Same provider pooled with 2 or more slots | 4 turns, 2 at a time | parallel, both 0..W. Wall W+R+O |
| Sequential build (reference) | 2W+R | 2W+R |

Break-even: W+R+O <= 0.75 (2W+R) holds only when **W >= 0.5R + 2O**. Example met: W=7.5, R=5, O=1 min gives 13.5/20 = 68%. Example NOT met: W=5, R=10, O=1 gives 16/20 = 80%. Unequal parts replace W+R+O with max(A,B)+R+O and do worse. A blocked first turn adds up to one more W (the second slot may wait for the other part's seat), so the target applies only to the default setting with no blocked turn. The wall time, token and defect targets (AC17-AC19) are **unverified**; fake-provider timings are not evidence for them.

## Part A (first agent)
Core: F2 and F3.

### Touches
`src/domain/osa-config.ts`, `src/domain/run.ts`, `src/dispatch/{plan,run-loop,turn-resume,turn-resume-parts,parts-index,parts-run,parts-swarm,prompt,turn-rules-lines}.ts`, `src/osa/{parallel-decision,parallel-phase,pipeline}.ts`, and tests.

### Interfaces
```ts
type SecondPass = "never" | "when-blocked" | "always";

// config: build.parallel.secondPass, default "when-blocked"
// RunConfig, optional; valid only with builder_only true and not light
part_plan?: { letter_index: number /* 0..3 */; second_pass: SecondPass };

interface TurnPlan { /* existing fields */ readonly onlyWhenBlocked?: true }

// PartsIndexEntry (parts.json), new optional field
turn_plan?: { second_pass: SecondPass; providers: ProviderId[] /* planned slots, in order */ };

// ParallelDecisionInput: freeSlots is removed and replaced by
readonly partProviders: readonly ProviderId[]; // first-turn provider by letter index
readonly limits: Partial<Record<ProviderId, number>>;
```
`secondPass` is passed from the config through the parallel phase and parts runner to `runPart` (absent means `"when-blocked"`).

### F2 behaviour
- With `part_plan`, building seats are the seats not pinned to the reviewer role, in order. The first slot is seat `letter_index mod count`; the second is `(letter_index + 1) mod count`. Model resolution (`builder_model`, seat model) is unchanged.
- `never` gives 1 slot. `when-blocked` gives 1 slot plus a second marked `onlyWhenBlocked`. `always` gives 2 slots.
- Without `part_plan`, `planTurnSequence` output is identical to today (sequential, light, reviewer-only, builder-only).
- The run loop skips an `onlyWhenBlocked` slot unless the record before it has status `blocked`. A skipped slot spawns nothing and writes no ledger entry or turn summary.
- A blocked first turn with a second slot continues as today's blocked first builder does: the unfinished items are carried over and continuity is checked against the blocked record. A blocked second turn, a blocked turn under `never`, a `halted` turn and a failed turn stop the part as today. Only `blocked` triggers the second slot.
- Existing network retry, missing-handoff retry, fallback and continuity retry are unchanged. They are re-attempts of a slot, not extra planned turns.

### Resume
- Resume uses the same rule: a first slot accepted as completed leaves nothing to run; one that ended `blocked` makes the second slot the unfinished one, including after a stop between the two turns.
- A ledger holding second-slot entries when the first record is not `blocked` is refused, with nothing changed.
- A part with one planned turn that was interrupted reopens at that exact turn (slot 0), with the same session, cut-off-commit and resume-safety rules as today.
- `turn_plan` is written when the part is first recorded and never changes; later upserts keep it, and an upsert that would change it is refused.
- A resume follows the recorded `second_pass`, not the current config.
- A stopped, running or pending part with no `turn_plan` (including one from an older build), or whose recorded providers differ from the plan computed now, is refused. The parallel phase checks every such part **before** starting any part, so no worktree, ledger or parts.json change happens. Built and failed parts keep today's handling. `runPart` refuses the same case on its own.

### Part builder prompts (parallel only)
- Keep the phrase `this worktree builds Part X of the spec ONLY`, the declared-files restriction and the `status: "completed" means that Part X` wording.
- When `second_pass` is not `always`, the first builder is told it builds all of Part X, including its tests, and is not told that a second turn follows.
- A second slot reached after `blocked` is told the first turn ended blocked and it must finish Part X. With `always`, keep today's wording.
- The part-worktree turn-rule line must no longer claim there are two builder turns. The sequential rule line (`TWO_AGENT_RULE_LINE`) stays byte-identical.

### F3 behaviour
- First-turn providers come from `planTurnSequence` on the same phase `RunConfig` the parts use. Limits are the `schedulerLimitsFor` result that the parts scheduler is built with; a provider with no entry counts as 1, as in the scheduler.
- Free-slot figure: over the declared parts, group by first-turn provider and sum `min(demand, limit)`. Parallel only when that equals the number of parts. Never sum pool seats; replace `builderSlotsFor` and its test.
- No leases are active when a phase is decided, since phases are dispatched one at a time.
- The refusal reason is one plain sentence saying the parts would queue, naming the parts, the provider and its slot count. It reaches the `parallel_decided` event and the run warning.
- The check runs after the file-split check. All other checks, including the gate check, keep their order and meaning.
- A phase already in parts that is now refused stops with parts kept (existing `stopInParts`).
- Extra pool providers, fallback providers and rate limits add no concurrency. A runtime fallback still takes a slot from the backup provider's limiter and may wait.

### Unchanged
Worktree, install step, lock, token cap, cancel, combine, combine record, review, step 14, gate and gate-record code behave as today. Part A must leave the off-path golden passing **without** re-recording.

### Tests (Part A)
- `plan.test.ts`: the three modes, letter wrap, one building seat, reviewer pin, same provider with two models; output without `part_plan` unchanged.
- `parts-run.test.ts`, `parallel-pipeline.test.ts`: a fake 2-part phase records exactly 2 builder turns and 1 review (AC1); a blocked first turn gets its second slot and the other part gets none (AC2, AC3); A and B use different providers (AC5); `never` and `always`.
- `parallel-pipeline.test.ts`: with a two-provider pair, both parts' first turns start within 2 s (AC6). Use real timestamps and a barrier with a timeout so each turn waits for the other; no mocked clock.
- `combine-record.test.ts`: verifies with one record per part (AC4), and with a blocked-then-completed part.
- `turn-resume-parts.test.ts`: one-turn interrupted before and after a commit (AC12); blocked then stopped before the second turn; second turn interrupted; finished part runs nothing; missing or mismatched `turn_plan` refused with nothing changed, including when the other part never started; inconsistent ledger refused.
- `parts-review.test.ts`: review over one-record parts, writers from both providers.
- `parallel-decision.test.ts`: figure derived from limits and seats (AC8); same provider with limit 1 refused, limit 2 allowed; pool total large but needed provider at 1 refused; new check order.
- `run-loop-scheduler.test.ts`: two providers at limit 1 are held at once; one provider at limit 1 queues.
- `parallel-fallback-pipeline.test.ts`: new case with an allowed fake gate, parallel on, same provider on both seats, no pool, valid `Files:` lines: sequential, queue reason recorded (AC7).
- Update, without weakening assertions, other tests that assume two turns per part or the old seat order. Find them by searching for the changed symbols; they include `parts-limits.test.ts` (its one-slot-per-provider case now overlaps; keep a real queueing case), `parallel-phase.test.ts`, `build-resume-parts.test.ts`, `install-command.test.ts`, `prompt.test.ts` and `osa-config-build.test.ts`.

## Part B (second agent)
F1, end-to-end cases, eval harness and docs.

### Touches
A new small module in `src/dispatch/` for the shared rule text, `src/dispatch/prompt.ts`, `src/osa/{spec,spec-merge}.ts`, the golden, `evals/sw5/`, `docs/osa/DEFAULT_CHANGES.md`, `README.md`, and tests.

### F1 prompt rule
One exported constant, used by all of: the spec author prompt, the architecture decision (rewrite) prompt, the spec merge prompt, and the reviewer's next-phase spec instructions (non-final phase only; spec-fix turns get it through the reviewer prompt). The rule says:
- Every phase spec keeps the `## Part A (first agent)` and `## Part B (second agent)` headings.
- It does **one** of two things. (1) Independent parts: each part section has exactly one line starting `Files:` with comma-separated repo-relative paths covering every file that part creates or changes, including tests and docs, non-overlapping across parts. (2) Otherwise the explicit line `Parts: not independent - <reason>`, with no `Files:` line in any part.
- Independent means no file is written by both parts, and neither part needs the other's work to compile or pass its tests.
- Paths are not absolute, contain no `..`, backslash or glob, and a folder that contains the other part's file counts as overlap.
- A part may not list a manifest, lockfile, `tsconfig*.json`, or anything under `runs/` or `.osa/`; if the work must change one, declare not independent.
- When unsure, declare not independent.

Reword the existing prompt text that contradicts this: "Part B holds what depends on Part A" applies only when the parts are declared not independent, and "two agents in sequence" must allow side-by-side building of independent parts. Each agent must still finish with a real commit and Part B must hold genuinely separate work. `part-split.ts` parsing and `assertTwoParts` are unchanged. No spec stage fails or warns because of a declaration.

### Behaviour cases
- A scripted spec reply without `Files:` lines builds sequentially and produces a warning (AC9).
- With exactly one non-overlapping `Files:` line per part it builds in parallel (AC10).
- Not-independent line, one part missing its line, two lines in one part, overlapping or shared files: sequential with the parser's reason.

### Golden re-record
After the prompt change, re-record `parallel-off-baseline.golden.json` once, deliberately, with the test's own switch (`OSA_RECORD_GOLDEN=1`) running only that test file. Never hand-edit it. Then run it without the switch. Review the diff: only the added spec-prompt text in reviewer prompts, plus values derived from its length (token estimates). Any other change (events, ledger, commits, approval, TL;DR) is a defect to fix, not to record. State the result in the handoff (AC13).

### Eval harness (`evals/sw5`)
- Parallel runs expect one builder turn per part. Gate plan: 3 x (2+1) + (3+1) = 13 turns, high 17. Update `estimate.ts`, plan texts in `gate.ts` and `compare.ts`, `README.md`, `COST_ESTIMATE.md` and expected counts in tests.
- The fake part builder writes all its part's files in its one turn.
- Kill/resume moves to part A's turn 0 (slot 0). It must still prove: the first attempt stops, the same slot reopens, no completed slot reruns, and a cut-off committed turn records `head_after` and commits, for kills both before and after the commit.
- Remove no gate check and loosen no pass condition (including `allContinued`). Do not touch the gate record format or build-stamp comparison (AC15). Do not edit files under `evals/sw5/out/`.

### Docs
- `DEFAULT_CHANGES.md`, in its previous / new / justification / opt-out form: `secondPass` and one turn per part (opt-out `"always"`), the queue refusal, the spec-prompt change.
- `README.md`: the `build.parallel.secondPass` values; real gate must be re-run for a new build; enabling parallel parts is not advised until F5-F8 are fixed; speed, token and defect targets are unverified.
- In the final handoff, report AC17-AC19 as unverified.

### Tests (Part B)
- `spec.test.ts`: author, decision and next-phase instructions contain the rule; final-phase instructions do not (AC11).
- `spec-swarm-pipeline.test.ts`: the merge prompt contains the rule; `Files:` lines in a merged reply survive into the written spec.
- A pipeline test with an allowed fake gate (`parallel-pipeline.test.ts` or `spec-swarm-pipeline.test.ts`) for the AC9, AC10 and refusal cases.
- `parallel-off-baseline.test.ts` after the re-record.
- `evals/sw5/{gate,cli,compare}.test.ts`, fake mode only.

### Final checks (both agents, for what they changed)
`npm run typecheck`; `npx tsc -p evals/sw5/tsconfig.json`; `node src/cli/main.ts doctor --boundary`; the named and affected test files only. Do not run the full suite repeatedly: OSA runs it once per code state (AC24). Existing tests for git verification, continuity, hashing, attestation, neutrality, ledger and resume must pass (AC14).

## Acceptance-criteria mapping
| ID | Where satisfied |
|---|---|
| AC1 | Part A: one-turn plan; pipeline and parts-run tests |
| AC2 | Part A: conditional second slot |
| AC3 | Part A: conditional slot skipped |
| AC4 | Part A: combine-record test |
| AC5 | Part A: letter-index seats |
| AC6 | Part A: barrier and timestamp test |
| AC7 | Part A: fallback-pipeline case |
| AC8 | Part A: slot computation |
| AC9 | Part B: pipeline case |
| AC10 | Part B: pipeline case |
| AC11 | Part B: shared rule in all spec prompts |
| AC12 | Part A: turn-resume-parts tests |
| AC13 | Part B: golden re-record and diff review |
| AC14 | Parts A and B: existing tests pass |
| AC15 | Parts A and B: gate untouched; harness checks kept |
| AC16 | "Paper estimate" section above |
| AC17 | Reported unverified (needs a real comparison) |
| AC18 | Reported unverified |
| AC19 | Reported unverified |
| AC20 | Final checks: typecheck |
| AC21 | Parts A and B: named tests, fake providers |
| AC22 | Final checks: evals typecheck |
| AC23 | Final checks: boundary scan |
| AC24 | Final checks: targeted tests only |

Named tests: F2 `parts-run`, `combine-record`, `turn-resume-parts`, `parts-review`, `parallel-pipeline`; F3 `parallel-decision`, `run-loop-scheduler`, new case in `parallel-fallback-pipeline`; F1 `spec`, `spec-swarm-pipeline`, `parallel-off-baseline` (all `.test.ts`).

## Documentation sources
- https://nodejs.org/api/test.html
- https://nodejs.org/api/cli.html
- https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/
- https://kueue.sigs.k8s.io/docs/concepts/all_or_nothing/
- https://code.claude.com/docs/en/agent-teams.md
- https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices

## Out of scope for this phase
Audit findings F4-F14; the reviewer swarm; item 7; any change to Harness Anything; more than 2 parts; the audit's harness improvements; running the real gate or comparison; installing the new build; weakening any safety guarantee or the gate.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] `docs/swarm-audit.md` is not in this worktree, so fix-plan steps 1-3 as quoted in the original request are treated as the whole scope.
- [risky] The 75% wall time, 115% token and zero-extra-missed-defect targets cannot be measured with fake providers. They are reported as unverified until a person runs a real comparison.
- [risky] A "medium real task" means two independent parts of about 5 to 10 minutes of builder work each in a real repository with dependencies. The 75% target is not met when a builder turn is shorter than half the review time plus twice the swarm overhead.
- [risky] A part whose single turn is not blocked has no second pass and therefore no builder-to-builder continuity check. C1-C5 still run wherever a predecessor record exists, and the combine checks, combined review and suite gate are relied on to catch defects. No replacement pass is added.
- [risky] Part letter index picks from the seats allowed to build, wrapping when there are fewer seats than parts. Extra pool providers outside the pair get no first turn.
- [risky] A blocked first turn gets its second slot on the other building seat (the same seat if there is only one) and may wait for it. A blocked second turn stops the part.
- [risky] Each part's turn plan (secondPass and planned providers) is stored in parts.json and a resume follows it. A stopped or interrupted part without it, or with different providers, refuses the whole phase before any part starts. An older OSA build cannot read the new parts.json.
- [risky] Queueing is judged only from first-turn seats and scheduler limits. Fallback, rate limits and a blocked second turn do not count as available concurrency.
- [risky] A resumed in-parts phase is checked again with the new slot rule. If it would now queue, it stops with every part kept.
- [risky] The new build stamp invalidates the existing real gate record, so the swarm does not engage until the person runs the gate again and installs the build.
- [risky] The golden diff may also change values derived mechanically from prompt length, such as estimated token counts. Any other difference counts as a failure.
- [risky] The `evals/sw5` harness changes only as far as one turn per part requires. Its kill point moves to part A's turn 0, and it must still prove exact-turn resume.
- [risky] Once specs carry `Files:` lines, real runs can reach the unfixed audit faults F5 to F8. The setting stays off by default, and turning it on is not advised until they are fixed.
- [risky] "Phase spec prompts" means the spec author prompt, the architecture rewrite, the spec merge and the reviewer's next-phase spec instructions. The change applies with parallel building off, so the golden is re-recorded once.
- [safe] With `secondPass` "always", each part runs two turns in letter-based seat order (Part B starts on the second seat). With "never", a blocked part stops.
- [safe] The slot check moves after the file-split check, so a spec without `Files:` lines reports that reason first.
- [safe] A missing or invalid declaration produces only the existing build-time warning (parallel on). The spec stage never fails or warns for it.
- [safe] The new setting and changed default behaviour are recorded in `docs/osa/DEFAULT_CHANGES.md`.
- [defaulted] The not-independent statement is the line `Parts: not independent - <reason>`, with no `Files:` line in either part.
- [defaulted] `secondPass` is set in the config file only, with no CLI flag.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. In a fake run interrupted right after part A's first turn starts and before it records anything, parts.json already holds part A's turn_plan (written with writeDurably), and resume reopens part A at slot 0 without refusing. _(data: If a part's turn_plan is not saved durably before its first turn starts, a crash right after the start leaves a stopped part with no turn_plan. The new rule then refuses the whole phase, so the run can never be resumed.)_
S2. When resume is refused for a missing or mismatched turn_plan, the message names each affected part, says whether the plan is missing or its providers differ (recorded vs now), and ends with 'Nothing was changed.' _(user-impact: After an upgrade, or after providers.pair changes (including through ~/.osa/config.json), an interrupted parallel phase is refused because its turn_plan is missing or differs. A bare refusal leaves the operator stuck with no idea which part failed or why.)_
S3. A config with build.parallel.secondPass set to a value other than never, when-blocked or always is refused at config load with a message naming that field. _(user-impact: build.parallel.secondPass is edited by hand. Under strict Zod a typo must be rejected rather than silently falling back to when-blocked, or the operator gets behaviour they did not choose.)_
S4. If the two first turns do not overlap (for example a one-slot limit forced in the test), the AC6 barrier test fails within its timeout and does not hang. _(maintenance: The AC6 barrier test waits for both turns. If overlap breaks, a barrier without a bounded timeout would hang the test run, especially on Windows, instead of failing.)_

### Explicitly out of scope

- Resuming, with an older OSA build, a run whose parts.json was written by this build (with turn_plan) is not supported. _(data)_

### Noted, no action

- DEFAULT_CHANGES.md should state that 'always' restores two turns per part but not the old seat order. _(maintenance)_
- Keep the rule constant short. Its token cost shows up in the re-recorded golden's token estimates. _(cost)_
- This is already covered by the README note that the real gate must be re-run for a new build. The existing gate-refusal reason is the user-visible signal. _(user-impact)_
