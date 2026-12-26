# Could these 17 phase specs have been built in two parts at once? (2026-12-26)

One reader's judgement (the build session of `feat/better-cut`), from the specs under `runs/`, to compare later real runs with. It is not a measurement; nobody built any of these cuts.

**Sound** means: each half can be built and can run its own tests without the other half's code, no file is changed by both, no manifest is named, and the larger half is at most about three times the smaller.
**Doubtful** means: the halves meet only at an interface that a contract can describe, but some tests need both.

| Spec | Sound cut? | In one line |
|---|---|---|
| `1d2e8c4f` phase 1 | No | `src/dispatch/turn.ts` calls both the watchdog in `src/util/exec.ts` and the probes in `src/dispatch/activity.ts`; what is left over is small. |
| `1d2e8c4f` phase 2 | No | `src/dispatch/run-loop.ts` (`dispatchOneAttempt`) needs the ledger, the session ids and the adapters; the carried fixes alone are far too small a half. |
| `1d2e8c4f` phase 3 | No | `src/osa/build-resume.ts` (`planBuildResume`) calls both the safety check and the turn plan. |
| `3e4f9eec` phase 1 | No | `src/domain/intake.ts`: its schema is needed at run time by both `baby-prd.ts` and `intake.ts`. |
| `3e4f9eec` phase 2 | No | `src/osa/pipeline.ts` (`runOsaCommand`) calls the gate, the spec record and the TL;DR. |
| `3e4f9eec` phase 3 | No | `src/mcp/tools/osa.ts` holds nearly all the work. |
| `a4537bc4` phase 1 | **Yes** | One half: the part-shape rule, the prompts and checks, their pipeline tests, the golden file and the docs. Other half: `evals/sw5`, `src/cli/run.test.ts` and `src/dispatch/install-command.ts`. |
| `e310d865` phase 1 | No | `package.json` must get the new command, and a named manifest forces one part after the other; without that, commands and start-of-run summary could be cut. |
| `e310d865` phase 2 | No | `src/cli/main.ts` starts both the cancel watcher and the notifier. |
| `f1133892` phase 1 | No | `src/dispatch/prompt.ts` changes for both the one-turn plan and the `Files:` rule. |
| `f920b7d5` phase 1 | No | `src/osa/pipeline.ts` calls the recorder in `src/osa/measurements.ts` everywhere; the prompt paragraph alone is far too small a half. |
| `f920b7d5` phase 2 | No | `src/osa/pipeline.ts` calls both the test-command detection and the test runner. |
| `f920b7d5` phase 3 | Doubtful | The run loop takes the suite gate as an injected callback, so `src/dispatch` and `src/osa` could be halves; `src/osa/pipeline.ts` and its end-to-end tests need both. |
| `f920b7d5` phase 4 | Doubtful | The same with the spec check: `src/dispatch` and `src/osa` could be halves; `src/osa/pipeline.ts` and its end-to-end tests need both. |
| `f920b7d5` phase 5 | No | `src/domain/driver.ts`: its strict schema refuses the new process level at run time until it knows it, so the pipeline half cannot run its tests. |
| `f920b7d5` phase 6 | **Yes** | One half: `src/verify/worktree.ts`, the worktree registry, the path helpers and the design note. Other half: the config section with its warning, and the seven fixes carried over from phase 5. |
| `f920b7d5` phase 7 | **Yes** | One half: the parallel-parts line and carried fixes 1 to 4. Other half: the new tests of old saved runs, and carried fixes 5 and 6 in the worktree files. |

**Count: 3 yes, 2 doubtful, 12 no.** None of the 17 was written in a form that could be built in two parts at once.

What the three have in common: they hold separate pieces of work (fixes in other files, a separate tool, tests of what already exists). None comes from cutting one feature into "the core" and "the rest". The usual obstacle is one file that calls both halves, five times `src/osa/pipeline.ts` (two of them doubtful).

This list differs from `SWARM_GATE_REPAIR.md`, which named `f920b7d5` phases 6 and 7 and `e310d865` phase 2 as perhaps possible. On this closer reading `e310d865` phase 2 falls out and `a4537bc4` phase 1 comes in.
