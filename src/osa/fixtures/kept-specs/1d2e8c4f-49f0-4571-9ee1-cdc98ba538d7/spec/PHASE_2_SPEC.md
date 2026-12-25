# Phase 2: Durable session identity before spawn

## Goal
Before any build turn's provider process is spawned, OSA writes a durable, fsynced entry for that turn to a per-run turn ledger (`.osa/runs/<osa-run-id>/build-turns.json`). The entry holds the turn's slot, its provider session id (or "no caller-chosen id"), its state and `head_before`. Claude Code turns are spawned with `--session-id <uuid>`, and OpenCode turns with `--session <id>`, using the recorded id. Every adapter has a session-support constant, checked against the installed CLI's `--help` and documented, and providers without a caller-chosen session id take the fallback (no session flag, recorded as `none`). When a turn ends, its ledger entry is updated with its final state and commits. A turn the process never got to finish stays `started`, which is what Phase 3 resumes from. Claude Code's session-log watch narrows to `<session-id>.jsonl`. Phase 1 review findings that fall naturally in this area are closed (see Part B §B.5).

## Scope
- New: `src/domain/session.ts` (types and pure helpers), `src/adapters/session-support.ts` (per-provider constant), `src/dispatch/turn-ledger.ts` (schema, durable write, upsert).
- Edits: `src/domain/run.ts` (`TurnRequest.session`, `RunConfig.ledger_run_id`), `src/domain/driver.ts` (`DriveConfig.ledger_run_id`), `src/dispatch/driver-loop.ts` (thread it), `src/osa/pipeline.ts` (pass the OSA run id), `src/util/paths.ts` (`buildTurnsPath`), `src/adapters/claude-code.ts` and `src/adapters/opencode-cli.ts` (session argv), `src/dispatch/run-loop.ts` (ledger writes around each attempt), `src/dispatch/turn.ts` (pass the session id to the probes), `src/dispatch/activity.ts` (narrowed claude target).
- Tests with fake provider CLIs and recording `runProcessFn`s. README.
- Unchanged: the `ProviderAdapter` interface shape, codex/copilot/antigravity argv, the text-call path, `resume-state.json`'s schema, `build-resume.ts`, `errored-build.ts`, `osa_build` (all Phase 3), and the continuity, hash, attestation and independence logic.

## Part A (first agent)

The ledger, session ids, adapter argv and their unit tests. Finish with at least one commit, e.g. `feat: record build-turn session ids in a durable ledger before spawn`. Run the typecheck and the tests of the files you touched before committing; run `npm run check` if the machine allows.

### A.1 Verify the installed CLIs' help (read-only)
Run only these help commands, with no prompt and no other arguments, and copy the relevant lines verbatim into the `evidence` fields of §A.3 and the README table (§B.4): `claude --help`, `claude --version`, `opencode run --help`, `opencode --version`, `codex exec --help`, `codex --version`, `copilot --help`, `copilot --version`, and the antigravity binary's `--help`/`--version` (the command name `src/adapters/antigravity-cli.ts` uses). A CLI that is not installed is recorded as `"not installed on the verifying machine"` and treated as `none`. Never run any provider with a prompt, never sign in, never install or update anything.
- claude-code is `caller-chosen` only if the help lists both `--session-id` and `--resume` (`-r`).
- opencode-cli is `caller-chosen` only if `opencode run --help` describes `--session`/`-s` as creating the session when it does not exist (OpenCode 2.x wording "Session ID to continue, or to create if it does not exist"). If the installed help only says "Session ID to continue" (1.x), record `none` and say so in the handoff's open_questions.
- codex-cli, copilot-cli and antigravity-cli are `none` in Phase 2, whatever their help shows; a create-with-caller-id flag seen in their help is recorded in `evidence` and in the handoff's open_questions, not enabled (locked PRD assumption: unsupported unless shown, and enabling a new provider is out of this phase's scope).

### A.2 `src/domain/session.ts` (new; pure, no I/O)
```ts
export const SESSION_SUPPORT_KINDS = ["caller-chosen", "none"] as const;
export type SessionSupportKind = (typeof SESSION_SUPPORT_KINDS)[number];
/** How one provider's build turn can carry a caller-chosen conversation id. */
export interface SessionSupport {
  readonly kind: SessionSupportKind;
  /** argv flag that starts a NEW session under the given id; null when kind is "none". */
  readonly createFlag: string | null;
  /** argv flag that reopens an EXISTING session by id; null when kind is "none". */
  readonly reopenFlag: string | null;
  /** The id shape this provider accepts. */
  readonly idFormat: "uuid" | "opencode" | null;
  /** Verbatim installed-help line(s) and version this was decided from, or why it is "none". */
  readonly evidence: string;
}
/** A turn's session, as handed to an adapter. "create" = new session under `id`; "reopen" = resume `id` (used from Phase 3). */
export interface TurnSession { readonly id: string; readonly mode: "create" | "reopen"; }
/** `crypto.randomUUID()` for "uuid"; for "opencode": "ses_" + 26 chars from [0-9A-Za-z] drawn with `crypto.randomBytes` (rejection-sampled, no modulo bias). */
export function newSessionId(format: "uuid" | "opencode", rand?: (n: number) => Buffer): string;
/** True if `id` matches the format: RFC 4122 UUID (any version, lower or upper case) or /^ses_[0-9A-Za-z]{26}$/. */
export function isValidSessionId(format: "uuid" | "opencode", id: string): boolean;
```
`newSessionId` may use `node:crypto` (it is not an adapter). It is the only place ids are generated.

### A.3 `src/adapters/session-support.ts` (new)
```ts
export const SESSION_SUPPORT: Readonly<Record<ProviderId, SessionSupport>>;
export function sessionSupportFor(provider: ProviderId): SessionSupport;
```
- `claude-code`: `{ kind: "caller-chosen", createFlag: "--session-id", reopenFlag: "--resume", idFormat: "uuid", evidence: "<claude --version>: <verbatim --session-id and --resume help lines>" }` (if §A.1 confirms; otherwise `none`).
- `opencode-cli`: `{ kind: "caller-chosen", createFlag: "--session", reopenFlag: "--session", idFormat: "opencode", evidence: "..." }` (if §A.1 confirms; otherwise `none`).
- `codex-cli`, `copilot-cli`, `antigravity-cli`: `{ kind: "none", createFlag: null, reopenFlag: null, idFormat: null, evidence: "<what the help showed>; no caller-chosen id at spawn, so build turns use the fallback (new session on the kept files)" }`.
- A header comment states the verification date, the versions, and that the table is re-checked when a provider CLI is upgraded. A unit test asserts every `ProviderId` has an entry, that `kind === "none"` iff both flags and `idFormat` are null, and that `evidence` is non-empty.

### A.4 `src/domain/run.ts`, `src/domain/driver.ts`, threading (edit)
- `TurnRequest` gains `readonly session?: TurnSession;` with the doc comment "The provider conversation this turn uses. Present only for providers whose SESSION_SUPPORT kind is caller-chosen. Adapters read it to build their session argv; an adapter whose support is none ignores it."
- `RunConfigShape` and `DriveConfigShape` gain `ledger_run_id: z.uuid().optional()` with the doc comment "The OSA run id whose `.osa/runs/<id>/build-turns.json` holds this build's turn ledger; absent = this phase's own `run_id`".
- `buildPhaseRunConfig` adds `...(config.ledger_run_id !== undefined ? { ledger_run_id: config.ledger_run_id } : {})`.
- `src/osa/pipeline.ts`: the `DriveConfig.parse({...})` call adds `ledger_run_id: runId` (the OSA run id already in scope there).
- `src/util/paths.ts`: `export function buildTurnsPath(repoDir: string, osaRunId: string): string` returning `<osaDir>/runs/<osaRunId>/build-turns.json` (same style as `resumeStatePath`).

### A.5 `src/dispatch/turn-ledger.ts` (new)
```ts
export const TURN_STATES = ["started", "completed", "failed", "stopped"] as const;
export const TurnLedgerEntry = z.strictObject({
  phase: z.number().int().min(1),
  phase_run_id: z.uuid(),
  turn_index: z.number().int().min(0),          // TurnRequest.turnIndex (the attempt counter)
  slot_index: z.number().int().min(0),          // position of the slot in planTurnSequence(...)
  archetype: z.enum(["executor", "reviewer"]),  // reuse the existing Archetype schema if one is exported
  provider: ProviderIdSchema,
  session: z.strictObject({
    support: z.enum(SESSION_SUPPORT_KINDS),
    id: z.string().min(1).nullable(),           // null iff support is "none"
    mode: z.enum(["create", "reopen", "none"]),
  }),
  state: z.enum(TURN_STATES),
  head_before: z.string().regex(/^[0-9a-f]{40,64}$/),
  commits: z.array(z.string().regex(/^[0-9a-f]{40,64}$/)),
  handoff_path: z.string().min(1),              // repo-relative POSIX path of this attempt's hand-over record
  failure_kind: z.string().nullable(),          // FailureKind of a failed/stopped turn, else null
  started_at: z.string().min(1),                // ISO-8601 UTC
  ended_at: z.string().nullable(),
});
export const BuildTurnLedger = z.strictObject({ schema_version: z.literal(1), osa_run_id: z.uuid(), entries: z.array(TurnLedgerEntry) });
/** null when the file is absent; throws LedgerError (an OsaError subclass, new, exit code of the existing InternalError family) when it exists but does not parse. */
export async function readTurnLedger(repoDir: string, osaRunId: string): Promise<BuildTurnLedger | null>;
/** Inserts or replaces the entry with the same (phase_run_id, turn_index), then writes durably. Serialised per path inside this process. */
export async function upsertTurnLedgerEntry(repoDir: string, osaRunId: string, entry: TurnLedgerEntry): Promise<void>;
```
- Durable write: `mkdir -p` the directory; write `build-turns.json.<pid>.<random>.tmp` through a `FileHandle` (`open(tmp, "w")`, `writeFile`, `sync()`, `close()`); `rename(tmp, final)`; then, on POSIX only, open the directory read-only, `sync()` it and close it, ignoring errors. On Windows retry a `rename` that fails with `EPERM`/`EBUSY`/`EACCES` up to 5 times, 50 ms apart; a final failure removes the tmp file and throws.
- An in-module `Map<string, Promise<void>>` chains writes for the same absolute path so two upserts never interleave.
- A ledger file that exists but fails to parse is never overwritten: `upsertTurnLedgerEntry` throws `LedgerError` with the path. Entries are never deleted.
- The header comment says that Phase 3 reads this file to find the unfinished turn, and that `resume-state.json` is deliberately left untouched so older runs still load.

### A.6 Adapter argv (edit `claude-code.ts`, `opencode-cli.ts`)
- `ClaudeCodeAdapter.buildInvocation`: after the existing fixed args and the optional `--model`, if `req.session !== undefined`: mode `create` → push `"--session-id", req.session.id`; mode `reopen` → push `"--resume", req.session.id`. Use the flag strings from `SESSION_SUPPORT["claude-code"]`. Stays pure.
- `OpenCodeCliAdapter.buildInvocation`: if `req.session !== undefined`, push `"--session", req.session.id` (both modes). Never add `--fork` or `--continue`. Text invocations are unchanged.
- `OpenCodeCliAdapter.interpretResult`: an error event or stderr matching `/session not found/i` produces the same `InternalError` as today but with `details.sessionRejected: true`. `ClaudeCodeAdapter.interpretResult`: stderr or stdout matching `/No conversation found with session ID/i` likewise adds `details.sessionRejected: true`. No other behaviour changes (Phase 3 uses this flag for AC14).
- codex, copilot and antigravity adapters are not edited.
- With no `req.session`, every adapter's argv is byte-for-byte what it is today; the existing adapter and conformance tests pass unchanged.

### A.7 `src/dispatch/run-loop.ts` and `turn.ts` (edit)
- In `dispatchOneAttempt`, before calling `runTurn` (that is, before the spawn):
  1. `support = sessionSupportFor(slot.provider)`; if `support.kind === "caller-chosen"`, `session = { id: newSessionId(support.idFormat), mode: "create" }`, else no session.
  2. `head_before = await revParse(config.repo_dir, "HEAD")`.
  3. `await upsertTurnLedgerEntry(config.repo_dir, config.ledger_run_id ?? config.run_id, { phase: config.phase, phase_run_id: config.run_id, turn_index, slot_index, archetype, provider, session: { support: support.kind, id: session?.id ?? null, mode: session ? "create" : "none" }, state: "started", head_before, commits: [], handoff_path: <repo-rel of handoffAbsPath>, failure_kind: null, started_at: new Date().toISOString(), ended_at: null })`.
  4. Put `...(session !== undefined ? { session } : {})` on the `TurnRequest`.
  A ledger write failure is not swallowed: the attempt does not spawn, and it fails with the `LedgerError` (a turn must never run unrecorded).
- `slotIndex` is threaded into `DispatchOneAttemptInput` from the `plan.entries()` loop (every call site, including the network, missing-handoff and continuity retries, which reuse the slot's index but get their own `turn_index` and a fresh session id).
- After `runTurn` returns (or throws), update the same entry: `state` = `completed` when the outcome is ok and the reconciled record's status is `completed`; `stopped` when `failureKind` is `stalled` or `ceiling`; `failed` otherwise (including a thrown error, which is rethrown after the update). `commits` = the reconciled record's `repo.commits` when there is one, otherwise `commitsBetween(repo, head_before, HEAD)` from `src/verify/git.ts` (empty if it throws). `failure_kind` from `details.failureKind` (or the error class name when absent), `ended_at` now. If the OSA process dies before this update, the entry stays `started`.
- `RunDispatchDeps` gains `readonly sessionIdFn?: (format: "uuid" | "opencode") => string;` (tests only) used instead of `newSessionId`.
- `runTurn`: the probe input gains `...(req.session !== undefined ? { sessionId: req.session.id } : {})`; nothing else changes.

### A.8 `src/dispatch/activity.ts` (edit)
- `ActivityProbeInput` gains `readonly sessionId?: string;`.
- `sessionLogTargets` for claude-code: when `sessionId` is set and `enc.length <= 200`, return `[{ type: "file", path: base/projects/enc/<sessionId>.jsonl }]`; otherwise the Phase 1 targets. Other providers are unchanged.

### A.9 Part A tests
- `src/domain/session.test.ts`: `newSessionId("uuid")` passes `isValidSessionId("uuid", …)`; `newSessionId("opencode")` matches `/^ses_[0-9A-Za-z]{26}$/`; 1000 ids are distinct; an injected `rand` returning bytes ≥ 248 forces the rejection path and still yields valid output; invalid ids are rejected.
- `src/adapters/session-support.test.ts`: the invariants in §A.3.
- `src/adapters/claude-code.test.ts` / `opencode-cli.test.ts` (extend; existing cases unchanged): create and reopen argv; no session → argv identical to a snapshot of today's argv; the `sessionRejected` detail on the two rejection texts.
- `src/dispatch/turn-ledger.test.ts`: round trip; upsert replaces by `(phase_run_id, turn_index)` and keeps other entries; 20 concurrent upserts all land (no lost write); a corrupt file is not overwritten and throws `LedgerError`; no `.tmp` file is left after success; `readTurnLedger` on a missing file returns null.
- `src/dispatch/activity.test.ts` (extend): claude-code target narrows to `<id>.jsonl` when `sessionId` is set; long encoded paths keep the dir fallback.

## Part B (second agent)

Builds on Part A's commits: end-to-end tests through `runDispatch` with fake `claude` and `opencode` CLIs, the fallback path, docs, and the carried Phase 1 review findings. Finish with at least one commit, e.g. `test: session ids recorded before spawn end to end; docs for build-turn sessions`. If an integration test shows a defect in Part A's code, fix it in the same files and keep Part A's tests green.

### B.1 `src/dispatch/session-ledger.test.ts` (new): through `runDispatch`
- Use a real temp repo with the loopr artifacts committed, injected healthy `preflightFn`, fake adapters, `monitorOverride: { stallMs: 400, pollMs: 50, ceilingMs: 5000 }` and `sessionIdFn` returning fixed ids.
- (AC9) Fake adapter with id `claude-code` whose `buildInvocation` delegates to the real `ClaudeCodeAdapter` for argv and swaps `command` for `process.execPath` + a fake script. A recording `runProcessFn` reads `build-turns.json` at the moment it is called (before it spawns anything) and asserts: an entry for this `turn_index` with `state: "started"`, `session.mode: "create"` and the fixed uuid; and that the recorded args contain `--session-id <that uuid>` adjacent.
- (AC10) Same with `opencode-cli` and an `ses_…` id: the ledger holds it before the spawn and the args contain `--session <that id>`.
- (AC11) For each of codex-cli, copilot-cli and antigravity-cli: the entry has `session: { support: "none", id: null, mode: "none" }`, the `TurnRequest` has no `session`, and the argv contains no session flag (compare with the real adapter's argv for the same request).
- After a full three-slot phase: three entries, the two executors `completed` with their commits, the reviewer `completed`; `ledger_run_id` set in `RunConfig` puts the file under that id, absent puts it under `run_id`.
- A stalled turn (silent fake) leaves its entry `stopped` with `failure_kind: "stalled"` and its commits listed.
- A crash simulation: a `runProcessFn` that throws an unexpected error after reading the ledger leaves the entry `failed` and the error propagates; a test that reads the ledger from inside the fake (before it returns) sees `started`, which is the state a killed OSA leaves behind.
- A ledger write that fails (make the `.osa/runs/<id>` path a regular file) means `runProcessFn` is never called.

### B.2 OpenCode 1.x behaviour (fallback on a rejected create)
- If the installed OpenCode was found to be 1.x in §A.1 the constant is already `none`. Independently of that, a create-mode OpenCode turn whose outcome has `details.sessionRejected === true` and whose provider made no commits and changed no files (HEAD equals `head_before` and `workingTreeChanges` is empty) is re-dispatched once for the same slot without a session. The first entry stays `failed` with `failure_kind` `"session_rejected"`; the re-run gets its own `turn_index` and an entry with `session: { support: "caller-chosen", id: null, mode: "none" }`. Any other rejected case is not retried. Test with a fake `opencode` script that prints a JSON `error` event "Session not found" and exits 1 when `--session` is present.
- The `session` schema in §A.5 must allow `id: null` with `support: "caller-chosen"` and `mode: "none"` only for this case; adjust the refinement accordingly and test it.

### B.3 Edge cases
- Two phases in one drive (`runDrive` with two tiny specs, or two `runDispatch` calls with the same `ledger_run_id`) append to one ledger without losing the first phase's entries.
- A pre-existing ledger from an earlier attempt of the same OSA run is kept and appended to.
- `TurnRequest.session` is never set for a provider whose support is `none`, including when `sessionIdFn` is injected.
- The chat log (`appendChatLogEntry`) and the hand-over record do not contain the session id twice or under a reasoning-like key (the isolation scan still passes).

### B.4 README.md
Add a "Build-turn sessions" subsection after "Build-turn monitoring". It must say:
- Before each build turn starts, OSA records the turn's slot, provider, session id, state and starting commit in `.osa/runs/<run-id>/build-turns.json`, written and flushed to disk before the provider starts. A turn OSA never saw finish stays `started`.
- A table: provider, session support (`caller-chosen` / `none`), flags used, and the verified installed version with the help line it was decided from (from `SESSION_SUPPORT.evidence`). Providers marked `none` start a new session for each turn; when a turn is resumed (next phase of this work) they run in a new session on the kept files with a note.
- OpenCode 1.x does not create a session under a given id; OSA then runs the turn without one.
- Session ids are not secrets but do identify local conversation files; the ledger lives under `.osa/`.

### B.5 Carried from the Phase 1 review
- **Flaky AC3 through `runTurn`.** In a sequential run of the four monitor test files (`node --test --test-concurrency=1`), `turn-monitor.test.ts` AC3 failed once and passed when run alone. Find the cause (likely provider start-up time on a loaded machine exceeding the scaled stall window before the first append) and make the test deterministic without weakening its assertion, for example by having the fake create and append to the log before doing anything else and by waiting for a ready marker, or by narrowing its target to the session-id file now that §A.8 exists. Do not raise its `{ timeout }` above 20000 ms.
- **Implications S6.** Add an optional `summary?(): string | null` to `ActivityProbe`. At a stop, `spawnMonitored` collects non-null summaries into a new optional `ProcessStop.notes: readonly string[]` (at most 3), and `describeStop` appends ` Notes: <notes joined with "; ">.` when non-empty. `sessionLogProbe` returns `no provider session log was found (<first target path>)` when every round it sampled was `absent`, else null. Phase 1's message templates and tests stay valid (the notes are appended only when present). Test: a stall with a nonexistent session-log target names it.
- **Implications S1.** `killTrackedPids` only kills a PID that `processTreeProbe`'s most recent snapshot listed as a descendant of the provider PID; `trackedPids()` must therefore never return OSA's own PID or a PID outside that snapshot. Add a test with a probe whose `trackedPids` returns `process.pid` and a PID of an unrelated sleeping child the test started itself: neither is killed.
- **Implications S4 test.** A POSIX-only test (`skip` on win32): a parent Node script runs `runProcess` with `activity` on `grandchildForever`, the test sends it SIGTERM, and afterwards neither the provider nor the grandchild PID is alive.
- **Full suite.** Run `npm run check` with an explicit foreground timeout. If the machine is saturated, run it with `--test-concurrency` lowered (e.g. `node --test --test-concurrency=2 "src/**/*.test.ts"` followed by typecheck and the boundary scan) and report exactly what ran and what passed.

### B.6 Part B verification
- Typecheck, all tests and the boundary scan pass (`npm run check`, or the lowered-concurrency equivalent with the result stated).
- `git diff package.json` shows no new dependencies.
- No new non-test file imports `node:child_process`; `src/dispatch/turn-ledger.ts` uses only `node:fs/promises`, `node:path`, `node:crypto` and zod.
- Every spawning test sets `{ timeout ≤ 20000 }` and uses injected short windows.

## Acceptance-criteria mapping
| AC | Phase | Concrete check |
|---|---|---|
| 1–8 | 1 | Phase 1 tests keep passing; §B.5 makes AC3's `runTurn` test deterministic |
| 9 | 2 | §B.1 AC9: ledger contains the uuid when `runProcessFn` is called; argv has `--session-id <uuid>` |
| 10 | 2 | §B.1 AC10: ledger contains the `ses_…` id before the spawn; argv has `--session <id>` |
| 11 | 2 | §A.3 `SESSION_SUPPORT` with installed-help evidence; README table (§B.4); §B.1 AC11 fallback tests for codex, copilot, antigravity |
| 12–16 | 3 | Built on this phase's ledger (`started` entry = unfinished turn) and `TurnSession.mode: "reopen"` argv already unit-tested in §A.9 |
| 17 | 3 | No reset/clean/checkout added in this phase; §B.1 stalled-turn entry lists the kept commits |
| 18, 19 | 3 | — |
| 20 | 1, 2, 3 | Existing independence, `verify/git`, continuity/hash and attestation tests pass unchanged |
| 21 | 1 | Phase 1 tree-kill tests keep passing; §B.5 S1/S4 tests added |
| 22 | 1, 2, 3 | `npm run check` passes; `package.json` dependencies unchanged |
| 23 | 1, 2, 3 | All windows injected; every spawning test sets `{ timeout ≤ 20000 }` |

## Documentation sources
- https://code.claude.com/docs/en/sessions
- https://code.claude.com/docs/en/headless
- https://code.claude.com/docs/en/agent-sdk/sessions
- https://opencode.ai/docs/cli/
- https://opencode.ai/v1/docs/cli/
- https://learn.chatgpt.com/docs/non-interactive-mode
- https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/work-with-multiple-sessions
- https://antigravity.google/docs/cli/headless/
- https://nodejs.org/docs/latest/api/fs.html (FileHandle.sync, rename)
- https://nodejs.org/api/crypto.html (randomUUID, randomBytes)
- https://zod.dev/api

## Out of scope for this phase
- Resuming at the unfinished turn, reopening a session with `--resume`/`--session` on resume, the cut-off and "could not be reopened" notes, the resume-safety preflight, the operator-supplied `session_id`, and any change to `build-resume.ts`, `errored-build.ts`, `resume-state.ts` or `osa_build` (Phase 3).
- Capturing a provider-assigned id after spawn (codex `thread_id`, antigravity `conversation_id`, copilot) for later reopen.
- Enabling caller-chosen sessions for codex, copilot or antigravity.
- Switching Claude Code to `stream-json`; any change to text calls or non-build timeouts; any new dependency; running a provider CLI with a prompt.

## Spec assumptions
- The ledger is a separate file next to `resume-state.json`, not a new field in it, so `resume-state.json` keeps its schema and older runs load unchanged (context: "resume-state.json gets no new required field").
- The ledger key is the OSA run id, threaded as the optional `ledger_run_id`; standalone `runDispatch` callers (tests, `drive` without OSA) fall back to the phase `run_id`.
- One entry per attempt (`turn_index`), not per slot; retries get their own entry and a fresh session id. Phase 3 picks the latest non-`completed` attempt of the earliest unfinished slot.
- OpenCode's id format `ses_` + 26 alphanumerics is taken from the research (OpenCode 2.x) and confirmed against the installed `--help` in §A.1; the installed adapter header records v2.1.1.
- `sessionRejected` is detected from the CLIs' documented texts ("No conversation found with session ID", "Session not found"); exact exit codes are not relied on.
- Phase 1 review found the implementation consistent with the Phase 1 spec, with two noted deviations accepted as-is: Windows `conhost.exe` is excluded from the descendant set, and a round in which a fingerprint probe takes its first baseline decides no stall (delays a stop by at most one round, never causes a false one).
