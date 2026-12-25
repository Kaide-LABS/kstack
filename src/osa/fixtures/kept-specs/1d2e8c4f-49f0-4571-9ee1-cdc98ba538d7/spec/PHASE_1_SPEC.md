# Phase 1: Active monitoring of build turns

## Goal
A build turn is no longer stopped at a fixed time. It is stopped only after a stall window with no sign of life (default 600000 ms) or when the hard ceiling is reached (`providers.turnTimeoutMs`, new default 7200000 ms). Signs of life are process output, repository file changes, new commits, provider session-log growth, and running descendant processes. A stop kills the whole provider process tree on Windows (including the `cmd.exe` shim), Linux and macOS. The failure message says "stalled" or "hit the hard ceiling" and names the last sign of life and its time. Existing configs that set `turnTimeoutMs` keep loading, and the README documents its new meaning.

## Scope
- Config: `providers.turnStallMs` (new); `providers.turnTimeoutMs` is reinterpreted as the build-turn ceiling with a new default. Matching fields go into `RunConfig` and `DriveConfig`, and pipeline/driver threading is added.
- `src/util/exec.ts`: the optional activity watchdog and a reliable tree kill for monitored runs.
- New: `src/domain/turn-limits.ts`, `src/util/process-tree.ts`, `src/dispatch/activity.ts`.
- `src/dispatch/failure-kind.ts`: kinds `stalled` and `ceiling`, and the message builder.
- `src/dispatch/turn.ts` and `src/dispatch/run-loop.ts`: build turns are monitored.
- Tests with fake provider CLIs and short injected windows. README.
- Unchanged: text calls, adapters' argv, session ids (Phase 2), resume (Phase 3), the continuity/hash/attestation logic.

## Part A (first agent)

The core implementation plus its unit tests. Finish with at least one commit, e.g. `feat: activity-based stall detection for build turns`. Run `npm run check` before committing.

### A.1 `src/domain/run.ts` (edit)
Add the following, exported, next to `RawInvocationResult`:
```ts
export const ACTIVITY_KINDS = ["output", "file_change", "commit", "session_log", "child_process"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
/** One sign of life. `at` is epoch ms (Date.now() clock). */
export interface ActivityEvent { readonly kind: ActivityKind; readonly at: number; readonly detail: string; }
/** Why and when the activity watchdog stopped a process. */
export interface ProcessStop {
  readonly reason: "stall" | "ceiling";
  readonly startedAt: number;          // epoch ms of the (first) spawn
  readonly stoppedAt: number;          // epoch ms the stop was decided
  readonly stallMs: number;
  readonly ceilingMs: number;
  readonly lastActivity: ActivityEvent | null; // null = no sign of life since spawn
  readonly probeErrors: readonly string[];     // <= 3 distinct probe error texts
}
/** Build-turn monitoring parameters; the hard ceiling is TurnRequest.timeoutMs. */
export interface TurnMonitor { readonly stallMs: number; readonly pollMs: number; }
```
- `RawInvocationResult` gains `readonly stop?: ProcessStop;`. It is present only when the activity watchdog stopped the process, and in that case `timedOut` is also `true`.
- `TurnRequest` gains `readonly monitor?: TurnMonitor;` with the doc comment "a ProviderAdapter must never read this field".
- `RunConfigShape`: `turn_timeout_ms` default changes to `7_200_000` (bounds unchanged). Its doc comment changes to "hard ceiling for one build turn". Add `turn_stall_ms: z.number().int().min(1000).max(7_200_000).optional()` with the doc comment "stall window; absent = DEFAULT_TURN_STALL_MS".

### A.2 `src/domain/turn-limits.ts` (new)
```ts
export const DEFAULT_TURN_STALL_MS = 600_000;
export const DEFAULT_TURN_CEILING_MS = 7_200_000;
export interface TurnLimits { readonly ceilingMs: number; readonly stallMs: number; readonly pollMs: number; }
/** min(5000, max(50, floor(stallMs / 4))). */
export function derivePollMs(stallMs: number): number;
/** ceilingMs = timeoutMs; stallMs = min(stallMs ?? DEFAULT_TURN_STALL_MS, timeoutMs); pollMs = derivePollMs(stallMs). Pure. */
export function resolveTurnLimits(i: { readonly timeoutMs: number; readonly stallMs?: number | undefined }): TurnLimits;
/** resolveTurnLimits({ timeoutMs: p.turnTimeoutMs, stallMs: p.turnStallMs }). */
export function effectiveTurnLimits(p: { readonly turnTimeoutMs: number; readonly turnStallMs: number }): TurnLimits;
```

### A.3 Config schemas and threading (edit)
- `src/domain/osa-config.ts` `ProvidersConfig`:
  - `turnTimeoutMs: z.number().int().min(1000).max(7_200_000).default(7_200_000)`, with the doc comment "Hard ceiling for one build-phase turn (total run time, whatever its activity). Formerly a fixed limit (default 30 min); a value set in an existing config now caps the turn at that value."
  - Add `turnStallMs: z.number().int().min(1000).max(7_200_000).default(600_000)`, with the doc comment "Build-turn stall window: stopped after this long with no sign of life."
  - `textTimeoutMs` is unchanged.
- `src/domain/driver.ts` `DriveConfig`: `turn_timeout_ms` default becomes `7_200_000`. Add `turn_stall_ms` with the same optional schema as `RunConfig`.
- `src/dispatch/driver-loop.ts`: **export** `buildPhaseRunConfig` and add `...(config.turn_stall_ms !== undefined ? { turn_stall_ms: config.turn_stall_ms } : {})`.
- `src/osa/pipeline.ts` (the `DriveConfig.parse({...})` near `turn_timeout_ms: config.providers.turnTimeoutMs`): add `turn_stall_ms: config.providers.turnStallMs`.
- `src/domain/driver.test.ts`: update the single assertion of the old default (`1_800_000`) to `7_200_000`. Change nothing else in that file.

### A.4 `src/util/process-tree.ts` (new; must not import `node:child_process`)
```ts
export interface ProcessRow { readonly pid: number; readonly ppid: number; }
/** One whole-table snapshot via runProcess (timeout 15000 ms, noShellFallback: true). Never throws. */
export async function listProcessTable(): Promise<{ readonly rows: readonly ProcessRow[] } | { readonly error: string }>;
/** Pure BFS from rootPid over a ppid->children map with a visited set; returns descendants with depth >= minDepth (root is depth 0), each with its depth. */
export function descendantsOf(rootPid: number, rows: readonly ProcessRow[], minDepth: number): readonly { readonly pid: number; readonly depth: number }[];
/** process.kill(pid, 0): true if it does not throw, or throws EPERM; false on ESRCH. */
export function isPidAlive(pid: number): boolean;
```
- On POSIX, run `ps` with args `["-A", "-o", "pid=", "-o", "ppid="]` and parse whitespace-separated integer pairs, one per line, skipping lines that do not parse.
- On `win32`, run `powershell.exe` with args `["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.ParentProcessId }"]` (the script contains no double quotes) and parse it the same way.
- A non-zero exit, a spawn failure or zero parsed rows returns `{ error: "<command>: <reason>" }`.

### A.5 `src/util/exec.ts` (edit): activity watchdog and tree kill
Add and export:
```ts
export interface ProbeContext { readonly pid: number | undefined; readonly viaCmdShim: boolean; readonly startedAt: number; }
export type ProbeSample =
  | { readonly fingerprint: string; readonly detail: string }   // change vs previous fingerprint = activity
  | { readonly busy: true; readonly detail: string }            // activity on every round it is returned
  | { readonly error: string }                                  // no evidence; text kept for the message
  | null;                                                       // no evidence
export interface ActivityProbe {
  readonly kind: ActivityKind;
  sample(ctx: ProbeContext): Promise<ProbeSample>;
  /** PIDs to kill individually after the tree kill if still alive (process-tree probe only). */
  trackedPids?(): readonly number[];
}
export interface ActivityMonitorOptions {
  readonly stallMs: number;
  readonly pollMs: number;
  readonly probes: readonly ActivityProbe[];
  readonly now?: () => number;      // default Date.now
  readonly killDrainMs?: number;    // default 5000
}
```
`RunProcessOptions` gains `readonly activity?: ActivityMonitorOptions;`. Its doc comment says that when it is set, `timeoutMs` is the hard ceiling.

Behaviour when `activity` is set. When it is absent, the existing code path is unchanged.
1. `startedAt = now()` at the first spawn attempt. On the Windows ENOENT relaunch, the first attempt's timers are cleared, and the relaunch runs with the same `startedAt` and with `viaCmdShim: true`. The direct attempt has `viaCmdShim: false`.
2. On POSIX, spawn with `detached: true`. On Windows, `detached` stays false. Everything else (`shell:false`, `windowsHide`, stdio pipes, closed or written stdin, output caps) is unchanged.
3. `lastActivity = null` and `lastActivityAt = startedAt`. Each stdout or stderr `data` chunk sets `lastActivity = { kind: "output", at: now(), detail: "stdout (+<n> bytes)" }` (or `stderr`).
4. The ceiling timer is `setTimeout(stop("ceiling"), o.timeoutMs)`.
5. The poll chain is a `setTimeout` of `pollMs` that starts a round. Rounds never overlap. A round calls every probe's `sample(ctx)` in parallel; a rejected promise counts as `{ error: String(reason) }`. When the round ends, if the process has already settled the results are discarded. Otherwise, for each probe in order:
   - `fingerprint`: the first one becomes the baseline (not activity); a different value from the previous fingerprint records activity `{ kind: probe.kind, at: now(), detail }` and becomes the new baseline.
   - `busy`: records activity `{ kind, at: now(), detail }`.
   - `error`: the text is added to `probeErrors` if it is new and fewer than 3 are stored.
   - `null`: nothing.
   - Then, if `now() - lastActivityAt >= stallMs`, call `stop("stall")`. Otherwise schedule the next round after `pollMs`.
6. `stop(reason)` is idempotent and does nothing after settle:
   - Record `stop = { reason, startedAt, stoppedAt: now(), stallMs, ceilingMs: timeoutMs, lastActivity, probeErrors }`, set `timedOut = true`, and clear the poll and ceiling timers.
   - Run `killTreeAndWait(child)`:
     - win32: spawn `taskkill` `["/pid", String(pid), "/T", "/F"]` (`windowsHide`, `stdio: "ignore"`) and wait for its exit, or 10000 ms. Then, if `isPidAlive(pid)`, call `child.kill("SIGKILL")`.
     - POSIX: `process.kill(-pid, "SIGTERM")`. After 5000 ms, if the child has not closed, `process.kill(-pid, "SIGKILL")`. If ESRCH or another error is thrown, fall back to `child.kill(...)`.
   - Then, for every PID returned by any probe's `trackedPids?.()` that is still alive: win32 runs `taskkill /pid X /T /F`; POSIX runs `process.kill(X, "SIGKILL")`. All errors are ignored.
   - Then a drain timer (`killDrainMs`) starts. If `close` has not fired by then, call `child.stdout?.destroy()` and `child.stderr?.destroy()` and settle with `exitCode: null, signal: null`.
7. `settle` also clears the poll chain and the drain timer, and includes `stop` in the result only when step 6 ran.
8. The cancel scope keeps working: on abort, a monitored child is killed with `killTreeAndWait`.
9. The legacy `killProcessTree` and the non-monitored timeout path are not changed.

### A.6 `src/dispatch/failure-kind.ts` (edit)
- `FailureKind` gains `"stalled" | "ceiling"`.
- Export `formatDuration(ms)`: under 1000 → `"<ms> ms"`; under 60000 → `"<round(ms/1000)>s"`; otherwise `"<h>h <m>m <s>s"`, leaving out leading zero units (for example `"10m 0s"`, `"2h 0m 0s"`).
- Export the kind labels: `output` → "process output", `file_change` → "file change in the repository", `commit` → "new commit", `session_log` → "provider session log growth", `child_process` → "running child process".
- Export `describeStop(stop: ProcessStop): string`, exactly:
  - The last-sign-of-life clause: `Last sign of life: <label> (<detail>) at <new Date(at).toISOString()>.`, or if `lastActivity` is null, `Last sign of life: none since the turn started at <ISO of startedAt>.`
  - stall: `The build turn stalled: no sign of life for <formatDuration(stoppedAt - lastAt)> (stall window <formatDuration(stallMs)>), so it was stopped. ` + clause. `lastAt` is `lastActivity?.at ?? startedAt`.
  - ceiling: `The build turn hit the hard ceiling of <formatDuration(ceilingMs)> (providers.turnTimeoutMs) and was stopped. ` + clause.
  - If `probeErrors` is non-empty, append ` Some activity checks could not run: <errors joined with "; ">.`
- `classifyFailure`: as its **first** check, `if (raw.stop !== undefined) return { kind: raw.stop.reason === "stall" ? "stalled" : "ceiling", plain: describeStop(raw.stop) }`. Every other branch is unchanged.
- `labelFailure`: also adds `...(raw.stop !== undefined ? { stop: raw.stop } : {})` to the details. The class and message format (`${provider}: ${plain}`) are unchanged.

### A.7 `src/dispatch/activity.ts` (new)
```ts
export interface ActivityProbeInput { readonly provider: ProviderId; readonly repoDir: string; readonly cwd: string; readonly env: Readonly<Record<string, string>>; readonly now?: () => number; readonly homeDir?: string; }
export function commitProbe(repoDir: string): ActivityProbe;          // kind "commit"
export function fileChangeProbe(repoDir: string): ActivityProbe;      // kind "file_change"
export interface WatchTarget { readonly path: string; readonly type: "file" | "dir"; readonly depth?: number; readonly suffix?: string; }
export function sessionLogProbe(targets: () => readonly WatchTarget[]): ActivityProbe; // kind "session_log"
export function sessionLogTargets(input: ActivityProbeInput): readonly WatchTarget[];
export function encodeClaudeProjectDir(cwd: string): string;         // path.resolve(cwd).replace(/[^A-Za-z0-9]/g, "-")
export function processTreeProbe(list?: typeof listProcessTable): ActivityProbe; // kind "child_process"
export function defaultActivityProbes(input: ActivityProbeInput): readonly ActivityProbe[]; // [commit, fileChange, sessionLog(targets), processTree]
```
- **commitProbe:** runs `git` `["--no-optional-locks", "rev-parse", "--verify", "-q", "HEAD"]` through `runProcess` (cwd `repoDir`, timeout 10000). The fingerprint is the trimmed oid, or `"(no commits)"` on a non-zero exit with empty stdout. The detail is `new commit <oid first 12 chars>`. A spawn failure (exitCode null) returns `{ error }`.
- **fileChangeProbe:** runs `git` `["--no-optional-locks", "ls-files", "--modified", "--others", "--exclude-standard", "-z", "--", ":(top)", ":(exclude,top).osa", ":(exclude,top)node_modules"]` (timeout 10000). It sorts the paths, keeps the first 2000, and `stat`s each (`node:fs/promises`; a missing file becomes `"gone"`). The fingerprint is `sha256` (`node:crypto`) of `path\0size\0mtimeMs\n…`. It keeps the previous map and builds the detail from up to 3 changed or added or removed paths: `files changed: a, b, c`. A git failure returns `{ error }`.
- **sessionLogProbe:** for each target:
  - `file`: `size:mtimeMs`, or `absent`.
  - `dir`: walk up to `depth` (default 1), files whose name ends with `suffix` (if given), at most 500 files. Contributes `count:sumSize:maxMtimeMs`, or `absent`.
  - The fingerprint is all target parts joined. The detail is `session log grew (<path of the first target that changed>)`. Filesystem errors other than ENOENT return `{ error }`. Contents are never read.
- **sessionLogTargets**, with home = `input.homeDir ?? os.homedir()` and env from `input.env`:
  - claude-code: base = `env.CLAUDE_CONFIG_DIR || home/.claude`. enc = `encodeClaudeProjectDir(cwd)`. If `enc.length <= 200`: `[{ type: "dir", path: base/projects/enc, depth: 1, suffix: ".jsonl" }]`. Otherwise `[{ type: "dir", path: base/projects, depth: 2, suffix: ".jsonl" }]`.
  - opencode-cli: data = `env.OPENCODE_DATA || (win32 ? env.LOCALAPPDATA + "/opencode" : (env.XDG_DATA_HOME || home + "/.local/share") + "/opencode")`. Targets: file `data/opencode.db`, file `data/opencode.db-wal`, and dir `data/log` (depth 1, `.log`). If `LOCALAPPDATA` is missing on win32, return `[]`.
  - codex-cli: root = `env.CODEX_HOME || home/.codex`. Dirs `root/sessions/YYYY/MM/DD` for today and yesterday (local date from `input.now ?? Date.now`), depth 1, `.jsonl`.
  - copilot-cli: root = `env.COPILOT_HOME || home/.copilot`. Dir `root/session-state` (depth 2) and dir `root/logs` (depth 1).
  - antigravity-cli: `[]`.
- **processTreeProbe:** calls `list()`. An error returns `{ error }`. Otherwise it computes `descendantsOf(ctx.pid, rows, ctx.viaCmdShim ? 2 : 1)`, and remembers every descendant of depth 1 or more for `trackedPids()`. A non-empty set returns `{ busy: true, detail: "<n> running child process(es) (pids <first 5>)" }`; an empty set returns `null`. If `ctx.pid` is undefined, it returns `null`.

### A.8 `src/dispatch/turn.ts` and `src/dispatch/run-loop.ts` (edit)
- `RunTurnDeps` gains `readonly activityProbesFn?: (input: ActivityProbeInput) => readonly ActivityProbe[];`.
- `runTurn`: when `req.monitor !== undefined`, pass `activity: { stallMs: req.monitor.stallMs, pollMs: req.monitor.pollMs, probes: (deps.activityProbesFn ?? defaultActivityProbes)({ provider: deps.adapter.id, repoDir: req.repoDir, cwd: invocation.cwd, env }) }` to the spawn, using a conditional spread. `env` is the already-merged spawn env. Nothing else in `runTurn` changes: the early return on `!outcome.ok` stays, so a stopped turn's files are left as they are.
- `RunDispatchDeps` gains `readonly monitorOverride?: { readonly stallMs?: number; readonly pollMs?: number; readonly ceilingMs?: number };` (for tests only).
- `dispatchOneAttempt` computes `const limits = resolveTurnLimits({ timeoutMs: config.turn_timeout_ms, stallMs: config.turn_stall_ms })`, applies the override fields, and sets `timeoutMs: limits.ceilingMs` and `monitor: { stallMs: limits.stallMs, pollMs: limits.pollMs }` on the `TurnRequest`. `monitorOverride` must therefore be threaded into `DispatchOneAttemptInput`.
- The network retry (`isNetworkFailure`) is unchanged, so `stalled` and `ceiling` failures are not retried.

### A.9 Part A tests
Create the kit `src/dispatch/fake-provider-kit.test.ts`. It contains no `test()` calls; it only exports helpers.
- `writeScript(dir, name, source): Promise<string>` returns an absolute path.
- Source generators, each a Node ESM script string:
  - `silentAfterHello(ms)`: prints one line, then is silent for `ms`.
  - `writeFilesEvery(repo, everyMs, totalMs)`
  - `appendEvery(file, everyMs, totalMs)`
  - `commitEvery(repo, everyMs, totalMs)`: uses `git commit --allow-empty`.
  - `silentChild(childMs)`: spawns a silent `node -e` child, waits for it, exits 0.
  - `printEvery(everyMs)`: runs forever.
  - `grandchildForever(pidFile)`: spawns a long-lived child, writes both PIDs as JSON, then sleeps.
- `initRepo(dir)`: `git init` plus a user config, using `runProcess`.

Every test below spawns `process.execPath <script>` through `runProcess` with `activity`, using `stallMs` 400, `pollMs` 50, and the ceiling stated. Each sets `{ timeout: 20000 }`.

- `src/util/exec-activity.test.ts`:
  1. (AC1) `silentAfterHello(60000)`, probes `[commitProbe, fileChangeProbe, processTreeProbe]`, ceiling 10000. Expect `stop.reason === "stall"`, `timedOut`, `stop.lastActivity.kind === "output"`, and a stop before 5000 ms. `describeStop(stop)` matches `/stalled/`, `/process output/` and `/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/`.
  2. (AC2) `writeFilesEvery(repo, 100, 60000)`, probes `[fileChangeProbe, processTreeProbe]`, ceiling 2500. Expect `stop.reason === "ceiling"`, `stoppedAt - startedAt >= 2500`, and `lastActivity.kind === "file_change"`.
  3. (AC3) `appendEvery(file, 100, 1500)`, then exit 0. Probes `[sessionLogProbe(() => [{ type: "file", path: file }])]`, ceiling 10000. Expect exitCode 0 and no `stop`. Control: same script with `probes: []` gives `stop.reason === "stall"`.
  4. (AC4) `commitEvery(repo, 200, 1500)`, then exit 0. Probes `[commitProbe(repo)]`, ceiling 10000. Expect exitCode 0 and no `stop`. Control with `probes: []` gives a stall.
  5. (AC5) `silentChild(1500)`, probes `[processTreeProbe()]`, ceiling 10000. Expect exitCode 0 and no `stop`. Control with `probes: []` gives a stall.
  6. (AC6) `printEvery(100)`, probes `[]`, ceiling 1500. Expect `stop.reason === "ceiling"`. `describeStop` matches `/hit the hard ceiling/` and `/process output/`.
  7. Non-monitored regression: `runProcess` without `activity` on `silentAfterHello(60000)` with `timeoutMs` 500 gives `timedOut === true` and `stop === undefined`.
- `src/util/process-tree.test.ts`: `descendantsOf` on synthetic rows (depths, a cycle guard, `minDepth` 1 vs 2, an unknown root returns `[]`). `listProcessTable()` returns rows containing `process.pid`, or an `error`; skip the assertion on error with a logged reason. `isPidAlive(process.pid) === true`.
- `src/dispatch/activity.test.ts`:
  - `encodeClaudeProjectDir("C:\\Users\\me\\repo")` → `"C--Users-me-repo"` (on win32 only); `encodeClaudeProjectDir("/home/me/my repo")` → `"-home-me-my-repo"` (POSIX only).
  - `sessionLogTargets` for each provider, given an injected env and homeDir; antigravity returns `[]`.
  - The fileChangeProbe fingerprint changes on a re-edit of an already-modified file and ignores writes under `.osa/`.
  - The commitProbe handles an unborn repo.
  - sessionLogProbe with a missing path returns a stable `absent` fingerprint without error.
- `src/dispatch/failure-kind.test.ts` (extend; existing cases unchanged): `classifyFailure` with a `stop` returns `stalled` or `ceiling`; `labelFailure` keeps the class and puts `failureKind` and `stop` in the details; `formatDuration` cases (999 → "999 ms", 600000 → "10m 0s", 7200000 → "2h 0m 0s").
- `src/domain/turn-limits.test.ts`:
  - (AC7) `effectiveTurnLimits(defaultOsaConfig().providers)` deep-equals `{ ceilingMs: 7200000, stallMs: 600000, pollMs: 5000 }`, and `resolveTurnLimits({ timeoutMs: RunConfig.parse(minimal).turn_timeout_ms })` gives the same stall and ceiling.
  - (AC8) `OsaConfig.safeParse({ providers: { turnTimeoutMs: 1800000 } }).success === true`, with ceiling 1800000 and stall 600000. `loadOsaConfig(tmp)` with an `osa.config.json` that sets only `providers.turnTimeoutMs` resolves without a throw.
  - A stall above the ceiling is clamped to the ceiling.
  - `buildPhaseRunConfig` threads `turn_stall_ms` when it is set and leaves it out when it is absent.

## Part B (second agent)

Builds on Part A's commits: integration tests through `runTurn`/`runDispatch`, Windows tree kill, edge cases and errors, and docs. Finish with at least one commit, e.g. `test: build-turn monitoring end to end; docs for turnStallMs/turnTimeoutMs`. Run `npm run check` before committing. If an integration test shows a defect in Part A's code, fix it in the same files and keep the Part A tests green.

### B.1 `src/dispatch/turn-monitor.test.ts` (new): through `runTurn`
- Use a `FakeCliAdapter` (id `claude-code`, implementing `ProviderAdapter`). `buildInvocation` returns `{ command: process.execPath, args: [script], env: {}, cwd: req.repoDir, stdin: null }`, and `interpretResult` mirrors the claude adapter's timeout and exit-code handling.
- Use a real temp repo with the loopr artifacts committed, the real default probes, and `req.monitor = { stallMs: 400, pollMs: 50 }`.
- Cases:
  - (AC1) A silent fake gives `outcome.ok === false`, a `TurnTimeoutError`, a message matching `/^claude-code: The build turn stalled/` and `/Last sign of life: .* at \d{4}-/`, and `details.failureKind === "stalled"`.
  - (AC2) A file-writing fake with `timeoutMs` 2500 is stopped with failureKind `ceiling`, not before 2500 ms of elapsed time.
  - (AC3) The fake appends to `<tmpConfig>/projects/<encodeClaudeProjectDir(repo)>/s.jsonl` every 100 ms for 1500 ms and exits 0. The `TurnRequest` path passes `CLAUDE_CONFIG_DIR=<tmpConfig>` through the invocation `env`. The outcome is not `stalled`. It fails only for the missing hand-over record (`MissingHandoffError`), which shows the process ran to completion.
  - (AC4) A commit-only fake gives a non-`stalled` outcome.
  - (AC5) A silent-child fake runs to exit 0 (not stalled).
  - (AC6) A fake that prints forever with `timeoutMs` 1500 gives a message matching `/hit the hard ceiling/` and `/Last sign of life: process output/`.
- After every stop, files the fake wrote are still on disk and its commits are still in `git log` (no reset). This is the groundwork for AC17.

### B.2 `src/dispatch/run-loop-monitor.test.ts` (new): through `runDispatch`
- Use injected `preflightFn` (healthy), `adapters` (the fake CLI adapter), `monitorOverride: { stallMs: 400, pollMs: 50, ceilingMs: 5000 }`, and a `sleepFn` spy.
- A stalled first turn gives `exitCode === ExitCode.TURN_TIMEOUT`, `problems[0]` matching `/stalled/`, the `sleepFn` spy never called (no network retry), only one provider invocation, and HEAD unchanged except for commits the fake made itself.
- A `config.turn_stall_ms` set without an override reaches `TurnRequest.monitor.stallMs`. Check this with a recording `runProcessFn` that captures `activity.stallMs` and returns a canned result.

### B.3 `src/util/exec-tree-kill.test.ts` (new) (AC21)
- **Cross-platform:** `grandchildForever(pidFile)` run through `runProcess` with `activity` (`probes: [processTreeProbe()]`, stall 400, poll 50, ceiling 2000). It stops with `ceiling`, because the live grandchild counts as busy. Then poll `isPidAlive` for up to 5000 ms: both the provider and grandchild PIDs from `pidFile` must be dead.
- **Windows only** (`{ skip: process.platform !== "win32" }`): use the same script behind an npm-shaped `fakeprov.cmd` shim (`@ECHO off` / `"<node>" "<script>" %*`). Its directory goes first on `PATH` for the test and is restored after. Run the bare name `fakeprov`, so the `cmd.exe` relaunch engages (`viaCmdShim`). Assert the same: the stop, and that no grandchild or provider PID remains alive.
- Always kill any remaining PIDs in `finally`.

### B.4 Edge cases and error handling (add to `src/util/exec-activity.test.ts` or a new `exec-activity-edge.test.ts`)
- A slow probe (resolves `{ busy: true }` after 1200 ms, which is 3 times the 400 ms stall) on `silentAfterHello(2500)` followed by exit 0 must not stall; exitCode is 0.
- A throwing probe and an `{ error }` probe do not crash. A silent fake still stalls, and `describeStop` contains `Some activity checks could not run:` with the error text. At most 3 errors are listed.
- `stallMs >= ceiling`: the stop reason is `ceiling`. This is reached through `resolveTurnLimits` clamping and through `runProcess` directly with `stallMs` 5000 and `timeoutMs` 800.
- A process that exits by itself while a round is in flight settles normally, with no `stop` and no unhandled rejection.
- Inside `runCancelScope`, aborting a monitored run kills it, and the result arrives promptly.
- `processTreeProbe` with a `list` that returns `{ error }` gives "no evidence": a silent fake still stalls.
- `sessionLogTargets` for an opencode `win32` env without `LOCALAPPDATA` returns `[]`.

### B.5 README.md (AC8 docs)
- In the config block, change the providers line to `"providers": { "independence": "auto", "turnTimeoutMs": 7200000, "turnStallMs": 600000, "textTimeoutMs": 900000 }`.
- Add a "Build-turn monitoring" subsection after the config block. It must say:
  - A build turn is stopped only after `providers.turnStallMs` (default 600000 = 10 min) with no sign of life, or when it reaches `providers.turnTimeoutMs`.
  - **`turnTimeoutMs` now means the hard ceiling** on one build turn's total time (default 7200000 = 2 h). It used to be a fixed 30-minute turn limit. Existing configs that set it keep loading unchanged, and an explicitly set value now caps each build turn at that value.
  - Both settings range from 1000 to 7200000 ms. A stall window larger than the ceiling means the ceiling decides.
  - It lists the signs of life: process output; changed or new non-ignored repo files (`.osa/` and `node_modules/` excluded); new commits; growth of the provider's own session log (Claude Code `~/.claude/projects/...` or `CLAUDE_CONFIG_DIR`; OpenCode data dir; Codex `CODEX_HOME/sessions`; Copilot `COPILOT_HOME`; none for Antigravity); and running child processes of the provider, such as a long silent test suite.
  - Claude Code's JSON output prints only at the end, so its stdout is not relied on.
  - Non-build calls (intake, research, spec, review agents, step 14) still use `textTimeoutMs` as a fixed limit.
  - Examples of the "stalled" and "hit the hard ceiling" messages.
  - On a stop, the whole provider process tree is killed (taskkill /T /F on Windows, including the cmd.exe shim; process group on Linux/macOS), and files and commits are left in place.
  - Known limitation: a provider child that never exits keeps a hung turn alive until the ceiling.

### B.6 Part B verification
- `npm run check` passes: typecheck, all tests, boundary scan.
- `git diff package.json` shows no new dependencies.
- No new non-test file imports `node:child_process` (`grep`).
- No new test waits longer than its injected windows plus a few seconds.

## Acceptance-criteria mapping
| AC | Phase | Concrete check |
|---|---|---|
| 1 | 1 | A §A.9 exec-activity test 1; B §B.1 AC1 case ("stalled", last sign of life, ISO time) |
| 2 | 1 | A test 2 (stops only at the injected ceiling, kind file_change); B §B.1 AC2 |
| 3 | 1 | A test 3 (plus control); B §B.1 AC3 via the claude-code session-log resolver |
| 4 | 1 | A test 4 (plus control); B §B.1 AC4 |
| 5 | 1 | A test 5 (plus control); B §B.1 AC5 |
| 6 | 1 | A test 6; B §B.1 AC6 ("hit the hard ceiling", last sign of life) |
| 7 | 1 | A `turn-limits.test.ts` (stall 600000, ceiling 7200000 from the default config) |
| 8 | 1 | A `turn-limits.test.ts` (safeParse and `loadOsaConfig` with only `turnTimeoutMs`); B §B.5 README text |
| 9 | 2 | Ledger file contains the uuid before the fake `claude` spawns; recorded argv contains `--session-id <uuid>` |
| 10 | 2 | Ledger file contains the id before the fake `opencode` spawns; recorded argv contains `--session <id>` |
| 11 | 2 | Per-adapter capability constant plus a docs table citing installed `--help`; tests force the fallback for unsupported adapters |
| 12 | 3 | Fake invocation log: the first call on resume is turn N |
| 13 | 3 | Fake `claude` called with `--resume <recorded id>`; the prompt contains the cut-off note |
| 14 | 3 | The fake rejects the reopen, so only turn N runs with a new id and the "could not be reopened" note; later turns run normally |
| 15 | 3 | A pre-change fixture without a ledger resumes at the unfinished turn without error |
| 16 | 3 | `osa_build` `session_id` reopens that session for the unfinished turn |
| 17 | 3 (groundwork in 1) | Files and commits of the unfinished turn exist after resume begins; a spy on `git.ts` shows no reset, clean or checkout; Phase 1 §B.1 checks nothing is removed on a stop |
| 18 | 3 | Merge-in-progress, index.lock and diverged-HEAD fixtures: refusal message; HEAD, index and file hashes identical before and after |
| 19 | 3 | Existing `classifyErroredBuild` cancelled test, plus an `osa_build` refusal test |
| 20 | 1, 2, 3 | Existing independence, `verify/git`, continuity/hash and attestation tests pass unchanged (`npm test`) in every phase |
| 21 | 1 | §B.3 cross-platform and Windows `.cmd`-shim tree-kill tests: no orphaned PID |
| 22 | 1, 2, 3 | `npm run check` passes; `package.json` dependencies unchanged |
| 23 | 1, 2, 3 | All windows injected (400/50/≤5000 ms); every spawning test sets `{ timeout ≤ 20000 }` |

## Documentation sources
- https://nodejs.org/api/child_process.html
- https://nodejs.org/api/deprecations.html
- https://nodejs.org/en/blog/vulnerability/april-2024-security-releases-2
- https://nodejs.org/docs/latest/api/fs.html
- https://learn.microsoft.com/en-us/windows/win32/sysinfo/file-times
- https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/taskkill
- https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-process
- https://learn.microsoft.com/en-us/powershell/module/cimcmdlets/get-ciminstance
- https://learn.microsoft.com/en-us/windows/whats-new/deprecated-features
- https://man7.org/linux/man-pages/man1/ps.1.html
- https://git-scm.com/docs/git
- https://git-scm.com/docs/git-status
- https://git-scm.com/docs/git-rev-parse
- https://code.claude.com/docs/en/sessions
- https://code.claude.com/docs/en/headless
- https://code.claude.com/docs/en/agent-sdk/sessions
- https://opencode.ai/docs/troubleshooting/
- https://learn.chatgpt.com/docs/non-interactive-mode
- https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/work-with-multiple-sessions
- https://antigravity.google/docs/cli/headless/
- https://zod.dev/api
- https://www.typescriptlang.org/tsconfig/

## Out of scope for this phase
- Session ids, the turn ledger, per-adapter session-capability checks and any adapter argv change (Phase 2).
- Exact-turn resume, the resume-safety preflight, the operator-supplied `session_id`, and changes to `build-resume.ts`, `errored-build.ts` or `osa_build` (Phase 3).
- Any change to text-call or non-build timeouts, to the continuity retry's `resetHard`, or to review independence, git verification, hashing or attestation.
- Switching Claude Code to `stream-json` output; using `CLAUDE_CODE_*` environment variables.
- A PID-reuse guard, CPU-time-based liveness, `fs.watch`, or any new dependency.
- Running `npm link`, `npm install -g` or any real provider CLI.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- `providers.turnTimeoutMs` is now the hard ceiling for build turns. Its allowed range stays 1000–7200000 ms and its default changes from 1800000 to 7200000. No separate `turnCeilingMs` key is added, so there is only one ceiling setting.
- New key `providers.turnStallMs` sets the stall window: integer, 1000–7200000, default 600000. A stall window equal to or longer than the ceiling is accepted without a validation error. The ceiling then decides.
- `RunConfig.turn_stall_ms` and `DriveConfig.turn_stall_ms` are optional with no schema default. Existing test fixtures that build these objects by hand therefore still typecheck. The default is applied in one place, `src/domain/turn-limits.ts`.
- The `turn_timeout_ms` schema default in `RunConfig` and `DriveConfig` also becomes 7200000. The one existing test that asserts the old 1800000 default (`src/domain/driver.test.ts`) is updated. It is not a review-independence, git-verification, hashing or attestation test.
- Only turns dispatched through `runTurn` (`src/dispatch/turn.ts`) are monitored. That covers both build executor turns and the build reviewer turn. Text calls (intake, research, spec, agents, step 14) keep the fixed `textTimeoutMs` path in `runProcess` with no changes.
- A build turn's signs of life are: stdout/stderr bytes; a change of HEAD (a new commit); a change in the path, size or mtime of modified or untracked, non-ignored repo files (`.osa/` and `node_modules/` excluded); growth of the provider's session-log files (best effort, per provider); and running descendant processes below the provider process.
- A descendant counts as a sign of life only at depth 1 or more below the spawned process. When `runProcess` relaunched through the `cmd.exe` shim, it must be at depth 2 or more, because the provider itself is then a child of `cmd.exe`.
- Activity is detected by polling, never by `fs.watch`. A stall is decided only at the end of a completed probe round. Activity is credited at the time it was detected, so a slow probe (for example PowerShell on Windows) cannot cause a false stall.
- A probe that fails or throws counts as "no evidence", never as alive. Its error text is kept, at most 3 distinct messages, and appended to the failure message.
- Windows process listing uses `powershell.exe -NoProfile -NonInteractive -Command` with `Get-CimInstance Win32_Process`, never `wmic`. POSIX uses `ps -A -o pid= -o ppid=`. Both run through `runProcess`.
- On POSIX, monitored provider spawns use `detached: true`, and the whole process group is stopped (SIGTERM, then SIGKILL after 5 s). On Windows, OSA runs `taskkill /pid <pid> /T /F` and waits for it to finish, then kills any descendant PIDs seen in the last snapshot that are still alive. Non-monitored spawns keep today's kill behaviour.
- A monitored POSIX child is in its own process group, so it no longer receives the terminal's SIGINT directly. `osa_cancel` and the cancel scope still kill its whole group.
- Stall and ceiling stops still use `TurnTimeoutError`, so the exit code (10) is unchanged. They carry `details.failureKind` `"stalled"` or `"ceiling"` plus `details.stop`. The network-outage retry does not retry them, and nothing retries them within the same run.
- The failure-message templates are fixed in Phase 1 §A.6. A stall message always contains the word "stalled". A ceiling message always contains "hit the hard ceiling". Both contain "Last sign of life:" with a kind label and an ISO-8601 UTC time.
- No PID-reuse guard (CreationDate comparison) is added in Phase 1. A tracked PID is killed only if it is still alive straight after the tree kill.
- Session-log watch targets in Phase 1, resolved from the turn's merged spawn environment:
- claude-code: `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<cwd with every non-alphanumeric character replaced by '-'>/*.jsonl`. If the encoded name is longer than 200 characters, OSA watches `projects/*/*.jsonl` instead.
- opencode-cli: the `opencode.db`, `opencode.db-wal` and `log/*.log` files under its data directory.
- codex-cli: today's and yesterday's `sessions/YYYY/MM/DD/*.jsonl` under `CODEX_HOME`.
- copilot-cli: `session-state/**` and `logs/*` under `COPILOT_HOME`.
- antigravity-cli: none.
- Phase 2 narrows the claude-code target to `<session-id>.jsonl`. File contents are never parsed, only size and mtime.
- The Claude Code adapter keeps `--output-format json` in Phase 1. Liveness for Claude never depends on its stdout.
- Fake provider CLIs are Node scripts written into temp directories at test time and started with `process.execPath`, following the existing `src/util/exec.test.ts` pattern. A shared kit lives in a file ending `.test.ts` so the boundary scan skips it.
- Tests use node:test (the repository's runner), not Vitest. Injected windows are 300–600 ms stall, 50 ms poll and at most 3000 ms ceiling. Every process-spawning test sets its own `{ timeout }` of at most 20000 ms.
- Phases 2–3: the durable per-turn ledger is stored at `.osa/runs/<osa-run-id>/build-turns.json`, next to `resume-state.json`. `resume-state.json` gets no new required field, and older runs, which have no ledger, still load.
- Phase 3: the person supplies an optional session id through a new optional `session_id` field on the existing `osa_build` resume input. The CLI has no resume command. The id applies only to the unfinished turn.
- Phase 2: OpenCode's accepted session-id format is checked against the installed `opencode run --help` and a fake CLI. Codex, Copilot and Antigravity count as "no caller-chosen id", and take the fallback, unless their installed `--help` shows an equivalent flag. Phase 2 checks this for each one.
- One recommendation in the research report, to amend acceptance criterion 10, is ignored. The locked PRD is immutable.
- Documentation goes into README.md's existing config section. No new document is created.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. The post-tree-kill individual kill of tracked PIDs only targets PIDs that were present in the most recent process snapshot and are still descendants of the provider PID (or were such in that snapshot). A test with a fake `trackedPids` returning the test runner's own PID, or a PID that was never a descendant, shows that PID is not killed. _(security: On a stop the process-tree probe's tracked PIDs are killed individually after the tree kill, with no PID-reuse guard. If the OS reuses one of those PIDs in the short window before the kill, an unrelated user process could be killed. On POSIX, `process.kill(X, SIGKILL)` is aimed at a bare PID.)_
S2. Probe rounds never overlap and each external probe command has a bounded timeout. A test with a probe slower than `pollMs` shows only one round in flight at a time. The default poll interval is at least 5000 ms for the default stall window, and a probe that exceeds its timeout returns `{ error }`, not a hang. _(performance: Every poll round runs `git ls-files --modified --others` plus a stat of up to 2000 files, `git rev-parse`, and a full process-table snapshot (PowerShell `Get-CimInstance` on Windows). With a 5 s poll for the default 10-minute window this runs for up to 2 hours per turn. PowerShell startup costs 0.5-2 s of CPU, and large repos make `ls-files` slow. Rounds never overlap, but the poll interval would effectively stretch or load the machine.)_
S3. After a stall or ceiling stop, no file under the repo is deleted or reset by OSA's stop path. A test with a fake provider holding a `.git/index.lock` at kill time shows OSA neither removes it nor runs any git write command, and the failure message or details mention that a leftover lock may need manual removal. Alternatively, this is explicitly listed as a README known limitation. _(data: A monitored stop on POSIX kills the whole process group with SIGTERM then SIGKILL, and on Windows uses `taskkill /F`. The provider can be killed mid-write, leaving a git `index.lock`, a partial commit, or half-written files in the repo. Later phases' resume depends on the tree being intact, and the next build attempt would fail on a stale lock.)_
S4. On POSIX, when the OSA process receives SIGINT or SIGTERM during a monitored run, the whole provider process group is killed before OSA exits. A test that sends the signal to a parent running a monitored fake provider shows no provider or grandchild PID alive afterwards. _(user-impact: On POSIX, monitored children run `detached: true` in their own process group. If OSA itself is killed, crashes or exits without running the stop path, for example on a terminal SIGINT or SIGHUP, the detached provider tree survives as an orphan. It keeps writing to the repo and consuming API credits, and a later resume could race with it.)_
S5. The README states the worst-case cost and duration per build turn (2 hours) and per phase (3 turns), and tells users to lower `providers.turnTimeoutMs` to cap spend. The default config's effective ceiling is asserted as 7200000 by a test. _(cost: The default ceiling quadruples from 30 minutes to 2 hours and the stall window is 10 minutes. A looping agent that touches a file or commit every few minutes can now burn up to 2 hours of provider spend per turn. Any phase has 3 turns, so one phase can reach 6 hours. Users with an existing `turnTimeoutMs` config also get a changed meaning with no warning.)_
S6. The stall failure message or `details.stop` names which probe kinds were active during the turn, or whether every session-log target was absent for the whole turn. A test with a nonexistent session-log path shows the stall message states that no session log was found. _(maintenance: Session-log paths for Claude Code, OpenCode, Codex and Copilot are guessed from provider conventions and may differ across versions. If the path is wrong the probe silently yields `absent` forever, and a long, silent Claude turn with no file or process activity is then killed at the stall window. That is the original failure reappearing with no diagnostic.)_

### Explicitly out of scope

- Out of scope for Phase 1: the file-change probe sees only the first 2000 sorted modified or untracked non-ignored paths. It excludes only `.osa/` and `node_modules/` beyond .gitignore. Activity beyond the cap, or in untracked build-output directories not covered by .gitignore, is not distinguished. The README documents this, and the hard ceiling bounds the worst case. _(user-impact)_
- Out of scope: telling a long-lived helper child, such as an MCP or language server, apart from a genuinely working child. A hung provider that still has any running descendant is only stopped by the hard ceiling (`turnTimeoutMs`). This is documented in the README as a known limitation. _(user-impact)_

### Noted, no action

- Session-log probes only stat files and never read their contents. Walks are bounded to depth 2 and 500 files. A pathological environment path only costs poll time, which is bounded by the probe timeout. _(security)_
