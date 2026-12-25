# Baby PRD -- Adding a terminal command layer (harnessify) over an existing Node.js/TypeScript one-shot agent harness: subcommands, log following, cross-platform d [OSA: truncated, the planner wrote 216 characters]

## TL;DR
- A new `harnessify` command runs the same one-shot flow as `osa`, but from a terminal with no AI coding assistant in between.
- You can check on a run with `harnessify status <run-id>`, follow it live with `harnessify watch <run-id>`, and resume or stop it with `harnessify resume` and `harnessify cancel`.
- Each run starts by listing the providers and models it will use, and warns clearly about any provider that is opt-in or has a known caveat, including Kiro.
- An optional desktop notification can announce when a run ends; it is off unless you turn it on, and no new packages are added.
- You will know it works when the automated tests pass and running the commands on a sample run prints the expected summaries and exit codes.

## Scope
narrow

## Baby PRD

### Problem
Running OSA today requires an AI coding assistant to drive it. People want to run the whole one-shot flow (plan, lock, research, spec, one confirmation, build) directly from a terminal, with clear progress feedback and control over runs that are in progress.

### Users / who it's for
Engineers and operators who run OSA from a terminal and want to start, watch, resume and stop runs without an AI coding assistant in the loop.

### In scope
- A `harnessify` command added as a second bin name next to the existing `osa` bin, running the same flow as `osa "<what you want built>"` and accepting the same flags.
- `harnessify watch <run-id>` that reads the run's existing event log and progress files, follows the run live, and ends with one DONE or FAILED line giving the result, what was verified (tests, typecheck, review verdict) and the run folder; exits with code 0 on success and a non-zero code on failure.
- `harnessify status <run-id>` that reads the same files and prints a short human summary.
- `--json` output on both `watch` and `status`.
- An optional desktop notification when a watched or foreground run ends, off by default, enabled by a flag or a config setting, implemented without any new npm dependency.
- `harnessify resume <run-id>` and `harnessify cancel <run-id>` that reuse the existing resume and cancel behaviour, so a run started from the terminal can be resumed or stopped from the terminal.
- At the start of every run, a short summary of the providers, models and seats that will be used, with a clear warning if a provider is opt-in or has a known caveat.
- When kiro-cli is in the plan, a visible note that Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, so the person should confirm Kiro's terms before relying on it.
- Automated tests for all of the above using fake providers and fake event logs.

### Out of scope
- An interactive chat or TUI session mode.
- A new agent loop or any rewrite of the pipeline.
- A web dashboard.
- Publishing to npm.
- Any change to the build-swarm work.
- Any change to the Kiro adapter (src/adapters/kiro-cli.ts), including its behaviour and its tests.
- Changing which providers are selected automatically; kiro-cli stays in the automatic provider list and only gets a warning.
- Any change to sequential or MCP behaviour.

### Acceptance criteria
1. `npm run typecheck` exits with code 0 after the change.
2. `npm test` exits with code 0 and includes new test files covering harnessify watch, status, resume, cancel, the run-start summary, the Kiro note and notifications.
3. package.json `bin` contains both `osa` and `harnessify`, and both point to the same entry file.
4. Running `osa "<prompt>"` with the same flags as before produces the same behaviour; all pre-existing tests in src/cli/*.test.ts pass without edits to their assertions.
5. `git diff` of package.json shows no added, removed or changed entries under `dependencies` or `devDependencies`.
6. Given a fake event log for a successful run, `harnessify watch <run-id>` exits with code 0 and its last line starts with DONE and contains the run folder path and the test, typecheck and review verdicts.
7. Given a fake event log for a failed run, `harnessify watch <run-id>` exits with a non-zero code and its last line starts with FAILED.
8. `harnessify watch <run-id> --json` prints valid JSON lines, and its final line is a JSON object with a status field equal to done or failed.
9. `harnessify status <run-id>` on a run still in progress prints the current stage and exits with code 0 without waiting.
10. `harnessify status <run-id> --json` prints a single valid JSON object with the run id, stage and status fields.
11. An unknown run id given to watch, status, resume or cancel prints a one-line error naming the run id and exits with a non-zero code.
12. With no notification flag and no config setting, a fake notifier is never called when a run ends in the tests.
13. With the notification flag or config setting enabled, a fake notifier is called exactly once when a run ends, and a missing OS notification tool produces a warning line and does not change the run's exit code.
14. The run-start summary lists each provider, model and seat in the plan, using a fake provider set in tests.
15. When kiro-cli is in the plan, the run-start output contains a line that mentions Kiro's pricing page, third-party automation, and confirming Kiro's terms; when kiro-cli is not in the plan, that line is absent.
16. `git diff` shows no changes to src/adapters/kiro-cli.ts or src/adapters/kiro-cli.test.ts.
17. `harnessify resume` and `harnessify cancel` call the existing resume and cancel functions; grep shows no duplicated copy of their logic in the new files.
18. No automated test invokes a real provider CLI or fires a real desktop notification.

### Constraints
- Node.js 22 or newer, TypeScript, ESM modules, the existing test runner (`node --test`) and the existing tsc typecheck.
- No new npm dependencies of any kind, including dev dependencies.
- Reuse existing modules for the pipeline, run state, event logs, progress files, resume and cancel; do not rewrite the pipeline.
- Sequential and MCP behaviour must stay unchanged.
- Tests use fake providers and fake event logs in a temporary directory only.

### Research plan
- Topic: Adding a terminal command layer (harnessify) over an existing Node.js/TypeScript one-shot agent harness: subcommands, log following, cross-platform d [OSA: truncated, the planner wrote 216 characters]
- Time range: last 3 years
- Items:
  1. node-cli-subcommands | Node.js CLI subcommands and second bin names | How to declare a second bin name in package.json that points to the same entry file, and how to dispatch subcommands while keeping the existing osa invocation unchanged. | modules: general-web, github-debug, stackoverflow
  2. log-following-without-deps | Following an append-only log file without dependencies | How to tail a growing file with polling using only Node.js built-ins, including handling partial lines and file truncation. | modules: general-web, stackoverflow
  3. desktop-notify-no-deps | Desktop notifications without npm packages | How to trigger a native notification on Windows, macOS and Linux from Node.js using only built-in tools (PowerShell, osascript, notify-send) without shell injection of run text. | modules: general-web, github-debug, stackoverflow
  4. child-process-safety | Safe child process invocation on Windows | How to spawn PowerShell and other system tools from Node.js on Windows with arguments passed safely, avoiding quoting and injection problems. | modules: general-web, github-debug, stackoverflow
  5. kiro-terms-note | Kiro terms for third-party automation | What Kiro's published pricing and terms say about third-party automation harnesses routing requests outside its native interfaces, so the warning wording is accurate. | modules: general-web
- Official docs to read:
  - Node.js
  - TypeScript
  - Claude Code CLI
  - Codex CLI
  - Antigravity CLI
  - GitHub Copilot CLI
  - OpenCode CLI
  - Kiro CLI
  - Windows PowerShell
  - macOS osascript
  - Linux notify-send
  - Model Context Protocol SDK
- Academic searches:
  - (none)
- Prior-art searches:
  - node cli watch command tail event log json lines
  - node desktop notification without dependencies powershell osascript notify-send
  - node subcommand dispatch second bin entry typescript cli

## Assumptions
- [risky] Desktop notifications use each OS's built-in tool (PowerShell on Windows, osascript on macOS, notify-send on Linux), receive only fixed text built from the run outcome and never raw prompt text, and a missing tool only produces a warning.
- [risky] cancel for a run started in another terminal relies on the existing run state and lock files so the running process stops; if the process is already gone, behaviour follows the existing cancel code rather than new logic.
- [risky] The kiro-cli warning wording follows the statement in the prompt about Kiro's pricing page; no Kiro URL was given, so no link was opened or guessed and the wording is not independently verified.
- [safe] The harnessify bin points to the same compiled entry file as osa and dispatches on its first argument, so `osa "<prompt>"` keeps its current path.
- [safe] Exit codes are 0 for success, 1 for a failed run, and 2 for usage errors or an unknown run id.
- [safe] The notification setting is a boolean key in the existing OSA configuration, default off, and the --notify flag overrides it for a single run.
- [safe] watch follows the event log by polling at a short fixed interval rather than using OS file-watch APIs.
- [safe] status on a run still in progress prints the current stage and exits 0 without waiting for the run to finish.
- [safe] watch with --json streams one JSON object per event line and ends with a final object whose status is done or failed.
- [safe] The run-start summary and warnings are printed to stdout so they appear in the same stream as the existing progress output.
- [safe] Tests run against a temporary directory with fake providers and fake event logs and never call a real provider CLI or a real notification tool.
- [safe] New Harnessify code lives in a new src/cli/harnessify folder and reuses the existing run and event modules, with only small wiring changes in src/cli/main.ts and src/cli/run.ts.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Add a Harnessify command-line interface to this repository (OSA), as a thin, well-tested layer over the existing one-shot flow (plan, lock, research, spec, one confirmation, build). Harnessify is the product name for the enhanced OSA. The goal is that a person can run the whole flow from a terminal with no AI coding assistant in between, with clear feedback and control. Requirements: (1) a `harnessify` command, added as a second bin name next to the existing `osa` bin, that runs the same flow as `osa "<what you want built>"` and accepts the same flags, so the existing osa command keeps working unchanged. (2) `harnessify watch <run-id>` and `harnessify status <run-id>` that read the run's existing event log and progress files and print a short human summary; `watch` follows the run live and ends with one clear DONE or FAILED line giving the result, what was verified (tests, typecheck, review verdict) and the run folder, and exits with code 0 on success and a non-zero code on failure; both accept --json. (3) An optional desktop notification when a watched or foreground run ends (off by default, enabled by a flag or a config setting), implemented without adding any new npm dependency. (4) `harnessify resume <run-id>` and `harnessify cancel <run-id>` that use the existing resume and cancel behaviour, so a run started from the terminal can be resumed or stopped from the terminal. (5) At the start of every run, print a short summary of the providers, models and seats that will be used, and warn clearly if a provider is opt-in or has a known caveat. (6) The kiro-cli provider ALREADY EXISTS in this repository (src/adapters/kiro-cli.ts, commit 6902197); do not build or change it. Harnessify only has to show its opt-in status and a visible note, whenever kiro-cli is in the plan, that Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, so the person should confirm Kiro's terms before relying on it. Note that kiro-cli is currently in the automatic provider list; the requirement is that Harnessify warns about it, not that selection changes. Keep the scope small and deliberate: reuse existing modules, do not rewrite the pipeline, add no new dependencies, keep the sequential and MCP behaviour unchanged, and cover everything with automated tests using fake providers and fake event logs. Out of scope: an interactive chat or TUI session mode, a new agent loop, a web dashboard, publishing to npm, any change to the build-swarm work, and any change to the Kiro adapter.
