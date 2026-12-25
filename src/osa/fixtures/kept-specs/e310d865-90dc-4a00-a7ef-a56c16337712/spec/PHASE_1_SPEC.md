# Phase 1: Harnessify entry, read-side commands, start-of-run summary

## Goal
Add the `harnessify` bin next to `osa`, with verb routing. Add `watch` (live, DONE/FAILED final line, exit codes, --json) and `status` (human and --json) over the existing run files. Add a start-of-run summary of providers, models and seats, with opt-in and caveat warnings and the kiro-cli terms note. Add the parity test and the README. Nothing in this phase writes run files or starts a provider in a test. The Phase 2 section completes the request (resume, cancel, notifications); Phase 1 alone does not satisfy the whole request.

## Scope
- package.json bin entries.
- Routing check in src/cli/main.ts.
- New module set under src/cli/harnessify/.
- An injection seam in src/cli/run.ts for the provider registry and runs root. Defaults unchanged.
- A start-of-run hook in the run path, printing to stderr before the first provider call.
- Tests and README usage section.

## Part A (first agent)

### Files
- package.json: add `"harnessify": "dist/cli/main.js"` to `bin` beside `osa`. Change nothing else.
- src/cli/main.ts: if isHarnessifyCommand(argv) is true, call runHarnessify and set process.exitCode from its result. Otherwise run the existing path unchanged.
- src/cli/run.ts: optional injected argument (provider registry and runs root), defaults equal to today's values. No other change in this phase.
- src/cli/harnessify/index.ts: runHarnessify and isHarnessifyCommand.
- src/cli/harnessify/route.ts: verb detection, run-id validation, usage errors.
- src/cli/harnessify/run-store.ts: reads a run folder and returns a snapshot.
- src/cli/harnessify/tailer.ts: polling tail with a carry buffer.
- src/cli/harnessify/render.ts: human and JSON rendering, the final line.
- Tests: src/cli/harnessify/route.test.ts, run-store.test.ts, tailer.test.ts, watch-status.test.ts.

### Logical run files (bind to the existing names first)
Before writing code, read the existing pipeline writers. Bind EVENT_LOG, FINAL_STATE and VERIFICATION to the file names and fields those writers already use. Do not invent names. Record the mapping in a one-line-per-name comment at the top of run-store.ts. If a logical item has no existing record, the store reports "not recorded" for it. Part A also confirms the runs root and the existing osa parser's behaviour, and records any difference from this spec in the commit message.

### Interfaces (declarations only)
```ts
export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled';
export type CheckState = 'passed' | 'failed' | 'not recorded';

export interface VerificationView {
  tests: CheckState;
  typecheck: CheckState;
  reviewVerdict: string;
}

export interface RunSnapshot {
  runId: string;
  folder: string;
  status: RunStatus;
  stage: string | null;
  eventCount: number;
  lastEventType: string | null;
  verification: VerificationView;
}

export interface HarnessifyDeps {
  runsDir: string;
  pollIntervalMs: number;
  now(): number;
  out: { write(chunk: string): void };
  err: { write(chunk: string): void };
  runFlow(argv: string[]): Promise<number>;
}

export function isHarnessifyCommand(argv: string[]): boolean;
export function runHarnessify(argv: string[], deps: HarnessifyDeps): Promise<number>;
export function readRunSnapshot(runsDir: string, runId: string): Promise<RunSnapshot | null>;

export class EventTailer {
  constructor(eventLogPath: string);
  poll(): Promise<string[]>;      // complete lines appended since the last poll
  flush(): Promise<string[]>;     // the trailing incomplete line once the run has ended
}
```
- readRunSnapshot returns null when the folder does not exist or the run id is invalid.
- reviewVerdict is the verbatim verdict text from the existing record, or "not recorded".
- runFlow is the existing run entry reached through the seam. Tests inject a fake.

### Behaviour
- Routing (isHarnessifyCommand). True only when argv[0] is watch, status, resume or cancel, argv has two or three entries, argv[1] does not start with "-", and argv[2] (if present) is an allowed flag for that verb. Allowed flags: --json for watch and status; --notify for watch (Phase 2). Everything else goes to the osa path unchanged, including `osa status` alone. A bare `harnessify watch` is therefore a goal and runs the flow; the README says to use `watch <run-id>`.
- runHarnessify with argv[0] not a verb passes argv unchanged to runFlow and returns its code.
- runHarnessify with a verb: a missing run id, an extra argument or an unknown flag prints a usage line to err and returns 2.
- Run id validation happens before any path is built. An invalid id is treated as unknown (exit 1), not as a usage error.
- status: prints a short human summary (run id, status, stage, event count, verification lines, run folder). Exit 0 for a known run. JSON mode prints the snapshot as one object.
- watch, human mode: prints the existing events from the start, then follows new events by polling at pollIntervalMs. Each event is one line: timestamp, event type, payload summary truncated to 160 characters. When the snapshot status is no longer running, it flushes the tailer, prints the remaining events, then prints the final line and returns. Terminal statuses are completed, failed and cancelled. completed returns 0; failed and cancelled return 1.
- Final line (single line, last line of output):
  `DONE <runId> | tests: <tests> | typecheck: <typecheck> | review: <verdict> | folder: <absolute folder>`
  or the same with `FAILED` in place of `DONE`. FAILED is used for failed and cancelled.
- watch, JSON mode: waits for the run to end (no streaming), then prints one JSON object: runId, status, verification, folder, eventCount. Exit 0 for completed, 1 for failed or cancelled.
- A run with no FINAL_STATE is running. watch keeps waiting. Interrupting the process ends it.
- Unknown run id (watch and status): print `error: unknown run <id>` to err; with --json, print a JSON error object with key `error` to out. Exit 1.
- Tests inject runsDir, a short pollIntervalMs, a fake clock and capturing writers.
- The run path (non-verb argv) calls the existing run entry through the seam. Tests of that path use fake providers only.

### Edge cases and tests
- route.test.ts: each verb recognised with a valid id; `watch` with no id and `status` alone are not routed; a non-verb argv is not routed; a verb with an extra word or an unknown flag is not routed; runHarnessify with a verb and no id returns 2; ids `../x`, `a/b`, empty and over 100 characters are rejected as unknown.
- run-store.test.ts: unknown id returns null; a folder with no events is running with eventCount 0; events plus FINAL_STATE completed gives completed; FINAL_STATE failed gives failed; missing verification gives "not recorded".
- tailer.test.ts: a line appended after a poll is returned on the next poll; a partial line is held until its newline arrives.
- watch-status.test.ts:
  - AC4: a fake completed run gives exit 0 and a last line starting with DONE containing the verification values and the folder path.
  - AC5: a fake failed run gives a non-zero exit and a last line starting with FAILED.
  - AC6: while a fake run is in progress, append an event to the fake log; it is printed within 3 seconds (poll interval 100 ms in the test).
  - AC7: status on a known run exits 0 and prints a summary.
  - AC8: status --json and watch --json each parse with JSON.parse as one object, with no text before or after.
  - AC9: watch and status on an unknown id print an error and exit 1.
- Run the tests for the files you changed, plus the existing tests for src/cli/run.ts and src/cli/main.ts. Run `npm run typecheck` before the final commit.

### Interface to Part B
Part A leaves the seam in run.ts (injected registry and runs root) and the run-path delegation. Part B uses both for the summary and the parity test.

## Part B (second agent)

Continue from Part A's commits. Do not rewrite Part A's modules; change them only to fix a defect found by a Part B test, and say so in the commit message.

### Files
- src/cli/harnessify/provider-notes.ts: static table, not read from the registry, with a completeness check against it.
- src/cli/harnessify/plan-summary.ts: builds the start-of-run lines.
- src/cli/run.ts: one call to the summary, after the plan is built and before the first provider call, writing to the err writer.
- README.md: usage section.
- Tests: provider-notes.test.ts, plan-summary.test.ts, parity.test.ts, edge-case additions to tailer.test.ts and watch-status.test.ts, and watch-e2e.test.ts.

### Interfaces (declarations only)
```ts
export interface PlanSeatView {
  seat: string;
  provider: string;
  model: string | null;
}

export interface ProviderNote {
  optIn: boolean;
  caveat: string | null;
}

export const PROVIDER_NOTES: Readonly<Record<string, ProviderNote>>;
// includes 'kiro-cli': { optIn: true, caveat: <the Kiro terms note below> }

export function summarizePlan(seats: PlanSeatView[]): string[];
```

### Behaviour
- summarizePlan returns a header line `Plan: <n> seats`, then one line per seat: `seat <name>: provider <provider>, model <model or "(none)">`.
- For each distinct provider in the plan whose note is opt-in, add `opt-in provider: <provider>`. For each distinct provider with a caveat, add `note: <caveat>`. This applies to every provider, not only kiro-cli.
- PROVIDER_NOTES has exactly one row per provider id in the existing registry and no extra rows; a test compares the two sets. A provider with no stated opt-in or caveat gets optIn false and caveat null. Rows are set from the registry and the README.
- If any seat's provider is kiro-cli, add this block verbatim, after the seat lines:
  `Kiro: kiro-cli is an opt-in provider.`
  `Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted. Confirm Kiro's terms before relying on it.`
- If no seat uses kiro-cli, that block must not appear at all.
- The run.ts hook maps the existing plan to PlanSeatView values and writes each returned line to the err writer, before the first provider call. It adds no prompt and no waiting.
- The summary is printed on every run (osa and harnessify). Its lines go to stderr only.

### Edge cases and tests
- provider-notes.test.ts: table keys equal the registry provider ids; kiro-cli is optIn true with the terms caveat.
- plan-summary.test.ts:
  - A plan with three seats, one of them kiro-cli: every seat appears, and the opt-in line and Kiro block appear (AC16).
  - A plan with no kiro-cli: no Kiro text appears (AC16).
  - A non-kiro opt-in or caveated provider gets its own opt-in or note line.
  - A seat with no model shows "(none)".
  - An empty seat list gives a header of 0 seats and no crash.
- parity.test.ts (AC1): with the same argv and fake providers, run the non-verb path into two temp runs roots. Compare the relative file list and file sizes with the run id removed. The layouts must match.
- AC15: a fake provider records its calls into a shared order log; assert the summary lines are written before the first recorded provider call.
- AC3: run the existing osa test files unchanged. Do not edit their expectations. If one fails, fix the code, not the test.
- AC19: run the existing sequential and MCP test files unchanged.
- tailer.test.ts edge cases:
  - CRLF lines have the trailing CR removed.
  - A multi-byte UTF-8 character split across two appends is decoded correctly.
  - A file that shrinks below the saved offset yields a warning on err, does not reset the offset, and modifies no run file.
- watch-status.test.ts edge cases:
  - A FINAL_STATE that is not valid JSON is treated as not yet final, and watch keeps waiting.
  - A missing verification record shows "not recorded" in the final line.
  - watch --json on a failed run exits 1 and still prints one JSON object.
- watch-e2e.test.ts: spawn the compiled dist/cli/main.js with `watch <id>` and `status <id> --json` in a temp cwd containing runs/<id>. Check the exit code, the last line and JSON.parse. Launch no provider. If the compiled output is missing, fail with a message to run the build; do not skip.
- README.md: document the commands, --json, exit codes, the stderr summary and notice, the routing caveat (a second word that is a run id is treated as a run command; a bare verb is a goal), the run-file name mapping from Part A, and the Phase 2 commands once they ship.
- Final checks: `git diff --name-only main` lists only declared paths; the kiro-cli adapter and the automatic provider list are unchanged; package.json has no new dependency entries; the tests for changed files plus the existing osa, sequential and MCP tests pass; `npm run typecheck` exits 0.

## Phase 2: control and notification (completes the request)

### Goal
harnessify resume and harnessify cancel work from the terminal by calling the existing behaviour. An optional desktop notification fires once when a watched or foreground run ends. Phase 1's read side is unchanged except for the status precedence below.

### Files
- src/cli/harnessify/control.ts: cancel request, cancel and resume orchestration.
- src/cli/harnessify/notify.ts: notifier and its per-OS commands.
- src/cli/harnessify/index.ts and route.ts: resume, cancel and --notify handling.
- src/cli/run.ts: default resume and cancel delegation, the POSIX process-group spawn, and the notify hook after the final state is written.
- The existing config loader file (located by reading the repo): the notify key.
- Tests: control.test.ts, notify.test.ts, resume-cancel.test.ts; notification count cases in watch-status.test.ts.

### Interfaces (additions, declarations only)
```ts
export interface CancelRequest { runId: string; requestedAt: string; }
export interface NotifyMessage { title: string; body: string; }

// added to HarnessifyDeps
resume(runId: string): Promise<number>;
cancel(runId: string): Promise<number>;
notify(message: NotifyMessage): Promise<void>;
notifyConfig: boolean;
```
- Notifications are enabled when --notify is given or notifyConfig is true.

### Run status precedence (run store, extends Phase 1)
1. FINAL_STATE completed gives completed, whatever a cancel request says.
2. A cancel request with FINAL_STATE not completed, or with no FINAL_STATE, gives cancelled.
3. Otherwise FINAL_STATE failed gives failed, and no FINAL_STATE gives running.
Watch ends on any non-running status (completed, failed or cancelled).

### Behaviour
- resume <run-id>: validate the id; an unknown id prints an error to err and returns 1. A run whose status is not failed or cancelled prints an error and returns 1 without calling resume. Otherwise call deps.resume(runId); return 0 if it returns 0, else 1.
- cancel <run-id>: validate the id; an unknown id returns 1. A run whose status is not running prints an error and returns 1 without writing anything. Otherwise create CANCEL_REQUEST with an exclusive create; if it already exists, print an error and return 1. Then call deps.cancel(runId). The default cancel kills the process tree recorded for the run: on Windows, `taskkill /PID <pid> /T /F` through execFile with an argument array; on POSIX, a signal to the process group, escalating to SIGKILL after 5 seconds if the group is still alive. If no pid is recorded, or the kill fails, remove the CANCEL_REQUEST this command created and return 1. Success returns 0. Afterwards status and watch report cancelled.
- Notification: once when a watched run ends (after its final output, in human or JSON mode) and once when a foreground run ends (after its final state is written), only when enabled. Title: `OSA run completed`, `OSA run failed` or `OSA run cancelled`. Body: `<runId> | tests: <tests> | typecheck: <typecheck> | review: <verdict>`. Best effort: any notifier error is caught and does not change the exit code.
- Default notifier: on Windows, powershell.exe through execFile with a fixed script string, the title and body passed in the child's environment variables OSA_NOTIFY_TITLE and OSA_NOTIFY_BODY; on macOS, osascript through execFile with a fixed `on run argv` script and the title and body as argv entries; on Linux, notify-send through execFile with the title and body as argv entries. No shell is used.
- notify config: the key "notify" (boolean, default false) in the existing config file. A non-boolean value is treated as false and prints a warning to err.

### Edge cases and tests
- resume-cancel.test.ts:
  - AC13: a failed fake run; resume calls the fake resume exactly once with that run id.
  - Resume on a running run, and on an unknown id: fake resume not called; exit 1.
  - AC14: a fake running run with no FINAL_STATE; cancel writes the request, calls the fake cancel once, and a later status prints cancelled.
  - Cancel on a completed run: exit 1, no request file written, fake cancel not called.
  - A second cancel on the same run: exit 1, no second request, fake cancel not called again.
  - Cancel where the fake kill fails: the request file this command created is removed, exit 1.
  - A cancelled run: watch prints a FAILED final line and exits 1.
- control.test.ts: the Windows kill uses taskkill with /T and /F as separate arguments and no shell; the POSIX path signals the group, not the single pid (both tested with an injected fake executor).
- notify.test.ts:
  - AC10: a fake foreground run with no flag and no config: the fake notifier is never called.
  - AC11: with the --notify flag on a watched run, or with notifyConfig true on a fake foreground run, the fake notifier is called exactly once.
  - A notifier that throws does not change the exit code.
  - A non-boolean notify config value is treated as false and a warning is printed to err.
  - The default notifier's execFile calls use argument arrays and never set shell.
- Phase 2 keeps the Phase 1 tests passing unchanged, and the final checks from Phase 1 apply again.

## Acceptance-criteria mapping
- AC1: Part B, parity.test.ts compares the run folder layout of the two paths.
- AC2: Part A, package.json bin entries point to dist/cli/main.js.
- AC3: Part B, existing osa tests pass without edits.
- AC4: Part A, watch DONE final line and exit 0 on a fake completed run.
- AC5: Part A, watch FAILED final line and non-zero exit on a fake failed run.
- AC6: Part A, live events printed within 3 seconds in a test.
- AC7: Part A, status exits 0 for a known run.
- AC8: Part A, status and watch --json parse as one object.
- AC9: Part A, unknown id errors with non-zero exit for watch and status.
- AC10: Phase 2, notifier not called without flag or config.
- AC11: Phase 2, notifier called exactly once when enabled.
- AC12: Part A, no new npm entries.
- AC13: Phase 2, resume calls the fake resume.
- AC14: Phase 2, cancel calls the fake cancel, and status shows cancelled.
- AC15: Part B, summary lines before the first provider call.
- AC16: Part B, Kiro note only when kiro-cli is in the plan.
- AC17: Parts A and B, kiro-cli adapter unchanged.
- AC18: Parts A and B, automatic provider list unchanged.
- AC19: Part B, existing sequential and MCP tests pass unchanged, and MCP files unchanged.
- AC20: Parts A and B, changes only under declared paths.
- AC21: Part B, npm run typecheck and npm test exit 0.
- AC22: Parts A and B, tests use fake providers and fake logs, with no provider binary or network call.

## Documentation sources
- https://nodejs.org/en/about/previous-releases
- https://nodejs.org/docs/latest/api/test.html
- https://nodejs.org/docs/latest-v22.x/api/fs.html
- https://nodejs.org/api/fs.html
- https://nodejs.org/api/string_decoder.html
- https://nodejs.org/api/process.html
- https://kiro.dev/pricing/
- https://kiro.dev/docs/billing/related-questions/

## Out of scope for this phase
- Changes to the kiro-cli adapter, the automatic provider list, MCP server files or build-swarm modules.
- Any new npm dependency, and any TypeScript version change.
- An interactive chat or TUI session, a web dashboard, and npm publishing.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. An automated test invokes the notifier for a run whose recorded review verdict contains shell and PowerShell metacharacters (e.g. "; $(calc) `whoami` \"'"); the fake notifier/spawn records that the verdict text is passed only as a single element of an argument array (or via stdin), never concatenated into a command or script string, and that no extra command is executed. _(security: The Phase 2 desktop notifier shells out to powershell.exe / osascript / notify-send. If any free-text run field (e.g. the verbatim reviewVerdict, which the DONE/FAILED line already carries) is placed into the notification message, a Windows toast in particular is usually built from a PowerShell script string, so verdict text containing metacharacters could execute. The 'fixed scripts and argument arrays' rule is stated but has no falsifiable check.)_

### Explicitly out of scope

- Detecting a crashed or abandoned run is out of scope: if no final-state record is ever written, watch (including --json) waits indefinitely and must be interrupted by the user; harnessify performs no process-liveness check or timeout. _(user-impact)_
- Starting a build whose goal, as a bare unquoted first token, equals a reserved verb (watch, status, resume, cancel) is not supported: such invocations are always treated as the verb and will exit 2; there is no build-mode escape flag. _(user-impact)_

### Noted, no action

- PROVIDER_NOTES is maintained by hand and does not track the registry; opt-in/caveat warnings only cover providers listed in the table, so new opt-in providers will not be warned about until the table is updated. Nobody should assume warning coverage is automatic. _(maintenance)_
- Automation cannot distinguish failed vs cancelled vs unknown-run by exit code (all are 1); callers that need to tell them apart must inspect the final line or the --json status field. _(user-impact)_

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] One entry file serves both bins, so routing is by the first argument. If it is watch, status, resume or cancel, harnessify handles it. Otherwise the existing osa path runs unchanged. A one-word goal that is exactly one of those verbs is therefore no longer a goal (for example `osa status`), and the README records this.
- [risky] The start-of-run summary and the Kiro terms note are written to stderr on every run, including osa runs, because the shared entry cannot tell the two bins apart. stdout is not changed.
- [risky] --notify is the one new flag. It is added to the shared run option set, and both bins accept it. This overrides the default of adding no flags, because the PRD requires a flag to enable notifications. Existing flags keep their names and meanings.
- [risky] kiro-cli's opt-in status and terms note come from a harnessify-side table in src/cli/harnessify/provider-notes.ts. The adapter, the registry and the automatic provider list are not changed. The opt-in status is taken from the person's statement, not from registry metadata.
- [risky] The Kiro note uses the person's wording verbatim. The sentence quoted in the research report is not used, because it came from summarising fetches and is unverified.
- [risky] watch --json prints one JSON object after the run ends and does not stream events. Streaming is human-mode only.
- [risky] The run files (event log, final-state record, verification artifacts) use the names the existing pipeline already writes. The logical names in CONTEXT.MD are placeholders. Part A binds them to the real names by reading the existing writer, and the README records the mapping.
- [risky] The cancel marker (Phase 2) is a new file in the run folder. Existing run files are never modified.
- [defaulted] The runs root is <cwd>/runs, the folder observed in the repo status. Part A confirms this against the existing code.
- [defaulted] A run with no final-state record is reported as running, and watch keeps waiting until the user interrupts it. There is no timeout.
- [defaulted] Exit codes: 0 success, 1 failed, cancelled or unknown run, 2 usage error.
- [defaulted] Production poll interval is 300 ms. Tests inject 50 to 250 ms.
- [defaulted] Run ids must match ^[A-Za-z0-9_-]{1,100}$. Anything else is rejected as unknown before any path is built.
- [defaulted] Human event lines are the timestamp, the event type and a payload summary truncated to 160 characters.
- [defaulted] A verification check with no recorded result is shown as "not recorded".
- [defaulted] With --json, an unknown run id prints a JSON error object on stdout and exits 1.
- [defaulted] Phase 2 notifier uses a System.Windows.Forms NotifyIcon balloon, started with powershell.exe through execFile, with the title and body passed as environment variables. Failures are ignored.
- [safe] The config key for notifications is "notify" (boolean, default false) in the existing OSA config file. It is read only in Phase 2.
- [safe] TypeScript, the module format and tsconfig stay as they are in the repo. No TypeScript upgrade is made.
- [safe] Tests use node:test, fixtures in fs.mkdtemp directories under os.tmpdir(), and injected fakes. They make no network calls and launch no provider binary.
- [safe] No new npm dependency. Verb arguments are hand-parsed. The existing osa parser is reused for the run path.
- [safe] watch and status only read run files and never write to the run folder.
- [risky] One entry file serves both bins (AC2), so routing is by argument shape: a verb, one argument not starting with "-", and at most one allowed flag. Everything else runs the osa path unchanged. Residual: `osa status page` is treated as a run command, and `harnessify watch <typo>` falls to the osa path as a goal. AC2 and AC9 force this; the README records it.
- [risky] The start-of-run summary and the Kiro terms note are written to stderr on every run, including osa runs, because the shared entry cannot tell the bins apart. stdout is unchanged.
- [risky] --notify is the one new flag, accepted by both bins and by watch. This overrides the default of adding no flags, because the request requires a flag to enable notifications. Existing flags keep their names and meanings.
- [risky] kiro-cli's opt-in status and terms note come from a harnessify-side table in src/cli/harnessify/provider-notes.ts. The adapter, the registry and the automatic provider list are unchanged. Opt-in status comes from the person's statement, not registry metadata.
- [risky] The Kiro note uses the person's wording verbatim. The Kiro pricing page was not opened and no URL was guessed, so the wording is unverified.
- [risky] watch --json prints one JSON object after the run ends and does not stream. Streaming is human-mode only.
- [risky] Run files use the names the existing pipeline already writes. The logical names in CONTEXT.MD are placeholders, bound in Part A and recorded in the README.
- [risky] The cancel request (Phase 2) is a new file, CANCEL_REQUEST, in the run folder. Existing run files are never modified.
- [risky] resume and cancel call the existing functions in src/cli/run.ts or its neighbours. Cancel uses the existing kill mechanism, extended to taskkill /T /F on Windows and a process-group kill on POSIX.
- [risky] On POSIX, the pipeline's child build process starts in its own process group so cancel can signal the group. This changes the child spawn call in src/cli/run.ts on POSIX only.
- [risky] Kiro is treated as opt-in with a caveat based on the person's statement, even if registry metadata does not say so.
- [risky] The Kiro pricing page is named but no link was given, so it was not opened and no URL was guessed.
- [risky] A notification's content is limited to fixed words, the validated run id and the verification values. The goal text is never sent.
- [defaulted] The runs root is <cwd>/runs. Part A confirms this against the existing code.
- [defaulted] A run with no final-state record is running, and watch waits until the user interrupts it. There is no timeout.
- [defaulted] Exit codes: 0 success; 1 failed, cancelled or unknown run, or a refused resume or cancel; 2 usage error from runHarnessify.
- [defaulted] The Phase 2 default notifier is a System.Windows.Forms NotifyIcon balloon on Windows (powershell.exe via execFile), osascript on macOS and notify-send on Linux. Failures are ignored.
- [defaulted] A notification is sent once per watched or foreground run that ends, for every end status.
- [defaulted] Every registry provider id gets a PROVIDER_NOTES row. A provider with no stated opt-in or caveat gets optIn false and caveat null.
- [defaulted] A non-boolean notify config value is treated as false, with a warning on stderr.
- [safe] The config key for notifications is "notify" (boolean, default false) in the existing OSA config file, read only in Phase 2.
- [safe] harnessify is the same program as osa, added as a second bin entry that points to the same built entry file.
- [safe] TypeScript, the module format and tsconfig stay as they are. No TypeScript upgrade.
- [safe] Tests use node:test, fixtures in fs.mkdtemp directories under os.tmpdir(), and injected fakes. No network calls and no provider binary.
- [safe] watch and status only read run files and never write to the run folder. The only write is the Phase 2 cancel request.
- [safe] The build-swarm modules are not touched.
