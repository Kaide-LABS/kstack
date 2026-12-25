# Baby PRD -- Adding a thin, tested Harnessify CLI layer (second bin, watch/status/resume/cancel, start-of-run provider summary, optional dependency-free desktop notification) over the existing OSA one-shot flow

## TL;DR
- You will get a new terminal command called harnessify that runs the same build flow as the existing osa command, which keeps working as before.
- From the terminal you can start a run, watch it live, check its status, resume it or cancel it, with no AI coding assistant in between.
- Each run starts with a short list of the AI providers and models it will use, plus a clear warning about Kiro's terms whenever Kiro is in the plan.
- When a watched run ends you see one DONE or FAILED line saying what was checked and where the files are, and you can turn on an optional desktop pop-up.
- Automated tests with fake providers and fake run logs check all of this.

## Scope
narrow

## Baby PRD

### Problem
Today the OSA one-shot flow (plan, lock, research, spec, one confirmation, build) is mostly driven through an AI coding assistant. A person cannot easily run, follow, resume or stop a run from a plain terminal, and gets no clear upfront view of which providers, models and seats will be used or which providers carry opt-in status or terms caveats.

### Users / who it's for
Developers who want to run the OSA/Harnessify one-shot flow directly from a terminal, follow its progress and control it, without an AI coding assistant in between.

### In scope
- A `harnessify` bin added next to the existing `osa` bin in package.json, running the same flow as `osa "<what you want built>"` and accepting the same flags; the `osa` command keeps working unchanged.
- `harnessify watch <run-id>`: reads the run's existing event log and progress files, follows the run live, prints a short human summary, and ends with one clear DONE or FAILED line giving the result, what was verified (tests, typecheck, review verdict) and the run folder; exits 0 on success and non-zero on failure; accepts --json.
- `harnessify status <run-id>`: reads the run's existing event log and progress files and prints a short human summary; accepts --json.
- An optional desktop notification when a watched or foreground run ends, off by default, enabled by a flag or a config setting, implemented with no new npm dependency (OS built-in tools only).
- `harnessify resume <run-id>` and `harnessify cancel <run-id>` that call the existing resume and cancel behaviour.
- At the start of every run, a short summary of the providers, models and seats that will be used, with a clear warning when a provider is opt-in or has a known caveat.
- Whenever kiro-cli is in the plan: show its opt-in status and a visible note that Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, so the person should confirm Kiro's terms before relying on it.
- Automated tests for all of the above using fake providers and fake event logs.

### Out of scope
- An interactive chat or TUI session mode.
- A new agent loop.
- A web dashboard.
- Publishing to npm.
- Any change to the build-swarm work.
- Any change to the Kiro adapter (src/adapters/kiro-cli.ts), building a new kiro-cli provider, or changing provider selection (kiro-cli stays in the automatic provider list).
- Rewriting the pipeline.
- Changing the sequential or MCP behaviour.
- Adding any new dependency.

### Acceptance criteria
1. package.json `bin` contains both an `osa` entry and a `harnessify` entry, and the `osa` entry's target is unchanged from before the work.
2. Running `harnessify "<goal>"` with a fake provider runs the same stages (plan, lock, research, spec, one confirmation, build) in the same order as `osa "<goal>"` with the same fake provider, as shown by the event logs of the two runs.
3. Every flag accepted by `osa` is accepted by `harnessify` with the same meaning, checked by a test that iterates the shared flag list.
4. The existing osa test suite passes with no test changed or removed.
5. `harnessify status <run-id>` against a fake completed event log prints a summary that includes the run id, the current or final stage, and the run folder path, and exits 0.
6. `harnessify status <run-id> --json` prints output that parses as JSON and contains the run id, stage and result fields.
7. `harnessify watch <run-id>` against a fake event log that is appended to while it runs prints the new events as they arrive and stops after the final event.
8. For a successful fake run, `harnessify watch` ends with exactly one line starting with DONE that names the result, the tests, typecheck and review verdict, and the run folder, and the process exit code is 0.
9. For a failed fake run, `harnessify watch` ends with exactly one line starting with FAILED that names the result, what was verified, and the run folder, and the process exit code is non-zero.
10. `harnessify watch <run-id> --json` prints output that parses as JSON and exits with the same code rules as human mode.
11. `harnessify status` and `harnessify watch` with an unknown run id print an error naming the run id and exit non-zero.
12. Running `harnessify watch` or `status` leaves every existing file in the run folder byte-for-byte unchanged.
13. With no notify flag and no notify config setting, a finished watched or foreground run triggers no desktop notification (verified by a stubbed notifier recording zero calls).
14. With the notify flag, or with the notify config setting enabled, a finished watched or foreground run calls the notifier exactly once with the DONE or FAILED result.
15. package.json dependencies and devDependencies are identical before and after the work, and the lockfile adds no packages.
16. `harnessify resume <run-id>` calls the existing resume function with that run id (verified with a spy or fake run).
17. `harnessify cancel <run-id>` calls the existing cancel mechanism with that run id, and a subsequent `harnessify status <run-id>` reports the run as cancelled.
18. At the start of every run, before the first provider call, a summary listing each planned provider, model and seat is printed.
19. When the plan includes an opt-in provider or one with a known caveat, the start-of-run summary includes a line labelled as a warning that names that provider.
20. When kiro-cli is in the plan, the output shows kiro-cli's opt-in status and a note stating that Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted and that the person should confirm Kiro's terms before relying on it.
21. When kiro-cli is not in the plan, the Kiro terms note is not printed.
22. src/adapters/kiro-cli.ts is byte-for-byte unchanged, and kiro-cli is still in the automatic provider list.
23. The new tests run offline with fake providers and fake event logs and pass in the project's existing test command.
24. The project's existing typecheck command passes with no new errors.

### Constraints
- Reuse existing modules; do not rewrite the pipeline.
- Add no new dependencies (npm or otherwise); desktop notifications use OS built-in tools only.
- Keep the sequential and MCP behaviour unchanged.
- The existing `osa` command and its flags keep working unchanged.
- Do not build or change the kiro-cli adapter (src/adapters/kiro-cli.ts, commit 6902197) and do not change provider selection.
- Harnessify reads existing run files and never rewrites run history.
- All new behaviour is covered by automated tests using fake providers and fake event logs.
- Keep the scope small and deliberate; stay within the repository's existing language, test runner and typecheck setup.

### Research plan
- Topic: Adding a thin, tested Harnessify CLI layer (second bin, watch/status/resume/cancel, start-of-run provider summary, optional dependency-free desktop notification) over the existing OSA one-shot flow
- Time range: last 3 years
- Items:
  1. existing-osa-entry-and-flags | Existing osa entry point, flag parsing and run wiring | Where is the osa bin entry, how are flags parsed and shared, and where can a second bin and subcommand routing plug in without changing osa behaviour? | modules: general-web
  2. run-files-event-log-format | Run folder, event log and progress file formats | What file names, formats and final-state markers does the existing pipeline write, so watch and status can read them without modifying them? | modules: general-web
  3. existing-resume-cancel | Existing resume and cancel behaviour | Which existing functions implement resume and cancel, what arguments do they take, and how does cancel stop a running build on each operating system? | modules: general-web, github-debug
  4. provider-plan-and-caveats | Provider plan, models, seats and opt-in metadata | Where is the provider/model/seat plan resolved before the first provider call, and what opt-in or caveat metadata exists today in the provider registry? | modules: general-web
  5. node-file-tailing | Following an append-only log file in Node.js | What is a dependable way to follow a growing JSONL file live (fs.watch vs polling with fs.watchFile/read offsets) across macOS, Linux and Windows, and how to detect the final event and exit cleanly? | modules: general-web, stackoverflow, github-debug
  6. dependency-free-desktop-notifications | Desktop notifications without npm dependencies | How to show a desktop notification using only built-in OS tools (osascript on macOS, notify-send on Linux, PowerShell on Windows), with safe argument escaping and silent fallback when the tool is missing? | modules: general-web, stackoverflow
  7. npm-multiple-bin-entries | Multiple bin names in one npm package | How do multiple bin entries in package.json pointing to one entry file behave, and how can the entry route by first argument while keeping the original command unchanged? | modules: general-web, stackoverflow
  8. cli-exit-codes-and-json-output | CLI exit codes and --json output conventions | What conventions should watch/status follow for exit codes, stderr vs stdout, and machine-readable --json output so tests and scripts can rely on them? | modules: general-web
- Official docs to read:
  - Node.js
  - npm package.json bin field
  - Node.js fs
  - Node.js child_process
  - TypeScript
  - kiro-cli
  - Kiro
  - osascript
  - notify-send
  - PowerShell
- Academic searches:
  - (none)
- Prior-art searches:
  - node cli tail jsonl event log watch exit code
  - node desktop notification without dependencies osascript notify-send powershell
  - package.json multiple bin same entry route by argv

## Assumptions
- [risky] The repository's source was not visible at intake, so declared paths are best guesses based on the conventional layout (src/cli, tests); the build stage will bind them to the real paths.
- [risky] One entry file serves both bins, and routing is by the first argument: watch, status, resume or cancel go to harnessify subcommands, anything else runs the existing osa path unchanged. A goal that is exactly one of those words is treated as a subcommand.
- [risky] watch and status read the run files under the names the existing pipeline already writes, located by run id in the existing runs folder.
- [risky] watch --json prints one JSON object after the run ends and does not stream events; live streaming is human mode only. status --json prints one JSON object immediately.
- [risky] The notification flag is named --notify and the config setting is a boolean named notify in the existing config file; both bins accept --notify because they share the run option set.
- [risky] The start-of-run summary and provider warnings go to stderr so stdout stays unchanged, and they are printed for osa runs too because both bins share the entry.
- [risky] kiro-cli's opt-in status and terms note come from a harnessify-side table of provider notes, because the adapter, registry and automatic provider list must not change; opt-in status is taken from the person's statement.
- [risky] The Kiro pricing page was named but no link was given, so it was not opened and no URL was guessed; the note uses the person's wording as stated, unverified.
- [risky] cancel writes a new cancel marker file in the run folder and uses the existing stop mechanism; existing run files are never modified.
- [risky] resume and cancel call the existing functions in src/cli/run.ts or its neighbours rather than reimplementing them.
- [safe] Exit codes for watch: 0 on success, 1 on failure or cancellation, and 2 for usage errors or an unknown run id.
- [safe] Desktop notifications use osascript on macOS, notify-send on Linux and PowerShell on Windows; if the tool is missing or fails, the run result is unchanged and a short note goes to stderr.
- [safe] watch polls the event log at a short fixed interval (about 500 ms) rather than relying only on fs.watch, for consistent behaviour across operating systems.
- [safe] The verified items in the DONE/FAILED line (tests, typecheck, review verdict) are read from the verification records the pipeline already writes; an item with no record is shown as 'not run'.
- [safe] Tests use the repository's existing test runner and inject a fake notifier, fake providers and temporary fake run folders, so they run offline.
- [safe] A short README section documents the harnessify commands and the --notify flag.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Add a Harnessify command-line interface to this repository (OSA), as a thin, well-tested layer over the existing one-shot flow (plan, lock, research, spec, one confirmation, build). Harnessify is the product name for the enhanced OSA. The goal is that a person can run the whole flow from a terminal with no AI coding assistant in between, with clear feedback and control. Requirements: (1) a `harnessify` command, added as a second bin name next to the existing `osa` bin, that runs the same flow as `osa "<what you want built>"` and accepts the same flags, so the existing osa command keeps working unchanged. (2) `harnessify watch <run-id>` and `harnessify status <run-id>` that read the run's existing event log and progress files and print a short human summary; `watch` follows the run live and ends with one clear DONE or FAILED line giving the result, what was verified (tests, typecheck, review verdict) and the run folder, and exits with code 0 on success and a non-zero code on failure; both accept --json. (3) An optional desktop notification when a watched or foreground run ends (off by default, enabled by a flag or a config setting), implemented without adding any new npm dependency. (4) `harnessify resume <run-id>` and `harnessify cancel <run-id>` that use the existing resume and cancel behaviour, so a run started from the terminal can be resumed or stopped from the terminal. (5) At the start of every run, print a short summary of the providers, models and seats that will be used, and warn clearly if a provider is opt-in or has a known caveat. (6) The kiro-cli provider ALREADY EXISTS in this repository (src/adapters/kiro-cli.ts, commit 6902197); do not build or change it. Harnessify only has to show its opt-in status and a visible note, whenever kiro-cli is in the plan, that Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, so the person should confirm Kiro's terms before relying on it. Note that kiro-cli is currently in the automatic provider list; the requirement is that Harnessify warns about it, not that selection changes. Keep the scope small and deliberate: reuse existing modules, do not rewrite the pipeline, add no new dependencies, keep the sequential and MCP behaviour unchanged, and cover everything with automated tests using fake providers and fake event logs. Out of scope: an interactive chat or TUI session mode, a new agent loop, a web dashboard, publishing to npm, any change to the build-swarm work, and any change to the Kiro adapter.
