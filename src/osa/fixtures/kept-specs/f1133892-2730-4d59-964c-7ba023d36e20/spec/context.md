# Context: make OSA's parallel part build faster than its sequential build

## Stack and why
This repository is OSA itself, on branch `feat/swarm-speed-fixes`. It is TypeScript run directly by Node (`engines >=22`), with Zod 4.4.3, TypeScript 7.0.2 and the built-in `node:test` runner. Change no dependency or version and add none.

## Repo layout (relevant parts)
- `src/dispatch/`: `plan.ts` (turn planning), `run-loop.ts`, `parts-run.ts`, `parts-swarm.ts`, `parts-index.ts`, `turn-resume.ts`, `turn-resume-parts.ts`, `part-split.ts`, `combine-record.ts`, `parts-review.ts`, `scheduler.ts`, `prompt.ts`, `turn-rules-lines.ts`.
- `src/osa/`: `pipeline.ts`, `parallel-decision.ts`, `parallel-phase.ts`, `parallel-gate.ts`, `spec.ts`, `spec-merge.ts`, `parallel-off-baseline.golden.json`.
- `src/domain/`: `run.ts` (`RunConfig`), `osa-config.ts`.
- `evals/sw5/`: gate and comparison harness, with its own tsconfig and tests (not part of `npm test`).
- `docs/osa/DEFAULT_CHANGES.md`: record of changed defaults.

## Conventions
- Tests sit beside the code as `*.test.ts` and use fake providers only.
- Strict Zod objects; decision functions are pure; refusals say "Nothing was changed."
- Durable files are written with `writeDurably`.
- `src/dispatch/` does not import from `src/osa/`.
- Commit messages are neutral, with no tool or AI attribution.

## Constraints
- With `build.parallel.enabled` false, behaviour is byte-identical apart from the intended spec-prompt change (golden test).
- Git verification, continuity checks C1-C5, hashing, read-attestation, commit-neutrality, the turn ledger and exact-turn resume per part must hold exactly as today. Resume of a part with one planned turn must still reopen at the exact turn.
- The gate record stays tied to the build stamp; do not weaken the gate.
- Follow this repository's conventions and reuse what is already here.
- Tests use fake providers only, with no real provider calls. Never run the gate or comparison with real providers.
- Typecheck, the named tests, `npx tsc -p evals/sw5/tsconfig.json` and the boundary scan must pass. Do not run the full suite more than once per phase.
- Out of scope: audit findings F4-F14, the reviewer swarm, item 7, any change to Harness Anything.

## Glossary
- **Part**: one `## Part X` section built by its own builder in its own worktree.
- **Seat**: a `providers.pair` entry with its model. A **building seat** is one not pinned to the reviewer role.
- **Slot (turn plan)**: a planned turn position; the ledger's `slot_index`.
- **Slot (scheduler)**: one concurrent turn allowed for a provider.
- **Pool**: `providers.pool`, which sets `maxConcurrent` per provider. Without it each pair provider has 1.
- **Blocked**: a hand-over record with status `blocked`.

## Research digest
A parallel phase takes about F + max(A, B) + O against F + A + B sequentially (F fixed serial time, O swarm overhead), so removing the second pass per part and avoiding queueing are what matter. Admission should be all-or-nothing: call a run parallel only when every part can hold a slot at once, counted per provider rather than as a sum of pool seats. A prompt alone does not guarantee separate file sets, so the existing code check in `part-split.ts` stays the authority and sequential is the safe fallback. Concurrency tests should compare real start times, not a mocked clock. No external source shows that the speed or token targets will be met.

## Phase plan
- **Phase 1 (only phase)**. Part A: one turn per part, the conditional second slot, letter-based seats, resume, and the real slot check. Part B: the spec-prompt rule, golden re-record, end-to-end spec cases, eval harness updates and docs.

## Planned architecture
The turn plan stays the single source of truth. `planTurnSequence` learns one optional part input (letter index and second-pass mode) and returns one slot, plus for `when-blocked` a second slot marked conditional. The run loop skips a conditional slot unless the record before it is `blocked`, and resume applies the same rule to the same durable record, so a live run and a resumed run reach the same decision without new state about the outcome. Only the plan shape is persisted (in parts.json), so a config change cannot alter a part midway.

The parallel decision asks the same planner which provider takes each part's first turn and compares per-provider demand with the limits the parts scheduler is built from. Prompting and execution therefore cannot disagree about seats.

The spec-prompt requirement is one shared text constant in `src/dispatch/`, used by every spec-writing prompt. The existing `part-split.ts` parser is unchanged and remains the check; anything it refuses builds sequentially.

## Acceptance-criteria mapping
| Criterion | Phase |
|---|---|
| AC1 | 1 |
| AC2 | 1 |
| AC3 | 1 |
| AC4 | 1 |
| AC5 | 1 |
| AC6 | 1 |
| AC7 | 1 |
| AC8 | 1 |
| AC9 | 1 |
| AC10 | 1 |
| AC11 | 1 |
| AC12 | 1 |
| AC13 | 1 |
| AC14 | 1 |
| AC15 | 1 |
| AC16 | 1 |
| AC17 | 1 (reported unverified) |
| AC18 | 1 (reported unverified) |
| AC19 | 1 (reported unverified) |
| AC20 | 1 |
| AC21 | 1 |
| AC22 | 1 |
| AC23 | 1 |
| AC24 | 1 |

## Architecture decision

An independent reviewer proposed: Dedicated part runner with a ledger-recorded second-pass decision; Gang reservation against the live scheduler.

**Chosen:** the planned architecture

**Why:** A dedicated part runner would create a second turn-running path and a new ledger record kind. C1-C5, hashing, read-attestation, commit-neutrality and exact-turn resume would then have to be proven again on that path, while the planned optional input to `planTurnSequence` reuses it and derives the conditional slot from the durable previous record. Gang reservation adds slot-release failure modes and buys nothing here: `runParts` builds a fresh in-memory scheduler from the per-provider `limits` (`src/dispatch/parts-swarm.ts:202`), and `src/dispatch/scheduler.ts` has no global cap, so the planned pure check reads the limits that execution uses. The reviewer's borrowed points need no spec change: the decision is already pure with injected limits, and with no global cap or prior leases on that scheduler, no corrected free-slot formula is needed.
