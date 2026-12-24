# Swarm waves: steps 1 and 4

Branch `feat/swarm-waves`, from `main` at 729d347, 2026-12-24. It builds steps 1 and 4 of `docs/osa/SWARM_SCALE_DESIGN.md` (branch `docs/swarm-scale`). Steps 2, 3 and 5 to 10 are not built. No real model and no paid API was called.

## Summary in plain words

- **KStack can now read a plan made in waves, but does not use it yet.** A part may say `Needs: Part A`. New code works out what is built first, what is built at the same time after that, and what comes last. It refuses every bad plan the design lists, with its own message for each. No run calls this code, so no run behaves differently.
- **The number of builders at once is now measured, not guessed.** For each builder of a part, KStack records when it got its place and when its process ended, by KStack's own clock. The benchmark counts from those two times only. A run without them is reported as `unknown`.
- **With the swarm off, nothing changes**, in behaviour or in recorded files.

## What was built

### Step 1, reading the plan

- `src/dispatch/part-waves.ts`, `planPartWaves(spec)`: gives the parts with their needs and wave, or the reason for a refusal. `findCycle` is copied unchanged from `review/interface-split`, credited in the commit.
- `src/dispatch/part-split.ts`: `planPartSplit` takes an optional `aloneInWave`. Only a part in that set may name a shared file such as `package.json`. No production code passes it, apart from the new, uncalled `planPartWaves`.
- `src/osa/parallel-decision.ts`, `waveSlotProblem`: the existing slot check, made one wave at a time. Not called yet.

Refused, each with a test: a needed part that is not declared; a part that needs itself; a loop; more than three waves; no wave with two parts; three waves whose first or last holds more than one part; two waves that both hold several; a shared file in a part that is not alone; overlapping files between any two parts; an empty, repeated or unreadable `Needs:` line; a wave whose builders would queue one by one.

### Step 4, an honest clock

- `slot_granted_at` and `process_ended_at` are in the turn ledger, on the builder turns of parts only. Old ledgers without them are still read.
- Each part's row in the `parts_balance` event has a new list `builder_turns` with the two times of every builder turn. It is a list because a part can have more than one turn (a retry, a second pass).
- `bench/lib/measure.ts` counts from that list. It no longer reads the times in hand-over records.
- `sim-builders-at-once.ts` is now `bench/lib/builders-at-once.test.ts`. The count is 4, 4 and 1 for each of four sets of typed times. As a check, taking the slot time before the wait made the 1-seat test fail.

## Test results

| Check | Result |
|---|---|
| Type checks, main and `bench/tsconfig.json` | clean |
| `scripts/test-tiers.mjs --check` | ok, 343 test files |
| Full suite, run once on e51ed89 | 3,707 tests: 3,667 pass, 2 fail, 38 skipped |
| GitHub Actions on e51ed89, the last code commit | green, run 51671485517 (Ubuntu and Windows, Node 22) |

The two failures are the known ones: `watch-e2e.test.ts` (`dist/` is not built here) and the process-group test in `no-progress-stop.test.ts`. The branch workflow runs the fast tests and the slow tests that the change affects; the full suite runs in Actions only on a pull request or on `main`.

## Conflicts with other branches

| Branch | Trial merge |
|---|---|
| `fix/swarm-finish` (d8f8210) | No conflict. In the merged copy, type checks are clean and the 153 tests of the benchmark and the touched plan code pass. The full suite was not run there. |
| `feat/acp`, `fix/token-cap` | No conflict (text merge only, no tests run) |
| `chore/remove-dead-weight` | One conflict, in `scripts/test-tiers.json`: both branches add a test file at the same place. Keep both entries. |

## Where the design was unclear, and what I chose

1. **Two waves.** The design allows three waves (2.5), but its step 7 speaks of lifting a cap of two. The reader allows three.
2. **Several parts in both of two waves** (A and B, then C and D). The design does not say. Refused: only one wave may hold more than one part.
3. **Units first, then an index** (two waves, the last with one part). Allowed, as the `fourmods` task needs it.
4. **Shared files.** A part alone in its wave may name manifests, lockfiles and `tsconfig*.json`. Paths under `runs/` and `.osa/` stay refused, because they are KStack's own.
5. **`Needs: none`** is read as no needs. `Parts are not independent.` wins over any `Needs:` line.
6. **`process_ended_at`.** The design says it is the same place as `ended_at`. It is not: `ended_at` is written after KStack's own checks. The new field is taken when the process ends.
7. **"Parts overlapped"** in the benchmark table also came from typed times. It now uses the same clock and can be `unknown`.

## Limits

- One builder turn without both times makes the whole count `unknown`. That includes a run killed while its parts were being built, and a resumed run whose first builder was killed.
- In a saved `results.json` from before this change, "builders at once" now prints `unknown` for runs built in parts. "Parts overlapped" in such a file still shows what was saved, because old rows do not say how it was found.
- An older KStack cannot read a ledger that has the new fields, because its reader refuses unknown fields.

## What step 2 needs to know

1. **Refuse the shapes it cannot run.** `planPartWaves` accepts three waves, and two waves with the single part last. If step 2 runs only "one part first, then the rest", it must check that itself.
2. **Three places still use the old reading** (`planPartSplit`), which refuses `package.json` in every part: `decideParallel`, the re-ask (`fixableDeclarationProblem`), and the spec discussion's rules (`src/osa/spec-discussion-rules.ts`). All three need `planPartWaves` when waves are on.
3. **The combine step has its own shared-file check** (`parts-combine.ts`). It must get the same exception, for the same parts only.
4. **Slots.** Call `waveSlotProblem` instead of the whole-phase check. It gives only a refusal; the "only N can run at once" warning still speaks of the whole phase and needs new words.
5. **An unrelated part has no good place.** With A as foundation, B and C as its users, and D needing nothing, wave 1 holds A and D and the plan is refused. The planner rule of step 3 should tell the planner to write `Needs: Part A` for D too.
6. **`parts_balance` must list every part of the phase.** The benchmark takes the last event of each phase and reports `unknown` if a part is missing. One event per wave would do that, so write one at the end with all waves, or change `partClock` too.
7. **`runParts` still refuses a single part**, as the design says.
