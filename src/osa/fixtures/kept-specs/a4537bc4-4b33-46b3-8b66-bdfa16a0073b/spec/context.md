# OSA: part shape and `Files:` declarations matched to the builder turns that run

## Stack and why
TypeScript ESM on Node.js >= 22, `node:test` with `node:assert`, Zod 4.4.3 for schemas, TypeScript 7.0.2 as pinned. This is the existing repository (OSA itself, branch `feat/swarm-speed-fixes`). Add no dependencies and change no versions.

## Repo layout (relevant parts)
- `src/osa/`: `spec.ts` (spec author, architecture rewrite), `spec-merge.ts`, `pipeline.ts`, `parallel-decision.ts`, `step14.ts`, `fixtures.test.ts`, `parallel-off-baseline.test.ts` and its golden JSON.
- `src/dispatch/`: `prompt.ts`, `turn-rules-lines.ts`, `plan.ts`, `run-loop.ts`, `driver-loop.ts`, `part-split.ts`, `parts-run.ts`, `record.ts`, `install-command.ts`.
- `src/domain/run.ts` (RunConfig), `src/cli/`, `src/memory/global/`, `evals/sw5/`, `docs/osa/`, `README.md`.

## Conventions
- Tests sit beside sources as `*.test.ts`. Use `import type` for type-only imports and explicit `.ts` extensions.
- Fake providers only in tests.
- Run named test files with `node --test <files>`.
- Typecheck: `npm run typecheck`. Evals types: `npx tsc -p evals/sw5/tsconfig.json`. Boundary scan: `node src/cli/main.ts doctor --boundary`.
- Commit messages are neutral, with no attribution trailers.

## Constraints
- Primary objective (the point; safety is a constraint): a 2-part phase built with the swarm takes <= 75% of the wall time of the same phase built sequentially on a medium real task, with tokens <= 115% and zero extra missed defects. For this run: the swarm must be able to ENGAGE in a real OSA run, its turn plan stays 2 builder turns in parallel + 1 review, and every phase spec contains exactly the parts the build will run (no part left unbuilt). The numbers are measured later by a real comparison; fake providers cannot prove them.
- With `build.parallel.enabled` false, behaviour is unchanged apart from the intended spec, builder and reviewer prompt changes (golden).
- Git verification, continuity C1-C5, hashing, read-attestation, commit-neutrality, the turn ledger, exact-turn resume per part, and the gate record tied to the build stamp all hold exactly as today.
- The grounding warning and the gate are not weakened.
- Typecheck, the named tests, the evals tsc and the boundary scan must pass. Run the full suite at most once per phase.
- Out of scope: audit findings F4-F14, the reviewer swarm, item 7, Harness Anything, and the smoke run's other findings (light-risk refusals, misleading failure output, exit-code docs, CLI resume of terminal-started runs).
- The untracked `runs/` folder already in the worktree is left untouched.

## Glossary
- **Level**: `light` (one builder turn and one review) or `full` (two builder turns and one review).
- **Part**: a `## Part X` section of a phase spec.
- **Swarm / parallel parts (SW5)**: two parts built at once in separate worktrees, then combined and reviewed once.
- **Second pass**: `build.parallel.secondPass`, one of `when-blocked` (default), `never`, `always`.
- **Gate**: the recorded swarm gate result tied to the build stamp.
- **W, R, O**: one part's builder-turn time, review time, and swarm overhead.

## Research digest
`node --test` accepts explicit file paths, and its name filters do not narrow which files load. A top-level `import type` is erased, while a literal `await import()` loads a module only when it runs and keeps its types; Node needs the file extension in the specifier. Git keeps HEAD and the index per worktree and shares most refs; the existing worktree handling is reused unchanged. Type stripping does no type checking, so both typecheck commands stay separate gates.

## Phase plan
Phase 1 (only phase). Part A: the shared part-shape rule, all spec, builder and reviewer prompts, the count-aware check, and the config plumbing, with unit tests. Part B: pipeline tests, golden re-record, evals/sw5, the three older test failures, documentation and the branch review.

## Planned architecture
One pure function derives the phase shape (builder turns, part count, whether `Files:` declarations are required) from the process level and `build.parallel.enabled`. Every prompt that writes, rewrites, builds or reviews a phase takes its wording from that shape, so the counts cannot drift apart. A light phase has one builder turn and one part. A full phase has two builder turns or two swarm parts, and Part A and Part B. `Files:` is required in wording only when parallel is enabled and the phase is not light.

The spec author cannot know later events (a level change at approval, or a resumed light phase before full phases). So the builder and reviewer prompts follow the turns actually run and assign every part in the spec, and the spec is not redone. Later refusals (slot limits, token cap, closed gate) still apply at build time and fall back to two sequential builder turns.

The existing parser, parallel decision and once-per-run refusal warning remain the only path from declarations to a parallel build. A second part runner or a second warning channel was rejected, because the safety guarantees would need proving again on it.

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
| AC17 | 1 |
| AC18 | 1 |
| AC19 | 1 |

## Architecture decision

An independent reviewer proposed: Shape-agnostic spec, deterministic part partition at build time; Persist the phase shape in the run record, not a recomputed pure function.

**Chosen:** the planned architecture

**Why:** Alternative 1 contradicts the locked PRD: spec prompts would never ask for Part A and Part B (AC2) or be told how many parts the build will run. It also adds a partitioner as a new path to a parallel build, so resume, ledger and continuity guarantees would need proving again. Alternative 2 adds saved run state, with compatibility and continuity risk, when the planned pure function plus prompts that follow the turns actually run already handles later level changes. The trade-off accepted is that a spec can have a different part count from a later changed level, which the planned design covers by assigning every part to the builders that actually run.
