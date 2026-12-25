# Baby PRD -- Adding a terminal CLI (harnessify) over an existing one-shot agent build flow, with live watch, status, resume, cancel, desktop notification without new dependencies, and provider opt-in warnings

## TL;DR
- You get a second command, harnessify, that runs the same one-shot build flow as osa from a plain terminal, with no AI coding assistant in between.
- Harnessify can follow a run live, show a short status, resume or cancel a run, and optionally pop a desktop notification when a run ends.
- At the start of each run it lists the providers, models and seats it will use, and warns clearly when kiro-cli is in the plan.
- You will know it works when the new commands pass automated tests that use fake providers and fake run logs, and the existing osa command still behaves as before.

## Scope
narrow

## Baby PRD

### Problem
Running OSA today needs an AI coding assistant or a long manual process to watch, check, resume or stop a run. The person wants to drive the whole one-shot flow from a terminal, with clear feedback and control, without any assistant in between.

### Users / who it's for
A developer who runs OSA from a terminal on their own machine and wants to start, watch, resume and stop one-shot builds without an AI coding assistant.

### In scope
- A harnessify bin name added next to the existing osa bin, running the same flow as osa and accepting the same flags.
- harnessify watch <run-id> that follows the run's existing event log and progress files live, ends with one DONE or FAILED line giving the result, the verification outcome (tests, typecheck, review verdict) and the run folder, and exits 0 on success and non-zero on failure.
- harnessify status <run-id> that prints a short human summary from the same files.
- --json output option on watch and status.
- An optional desktop notification when a watched or foreground run ends, off by default, enabled by a flag or a config setting, with no new npm dependency.
- harnessify resume <run-id> and harnessify cancel <run-id> that reuse the existing resume and cancel behaviour.
- A start-of-run summary of providers, models and seats, with a clear warning when a provider is opt-in or has a known caveat.
- A visible note, whenever kiro-cli is in the plan, that Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, so the person should confirm Kiro's terms before relying on it.
- Automated tests for all of the above using fake providers and fake event logs.

### Out of scope
- An interactive chat or TUI session mode.
- A new agent loop.
- A web dashboard.
- Publishing to npm.
- Any change to the build-swarm work.
- Any change to the Kiro adapter (src/adapters/kiro-cli.ts).
- Any change to kiro-cli's place in the automatic provider list; the requirement is a warning only.
- Rewriting the pipeline, and any change to sequential or MCP behaviour.
- Any new npm dependency.

### Acceptance criteria
1. Running harnessify with the same arguments as osa starts the same pipeline and writes a run folder with the same file layout, confirmed by an automated test that compares the two.
2. package.json bin contains both osa and harnessify, and both point to dist/cli/main.js.
3. The existing osa command accepts its current flags and the existing test suite passes without edits to its expectations.
4. On a fake completed run, harnessify watch exits with code 0 and its last line starts with DONE and includes the verification results and the run folder path.
5. On a fake failed run, harnessify watch exits with a non-zero code and its last line starts with FAILED.
6. While a fake run is in progress, harnessify watch prints each new event within a few seconds of it being appended to the fake event log, confirmed by an automated test.
7. harnessify status <run-id> prints a short summary and exits 0 for a known run.
8. harnessify status <run-id> --json and harnessify watch <run-id> --json print output that JSON.parse accepts as a single object with no extra text.
9. For an unknown run id, watch and status print an error and exit non-zero.
10. With no notification flag and no config setting, the notifier is never called in the automated test of a fake foreground run.
11. With the notification flag or config setting enabled, the notifier is called exactly once when a fake run ends, confirmed by an automated test using an injected fake notifier.
12. No npm package is added: git diff of package.json shows no new entries under dependencies or devDependencies.
13. harnessify resume <run-id> calls the existing resume behaviour with that run id, confirmed by an automated test with a fake resume.
14. harnessify cancel <run-id> calls the existing cancel behaviour, and a fake running run is reported as cancelled by harnessify status afterwards.
15. The start-of-run output lists every provider, model and seat in the plan before the first provider call, confirmed by an automated test with fake providers.
16. When kiro-cli is in the plan, the start-of-run output contains the opt-in status and the Kiro terms note; when kiro-cli is not in the plan, that note does not appear.
17. git diff against main shows no change to src/adapters/kiro-cli.ts.
18. git diff against main shows no change to the automatic provider list membership of kiro-cli.
19. Existing sequential and MCP tests pass unchanged, and git diff shows no change to MCP server files.
20. git diff against main shows no changes outside the declared paths.
21. npm run typecheck exits 0 and npm test exits 0.
22. The new automated tests run without any real provider binary or network call, confirmed by the test setup injecting fake providers and fake event logs.

### Constraints
- Node.js 22 or newer, TypeScript, the existing node:test runner.
- No new npm dependencies; desktop notifications use what the operating system already provides.
- Primary platform is Windows 11, with macOS and Linux paths kept working.
- kiro-cli adapter must not change; only a visible warning is added.
- Harnessify reads existing run files and never rewrites run history.
- No interactive session mode and no network calls in tests.

### Research plan
- Topic: Adding a terminal CLI (harnessify) over an existing one-shot agent build flow, with live watch, status, resume, cancel, desktop notification without new dependencies, and provider opt-in warnings
- Time range: last 3 years
- Items:
  1. desktop-notify-without-deps | Desktop notifications from Node without npm dependencies | What built-in OS commands show a desktop notification on Windows (PowerShell), macOS (osascript) and Linux (notify-send), and how to call them safely from Node child_process with no shell injection? | modules: general-web, stackoverflow
  2. follow-growing-jsonl | Following a growing event log in Node without dependencies | What is the reliable way to tail an append-only JSONL file from Node using fs.watch versus polling, including partial-line handling and Windows behaviour? | modules: general-web, stackoverflow
  3. node-arg-parsing | Node built-in argument parsing for a second bin name | How does node util.parseArgs handle shared flags across subcommands, and how should one entry file serve two bin names without changing osa? | modules: general-web
  4. cancel-running-process-windows | Stopping a child process tree on Windows and POSIX from Node | How do process.kill, taskkill /T and process groups behave for cancelling a running build, and how is a cancelled run reported? | modules: github-debug, stackoverflow
  5. kiro-terms-third-party | Kiro terms on third-party automation harnesses | What does Kiro's pricing and terms text say about third-party automation harnesses routing requests outside its native interfaces, and what exact wording should the note quote? | modules: general-web
  6. node-test-fakes | Testing CLI flows with fake providers and fake event logs in node:test | What node:test patterns inject fake providers, fake notifiers and temp run folders without touching real binaries? | modules: general-web, github-debug
- Official docs to read:
  - Node.js
  - TypeScript
  - Node.js test runner (node:test)
  - PowerShell
  - Kiro CLI
  - Kiro pricing page
- Academic searches:
  - (none)
- Prior-art searches:
  - node cli tail jsonl event log watch command no dependencies
  - node desktop notification without dependencies powershell osascript notify-send

## Assumptions
- [risky] Desktop notifications use the operating system's own tools (PowerShell on Windows, osascript on macOS, notify-send on Linux) through child_process, with arguments passed without shell interpolation.
- [risky] Adding a notification key to the existing config file is the only change to config data handling.
- [risky] The DONE or FAILED result is read from the run's existing final state record; if no final state exists yet, watch keeps waiting, and a run marked failed or cancelled is reported as FAILED.
- [risky] resume and cancel call the existing functions in src/cli/run.ts or its neighbours, and cancel stops the running build process using the existing mechanism on each operating system.
- [risky] The Kiro pricing page is named in the prompt but no link was given, so it was not opened and no URL was guessed; the note quotes the wording exactly as the person stated it, and that wording is not verified.
- [risky] kiro-cli is treated as opt-in with a caveat, based on the person's statement, even if the registry metadata does not yet say so.
- [safe] harnessify is the same program as osa, added as a second bin entry that points to the same built entry file.
- [safe] harnessify accepts exactly the flags osa accepts today; no flag is added or renamed.
- [safe] Notifications are enabled by a --notify flag or a notification key in the existing OSA config file, and are off by default.
- [safe] watch polls the event log at a short fixed interval instead of relying on fs.watch.
- [safe] Verification details (tests, typecheck, review verdict) are read from artifacts the run already writes; a check with no recorded result is shown as not recorded.
- [safe] watch and status only read run files and never write to the run folder.
- [safe] The start-of-run summary reads providers, models and seats from the existing provider registry and config, and prints warnings to the terminal.
- [safe] Exit code 0 means success and 1 means failure, cancelled or unknown run.
- [safe] Tests run entirely in temporary folders with fake providers, fake notifiers and fake event logs, and make no network calls.
- [safe] The build-swarm modules are not touched by this work.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Add a Harnessify command-line interface to this repository (OSA), as a thin, well-tested layer over the existing one-shot flow (plan, lock, research, spec, one confirmation, build). Harnessify is the product name for the enhanced OSA. The goal is that a person can run the whole flow from a terminal with no AI coding assistant in between, with clear feedback and control. Requirements: (1) a `harnessify` command, added as a second bin name next to the existing `osa` bin, that runs the same flow as `osa "<what you want built>"` and accepts the same flags, so the existing osa command keeps working unchanged. (2) `harnessify watch <run-id>` and `harnessify status <run-id>` that read the run's existing event log and progress files and print a short human summary; `watch` follows the run live and ends with one clear DONE or FAILED line giving the result, what was verified (tests, typecheck, review verdict) and the run folder, and exits with code 0 on success and a non-zero code on failure; both accept --json. (3) An optional desktop notification when a watched or foreground run ends (off by default, enabled by a flag or a config setting), implemented without adding any new npm dependency. (4) `harnessify resume <run-id>` and `harnessify cancel <run-id>` that use the existing resume and cancel behaviour, so a run started from the terminal can be resumed or stopped from the terminal. (5) At the start of every run, print a short summary of the providers, models and seats that will be used, and warn clearly if a provider is opt-in or has a known caveat. (6) The kiro-cli provider ALREADY EXISTS in this repository (src/adapters/kiro-cli.ts, commit 6902197); do not build or change it. Harnessify only has to show its opt-in status and a visible note, whenever kiro-cli is in the plan, that Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, so the person should confirm Kiro's terms before relying on it. Note that kiro-cli is currently in the automatic provider list; the requirement is that Harnessify warns about it, not that selection changes. Keep the scope small and deliberate: reuse existing modules, do not rewrite the pipeline, add no new dependencies, keep the sequential and MCP behaviour unchanged, and cover everything with automated tests using fake providers and fake event logs. Out of scope: an interactive chat or TUI session mode, a new agent loop, a web dashboard, publishing to npm, any change to the build-swarm work, and any change to the Kiro adapter.
