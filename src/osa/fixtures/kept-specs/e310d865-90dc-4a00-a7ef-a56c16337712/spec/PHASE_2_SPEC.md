# Phase 2: resume, cancel, desktop notification, and Phase 1 review fixes

## Goal
`harnessify resume <run-id>` and `harnessify cancel <run-id>` work from a terminal by reusing the existing carry-on and cancel mechanisms. An optional desktop notification fires once when a watched or foreground run ends. A run started from the terminal gets a final-state record, so `watch` ends for it. The Phase 1 review findings listed below are fixed. This phase completes the request.

## Phase 1 review findings carried into this phase
- F1 (AC15, AC16). The start-of-run summary lists only the two build seats (`seatPlan.pair`). Roles resolved on other providers (planner, researcher, crossChecker, lateralArchitecture, implication, redTeam, application) are not listed, so a role on kiro-cli gets no Kiro note. Fixed in Part B.
- F2 (routing safety). A verb-shaped command with a flag that is not allowed falls through to the goal path: `harnessify watch abc --yes` starts an unattended build with the prompt "watch abc", and `watch <id> --json --notify` (four words) is never routed. Fixed in Part A.
- F3. A run started with `osa "<goal>"` or `harnessify "<goal>"` writes no final-state record (only the MCP path writes `mcp-result.json`), so `watch` never ends for it. Fixed in Part A.
- F4. The tailer prints its "shrank" warning on every poll while the file stays short. Part A prints it once until the file grows past the saved offset again.
- F5 (AC3, AC20, for the person to decide). Phase 1 edited two existing test expectations (`src/osa/spec-reply.test.ts`, `src/osa/plain-choices.test.ts`). Those tests already failed before the phase began, because the shared fixture gained a `[safe]` tag in an earlier commit. Phase 1 also changed `src/osa/pipeline.ts`, which is outside the declared paths, because the one-shot flow lives there and not in `src/cli/run.ts`. This phase does not undo or extend either change except as declared below.

## Scope (declared change paths for this phase)
- `src/cli/harnessify/**` (new and existing modules and tests).
- `src/cli/main.ts`: the foreground run wrapper, `--notify` on the goal path, the verb route call.
- `src/osa/pipeline.ts`: the start-of-run summary hook only (F1). No other change.
- `src/domain/osa-config.ts` and `src/util/config-file.ts`: the `notify` key.
- `README.md`: the harnessify section.
- Unchanged: `src/cli/run.ts`, every file under `src/mcp/`, `src/adapters/kiro-cli.ts`, the provider registry and automatic provider list, build-swarm modules, `package.json`.

## Run files added by this phase (all new, all under `.osa/runs/<run-id>/`)
| Logical name | File | Written by | Shape |
|---|---|---|---|
| FOREGROUND_RECORD | `cli-run.json` | main.ts, once, before the pipeline starts | `{ runId, pid, host, startedAt }` |
| CLI_FINAL_STATE | `cli-result.json` | main.ts, once, after the pipeline ends | `{ finished_at, report, error, cancelled }`, the same shape as `mcp-result.json` |
| CANCEL_REQUEST | `cancel-request.json` | `harnessify cancel`, exclusive create | `{ runId, requestedAt }` |

No existing run file is modified, truncated or deleted. The only delete is `cancel` removing the request file that the same command created, when the cancel fails.

## Part A (first agent): routing, run store, foreground record, resume and cancel

### Files
- `src/cli/harnessify/route.ts`, `index.ts`: routing rule below; `resume` and `cancel` handlers; `--accept-risky` for resume.
- `src/cli/harnessify/run-store.ts`: CLI final state, cancel request, status precedence.
- `src/cli/harnessify/tailer.ts`: F4.
- `src/cli/harnessify/control.ts`: cancel request, default resume, default cancel, the foreground cancel watcher.
- `src/cli/main.ts`: the foreground wrapper.
- Tests: `control.test.ts`, `resume-cancel.test.ts`, `foreground.test.ts`; updates to `route.test.ts`, `run-store.test.ts`, `tailer.test.ts`.

### Interfaces (declarations only)
```ts
export interface CancelRequest { runId: string; requestedAt: string }
export interface ForegroundRecord { runId: string; pid: number; host: string; startedAt: string }

// HarnessifyDeps gains (existing members keep their names and meanings):
resume(runId: string, opts: { acceptRisky: boolean }): Promise<number>;
cancel(runId: string): Promise<number>;
notify(message: NotifyMessage): Promise<void>;   // Part B
notifyConfig: boolean;                           // Part B

export interface CancelDeps {
  runsDir: string;
  graceMs: number;            // default 30000
  pollIntervalMs: number;     // default 500
  isAlive(pid: number): boolean;
  processName(pid: number): Promise<string | null>;
  killTree(pid: number): Promise<boolean>;   // true when the kill command succeeded
  hostName(): string;
  now(): number;
}

export function watchForCancel(runsDir: string, runId: string, abort: AbortController, pollIntervalMs: number): { stop(): void };
```

### Routing (replaces the Phase 1 rule)
- A command is routed to harnessify when argv[0] is `watch`, `status`, `resume` or `cancel`, argv has at least two words, argv[1] does not start with `-`, and every word after argv[1] starts with `-`.
- Allowed flags: `watch`: `--json`, `--notify`; `status`: `--json`; `resume`: `--accept-risky`; `cancel`: none. An unknown or repeated flag is a usage error (exit 2), and no build starts.
- A bare verb (`harnessify watch`) and a verb followed by more plain words (`osa status page for my app`) still go to the goal path unchanged.
- Update `route.test.ts`: `watch abc --yes` and `status abc --verbose` are now routed and return 2; `watch abc --json --notify` is routed and accepted.

### Run status precedence (run store)
FINAL_STATE is `mcp-result.json` if it exists and parses, else `cli-result.json`. When both parse, the one with the later `finished_at` wins.
1. A final state that is completed gives completed, whatever a cancel request says.
2. A cancel request with no final state, or with a final state that is not completed, gives cancelled.
3. Otherwise a failed or cancelled final state gives that status, and no final state gives running.
A `cancel-request.json` that does not parse, or names a different run id, is ignored. `RunSnapshot` keeps its shape.

### Foreground wrapper (main.ts, goal path only, both bins)
- Mint the run id in main.ts and pass it as `deps.runId`, so the record names the run the pipeline writes.
- Before the pipeline starts, write `cli-run.json` (pid = `process.pid`, host = `os.hostname()`).
- Run the pipeline inside the existing `runCancelScope` with an AbortController. Start `watchForCancel`: it polls for `cancel-request.json` for this run and aborts the controller when it appears. The existing abort path then stops the provider process trees (`taskkill /T /F` on Windows, the process group on POSIX, in `src/util/exec.ts`).
- After the pipeline returns or throws, stop the watcher, then write `cli-result.json`. `cancelled` is true when the controller was aborted; then `report` and `error` are null, as in the MCP writer. A write failure prints a warning to stderr and does not change the exit code.
- stdout, the exit code and every existing flag keep their behaviour. `--from-spec`, `--yes` and `--accept-risky` are unchanged.

### resume `<run-id>` [--accept-risky]
- An invalid or unknown id prints `error: unknown run <id>` to err and returns 1.
- A run whose status is not failed or cancelled is refused (exit 1) without calling resume. So is a run whose event log has no `build_started` event. The message says that a run waiting at the approval gate is approved with `osa_build`, because approving it from here would build a spec nobody was shown.
- Otherwise call `deps.resume(runId, { acceptRisky })` and return 0 when it returns 0, else 1.
- Default resume reuses the MCP carry-on functions by import only (`osaRunStatus`, `startOsaBuild`, `waitForJobs` from `src/mcp/tools/osa.ts`; that file is not changed):
  - The run needs `plan-request.json` (written by `osa_plan`). Without it (a run started from the command line) resume refuses with exit 1 and says the command line has no carry-on for that run yet. A non-UUID id is refused the same way.
  - Read `spec_sha256` from `osaRunStatus`. Call `startOsaBuild` with `decision: "lock"`, that hash, and `accept_risky_assumptions` true only when `--accept-risky` was given. A refusal is printed verbatim to err and returns 1.
  - On `started`, print the message to err, wait for the job in this process, then return 0 when the run store reports completed, else 1.
- Known limit, recorded in the README: while a resumed MCP run is building, `watch` in another terminal still sees the earlier `mcp-result.json` until the job writes a new one. That file is not deleted.

### cancel `<run-id>`
Steps, in order; each refusal writes nothing.
1. An invalid or unknown id returns 1. A run whose status is not running is refused, exit 1.
2. No `cli-run.json` (the run was started through MCP, or before this phase): refuse, exit 1. The message says to stop it with `osa_cancel` in the tool that started it.
3. The record's host differs from this machine: refuse, exit 1.
4. Create `cancel-request.json` with an exclusive create. If it already exists, print an error and return 1.
5. Call `deps.cancel(runId)`. Default cancel:
   - The recorded pid is not alive: print that the run's process had already ended, keep the request, return 0. Status now reports cancelled.
   - Otherwise wait up to `graceMs` for a final state. A cancelled final state returns 0. A completed one prints that the run finished before the cancel took effect and returns 1.
   - Grace expired with the pid alive: force-stop the tree only if `processName(pid)` contains `node` (case-insensitive). This guards against a reused pid. Windows: `taskkill /PID <pid> /T /F` through execFile with an argument array. POSIX: SIGTERM to the pid, SIGKILL after 5 seconds if it is still alive. On success return 0.
   - The name check fails, or the kill fails: remove the request this command created and return 1.
6. Afterwards `status` and `watch` report cancelled. `watch` prints a FAILED final line and exits 1.

### Edge cases and tests (Part A)
- resume-cancel.test.ts (fake resume and fake cancel injected):
  - AC13: on a failed fake run with `build_started`, resume calls the fake resume exactly once with that id; `--accept-risky` reaches it as `acceptRisky: true`.
  - Resume on a running run, an unknown id, and a failed run without `build_started`: the fake is not called; exit 1.
  - AC14: on a fake running run with `cli-run.json` and no final state, cancel writes the request and calls the fake cancel once, and a later `status --json` reports `cancelled`.
  - Cancel on a completed run, on a run with no `cli-run.json`, and a second cancel on the same run: exit 1, no new request file, fake not called again.
  - A fake cancel that fails: the request file created by this command is removed; exit 1.
- control.test.ts (injected fakes, no real process killed): Windows kill uses taskkill with `/PID`, the pid, `/T` and `/F` as separate arguments and no shell; POSIX sends SIGTERM then SIGKILL after the grace; a pid whose name lacks `node` is not killed; a dead pid returns 0 without a kill; `watchForCancel` aborts within two poll intervals after the request appears and ignores a request for another id.
- foreground.test.ts: with fake providers, the goal path writes `cli-run.json` before the first provider call and `cli-result.json` after the end. A request written mid-run aborts the run, and `cli-result.json` then has `cancelled: true`. stdout is byte-identical with and without the wrapper's files.
- run-store.test.ts: every precedence row, both final-state files present, and a malformed or foreign cancel request.
- tailer.test.ts: a shrink produces one warning across several polls.

## Part B (second agent): notification, config key, summary fix, README

Continue from Part A's commits. Change Part A's modules only to fix a defect found by a Part B test, and say so in the commit message.

### Files
- `src/cli/harnessify/notify.ts`: the notifier and its per-OS commands.
- `src/cli/harnessify/index.ts`: the notification after `watch` ends.
- `src/cli/main.ts`: `--notify` on the goal path, and the notification after `cli-result.json` is written.
- `src/domain/osa-config.ts`, `src/util/config-file.ts`: the `notify` key.
- `src/cli/harnessify/plan-summary.ts`, `src/osa/pipeline.ts` (hook only): F1.
- `README.md`.
- Tests: `notify.test.ts`; additions to `plan-summary.test.ts`, `parity.test.ts`, `watch-status.test.ts`, `foreground.test.ts`.

### Interfaces (declarations only)
```ts
export interface NotifyMessage { title: string; body: string }
export type Exec = (file: string, args: readonly string[], opts: { env: Record<string, string>; timeoutMs: number; windowsHide: true }) => Promise<void>;
export function defaultNotifier(platform: NodeJS.Platform, exec: Exec, env: Readonly<Record<string, string>>): (m: NotifyMessage) => Promise<void>;
export function notifyMessageFor(s: RunSnapshot): NotifyMessage;
export function summarizePlan(seats: readonly PlanSeatView[], roles?: readonly PlanSeatView[]): string[];
```

### Behaviour
- Enabled when `--notify` is given (on `watch`, or on the goal path of either bin) or when the config key `notify` is true. Off by default.
- Sent once when a watched run ends, after the final output (human or JSON), and once when a foreground run ends, after `cli-result.json` is written. Never sent for a run that is still running, or for an unknown id.
- Title: `OSA run completed`, `OSA run failed` or `OSA run cancelled`. Body: `<runId> | tests: <tests> | typecheck: <typecheck> | review: <verdict>`. The goal text is never sent.
- Best effort: any notifier error or timeout (10 s) is caught, prints nothing to stdout, and does not change the exit code.
- Default notifier, execFile only, never `shell: true`, and the child environment is `withoutCredentials` from `src/util/safe-env.ts` plus the variables below:
  - Windows: `powershell.exe -NoProfile -NonInteractive -Command <fixed script>`, a System.Windows.Forms NotifyIcon balloon. The title and body arrive only in `OSA_NOTIFY_TITLE` and `OSA_NOTIFY_BODY`; the script string is a constant.
  - macOS: `osascript` with a fixed `on run argv` script, and the title and body as separate argv entries.
  - Linux: `notify-send -- <title> <body>`.
  - Other platforms: no-op.
- Config: the top-level key `notify` in `osa.config.json`. The schema accepts it with any value. The loader turns a non-boolean value into false and adds a warning to the loader's warnings, which are printed to stderr. Every other key keeps strict validation. `watch` reads the config from the current folder; a config that fails to load gives `notifyConfig: false` and one warning on err, and watch carries on.
- F1, plan summary: the header stays `Plan: <n> seats`, counting the build seats. Each resolved role that is not null adds `role <name>: provider <provider>, model <model or "(none)">` after the seat lines. The opt-in lines, `note:` lines and the Kiro block are computed over the distinct providers of seats and roles together. The pipeline hook passes `resolvedRoles.seats` when it is not null; otherwise it passes no roles. The hook stays where it is, after the plan is built and before the first stage call.
- README: document resume (with `--accept-risky` and its refusals), cancel (terminal runs only, the grace and forced stop), the new routing rule, `--notify` and the `notify` key, the three new run files, the status precedence, the resume `watch` limit, and that the liveness probes and the Kiro model listing that decide the plan run before the summary.

### Edge cases and tests (Part B)
- notify.test.ts:
  - AC10: a fake foreground run with no flag and no config never calls the fake notifier. The same holds for a watched run.
  - AC11: `--notify` on a watched run, `--notify` on a fake foreground run, and `notifyConfig` true each call the fake notifier exactly once.
  - S1: a run whose review verdict is ``; $(calc) `whoami` "'`` produces a body passed only as one argv entry (macOS, Linux) or one environment value (Windows). The script strings equal the constants and contain no part of the verdict, and exactly one exec call is made.
  - A notifier that throws, and one that never resolves, leave the exit code unchanged.
  - A non-boolean `notify` value is treated as false with one warning on err.
  - Every exec call uses an argument array and sets no shell option.
- plan-summary.test.ts: a role on kiro-cli with build seats on other providers gives the role line, the opt-in line and the Kiro block (AC16); a plan with no kiro-cli anywhere has no Kiro text; the existing Phase 1 cases still pass unchanged.
- parity.test.ts: AC15 still holds with roles configured. Every summary line precedes the first stage call.
- Phase 1 tests keep passing. Only `route.test.ts` changes its expectations, for the routing rule above, and the commit message says so.

## Rules for both agents
- Run only the tests for the files you change and their dependents, plus `npm run typecheck` before your final commit. OSA runs the full suite itself; do not run it repeatedly.
- Do not edit any existing test outside `src/cli/harnessify/`. If one fails, fix the code within the declared paths, or stop and report it in the handoff.
- Tests use fakes only: no real provider binary, no real notifier, no real kill, no network. Temp folders come from `fs.mkdtemp` under `os.tmpdir()` and are removed in `t.after`, after pollers and watchers are stopped.
- Run ids are validated before any path is built. Child processes use execFile with argument arrays. No new npm dependency.
- Final checks: changed files are within the declared paths; `src/adapters/kiro-cli.ts`, the registry, the automatic provider list and `src/mcp/**` are unchanged since the phase began; `package.json` is unchanged.

## Acceptance-criteria mapping
- AC1: Phase 1 (parity.test.ts); Phase 2 keeps it passing.
- AC2: Phase 1 (package.json bin entries).
- AC3: Phase 1; Phase 2 adds no flag change except the new `--notify`, and edits no existing osa test (F5 left to the person).
- AC4: Phase 1 (watch DONE line).
- AC5: Phase 1 (watch FAILED line); Phase 2 adds the cancelled case.
- AC6: Phase 1 (live events within 3 seconds).
- AC7: Phase 1 (status exit 0).
- AC8: Phase 1 (--json single object).
- AC9: Phase 1 (unknown id); Phase 2 extends it to resume and cancel.
- AC10: Phase 2 Part B, notify.test.ts.
- AC11: Phase 2 Part B, notify.test.ts.
- AC12: Phases 1 and 2, package.json unchanged in Phase 2.
- AC13: Phase 2 Part A, resume-cancel.test.ts.
- AC14: Phase 2 Part A, resume-cancel.test.ts.
- AC15: Phase 1 (parity.test.ts order check); Phase 2 Part B covers roles (F1).
- AC16: Phase 1 (plan-summary.test.ts); Phase 2 Part B covers kiro-cli in a role (F1).
- AC17: Phases 1 and 2, kiro-cli adapter unchanged.
- AC18: Phases 1 and 2, automatic provider list unchanged.
- AC19: Phases 1 and 2, sequential and MCP tests pass and `src/mcp/**` is unchanged.
- AC20: Phases 1 and 2, declared paths only (the Phase 1 deviations are listed in F5).
- AC21: Phase 2 final check, `npm run typecheck` and `npm test` exit 0.
- AC22: Phases 1 and 2, fakes only.

## Documentation sources
- https://nodejs.org/api/child_process.html (execFile, argument arrays, the `shell` option)
- https://nodejs.org/api/process.html (process.kill, signals, platform)
- https://nodejs.org/api/fs.html (open with the `wx` flag for exclusive create)
- https://learn.microsoft.com/windows-server/administration/windows-commands/taskkill
- https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/about_pwsh
- https://developer.apple.com/library/archive/documentation/LanguagesUtilities/Conceptual/MacAutomationScriptingGuide/DisplayNotifications.html
- https://specifications.freedesktop.org/notification-spec/latest/
- https://kiro.dev/pricing/

## Out of scope
- Carry-on for runs started from the command line (they have no `plan-request.json`); resume refuses them and says so.
- Cancelling MCP-started runs from the terminal; use `osa_cancel`.
- Any change to `src/mcp/**`, the kiro-cli adapter, the provider registry, the automatic provider list, build-swarm modules, `src/cli/run.ts` or `package.json`.
- A TUI, a dashboard, streaming `watch --json`, a liveness timeout in `watch`, and npm publishing.

## Spec assumptions
- [risky] The foreground run path in main.ts writes `cli-run.json` and `cli-result.json`. They are new files; without them `watch`, cancel and the foreground notification cannot work for terminal runs.
- [risky] Cancel stops a terminal run cooperatively through the existing abort path. It force-stops the process tree only after a 30 s grace and a process-name check. This replaces the Phase 1 plan to change the child spawn in `src/cli/run.ts`, which does not run the one-shot flow.
- [risky] Resume reuses `startOsaBuild` by import, so it covers MCP-planned runs only. This leaves a gap against "a run started from the terminal can be resumed"; the person decides whether a command-line carry-on is wanted.
- [risky] `--accept-risky` on resume keeps the meaning it has on the osa goal path: the person accepts every risky assumption. Without it, resume never sets acceptance.
- [risky] The routing rule changes so that a verb-shaped command never starts a build by accident.
- [risky] `src/osa/pipeline.ts` changes only in the summary hook (F1), continuing the Phase 1 deviation.
- [defaulted] Cancel grace 30 s, watcher poll 500 ms, POSIX SIGKILL after 5 s, notifier timeout 10 s.
- [safe] A notification body contains only fixed words, the run id and the verification values.
