# Baby PRD -- Activity-based stall detection and exact-turn resume for coding-agent CLI build turns (Claude Code, OpenCode, Codex, Copilot, Antigravity) in a Node/TypeScript orchestrator

## TL;DR
- OSA's build phase will stop cutting off a working build step after a fixed 30 minutes. Instead it will watch for signs of activity and stop a step only after 10 quiet minutes, or after 2 hours in total as a safety limit.
- Before each build step starts, OSA will save which AI conversation that step uses. If the run stops for any reason, all files and saved changes are kept.
- Resuming will restart at the step that did not finish. Steps that already finished are skipped, and the AI picks up its old conversation with a note that it was cut off.
- You will know it works when the automated tests, using simulated AI tools and short timers, show stalled and over-limit steps reported correctly. They must also show a resume that continues only the unfinished step without losing any work.

## Scope
narrow

## Baby PRD

### Problem
OSA build turns are killed at a fixed turn time limit (default 30 minutes, turnTimeoutMs), even when they are still working. A real run lost an active turn this way. Resuming then redoes the whole build phase from its first turn, which wastes the completed turn and ignores the unfinished turn's files and the provider's conversation.

### Users / who it's for
People who run OSA one-shot builds with any supported provider CLI (Claude Code, OpenCode, Codex, Copilot, Antigravity), and the OSA maintainers who keep its resume, verification and attestation guarantees.

### In scope
- Replace the fixed build-turn duration limit with active monitoring. A build turn is stopped only after no sign of life for a stall window (configurable, default 10 minutes).
- Signs of life include process output, files changing in the repository, new commits, and growth of the provider's own session log or event stream. Use signals that really exist for each provider; for Claude Code, output alone is not enough because its current output mode prints only at the end.
- A long, silent command that is still running (for example a 15-minute test suite) is not treated as a stall.
- A hard ceiling stays as a backstop against a looping agent that always looks busy (configurable, default 2 hours).
- The failure message says whether the turn stalled or hit the ceiling, and what the last sign of life was.
- Existing configs that set turnTimeoutMs keep working, and the new meaning of turnTimeoutMs is documented.
- Before a build turn starts, durably record the provider session id it will use in the run's records. Claude Code: --session-id <uuid> and --resume <id>. OpenCode: --session <id>. Check each flag against the installed CLI help.
- For a provider without session-id support, say so and use the fallback (a new session on the kept files with a note).
- When a turn stops for any reason (stall, ceiling, provider failure, crash, server restart), keep the working tree and all commits.
- Resuming restarts at the unfinished turn, not at the start of the phase. Completed turns are not run again.
- The unfinished turn reopens the same provider conversation with a short note saying it was cut off and should carry on. If the session cannot be reopened, only that turn runs in a new session on the kept files, with a note saying so.
- Runs recorded before this change, which have no session id, still resume at the unfinished turn on the kept files. The person may optionally supply a session id to reopen.
- Never discard or reset away uncommitted work when resuming. If resuming cannot be done safely, stop and explain.
- Reuse src/util/exec.ts (process runner), the network-outage turn retry in src/dispatch/run-loop.ts, and the existing errored-build (src/osa/errored-build.ts) and build-resume (src/osa/build-resume.ts) modules.
- Tests use fake provider CLIs and short injected windows.

### Out of scope
- Changing the monitoring or timeouts of non-build phases (intake, research, spec, review), unless they share code paths that must keep their current behaviour.
- Making a cancelled run resumable. Cancelled runs stay final.
- Weakening review independence, git verification, hashing or attestation.
- New runtime dependencies, network calls, or real provider calls in tests.
- Running npm link, npm install -g, or anything else that changes the installed OSA.
- Adding session-resume support to providers whose installed CLI does not offer it (they use the fallback).

### Acceptance criteria
1. With a fake provider that stays silent and changes nothing for longer than an injected stall window, the build turn is stopped. The failure message contains the word 'stalled' and names the last sign of life and its time.
2. With a fake provider that prints nothing to stdout but keeps changing files in the repository at intervals shorter than the stall window, the turn is not stopped before the injected ceiling.
3. With a fake provider whose only activity is a growing session log or event-stream file, the turn is not stopped as stalled while that file keeps growing.
4. With a fake provider that makes a new commit within each stall window and no other activity, the turn is not stopped as stalled.
5. With a fake provider that starts a silent child process that runs longer than the stall window and then exits, the turn is not stopped as stalled and completes successfully.
6. With a fake provider that keeps producing activity past an injected hard ceiling, the turn is stopped. The failure message says it hit the ceiling and names the last sign of life.
7. With default config and no overrides, the effective stall window is 600000 ms and the hard ceiling is 7200000 ms.
8. A config file that sets providers.turnTimeoutMs still loads without a validation error, and the docs describe what turnTimeoutMs now controls.
9. Before a Claude Code build turn is spawned, the run's records on disk contain the session id for that turn, and the spawned command line includes --session-id with that id.
10. Before an OpenCode build turn is spawned, the run's records on disk contain the session id for that turn, and the spawned command line includes --session with that id.
11. For each provider adapter (claude-code, opencode, codex, copilot, antigravity), the code or docs say whether session reopen is supported, based on the installed CLI's help output. Unsupported providers take the fallback path in tests.
12. After a build is stopped at turn N of a phase (N > 1), resuming does not run turns 1..N-1 again. A fake-provider invocation log shows the first provider call on resume is turn N.
13. On resume of a Claude Code turn with a recorded session id, the fake CLI is called with --resume <recorded id>, and the prompt includes a note that the turn was cut off and should carry on.
14. When the fake provider rejects reopening the recorded session, only the unfinished turn runs in a new session, with a note saying the old session could not be reopened. Later turns then run normally.
15. A run record made in the pre-change format, with no session id, resumes at the unfinished turn on the kept files without error.
16. A resume given an operator-supplied session id for a pre-change run reopens that session for the unfinished turn.
17. After a stall, a ceiling stop, a provider failure, or a simulated crash or restart, every file and every commit made by the unfinished turn still exists after resume begins, and no git reset, git clean or checkout discards them.
18. When the working tree is in a state that cannot be resumed safely (for example a git operation is in progress, or HEAD is not a descendant of the recorded commits), resume stops with an explanatory message and changes nothing in the repository.
19. Resuming a cancelled run is still refused, as it is today.
20. The existing review-independence, git verification, hashing and attestation tests pass unchanged.
21. On Windows, stopping a turn kills the whole provider process tree, including processes started through the cmd.exe shim. A test or existing exec test checks this, and no orphaned fake-provider process remains.
22. The typecheck, the full test suite and the boundary scan all pass. package.json has no new runtime dependencies.
23. No test takes longer than the existing per-test timeouts because of real long waits. All stall and ceiling windows in tests are injected as short values.

### Constraints
- TypeScript; follow the repository's existing conventions, modules and patterns.
- Reuse src/util/exec.ts, the network-outage turn retry in src/dispatch/run-loop.ts, src/osa/errored-build.ts and src/osa/build-resume.ts.
- Must work on Windows (process trees, the cmd.exe shim) and keep working on Linux and macOS.
- No new runtime dependencies; no network calls.
- Typecheck, the full test suite and the boundary scan must pass.
- Tests use fake provider CLIs and short injected windows; no real provider calls and no real long waits.
- Do not run npm link, npm install -g or anything that changes the installed OSA.
- A cancelled run stays final; review independence, git verification, hashing and attestation must not be weakened.
- Existing configs that set turnTimeoutMs must keep working (the current schema allows 1000 to 7200000 ms, default 1800000).

### Research plan
- Topic: Activity-based stall detection and exact-turn resume for coding-agent CLI build turns (Claude Code, OpenCode, Codex, Copilot, Antigravity) in a Node/TypeScript orchestrator
- Time range: last 2 years
- Items:
  1. claude-code-session-flags | Claude Code session id, resume and session log location | How do --session-id <uuid> and --resume <id> behave in non-interactive (-p) mode, where does Claude Code write its per-session transcript (JSONL) so its growth can be watched, and what happens when a resume id is unknown? | modules: general-web, github-debug
  2. opencode-session-flags | OpenCode --session continue-or-create semantics and event/log files | Does `opencode run --session <id>` create the session if it is missing, what id format does it accept, and which on-disk storage or event output grows during a turn? | modules: general-web, github-debug
  3. other-provider-resume | Codex, Copilot and Antigravity CLI resume support | Do the Codex CLI, GitHub Copilot CLI and Antigravity CLI support starting with or resuming a caller-chosen session id non-interactively, and do they write session logs that can be watched for activity? | modules: general-web, github-debug
  4. node-process-tree-liveness | Detecting live descendant processes without new dependencies | How can a Node process list and check descendant processes of a spawned child on Windows (including the cmd.exe shim), Linux and macOS without npm dependencies, so a silent long-running command counts as alive? | modules: stackoverflow, general-web
  5. fs-activity-detection | Cheap cross-platform detection of repository file changes and new commits | What is the most reliable dependency-free way to detect repository file changes and new commits periodically (fs.watch recursive support per platform vs polling mtimes or git status/HEAD), and what are the Windows pitfalls? | modules: stackoverflow, general-web
  6. windows-tree-kill | Killing whole process trees on Windows via cmd.exe shims | What are the correct taskkill /T /F semantics and race conditions when killing a provider launched through a .cmd shim, and how does the existing exec.ts already handle this? | modules: stackoverflow, github-debug
  7. agent-watchdog-prior-art | Prior art for inactivity watchdogs and resume in agent orchestrators | How do existing coding-agent orchestrators detect stalls versus long-running work and resume interrupted agent sessions? | modules: general-web, github-debug
  8. git-safe-resume | Checking that a working tree is safe to resume | Which git states (merge/rebase in progress, detached HEAD, diverged history, index lock) should block a resume, and how can they be detected read-only? | modules: general-web, stackoverflow
- Official docs to read:
  - Claude Code CLI
  - OpenCode CLI
  - OpenAI Codex CLI
  - GitHub Copilot CLI
  - Antigravity CLI
  - Node.js child_process
  - Node.js fs (fs.watch / fs.stat)
  - Git (git status, git rev-parse, git merge-base)
  - Windows taskkill
  - TypeScript
  - Zod
  - Vitest
- Academic searches:
  - (none)
- Prior-art searches:
  - claude code --resume session-id orchestrator
  - opencode run --session resume automation
  - coding agent watchdog inactivity timeout process tree
  - node kill process tree windows taskkill without dependency
  - aider OR swe-agent resume interrupted session

## Assumptions
- [risky] Existing turnTimeoutMs is reinterpreted as the hard ceiling for build turns, so a config that sets it caps the turn at that value. Its default for build turns changes from 30 minutes to 2 hours, and a separate new setting holds the stall window.
- [risky] Active monitoring applies only to build-phase turns. Other phases keep the fixed turnTimeoutMs behaviour.
- [risky] A silent long-running command counts as alive when the provider's process tree still has running descendant processes other than the provider itself. This is found by a dependency-free process listing for each platform.
- [risky] Files under the run's own records directory, .git internals other than refs and HEAD, and dependency or build output folders are ignored as file-change signals, so OSA's own writes do not keep a stalled turn alive.
- [risky] The session id is stored in the existing run records and resume-state file (alongside src/osa/resume-state.ts data), written and synced before the provider process is spawned, as an optional field so older records still load.
- [risky] Codex, Copilot and Antigravity are treated as unsupported for caller-chosen session reopen unless their installed CLI help shows an equivalent flag. Those providers use the new-session fallback.
- [risky] The optional operator-supplied session id for pre-change runs is given as a new option on the existing resume command (for example --session-id <id>), and applies only to the unfinished turn.
- [risky] Conditions that make resume unsafe include: a git merge, rebase or cherry-pick in progress; a held index.lock; HEAD no longer containing the recorded commits of completed turns; or a missing working tree. In these cases OSA stops with an explanation and does not modify anything.
- [risky] The cut-off note added to the resumed or fallback prompt is a short fixed text appended to the existing turn prompt, not a rewritten prompt.
- [risky] Stall and ceiling stops are classified with the existing failure-kind module as new resumable failure kinds, separate from network-outage retries. They are not retried automatically within the same run.
- [safe] The new settings live next to turnTimeoutMs in the providers section of the OSA config, with camelCase names such as turnStallMs and turnCeilingMs, validated with the existing Zod schema.
- [safe] Activity checks poll at a short interval (a few seconds, injectable in tests) rather than relying only on recursive fs.watch, because fs.watch behaves differently on each platform.
- [safe] OSA generates a fresh random UUID per build turn with Node's built-in crypto.randomUUID, and passes it to providers that accept a caller-chosen id.
- [safe] A turn counts as completed only if the existing records mark it finished. Any turn that started without a completion record is the unfinished turn to restart.
- [safe] Documentation updates go into the repository's existing config and README docs, not a new document.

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
