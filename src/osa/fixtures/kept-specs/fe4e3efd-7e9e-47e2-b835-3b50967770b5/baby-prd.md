# Baby PRD -- Terminal front end for OSA (Harnessify): bin names, following run logs, OS desktop notifications, process cancel, and Kiro terms

## TL;DR
- Harnessify is a new terminal command that runs the whole OSA flow (plan, lock, research, spec, one confirmation, build) with no AI coding assistant in between.
- From the terminal you can start a run, watch it live, check its status, resume it, or cancel it.
- Each run first shows which providers, models and seats it will use, and warns clearly when one is opt-in or has a known caveat, such as kiro-cli's terms.
- An optional desktop pop-up can announce when a run ends; it is off unless you turn it on.
- You will know it works when watch ends with one clear DONE or FAILED line and the automated tests pass offline.

## Scope
narrow

## Baby PRD

### Problem
People want to run OSA's whole one-shot flow from a plain terminal, with clear progress, a clear final result, and terminal control to resume or stop a run, without an AI coding assistant in between.

### Users / who it's for
Developers who run OSA on their own machine and want to drive the full flow from a terminal.

### In scope
- Add a second bin name `harnessify` next to the existing `osa` bin. It runs the same flow as `osa "<what you want built>"` and accepts the same flags.
- The existing `osa` command keeps working unchanged.
- `harnessify watch <run-id>` follows a run live from its existing event log and progress files and ends with one clear DONE or FAILED line giving the result, what was verified (tests, typecheck, review verdict) and the run folder. It exits 0 on success and non-zero on failure.
- `harnessify status <run-id>` prints a short human-readable summary read from the same existing files.
- `watch` and `status` both accept `--json`.
- An optional desktop notification when a watched or foreground run ends. It is off by default, enabled by a flag or a config setting, and implemented without adding any npm dependency.
- `harnessify resume <run-id>` and `harnessify cancel <run-id>` use the existing resume and cancel behaviour, so a run started from the terminal can be resumed or stopped from the terminal.
- At the start of every run, print a short summary of the providers, models and seats that will be used, and warn clearly if a provider is opt-in or has a known caveat.
- Whenever kiro-cli is in the plan, show its opt-in status and this visible note: Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, so the person should confirm Kiro's terms before relying on it.
- kiro-cli is currently in the automatic provider list. Harnessify warns about it, but provider selection does not change.
- Cover everything with automated tests that use fake providers and fake event logs.
- Reuse existing modules. Do not rewrite the pipeline. Keep sequential and MCP behaviour unchanged.

### Out of scope
- An interactive chat or TUI session mode.
- A new agent loop.
- A web dashboard.
- Publishing to npm.
- Any change to the build-swarm work.
- Any change to the kiro-cli adapter (src/adapters/kiro-cli.ts), its registry entry, or the automatic provider list.
- Any new npm dependency.
- Any change to sequential or MCP behaviour.
- Rewriting the pipeline.

### Acceptance criteria
1. package.json declares two bin names, `osa` and `harnessify`, and both point to the same entry file.
2. Running `harnessify "<goal>"` with each existing flag makes the same pipeline call as `osa "<goal>"` with that flag, verified by a test with a fake provider.
3. The existing osa test suite passes without edits to its test files.
4. Running `osa "<goal>"` with a fake provider writes the same stdout as before the change.
5. `harnessify watch <run-id>` on a fake event log that ends in success prints one final line starting with DONE that names the result, the tests, typecheck and review verdicts, and the run folder, and exits with code 0.
6. `harnessify watch <run-id>` on a fake event log that ends in failure prints one final line starting with FAILED and exits with a non-zero code.
7. `harnessify watch <run-id> --json` on a finished fake run prints stdout that JSON.parse accepts as a single object, with no other text on stdout.
8. `harnessify watch <run-id>` on a run still in progress prints each new event line as it is appended to the fake event log, and does not exit until the run ends.
9. `harnessify status <run-id>` on a fake in-progress run prints a summary and exits 0, and its `--json` output parses as a single JSON object.
10. `harnessify watch`, `status`, `resume` and `cancel` with an unknown run id print an error and exit with a non-zero code.
11. Running `watch` and `status` leaves every file in the run folder byte-identical before and after, checked by hash in a test.
12. With no `--notify` flag and no config setting, a fake run that ends calls the notifier zero times.
13. With `--notify`, or with the config setting enabled, a fake run that ends calls the notifier exactly once, and the message contains the final result.
14. If the notification command fails, the run's exit code and final line are unchanged.
15. The dependencies and devDependencies sections of package.json are identical before and after the change.
16. `harnessify resume <run-id>` calls the existing resume function with that run id, verified by a test with a fake.
17. `harnessify cancel <run-id>` on a fake running process sends the existing cancel signal to that process, and no existing run file changes, checked by hash.
18. Before any build starts, stderr shows a line for each provider, model and seat in the plan, verified by a test with fake providers.
19. When the plan includes kiro-cli, stderr contains the opt-in status and the Kiro note text. When the plan does not include kiro-cli, the note does not appear. A test checks both cases.
20. src/adapters/kiro-cli.ts and the provider registry are byte-identical before and after the change.
21. kiro-cli is still in the automatic provider list after the change, verified by a test.
22. The full test suite passes with network access disabled and uses only fake providers and fake event logs.
23. The sequential and MCP run paths pass their existing tests without edits.

### Constraints
- TypeScript on Node.js, using the repository's existing build and test setup.
- No new npm dependency. Desktop notifications use the operating system's built-in commands.
- Harnessify reads existing run files and never rewrites run history.
- Windows is the primary platform. macOS and Linux notification and cancel paths are best effort and tested with fake commands only.
- The kiro-cli adapter, its registry entry and the automatic provider list are not changed.
- Tests run offline with fake providers and fake event logs.

### Research plan
- Topic: Terminal front end for OSA (Harnessify): bin names, following run logs, OS desktop notifications, process cancel, and Kiro terms
- Time range: last 3 years
- Items:
  1. osa-run-files | Existing OSA run files and commands | Which files does the existing pipeline write for a run (event log, progress and final-state record, verification artifacts), what fields do they hold, and how do the existing resume and cancel functions work? | modules: github-debug
  2. node-bin-names | Two bin names in one npm package | How does the package.json bin field declare two command names that point to one entry file, and how does that behave when installed on Windows? | modules: general-web, stackoverflow
  3. windows-notification | Desktop notification on Windows without npm packages | Which built-in PowerShell or Windows command shows a notification, and what are its quoting and failure modes when called from Node.js? | modules: general-web, stackoverflow
  4. posix-notification | Desktop notification on macOS and Linux | Which built-in commands (osascript on macOS, notify-send on Linux) show a notification, and what are their escaping rules and failure modes? | modules: general-web
  5. process-cancel | Stopping a child process on Windows and POSIX | How are Node.js child processes stopped reliably on Windows (taskkill with its process tree) and on POSIX (signals), and how can a test verify this with a fake process? | modules: general-web, stackoverflow, github-debug
  6. follow-append-log | Following an append-only log without dependencies | How can Node.js follow a growing file reliably on Windows and POSIX (polling versus fs.watch), and how is a partial last line handled? | modules: general-web, stackoverflow, github-debug
  7. kiro-terms | Kiro terms for third-party harnesses | What do Kiro's official pricing and terms pages say about third-party automation harnesses and about routing requests outside Kiro's native interfaces, and does that confirm the person's statement? | modules: general-web
- Official docs to read:
  - Node.js
  - TypeScript
  - npm
  - PowerShell
  - taskkill
  - osascript
  - notify-send
  - kiro-cli
  - Kiro
- Academic searches:
  - (none)
- Prior-art searches:
  - node cli desktop notification without npm dependency
  - node child_process kill process tree windows taskkill
  - node cli follow log file watch status tail

## Assumptions
- [risky] One entry file serves both bins. The first argument decides routing: watch, status, resume and cancel are handled by harnessify, and anything else runs the existing osa path unchanged. A one-word goal that exactly matches one of those four words is routed to the verb, so the osa behaviour for that goal changes; all other goals are unaffected.
- [risky] The only new flag is --notify, added to the shared option set so both bins accept it. Existing flags keep their names and meanings.
- [risky] The start-of-run provider summary and the Kiro note are written to stderr on every run, including osa runs, because the shared entry cannot tell the two bins apart. stdout is not changed.
- [risky] Desktop notifications call the operating system's built-in command (PowerShell on Windows, osascript on macOS, notify-send on Linux). A notification failure is logged as a warning and never changes the run's result or exit code.
- [risky] The notification setting is a config key named notify, default off, read through the existing config loader. The --notify flag turns it on for a single run.
- [risky] Run files are read by the names the existing pipeline already writes (event log, progress and final-state record, verification artifacts). Logical names used in planning notes are placeholders and are bound to real names by reading the existing writer.
- [risky] kiro-cli is treated as opt-in with a known caveat, based on the person's statement, even if the registry metadata does not say so. The opt-in status and note text live in a harnessify-side table in src/cli/harnessify/provider-notes.ts. The adapter, the registry and the automatic provider list are not changed.
- [risky] The Kiro pricing page is named in the prompt but no link was given, so it was not opened and no URL was guessed. The note uses the person's wording exactly. That wording is unverified until the kiro-terms research item confirms or disputes it.
- [risky] resume and cancel call the existing functions in src/cli/run.ts or its neighbours. cancel stops the running build process using the existing mechanism on each operating system.
- [risky] If the existing mechanism has no cancel signal, cancel writes a new marker file in the run folder. No existing run file is modified.
- [risky] If the config loader lives outside src/cli, its file is added to declaredPaths. Academic papers are not needed; official documentation for every named technology is read.
- [safe] The repository is TypeScript on Node.js with an npm package.json, and its existing build and test commands are reused for the new tests.
- [safe] New verbs and flags use the same option parser as the osa command, so harnessify accepts every existing osa flag with the same name and meaning.
- [safe] Notification tests use a fake notifier rather than real pop-ups, so they run offline.
- [safe] watch --json prints one JSON object after the run ends and does not stream events. Streaming applies to human-readable mode only.
- [safe] In human mode, watch polls the event log about once per second and prints each new event line as it arrives.
- [safe] watch on a run that has already finished prints its final DONE or FAILED line immediately and exits.
- [safe] The DONE or FAILED line has the form: result, then tests, typecheck and review verdict (or 'not run' for any check that did not run), then the run folder path.
- [safe] status exits 0 whenever the run is found, whatever its result. watch, status, resume and cancel exit non-zero with a message when the run id is unknown.
- [safe] Windows is the primary platform. macOS and Linux notification and cancel paths are tested with fake commands only.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Add a Harnessify command-line interface to this repository (OSA), as a thin, well-tested layer over the existing one-shot flow (plan, lock, research, spec, one confirmation, build). Harnessify is the product name for the enhanced OSA. The goal is that a person can run the whole flow from a terminal with no AI coding assistant in between, with clear feedback and control. Requirements: (1) a `harnessify` command, added as a second bin name next to the existing `osa` bin, that runs the same flow as `osa "<what you want built>"` and accepts the same flags, so the existing osa command keeps working unchanged. (2) `harnessify watch <run-id>` and `harnessify status <run-id>` that read the run's existing event log and progress files and print a short human summary; `watch` follows the run live and ends with one clear DONE or FAILED line giving the result, what was verified (tests, typecheck, review verdict) and the run folder, and exits with code 0 on success and a non-zero code on failure; both accept --json. (3) An optional desktop notification when a watched or foreground run ends (off by default, enabled by a flag or a config setting), implemented without adding any new npm dependency. (4) `harnessify resume <run-id>` and `harnessify cancel <run-id>` that use the existing resume and cancel behaviour, so a run started from the terminal can be resumed or stopped from the terminal. (5) At the start of every run, print a short summary of the providers, models and seats that will be used, and warn clearly if a provider is opt-in or has a known caveat. (6) The kiro-cli provider ALREADY EXISTS in this repository (src/adapters/kiro-cli.ts, commit 6902197); do not build or change it. Harnessify only has to show its opt-in status and a visible note, whenever kiro-cli is in the plan, that Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, so the person should confirm Kiro's terms before relying on it. Note that kiro-cli is currently in the automatic provider list; the requirement is that Harnessify warns about it, not that selection changes. Keep the scope small and deliberate: reuse existing modules, do not rewrite the pipeline, add no new dependencies, keep the sequential and MCP behaviour unchanged, and cover everything with automated tests using fake providers and fake event logs. Out of scope: an interactive chat or TUI session mode, a new agent loop, a web dashboard, publishing to npm, any change to the build-swarm work, and any change to the Kiro adapter.
