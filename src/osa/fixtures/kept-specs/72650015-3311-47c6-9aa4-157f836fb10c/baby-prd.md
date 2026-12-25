# Baby PRD -- Adding a thin Node.js/TypeScript CLI layer (second bin, watch/status/resume/cancel subcommands, dependency-free desktop notifications, provider summary) over the existing OSA pipeline

## TL;DR
- Adds a 'harnessify' terminal command that runs the same plan, lock, research, spec, confirm and build flow as the existing 'osa' command, with the same options.
- New commands let you follow a run live (watch), check on it (status), pick it back up (resume) or stop it (cancel), all from the terminal.
- Every run starts with a short list of which AI providers and models will be used, plus a clear warning when Kiro is included about checking Kiro's terms.
- An optional desktop pop-up can tell you when a run finishes. It is off unless you turn it on.
- You will know it works when watch ends with one DONE or FAILED line and the right exit code, and the automated tests pass using fake providers and fake run logs.

## Scope
narrow

## Baby PRD

### Problem
Today the OSA one-shot flow is driven through the osa command or an AI coding assistant. A person cannot easily follow, inspect, resume or stop a run from a plain terminal, get a clear final result line with an exit code, or see up front which providers, models and seats a run will use and what caveats apply to them (in particular Kiro's terms on third-party automation harnesses).

### Users / who it's for
Developers and operators who want to run the OSA/Harnessify one-shot flow directly from a terminal or a script, with no AI coding assistant in between.

### In scope
- A `harnessify` bin added as a second bin name next to the existing `osa` bin in package.json, running the same flow as `osa "<what you want built>"` and accepting the same flags
- The existing `osa` command keeps working unchanged
- `harnessify watch <run-id>`: reads the run's existing event log and progress files, follows the run live, prints a short human summary, and ends with one clear DONE or FAILED line giving the result, what was verified (tests, typecheck, review verdict) and the run folder; exits 0 on success and non-zero on failure
- `harnessify status <run-id>`: reads the run's existing event log and progress files and prints a short human summary
- Both watch and status accept --json
- An optional desktop notification when a watched or foreground run ends, off by default, enabled by a flag or a config setting, implemented without adding any new npm dependency
- `harnessify resume <run-id>` using the existing resume behaviour
- `harnessify cancel <run-id>` using the existing cancel behaviour
- At the start of every run, a short summary of the providers, models and seats that will be used, with a clear warning if a provider is opt-in or has a known caveat
- Whenever kiro-cli is in the plan, show its opt-in status and a visible note that Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, so the person should confirm Kiro's terms before relying on it
- Automated tests covering everything, using fake providers and fake event logs

### Out of scope
- An interactive chat or TUI session mode
- A new agent loop
- A web dashboard
- Publishing to npm
- Any change to the build-swarm work
- Any change to the Kiro adapter (src/adapters/kiro-cli.ts)
- Building or changing the kiro-cli provider
- Changing provider selection, including removing kiro-cli from the automatic provider list
- Rewriting the pipeline
- Changing the sequential or MCP behaviour
- Adding any new dependency

### Acceptance criteria
1. package.json `bin` contains both an `osa` entry and a `harnessify` entry, and the `osa` entry's target is unchanged from before the change
2. Running `harnessify "<goal>"` with a fake provider produces the same sequence of pipeline stages (plan, lock, research, spec, one confirmation, build) and the same run files as `osa "<goal>"` with the same flags, verified by an automated test
3. Every flag accepted by `osa` is accepted by `harnessify` with the same meaning, verified by a test that iterates the shared flag definitions
4. The existing osa test suite passes with no test modified or deleted
5. `harnessify status <run-id>` on a fake completed run folder prints a human summary containing the run id, current or final stage, and result, and exits 0
6. `harnessify status <run-id> --json` prints a single valid JSON object to stdout that parses with JSON.parse
7. `harnessify watch <run-id>` on a fake run whose event log is appended to during the test prints new progress as it is appended and terminates on its own when the run ends
8. When the fake run succeeds, the last line printed by watch starts with `DONE` and contains the result, the tests, typecheck and review verdict, and the run folder path, and the process exits with code 0
9. When the fake run fails, the last line printed by watch starts with `FAILED` and contains the result, what was verified, and the run folder path, and the process exits with a non-zero code
10. `harnessify watch <run-id> --json` prints valid JSON and uses the same exit code rules as human mode
11. watch and status on an unknown run id print an error naming the run id and exit with a non-zero code
12. With notifications not enabled, no desktop notification command is invoked when a watched or foreground run ends, verified with a stubbed notifier
13. With notifications enabled by flag, and separately by config setting, exactly one notification is sent when a watched or foreground run ends, verified with a stubbed notifier
14. package.json dependencies and devDependencies are identical before and after the change, and the lockfile has no added packages
15. A failure of the desktop notification command does not change the run's exit code or the DONE/FAILED line
16. `harnessify resume <run-id>` calls the existing resume function with that run id, verified by a test
17. `harnessify cancel <run-id>` calls the existing cancel function with that run id, and a fake running run is reported as cancelled afterwards
18. At the start of every run, before the first provider call, a summary listing each provider, model and seat in the plan is printed
19. When the plan contains an opt-in provider or a provider with a known caveat, the start-of-run summary includes a warning line naming that provider
20. When kiro-cli is in the plan, the output shows kiro-cli's opt-in status and the note that Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, and that the person should confirm Kiro's terms before relying on it
21. When kiro-cli is not in the plan, the Kiro note is not printed
22. `git diff` against the base commit shows no changes to src/adapters/kiro-cli.ts, the provider registry's automatic provider list, the build-swarm code, or the MCP entry code
23. All new tests run offline with fake providers and fake event logs and pass under the repository's existing test command
24. The repository's existing typecheck command passes

### Constraints
- Thin layer over the existing one-shot flow; reuse existing modules; do not rewrite the pipeline
- Add no new dependencies (npm or otherwise), including for desktop notifications
- Keep the existing osa command working unchanged
- Keep the sequential and MCP behaviour unchanged
- Do not build or change the kiro-cli provider (src/adapters/kiro-cli.ts, commit 6902197)
- Do not change provider selection; kiro-cli stays in the automatic provider list
- Harnessify reads existing run files and never rewrites run history
- Use the existing resume and cancel behaviour
- Desktop notification off by default, enabled by a flag or a config setting
- watch and status accept --json
- Cover everything with automated tests using fake providers and fake event logs
- Existing TypeScript/Node stack and test runner of the repository

### Research plan
- Topic: Adding a thin Node.js/TypeScript CLI layer (second bin, watch/status/resume/cancel subcommands, dependency-free desktop notifications, provider summary) over the existing OSA pipeline
- Time range: last 3 years
- Items:
  1. existing-run-files-and-flow | Existing OSA run files, event log and entry point | Which files does the existing pipeline write per run (event log, progress, final state, verification results), what are their exact names and formats, and how does the osa bin parse flags and dispatch the flow? | modules: general-web
  2. existing-resume-cancel | Existing resume and cancel mechanisms | What functions implement resume and cancel today, what do they need as input, and how does cancel stop a running build on each operating system? | modules: general-web
  3. npm-multiple-bins | Declaring two bin names for one package | How do you declare a second bin name in package.json that shares or wraps the existing entry, and how does the shebang/ESM setup affect this? | modules: general-web, stackoverflow
  4. follow-append-only-log | Following an append-only log file live in Node | What is a reliable way, without dependencies, to tail an append-only JSONL event log in Node (fs.watch vs polling, partial lines, file not yet created) and detect the terminal event? | modules: general-web, stackoverflow, github-debug
  5. dependency-free-desktop-notify | Desktop notifications without npm dependencies | Which built-in OS commands send a desktop notification on macOS (osascript), Linux (notify-send) and Windows (PowerShell toast), how should arguments be escaped safely, and how should a missing command fail quietly? | modules: general-web, stackoverflow
  6. cli-exit-codes-json-output | CLI exit codes and --json conventions | What are the conventions for exit codes on success, failure, unknown run id and cancellation, and for keeping --json output on stdout as one parseable object while human messages go to stderr? | modules: general-web
  7. kiro-terms | Kiro pricing and terms on third-party harnesses | What does Kiro's official pricing/terms page say about third-party automation harnesses, so the note can be checked against it (the note text itself stays as the person stated)? | modules: general-web
  8. cli-testing-fakes | Testing CLIs with fake providers and fake event logs | How do you test subcommands in-process, with exit codes, stdout/stderr capture, a growing fake event log, and a stubbed notifier, using the repository's existing test runner? | modules: general-web, github-debug
- Official docs to read:
  - Node.js (child_process, fs, fs.watch, process.exitCode, util.parseArgs)
  - npm package.json bin field
  - TypeScript
  - Kiro CLI
  - Kiro pricing and terms
  - macOS osascript display notification
  - libnotify notify-send
  - Windows PowerShell toast notifications
  - OSA existing modules (src/cli/run.ts, src/adapters/kiro-cli.ts, provider registry)
- Academic searches:
  - (none)
- Prior-art searches:
  - node cli tail jsonl event log watch exit code
  - node desktop notification without dependency osascript notify-send powershell
  - package.json multiple bin aliases same entry typescript cli
  - cli watch status resume cancel subcommands run id node

## Assumptions
- [risky] The existing osa bin and the harnessify bin share one entry file. The first argument decides routing: watch, status, resume or cancel go to harnessify subcommands, and anything else runs the existing osa flow unchanged. A one-word goal that is exactly one of those verbs is therefore not treated as a goal.
- [risky] Harnessify subcommands are also reachable through the osa bin as a side effect of the shared entry. This does not change any existing osa behaviour.
- [risky] The run files watch and status read (event log, progress, final state, verification artifacts) are the ones the existing pipeline already writes, under their existing names. The exact names are taken from the existing writer code.
- [risky] A run id is resolved to a run folder the same way the existing resume logic does, under the repository's existing runs directory.
- [risky] watch --json prints one JSON object after the run ends and does not stream events. Live streaming is human-mode only.
- [risky] --notify is the one new flag. It goes into the shared run option set so both bins accept it, and existing flags keep their names and meanings. A matching config setting (e.g. notify: true) in the existing config file also enables it.
- [risky] Desktop notifications use built-in OS commands (osascript on macOS, notify-send on Linux, PowerShell on Windows) via child_process with argument arrays, not a shell string. If the command is missing or fails, a short note goes to stderr and the exit code is not affected.
- [risky] resume and cancel call the existing functions in src/cli/run.ts or its neighbours. cancel stops the running build process using the existing mechanism on each operating system, and any cancel marker is a new file in the run folder. Existing run files are never modified.
- [risky] The start-of-run summary and the Kiro terms note go to stderr on every run, including osa runs, because the shared entry cannot tell the two bins apart. stdout is not changed, so existing scripted osa output stays the same.
- [risky] The summary is built from the provider plan the pipeline will actually use, and it is printed before the first provider call.
- [risky] kiro-cli's opt-in status and terms note come from a harnessify-side table (src/cli/harnessify/provider-notes.ts). The adapter, the registry and the automatic provider list are not changed. kiro-cli is shown as opt-in based on the person's statement, even if registry metadata does not say so.
- [risky] The Kiro pricing page was named without a link, so it was not opened and no URL was guessed. The note uses the person's wording, which has not been checked against the page.
- [risky] The repository files could not be inspected during intake, so the paths in declaredPaths are best guesses based on the paths the person named and conventions recorded by earlier runs.
- [safe] The repository is TypeScript on Node.js with an existing test runner and typecheck command, and the new code and tests follow those.
- [safe] status prints a snapshot and exits 0 if the run exists, whatever the run's state. Only watch uses success/failure exit codes. An unknown run id exits non-zero.
- [safe] watch exits with code 1 on FAILED, 2 on an unknown run id or unreadable files, and 130 if the person interrupts watch. Interrupting watch does not cancel the run.
- [safe] watch on a run that has already finished prints the summary and the DONE/FAILED line immediately, then exits with the matching code.
- [safe] A cancelled run is reported by watch as FAILED (cancelled) with a non-zero exit code.
- [safe] Live following uses polling of the event log with Node built-ins, tolerating partial lines and a log that does not exist yet.
- [safe] Tests run in-process with fake providers, fake event-log fixtures and a stubbed notifier, so no network access or real desktop notification happens in tests.
- [safe] A short usage section for harnessify is added to the README or docs.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Add a Harnessify command-line interface to this repository (OSA), as a thin, well-tested layer over the existing one-shot flow (plan, lock, research, spec, one confirmation, build). Harnessify is the product name for the enhanced OSA. The goal is that a person can run the whole flow from a terminal with no AI coding assistant in between, with clear feedback and control. Requirements: (1) a `harnessify` command, added as a second bin name next to the existing `osa` bin, that runs the same flow as `osa "<what you want built>"` and accepts the same flags, so the existing osa command keeps working unchanged. (2) `harnessify watch <run-id>` and `harnessify status <run-id>` that read the run's existing event log and progress files and print a short human summary; `watch` follows the run live and ends with one clear DONE or FAILED line giving the result, what was verified (tests, typecheck, review verdict) and the run folder, and exits with code 0 on success and a non-zero code on failure; both accept --json. (3) An optional desktop notification when a watched or foreground run ends (off by default, enabled by a flag or a config setting), implemented without adding any new npm dependency. (4) `harnessify resume <run-id>` and `harnessify cancel <run-id>` that use the existing resume and cancel behaviour, so a run started from the terminal can be resumed or stopped from the terminal. (5) At the start of every run, print a short summary of the providers, models and seats that will be used, and warn clearly if a provider is opt-in or has a known caveat. (6) The kiro-cli provider ALREADY EXISTS in this repository (src/adapters/kiro-cli.ts, commit 6902197); do not build or change it. Harnessify only has to show its opt-in status and a visible note, whenever kiro-cli is in the plan, that Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, so the person should confirm Kiro's terms before relying on it. Note that kiro-cli is currently in the automatic provider list; the requirement is that Harnessify warns about it, not that selection changes. Keep the scope small and deliberate: reuse existing modules, do not rewrite the pipeline, add no new dependencies, keep the sequential and MCP behaviour unchanged, and cover everything with automated tests using fake providers and fake event logs. Out of scope: an interactive chat or TUI session mode, a new agent loop, a web dashboard, publishing to npm, any change to the build-swarm work, and any change to the Kiro adapter.
