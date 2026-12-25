# OSA / harnessify project context

## Purpose
OSA (One-Shot Anything) runs a one-shot build flow: plan, lock, research, spec, one confirmation, build. Harnessify is the product name for the enhanced OSA. It adds a terminal CLI (`harnessify`) over the same flow, with watch, status, resume, cancel, an optional desktop notification, and a start-of-run summary that warns about opt-in and caveated providers. It is a thin layer. It does not rewrite the pipeline and adds no agent loop, TUI, web dashboard or npm publishing.

## Stack and why
- Node.js 22 or newer. Tests run on 22, 24 or 26 LTS. Do not target odd-numbered non-LTS lines.
- TypeScript, as already configured in the repo. No version or tsconfig change unless a new file genuinely needs it.
- node:test with `node --test`, built in, so no test dependency.
- Standard library only: node:fs/promises, node:path, node:os, node:child_process (execFile only), node:string_decoder if needed.
- Platforms: Windows 11 is primary. macOS and Linux paths must still work.
- Docs: https://nodejs.org/en/about/previous-releases (Node LTS lines).

## Repo layout (confirm by reading before editing)
- package.json: `bin` gains a `harnessify` entry next to `osa`. Both point to dist/cli/main.js. No dependency changes.
- src/cli/main.ts: source of dist/cli/main.js (assumed). Holds the osa entry and the routing check.
- src/cli/run.ts: the existing one-shot flow and its resume and cancel behaviour, or neighbouring modules that hold them. Phase 1 adds an injection seam and a start-of-run hook. Phase 2 adds the notify hook and the POSIX process-group spawn.
- src/adapters/kiro-cli.ts: FROZEN.
- Provider registry and config modules: existing; locate them. The automatic provider list is FROZEN.
- runs/<run-id>/: run folders at the repo root.
- src/cli/harnessify/: NEW. All harnessify-specific code lives here.
- MCP server files and build-swarm modules: FROZEN.
- README.md: usage section (Phase 1 Part B), updated in Phase 2.

Declared change paths (anything else is a violation): package.json, README.md, src/cli/main.ts, src/cli/run.ts, src/cli/harnessify/**, the new test files under src/cli/harnessify/, the existing test directory convention, and in Phase 2 the existing config loader file.

## Conventions
- Strict TypeScript. Default to no comments. A comment only when the reason is non-obvious, one line at most.
- Exit codes are set with process.exitCode. Never call process.exit after writing output.
- Child processes use execFile or spawn with an argument array. Never shell: true. Never interpolate run ids or user text into a command or script string.
- Reads of run files are read-only. Never rewrite or truncate an existing run file.
- Output goes through injected writers (out for stdout, err for stderr).
- Tests create temp run folders with fs.mkdtemp under os.tmpdir() and remove them in t.after. Close pollers before removing folders (Windows file locks).
- Do not use fs.watch. Watching is by polling.
- Do not read environment variables holding secrets or .env files. Do not print environment values.

## Constraints and security
- No new npm dependency. package.json dependencies and devDependencies do not change.
- No network calls in code under test. No real provider binary runs in tests.
- Run ids are validated against ^[A-Za-z0-9_-]{1,100}$ before any path is built.
- Notifications and the cancel request take data from fixed scripts and argument arrays, never string concatenation.
- Harnessify never changes the kiro-cli adapter or the automatic provider list. The kiro-cli note is text only.
- Windows is primary. Use path.join. Do not assume POSIX signals on Windows; cancel uses taskkill /T /F there.

## Glossary
- Run: one execution of the one-shot flow, identified by a run id.
- Run folder: runs/<run-id>/, which holds all the run's files.
- Event log: the existing append-only JSONL file of run events. Logical name EVENT_LOG.
- Final-state record: the existing file that records the terminal status. Logical name FINAL_STATE.
- Verification: recorded results of tests, typecheck and the review verdict. Logical name VERIFICATION.
- Seat: one role in the plan, bound to a provider and a model.
- Plan: the set of seats with providers and models, built before the run starts.
- Opt-in provider: a provider the user must explicitly accept before relying on it. kiro-cli is one.
- Cancel request: a new file in the run folder recording a cancel request (Phase 2). Logical name CANCEL_REQUEST.
- DONE / FAILED line: the single final line printed by watch.

## Research digest
Node 22+ with node:test, child_process argument arrays, polling and process.kill semantics are stable and documented. Polling a byte offset with a carry buffer, split on 0x0A, is more reliable than fs.watch across platforms. Desktop notifications need no packages: powershell.exe on Windows, osascript on macOS, notify-send on Linux, each called with an argument array and treated as best effort. Cancelling on Windows is forceful and does not reach descendants, so cancel writes its request first and then kills the process tree. kiro-cli is a standalone binary, but its adapter is out of scope. Kiro's pricing page was not opened; the note quotes the person's wording, which is unverified. The research report's conflicting version and API claims were not relied on.

## Architecture
Phase 1 builds the read side: status and watch over existing run files, the start-of-run summary, and the parity test. Phase 2 completes the request: resume and cancel that reuse existing behaviour, and the optional desktop notification.

## Phase plan
- Phase 1: Harnessify entry and verb routing. Read-only run store, polling tailer, watch and status with --json, exit codes, the DONE/FAILED final line. Injection seam in the run path. Start-of-run summary with opt-in and caveat warnings and the kiro-cli terms note. Parity test against osa, package.json bin check, README usage section.
- Phase 2: resume and cancel reusing existing behaviour, with the cancel request written before the process-tree kill. Optional desktop notification on watched and foreground runs (--notify and the notify config key), best effort, with an injected notifier. Tests for resume, cancel (fake resume, fake cancel, fake running run reported as cancelled) and notification counts.

## Planned architecture
Harnessify is a thin layer in src/cli/harnessify/. runHarnessify(argv, deps) decides everything it is given. A verb in argv[0] dispatches to that verb's handler. Otherwise the arguments pass unchanged to the existing run entry through the injection seam. main.ts calls runHarnessify only when isHarnessifyCommand is true; all other argv goes to the osa path unchanged. Three small modules do the work: a run store that reads run files and returns a snapshot or null for an unknown id; a tailer that reads complete newline-terminated lines past a saved byte offset on a timer; and a renderer that produces human and JSON text. All external effects (runs root, clock, poll interval, writers, run entry, and in Phase 2 resume, cancel, notifier and the notify config) arrive in one deps object, so tests replace them without mocking modules.

Polling was chosen over fs.watch because fs.watch is inconsistent across platforms and can miss or duplicate events. The byte-offset tail with a carry buffer keeps multi-byte characters and CRLF lines intact. The trade-off is that one shared entry file cannot tell osa from harnessify by name, so routing is by argument shape. That collision is forced by AC2 and AC9 and is recorded in the README. The start-of-run summary and notice also appear on osa runs; they are additive and go to stderr.

Cancel writes a request before it kills the process tree, so status can report cancelled without rewriting run history. One precedence rule in the run store decides the status for watch, status, cancel and notifications.

## Cross-phase contracts
- HarnessifyDeps (shape in PHASE_1_SPEC.MD) is extended in Phase 2 with resume, cancel, notify and notifyConfig. Existing members keep their names and meanings.
- Exit codes: 0 success; 1 failed, cancelled or unknown run, or a refused resume or cancel; 2 usage error from runHarnessify. Phase 2 keeps these.
- The run store snapshot contract (status values, verification shape, "not recorded") is used by watch, status, cancel reporting and notifications.
- The run id and path rules apply to every verb.

## Acceptance-criteria mapping

| Criterion | Phase | Notes |
|---|---|---|
| AC1 | 1 | Parity test comparing the two run layouts, Part B |
| AC2 | 1 | package.json bin entries, Part A |
| AC3 | 1 | Existing osa tests unchanged, Part B |
| AC4 | 1 | watch DONE on fake completed run, Part A |
| AC5 | 1 | watch FAILED on fake failed run, Part A |
| AC6 | 1 | Live poll latency test, Part A |
| AC7 | 1 | status exits 0 for known run, Part A |
| AC8 | 1 | --json parses as single object, Part A |
| AC9 | 1 | Unknown run id error and non-zero exit, Part A |
| AC10 | 2 | Notifier not called without flag or config, Phase 2 |
| AC11 | 2 | Notifier called exactly once when enabled, Phase 2 |
| AC12 | 1 | No new npm entries, Part A |
| AC13 | 2 | resume calls fake resume, Phase 2 |
| AC14 | 2 | cancel calls fake cancel, status shows cancelled, Phase 2 |
| AC15 | 1 | Start-of-run summary before first provider call, Part B |
| AC16 | 1 | Kiro note present only when kiro-cli in plan, Part B |
| AC17 | 1 | kiro adapter unchanged, Parts A and B |
| AC18 | 1 | Automatic provider list unchanged, Parts A and B |
| AC19 | 1 | Sequential and MCP tests unchanged, Part B |
| AC20 | 1 | Diff limited to declared paths, Parts A and B |
| AC21 | 1 | Typecheck and tests exit 0, Part B |
| AC22 | 1 | Tests need no provider binary or network, Parts A and B |

## Architecture decision

An independent reviewer proposed: Supervisor process; Event-log projection.

**Chosen:** the planned architecture

**Why:** The planned design keeps the pipeline in one process, so the plan summary printed before the first provider call is the plan actually used (AC15), and the fake-provider seam runs in-process so tests stay offline (AC1, AC22). The supervisor alternative needs a recursion guard on the shared entry and a second plan computation that could drift from the first. The event-log projection would make the event log the only source and tie harnessify to the pipeline's event schema, while the run files already hold verification and final state. We keep its useful idea: one precedence rule decides terminal status, so watch, status, cancel and notifications cannot disagree.
