# Baby PRD -- Liveness-based stall detection for long-running agent CLI subprocesses, and resuming at a specific turn by reopening a provider session

## TL;DR
- When OSA is building, it will no longer stop a step just because 30 minutes have passed. It stops a step only if the step has shown no activity for 10 minutes, or if it has been running for 2 hours.
- Signs of activity include new output, files changing, new saves to the project history, and the AI tool's own activity log getting longer. A long test run that prints nothing still counts as working.
- Before each build step starts, OSA saves the ID of the AI conversation. If a step stops, the work done so far is kept, and resuming picks up at that same step in the same conversation. Steps that already finished are not run again.
- You'll know it works when the automated tests pass, including a stopped step that resumes exactly where it left off, and when error messages say whether a step went quiet or ran too long, and when it was last active.

## Scope
narrow

## Baby PRD

### Problem
In OSA's build phase, each step has a fixed 30-minute limit (turnTimeoutMs), so a step that is still making progress can be killed. After that, resuming restarts the whole phase from its first step and repeats work that was already done, even though the finished step's commits and the unfinished step's files are still there.

### Users / who it's for
People who run OSA builds, especially long ones, and the OSA maintainers who look after the build/dispatch pipeline.

### In scope
- Replace the fixed build-turn duration limit with active monitoring: a turn is stopped only after no sign of life for a stall window (configurable, default 10 minutes)
- Signs of life include process output, files changing in the repository, new commits, and the provider's own session log or event stream growing. Use signals that really exist for each provider, and do not rely on output alone for Claude Code, which prints only at the end in its current output mode
- A long command that is running and silent (for example a 15-minute test suite) is not treated as stalled
- A hard ceiling stays as a backstop against a looping agent that always looks busy (configurable, default 2 hours)
- The failure message says whether the turn stalled or hit the ceiling, and what the last sign of life was
- Existing configs that set turnTimeoutMs keep working, and the docs explain what it now means
- Before a build turn starts, durably record the provider session id that will be used in the run's records (Claude Code: --session-id <uuid> / --resume <id>; OpenCode: --session <id>), each checked against the installed CLI help. For a provider without such support, say so and use the fallback
- When a turn stops for any reason (stall, ceiling, provider failure, crash, server restart), keep the working tree and all commits
- Resuming restarts at the unfinished turn, not at the start of the phase. Completed turns are not run again
- The unfinished turn reopens the same provider conversation with a short note saying it was cut off and should carry on. If the session cannot be reopened, run only that turn in a new session on the kept files, with a note saying so
- A run recorded before this change (no session id) still resumes at the unfinished turn on the kept files. The person may optionally supply a session id to reopen
- Never discard or reset away uncommitted work when resuming. If resuming cannot be done safely, stop and explain
- Reuse src/util/exec.ts (process runner), the network-outage turn retry in src/dispatch/run-loop.ts, src/osa/errored-build.ts, src/osa/build-resume.ts and src/osa/resume-state.ts
- Tests that use fake provider CLIs and short injected windows

### Out of scope
- Changing monitoring or timeouts for non-build stages (intake, research, review, text calls) except where they share code that has to stay backward compatible
- Making cancelled runs resumable (a cancelled run stays final)
- Weakening review independence, git verification, hashing or attestation
- Adding new runtime dependencies or any network calls
- Running npm link, npm install -g or anything else that changes the installed OSA
- Real provider calls or real long waits in tests
- Adding session-reopen support to providers whose CLI has none (they use the fallback)

### Acceptance criteria
1. With an injected stall window of a few hundred milliseconds, a fake provider that produces no output, file changes, commits or session-log growth is stopped, and the failure is recorded as a stall
2. A fake provider that prints nothing but keeps changing a file in the repository more often than the stall window is not stopped before the injected ceiling
3. A fake provider that prints nothing but keeps appending to its provider session log or event stream is not stopped as stalled
4. A fake provider that prints nothing to stdout while running a silent child process for longer than the stall window (the simulated long test suite) is not stopped as stalled
5. A fake provider that keeps showing signs of life is stopped when the injected hard ceiling is reached, and the failure is recorded as hitting the ceiling, not as a stall
6. The failure message for a stall or ceiling stop names which of the two happened and states the last sign of life (its kind and when it happened)
7. Defaults in the config schema are a 10-minute stall window and a 2-hour ceiling, and both can be changed in config
8. A config that sets only providers.turnTimeoutMs still passes validation and loads, and the docs/config reference explains what turnTimeoutMs now controls
9. For Claude Code turns, the session id is written to the run's records before the provider process starts, and the command line includes --session-id <that uuid>
10. For OpenCode turns, the session id is written to the run's records before the provider process starts, and the command line includes --session <that id>
11. For each supported provider, the session flags used are checked against that CLI's installed help output, and providers without support are reported as using the fallback
12. After a turn is stopped by a stall, the ceiling, a provider failure, or a simulated crash or restart, the working tree's uncommitted files and all commits are still there (same HEAD, same changed files)
13. In a phase with turns 1..N, if turn K is unfinished, resuming runs no turn before K again (the fake provider's invocation log shows no repeats of completed turns) and starts at turn K
14. The resumed turn K reopens the recorded session (Claude Code: --resume <id>; OpenCode: --session <id>) and its prompt includes a short note saying it was cut off and should carry on
15. If reopening the session fails, only turn K is run in a new session on the kept files, and its prompt includes a note saying the earlier session could not be reopened
16. A run record created before this change (no session id) resumes at its unfinished turn on the kept files without error
17. Supplying a session id for such a legacy run makes the resumed turn reopen that session
18. At no point does resume run git reset --hard, git clean, git checkout -- . or any equivalent that discards uncommitted work (checked by inspecting the code and by the tests)
19. When resuming is unsafe (for example the recorded HEAD is not an ancestor of the current HEAD, or the records are inconsistent), the run stops with an explanatory message and changes no files
20. A cancelled run still cannot be resumed, as before
21. Existing review-independence, git-verification, hashing and attestation tests pass without changes to what they assert
22. Process-tree termination for stall or ceiling stops kills the entire tree on Windows (including through the cmd.exe shim), and on Linux and macOS, as covered by tests
23. npm run typecheck passes
24. The full test suite passes
25. The boundary scan passes
26. package.json has no new runtime dependencies

### Constraints
- TypeScript, following the repository's existing conventions and module layout (src/util, src/dispatch, src/osa, src/domain)
- Reuse src/util/exec.ts, the network-outage turn retry in src/dispatch/run-loop.ts, and the errored-build and build-resume modules
- Must work on Windows (process trees, the cmd.exe shim) and keep working on Linux and macOS
- No new runtime dependencies and no network calls
- Typecheck, the full test suite and the boundary scan must pass
- Tests use fake provider CLIs and short injected windows; no real provider calls and no real long waits in tests
- Do not run npm link, npm install -g or anything that changes the installed OSA
- A cancelled run stays final; review independence, git verification, hashing and attestation guarantees must not be weakened
- Never discard or reset away uncommitted work when resuming

### Research plan
- Topic: Liveness-based stall detection for long-running agent CLI subprocesses, and resuming at a specific turn by reopening a provider session
- Time range: last 2 years
- Items:
  1. claude-code-session-flags | Claude Code session id and resume flags | How do --session-id <uuid> and --resume <id> behave in the installed Claude Code CLI (in print/non-interactive mode), where is the session transcript (JSONL) written so its growth can be watched, and how does a failed resume show up? | modules: general-web, github-debug
  2. opencode-session-flags | OpenCode run --session behaviour and event stream | Does `opencode run --session <id>` create the session if it does not exist or continue it if it does, where is session/event storage on disk, and is there a streaming output mode that can serve as a sign of life? | modules: general-web, github-debug
  3. descendant-process-liveness | Detecting a running silent child process across platforms | Without new dependencies, how can we tell on Windows, Linux and macOS that a provider's process tree still has live descendants (for example a running test suite), so a silent long command is not treated as stalled? | modules: stackoverflow, general-web
  4. windows-tree-kill-cmd-shim | Killing process trees on Windows through the cmd.exe shim | What is the reliable way to kill a whole process tree started through cmd.exe on Windows (taskkill /T /F), and through process groups on POSIX, and how does src/util/exec.ts already do this? | modules: stackoverflow, github-debug
  5. fs-change-detection-cheap | Cheap repository change detection without fs.watch pitfalls | Is periodically polling mtimes/sizes or git status more reliable than fs.watch on Windows/macOS/Linux for spotting file changes and new commits in a working tree, and what does each cost? | modules: stackoverflow, general-web
  6. durable-record-write | Durable atomic writes of run records before spawn | What is the conventional Node.js pattern for durable atomic record writes (write temp, fsync, rename) on Windows and POSIX, and does the repository already have a helper for it? | modules: stackoverflow, general-web
  7. agent-resume-prior-art | Prior art for agent turn resume and idle timeouts | How do other agent orchestrators (for example aider, SWE-agent, OpenHands, claude-code wrappers) set up idle/inactivity timeouts and resume of an interrupted turn? | modules: github-debug, general-web
  8. node-child-process-timers | Node child_process and fake timers for testing watchdogs | How can a stall/ceiling watchdog around a child process be tested deterministically with short injected windows in the repository's test runner, without real long waits? | modules: stackoverflow, general-web
- Official docs to read:
  - Claude Code CLI
  - OpenCode CLI
  - Node.js child_process
  - Node.js fs
  - Git
  - Zod
  - TypeScript
  - Windows taskkill
- Academic searches:
  - (none)
- Prior-art searches:
  - claude code --resume session-id wrapper orchestrator
  - opencode run --session resume
  - inactivity timeout child process watchdog node
  - idle timeout agent subprocess file activity heartbeat
  - taskkill /T process tree node cross-platform kill

## Assumptions
- [risky] turnTimeoutMs will be read as a legacy alias for the hard ceiling when the new ceiling setting is not given. Its current schema maximum of 7,200,000 ms (2 hours) matches the new ceiling default, but an explicitly set turnTimeoutMs will act as the ceiling rather than the stall window.
- [risky] Active monitoring applies only to build-phase agent turns. Other stages keep their current timeout behaviour.
- [risky] A 'running silent command' is detected by seeing live descendant processes in the provider's process tree, checked with OS tools that need no new dependency (for example tasklist/wmic/PowerShell on Windows, ps on POSIX).
- [risky] Claude Code's session transcript location (under the user's Claude config projects directory) can be found from the session id and watched for growth. If it cannot be found, the other signals are used instead.
- [risky] 'Resuming cannot be done safely' includes: the recorded turn's base commit is no longer an ancestor of HEAD, the run records are missing or inconsistent, or the repository is locked by another run.
- [risky] The optional session id for a legacy run is supplied through a new CLI option on the existing resume command (for example --session-id).
- [risky] The resumed turn counts against the existing turn-retry and attestation records as the same turn (same turn index), not as a new turn.
- [safe] The new settings will sit next to turnTimeoutMs under providers in osa-config (for example stallWindowMs and turnCeilingMs) and use the existing zod validation style.
- [safe] File-change and new-commit signals will come from cheap periodic polling (git HEAD plus working-tree status or mtimes), not fs.watch, and will ignore OSA's own run-record directories.
- [safe] Providers other than Claude Code and OpenCode (if any are configured) have no confirmed session-reopen flag, so they use the fallback of a new session on the kept files.
- [safe] The session id is generated by OSA (a random UUID from Node's crypto) before the turn starts and written to the run's records using the repository's existing atomic record-writing approach.
- [safe] The 'cut off, carry on' note and the 'new session' note are short fixed texts added before the turn's original prompt.
- [safe] The monitor checks for signs of life at a fixed polling interval (for example once every few seconds, injectable in tests), not continuously.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Add two features to OSA's build phase in this repository: ACTIVE MONITORING instead of a fixed turn time limit, and CONTINUE EXACTLY WHERE IT STOPPED. Follow this repository's existing conventions and reuse what is already here (the process runner in src/util/exec.ts, the network-outage turn retry in src/dispatch/run-loop.ts, the errored-build and build-resume modules).
>
> Motivation, from a real run: a build turn that was still working was killed at the 30-minute turn limit. The earlier finished turn and the unfinished turn's files existed, but resuming would have redone the whole phase from its first turn.
>
> 1. Active monitoring
> - A build turn is stopped only when it shows no sign of life for a stall window (configurable, default 10 minutes), instead of at a fixed duration.
> - Signs of life include: process output, files changing in the repository, new commits, and the provider's own session log or event stream growing. Pick signals that really exist for each provider; Claude Code in its current output mode prints only at the end, so output alone is not enough for it.
> - A long command that is running and silent (for example a test suite that takes 15 minutes) must NOT be treated as stalled.
> - A hard ceiling stays as a backstop against a looping agent that always looks busy (configurable, default 2 hours).
> - The failure message says whether the turn stalled or hit the ceiling, and what the last sign of life was.
> - Existing configs that set turnTimeoutMs keep working; document what it now means.
>
> 2. Continue exactly where it stopped
> - Before a build turn starts, record the provider session id that will be used, durably, in the run's records (the installed Claude Code CLI accepts --session-id <uuid> and --resume <id>; the installed OpenCode CLI accepts --session <id>, which continues or creates it). Verify each flag against the installed CLI help; for a provider without such support, say so and use the fallback.
> - When a turn stops for any reason (stall, ceiling, provider failure, crash, server restart), keep the working tree and all commits.
> - Resuming restarts at the UNFINISHED TURN, not at the start of the phase. Turns that completed are not run again.
> - The unfinished turn reopens the same provider conversation with a short note telling it that it was cut off and to carry on. If the session cannot be reopened, run only that turn in a new session on the kept files, with a note saying so.
> - A run recorded before this change has no session id: it must still resume at the unfinished turn on the kept files, and the person may optionally supply a session id to reopen.
> - Never discard or reset away uncommitted work when resuming. If resuming cannot be done safely, stop and explain instead.
> - A cancelled run stays final, as today. Review independence, git verification, hashing and attestation guarantees must not be weakened.
>
> Constraints
> - Must work on Windows (process trees, the cmd.exe shim) and keep working on Linux and macOS.
> - No new runtime dependencies and no network calls; typecheck, the full test suite and the boundary scan must pass.
> - Tests use fake provider CLIs and short injected windows; no real provider calls and no real long waits in tests.
> - Do not run npm link, npm install -g or anything that changes the installed OSA.
