# OSA — activity-based build-turn monitoring and exact-turn resume

## Stack and why
- **TypeScript 7.0.2, run directly by Node (>= 22) through native type stripping.** The dev loop has no build step. `npm run typecheck` is `tsc -p tsconfig.json` (noEmit, `strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `erasableSyntaxOnly`). Imports use explicit `.ts` extensions. No enums, namespaces or parameter properties (erasable syntax only).
- **zod 4.4.3** for every config and record schema (`z.strictObject`, `.default`, `.optional`, `z.prettifyError`). It is already a dependency. Nothing new is added.
- **node:test + node:assert/strict** (`npm test` = `node --test "src/**/*.test.ts"`). Tests sit next to the code as `*.test.ts`. They use real temp git repos and real child processes started with `process.execPath`.
- **Built-ins only** for this feature: `node:child_process` (only inside `src/util/exec.ts`), `node:fs/promises`, `node:crypto` (`randomUUID`), `node:os`, `node:path`. Plus the system `git`, `ps` (POSIX), `powershell.exe` and `taskkill` (Windows). No new runtime dependencies (`package.json` keeps exactly `@modelcontextprotocol/sdk` and `zod`).
- `npm run check` = typecheck + full test suite + `node src/cli/main.ts doctor --boundary` (the boundary scan). All three must pass at the end of every phase.

## Repo layout (relevant parts)
- `src/util/exec.ts`: the only module allowed to import `node:child_process` (boundary rule B10). It provides `runProcess` (argv array, `shell:false`, Windows `.cmd` shim relaunch through `cmd.exe /d /s /v:OFF /c`), the cancel scope and the tree kill.
- `src/util/process-tree.ts` (new, Phase 1): a process-table snapshot via `runProcess`, plus a pure descendant walk.
- `src/domain/run.ts`: `RunConfig` (zod), `TurnRequest`, `RawInvocationResult`, `TurnOutcome`.
- `src/domain/driver.ts`: `DriveConfig`.
- `src/domain/osa-config.ts`: `OsaConfig` (`providers.turnTimeoutMs`, `textTimeoutMs`, …).
- `src/domain/turn-limits.ts` (new, Phase 1): stall and ceiling defaults and how they are resolved.
- `src/domain/errors.ts`: `OsaError` subclasses with fixed exit codes (`TurnTimeoutError` = 10).
- `src/adapters/*.ts`: one pure `ProviderAdapter` per provider (`claude-code`, `codex-cli`, `antigravity-cli`, `opencode-cli`, `copilot-cli`).
- `src/dispatch/turn.ts`: `runTurn`, one build turn from start to finish.
- `src/dispatch/run-loop.ts`: `runDispatch`, the three-slot turn loop of one phase (executor, executor, reviewer), with the network-outage retry, the missing-handoff retry and the continuity retry.
- `src/dispatch/activity.ts` (new, Phase 1): the activity probes (repo, commits, session logs, process tree).
- `src/dispatch/failure-kind.ts`: failure classification and plain-language messages.
- `src/dispatch/driver-loop.ts`: `runDrive`, which loops `runDispatch` over phases, giving each phase a fresh `run_id`.
- `src/osa/pipeline.ts`: the whole OSA run. It builds `DriveConfig` from `OsaConfig`.
- `src/osa/build-resume.ts`: phase-level resume (`planBuildResume`).
- `src/osa/errored-build.ts`: decides whether an errored build may be resumed. A cancelled run stays final.
- `src/osa/resume-state.ts`: `.osa/runs/<id>/resume-state.json`.
- `src/mcp/tools/osa.ts`: the `osa_build` tool, the resume entry point (`BuildInput`).
- `src/verify/git.ts`: typed git wrappers. They use plumbing or exit-code predicates and never parse porcelain output.
- `src/verify/boundary*.ts`: the boundary scan. It skips files ending in `.test.ts`.
- `README.md`: the config reference.

## Conventions (must follow)
- Never import `node:child_process` outside `src/util/exec.ts` (B10). Never use `shell: true` or call `exec`/`execFile*`/`spawnSync` outside it (B11). Never build a spawned `command:` by interpolation; only the argument array may carry variable data (B12). Every external program goes through `runProcess`.
- Commit messages that OSA writes stay neutral, with no AI attribution (B8).
- Under `exactOptionalPropertyTypes`, never assign `undefined` to an optional property. Use conditional spreads (`...(x !== undefined ? { x } : {})`).
- Every module starts with a header comment that says what it implements and why. Doc comments explain decisions. Match the surrounding comment density.
- Adapters' `buildInvocation` stays pure: no I/O, clock or environment reads. Monitoring is wired in `runTurn`, not in adapters.
- Git helpers belong in `src/verify/git.ts` and use plumbing or exit codes. New git probes for monitoring use `--no-optional-locks` or `GIT_OPTIONAL_LOCKS=0` and are read-only.
- Errors are `OsaError` subclasses. Modelled failures are returned, not thrown. A failure that is relabelled keeps its class (`labelFailure`), so exit codes do not change.
- Tests: node:test. Real temp repos come from `mkdtemp(tmpdir())`. Fake provider CLIs are Node scripts written at test time. Never call a real provider. Inject short windows. Every spawning test sets an explicit `{ timeout }` and cleans up the processes and temp dirs it created.
- Never run `npm link`, `npm install -g` or anything else that changes the installed OSA. Add no dependencies.

## Constraints (from the locked PRD)
- Must work on Windows (process trees, the `cmd.exe` shim) and keep working on Linux and macOS.
- No new runtime dependencies and no network calls. Typecheck, the full test suite and the boundary scan must pass.
- Tests use fake provider CLIs and short injected windows, never real providers or real long waits.
- A cancelled run stays final. Review independence, git verification, hashing and attestation must not be weakened, and their existing tests pass unchanged.
- Existing configs that set `turnTimeoutMs` keep loading (1000–7200000 ms), and the docs say what it now controls.
- Never discard or reset away uncommitted work when resuming. If a resume cannot be done safely, stop and explain without changing the repository.
- Reuse `src/util/exec.ts`, the network-outage turn retry in `src/dispatch/run-loop.ts`, `src/osa/errored-build.ts` and `src/osa/build-resume.ts`.

## Glossary
- **Turn**: one provider CLI invocation that `runTurn` runs for one slot of a phase.
- **Slot**: a position in the fixed plan of a phase: executor (seat A), executor (seat B), reviewer.
- **Phase**: one `runDispatch` call over one `PHASE_N_SPEC.md`. It has its own phase `run_id`.
- **OSA run id**: the id of the whole pipeline run (`.osa/runs/<id>/`). It is different from the per-phase `run_id` and the `driver_run_id`.
- **Sign of life / activity event**: `{ kind, at, detail }`. The kind is one of `output`, `file_change`, `commit`, `session_log` or `child_process`.
- **Probe**: an object sampled once per poll round. It returns a fingerprint, a "busy" mark, an error, or nothing.
- **Probe round**: all probes sampled in parallel. Rounds never overlap.
- **Stall window** (`turnStallMs`): the longest a build turn may go without a sign of life.
- **Hard ceiling** (`turnTimeoutMs`): the longest a build turn may run in total, whatever its activity.
- **Stop**: the watchdog ended the turn (`reason: "stall" | "ceiling"`).
- **cmd.exe shim**: the Windows `.cmd` launcher an npm global install creates. `runProcess` reaches it by relaunching through `cmd.exe`.
- **Turn ledger** (Phase 2): the durable record of each build turn's slot, session id, state and commits.
- **Unfinished turn**: a turn that the ledger shows as started but never completed.
- **Fallback**: the unfinished turn re-runs in a new provider session on the kept files, with a note saying so.

## Research digest
The research says to detect liveness by polling, not with `fs.watch`. Recursive `fs.watch` behaves differently on each platform, and on Windows its file times can lag while a handle is still open, so size and mtime are compared together. Git state should be read with read-only, lock-free commands (`--no-optional-locks`, `rev-parse --verify`, `merge-base --is-ancestor` with its three exit outcomes, sentinel files found through `rev-parse --git-path`). Descendant processes are listed with no dependencies through `ps -A -o pid=,ppid=` on POSIX and `Get-CimInstance Win32_Process` on Windows; WMIC is removed from current Windows. A process tree is killed with `taskkill /pid <pid> /T /F` on Windows, which also covers the `cmd.exe` shim because Node's `kill()` ends only the direct child, and with a process-group kill on POSIX. Claude Code: `--session-id <uuid>` creates a session, `--resume <id>` reopens one, and an unknown id gives "No conversation found with session ID". Its transcript JSONL sits under `~/.claude/projects/<encoded cwd>/` and only its size or mtime may be used, never its contents. The person's own request states that OpenCode's `--session <id>` "continues or creates". Codex, Copilot and Antigravity mostly assign their own ids, and the installed CLI help decides support. Contradictory or unconfirmed claims in the report, such as Claude's 10-minute background wait, exact exit codes and the OpenCode id format, are not relied on. The repository uses node:test, so the report's Vitest-specific advice is not used.

## Phase plan
- **Phase 1: Active monitoring of build turns.** The fixed build-turn timer is replaced by a watchdog inside `runProcess` with a stall window, a hard ceiling, pluggable activity probes, a reliable tree kill (Windows and POSIX), new config keys, failure messages, docs, and fake-CLI tests. Satisfies AC 1–8, 21 and 23; AC 20 and 22 as regression.
- **Phase 2: Durable session identity before spawn.** A per-turn ledger (`.osa/runs/<osa-run-id>/build-turns.json`, written and fsynced before spawn). Each adapter gets a session capability (`create-with-id`, `reopen-by-id`, or `none`) checked against the installed CLI's `--help`, with the result documented per adapter. claude-code passes `--session-id <uuid>`, later `--resume <id>`. opencode-cli passes `--session <id>`. The other providers record "unsupported" and use the fallback. The claude-code session-log watch narrows to `<id>.jsonl`. Satisfies AC 9, 10 and 11.
- **Phase 3: Exact-turn resume.** `planBuildResume` gains a turn-level plan: completed turns are skipped (their reconciled records are reused as `prevRecord`), and the unfinished turn restarts by reopening its session with a cut-off note, or through the fallback with an "old session could not be reopened" note. Pre-change runs resume at the unfinished turn on the kept files. An optional `session_id` is added to `osa_build`. A read-only resume-safety preflight checks for an in-progress merge/rebase/cherry-pick/revert/bisect, an index lock, unmerged entries, HEAD not descending from the recorded commits, and a missing working tree, and refuses without changing anything. There is no reset, clean or checkout on the turn-resume path. A cancelled run is still refused. Satisfies AC 12–19, plus a final AC 20/22 check.

## Planned architecture
The watchdog lives inside the one sanctioned process runner, `src/util/exec.ts`. `RunProcessOptions` gains an optional `activity` block (stall window, poll interval, probes). When it is present, `timeoutMs` acts as the hard ceiling, and a chain of poll rounds replaces "kill at a fixed time". Each round samples injected probes in parallel. Stdout/stderr bytes count as activity the moment they arrive. A stall is decided only at the end of a completed round, so a slow probe (PowerShell on Windows) can delay a stop but never cause a false one. The runner owns the child PID, the relaunch-through-shim fact and the kill, so this is the only place where activity, tree kill and result reporting can be combined without a second spawn path. It also leaves every non-build caller byte-for-byte unchanged, because they never pass `activity`. The result carries a structured `stop` (reason, windows, last sign of life), and `failure-kind.ts` turns it into the plain message, keeping the error class and therefore the exit code.

The probes are domain-aware but process-agnostic, and live in `src/dispatch/activity.ts`. They cover git HEAD (commits), a stat fingerprint of modified or untracked non-ignored files (OSA's own `.osa/` excluded, so OSA's writes cannot keep a stalled turn alive), per-provider session-log growth (size and mtime only), and descendants of the provider process from a dependency-free process snapshot (`src/util/process-tree.ts` through `runProcess`, so B10 holds). Polling was chosen over `fs.watch` because the research documents platform differences and dropped events. A persistent helper child, such as an MCP server that never exits, would make a hung provider look alive. That is a known, documented limitation, bounded by the hard ceiling, and preferred over false stall kills of 15-minute silent test runs. Probe failures are never read as "alive".

Resume (Phases 2–3) is built on a durable turn ledger written and fsynced before each spawn, so a crash at any point leaves enough to resume: the session id, the slot, the state, `head_before`, and the commits of completed turns. The resume planner extends `planBuildResume` instead of replacing it. Phase-level resume stays for phases with no ledger entries. Within the interrupted phase, completed turns are skipped and only the unfinished turn is re-dispatched. The planner first runs a read-only safety check and refuses, changing nothing, on any state it cannot prove safe. Unlike today's phase-level resume, the turn-level path never soft-resets the unfinished turn's commits off the branch. The resumed turn's baseline is passed explicitly, so continuity and attestation checks run unchanged.

## Architecture decision

An independent reviewer proposed: Supervisor sidecar with a stdio and event tap; Derived resume from git and ledger-free reconciliation.

**Chosen:** the planned architecture

**Why:** The PRD tells us to reuse `src/util/exec.ts` as the process runner, and our design keeps the code that kills the process tree and reports results in one place. Alternative 1 would split that work across two processes and add a message protocol between them. It would also add another launch layer on top of the Windows `cmd.exe` shim, which makes the AC21 tree-kill tests harder and goes against the reuse constraint. Alternative 1's main benefit is that monitoring keeps running after OSA itself crashes, but the PRD doesn't ask for that. It only asks that files and commits survive a crash and that resume works afterwards, and the durable turn ledger in our plan already covers both. Alternative 2 would write OSA refs into the user's repository, which then has to be squared with the hashing and attestation guarantees. It also can't tell a finished turn that made no commits from an unfinished one. And it still needs a separate file written before the spawn to hold the session id, which conflicts with the PRD's assumption that session ids live in the existing run records. The planned design fits this PRD better, and the reviewer also leaned towards keeping it.
