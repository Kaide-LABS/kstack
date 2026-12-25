# Baby PRD -- Adding a terminal command with watch, status, resume, cancel and optional desktop notifications to a Node/TypeScript CLI without new npm dependencies [OSA: truncated, the planner wrote 202 characters]

## TL;DR
- This adds a second command called harnessify that does the same job as osa: you describe what you want built, and it plans, checks, and builds it from your terminal.
- From the terminal you can also watch a build as it runs, check its status, resume it, or stop it.
- When a build finishes, you can turn on an optional desktop pop-up to be told the result.
- Before each run it lists which AI services and models it will use, and it warns you about any service that has rules you should check, such as Kiro.
- You will know it works when the automated tests pass with fake services and the existing osa command still behaves as before.

## Scope
narrow

## Baby PRD

### Problem
Running OSA's one-shot flow today depends on an AI coding assistant sitting between the person and the pipeline. A person needs to run the whole flow from a terminal, with clear feedback and control over runs they start there.

### Users / who it's for
People who want to run OSA one-shot builds directly from a terminal without an AI coding assistant.

### In scope
- A harnessify command, added as a second bin name next to the existing osa bin, that runs the same flow as osa and accepts the same flags.
- harnessify watch <run-id>: follows a run live in human mode and ends with one DONE or FAILED line giving the result, what was verified (tests, typecheck, review verdict) and the run folder; exits 0 on success and non-zero on failure.
- harnessify status <run-id>: prints a short human summary from the run's existing event log and progress files.
- --json on watch and status.
- An optional desktop notification when a watched or foreground run ends, off by default, enabled by a --notify flag or a config setting, implemented without any new npm dependency.
- harnessify resume <run-id> and harnessify cancel <run-id> using the existing resume and cancel behaviour, so a run started from the terminal can be resumed or stopped from the terminal.
- At the start of every run, a short summary of the providers, models and seats that will be used, with a clear warning when a provider is opt-in or has a known caveat.
- A visible note, whenever kiro-cli is in the plan, showing its opt-in status and the Kiro terms note.
- Automated tests for all of the above using fake providers and fake event logs.

### Out of scope
- An interactive chat or TUI session mode.
- A new agent loop.
- A web dashboard.
- Publishing to npm.
- Any change to the build-swarm work.
- Any change to the kiro-cli adapter (src/adapters/kiro-cli.ts) and its commits.
- Changing the kiro-cli automatic provider list or its selection behaviour.
- Rewriting the pipeline.
- Changing sequential or MCP behaviour.
- Adding any new npm dependency.

### Acceptance criteria
1. package.json declares two bin names, osa and harnessify, and both point to the same entry file.
2. A test shows that harnessify and osa parse the same set of flags to the same values for the same input.
3. The existing osa test suite passes with no edits to its test files.
4. The existing sequential and MCP test suites pass with no edits to their test files.
5. git diff against main shows no added or changed entries in the dependencies or devDependencies sections of package.json.
6. On a fake completed run, harnessify watch prints a human summary and its last line begins with DONE, and that line includes the result, the tests, typecheck and review verdict outcomes, and the run folder path; the process exits with code 0.
7. On a fake failed run, the last line of harnessify watch begins with FAILED and the process exits with a non-zero code.
8. In human mode, harnessify watch prints new event lines as they are appended to a fake event log while it is running, without being restarted.
9. harnessify watch <run-id> --json prints exactly one parseable JSON object after the run ends and nothing else on stdout.
10. harnessify status <run-id> prints a summary showing the current stage and the latest event, and harnessify status <run-id> --json prints exactly one parseable JSON object.
11. Running harnessify watch and harnessify status leaves every file in the run folder byte-identical before and after.
12. harnessify watch and harnessify status with an unknown run-id print an error that names the run-id and exit with a non-zero code.
13. The harnessify resume command handler calls the existing resume function and contains no resume logic of its own, which is confirmed by inspecting src/cli/harnessify and by a test that uses a test double for the existing function.
14. A test starts a fake running process, runs harnessify cancel <run-id>, and confirms the process is stopped and the run's progress record shows it as cancelled.
15. A test confirms that after resume or cancel, every line that existed in the fake event log before the command is still present and unchanged.
16. Before the first provider call of every run, stderr contains a summary of providers, models and seats, and a test confirms the summary appears before the first fake provider call.
17. The start-of-run summary is printed for osa runs too, and osa stdout for a fake run matches the stdout captured from main before this change.
18. When the plan includes kiro-cli, stderr contains an opt-in status line for kiro-cli and the note: Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, so the person should confirm Kiro's terms before relying on it.
19. When the plan does not include kiro-cli, no Kiro note is printed.
20. A test with the Kiro note present completes the fake run without waiting for any input.
21. With no --notify flag and no notification config setting, a test notifier is called zero times for a run that ends.
22. With the --notify flag, a test notifier is called exactly once when a run ends, and the message contains the run-id and either DONE or FAILED.
23. With the notification config setting enabled and no flag given, a test notifier is called exactly once when a run ends.
24. When the notifier command fails, the run's exit code and final progress record are the same as without the notifier.
25. The notification message is a fixed template containing only the run-id and the DONE or FAILED result, and a test with a goal containing quotes, semicolons and dollar signs confirms the goal text does not appear in the message.
26. git diff against main shows no changes to src/adapters/kiro-cli.ts, to the provider registry files, or to the automatic provider list.
27. git diff against main shows no changes to any file that belongs to the build-swarm work.
28. The full test suite passes with network access disabled.
29. harnessify --help lists watch, status, resume and cancel, and lists the --notify flag.

### Constraints
- Existing OSA repository; the source is TypeScript under src/.
- No new npm dependency.
- Sequential and MCP behaviour must not change.
- The osa command must keep working unchanged, apart from the start-of-run summary on stderr.
- Harnessify reads existing run files and never rewrites run history.
- kiro-cli adapter, provider registry and automatic provider list must not change.
- Tests must run offline using fake providers and fake event logs.
- No deadline was given.

### Research plan
- Topic: Adding a terminal command with watch, status, resume, cancel and optional desktop notifications to a Node/TypeScript CLI without new npm dependencies [OSA: truncated, the planner wrote 202 characters]
- Time range: last 3 years
- Items:
  1. npm-multiple-bin-names | Two bin names for one entry file | How does a package.json bin map two command names to one entry file, and what shebang and install behaviour do both names need on Windows and POSIX? | modules: general-web, github-debug
  2. native-desktop-notify | Desktop notifications without a dependency | Which built-in command or API can show a desktop notification from Node on Windows, macOS and Linux without a new npm package, and how is the message passed safely? | modules: general-web, stackoverflow
  3. follow-append-only-log | Following an append-only event log live | How can a Node process follow a growing event log on Windows and POSIX reliably, comparing fs.watch and polling, and what happens on partial lines? | modules: general-web, github-debug
  4. stop-child-process-tree | Stopping a running build process | How is a child process and its children stopped cleanly from Node on Windows and on POSIX, and how is the cancelled state recorded without rewriting history? | modules: general-web, github-debug, stackoverflow
  5. kiro-terms-check | Kiro terms on third-party harnesses | What do Kiro's published pricing and terms say about third-party automation harnesses, so the warning note is accurate and the person can confirm the wording themselves? | modules: general-web
- Official docs to read:
  - Node.js
  - npm
  - TypeScript
  - Kiro
  - kiro-cli
  - PowerShell
  - AppleScript (osascript)
  - notify-send (libnotify)
  - Windows taskkill
- Academic searches:
  - (none)
- Prior-art searches:
  - node cli watch event log status json
  - node desktop notification without dependencies powershell
  - node cancel child process tree windows taskkill

## Assumptions
- [risky] The Kiro pricing page is named in the prompt but no link was given, so it was not opened and no URL was guessed; the note uses the person's wording, which is not verified against the page.
- [risky] kiro-cli is shown as opt-in based on the person's statement; the registry metadata is not changed and kiro-cli stays in the automatic provider list.
- [risky] One shared entry file serves both bins and routes by the first argument: watch, status, resume and cancel are handled by harnessify, and anything else runs the existing osa path unchanged. A one-word goal that exactly matches one of those verbs is therefore not treated as a goal.
- [risky] --notify is added to the shared run option set so both bins accept it; existing flags keep their names and meanings.
- [risky] The notification config setting is a boolean key in the existing OSA configuration, off by default, and is read only when the --notify flag is absent.
- [risky] The start-of-run summary and the Kiro note are written to stderr on every run, including osa runs, and stdout is not changed.
- [risky] In human mode, watch streams new event lines as they arrive. With --json, watch prints one object after the run ends and does not stream.
- [risky] watch and status never write to any file in the run folder.
- [risky] resume and cancel call the existing functions in src/cli/run.ts or its neighbours and are not reimplemented. cancel from another terminal uses the existing cancel behaviour; if that only works inside the same process, cancel writes a new marker file in the run folder and leaves existing files untouched.
- [risky] Windows is the primary platform, and the cancel and notification behaviour must also work on POSIX systems.
- [safe] The Kiro note is a warning only and does not pause the run or ask for confirmation.
- [safe] Notifications use the built-in notification command of each operating system, with no npm package; if that command is missing, a single warning line is printed and the run result is unchanged.
- [safe] The notification message is a fixed template holding only the run-id and the result, so no goal text reaches the shell.
- [safe] If the run has already finished when watch starts, watch prints the final DONE or FAILED line immediately and exits with the matching code.
- [safe] status prints the current stage, the latest event, and the result if the run has finished; it exits 0 when the run is found and non-zero when it is not.
- [safe] Exit code 0 is used for a DONE run and 1 for a FAILED run.
- [safe] In the verification summary, a check that did not run is shown as not run rather than omitted.
- [safe] Tests use the test location and the npm test script that the repository already has; no new test framework is added.
- [safe] Fake providers and fake event logs are test doubles, and the tests make no network calls.
- [safe] The plan summary shows the provider, model and seat as configured, and shows unknown for any model it cannot determine.
- [safe] A foreground harnessify run keeps the existing single confirmation step of the OSA flow.
- [safe] The declared paths are inferred from the repository layout named in the prompt; the actual test location is assumed to follow the existing tests folder.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Add a Harnessify command-line interface to this repository (OSA), as a thin, well-tested layer over the existing one-shot flow (plan, lock, research, spec, one confirmation, build). Harnessify is the product name for the enhanced OSA. The goal is that a person can run the whole flow from a terminal with no AI coding assistant in between, with clear feedback and control. Requirements: (1) a `harnessify` command, added as a second bin name next to the existing `osa` bin, that runs the same flow as `osa "<what you want built>"` and accepts the same flags, so the existing osa command keeps working unchanged. (2) `harnessify watch <run-id>` and `harnessify status <run-id>` that read the run's existing event log and progress files and print a short human summary; `watch` follows the run live and ends with one clear DONE or FAILED line giving the result, what was verified (tests, typecheck, review verdict) and the run folder, and exits with code 0 on success and a non-zero code on failure; both accept --json. (3) An optional desktop notification when a watched or foreground run ends (off by default, enabled by a flag or a config setting), implemented without adding any new npm dependency. (4) `harnessify resume <run-id>` and `harnessify cancel <run-id>` that use the existing resume and cancel behaviour, so a run started from the terminal can be resumed or stopped from the terminal. (5) At the start of every run, print a short summary of the providers, models and seats that will be used, and warn clearly if a provider is opt-in or has a known caveat. (6) The kiro-cli provider ALREADY EXISTS in this repository (src/adapters/kiro-cli.ts, commits 6902197 and 7b65c41); do not build or change it. Harnessify only has to show its opt-in status and a visible note, whenever kiro-cli is in the plan, that Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, so the person should confirm Kiro's terms before relying on it. Note that kiro-cli is currently in the automatic provider list; the requirement is that Harnessify warns about it, not that selection changes. Keep the scope small and deliberate: reuse existing modules, do not rewrite the pipeline, add no new dependencies, keep the sequential and MCP behaviour unchanged, and cover everything with automated tests using fake providers and fake event logs. Out of scope: an interactive chat or TUI session mode, a new agent loop, a web dashboard, publishing to npm, any change to the build-swarm work, and any change to the Kiro adapter.
