# Adaptation signals: what one user already produces

Status: research inventory. Nothing here is built. It does not design the adaptive harness (backlog WW1-WW6); it lists the raw material.

The product goal: a harness that adapts to how one person works, with consent. It notices a repeated pattern, shows the evidence, proposes one change, then keeps or reverts it after measuring. This page answers the first question: **which signals does a single user already leave behind?**

How to read the evidence tags:

- **verified in this repo**: read in the source at the commit this page was written against (`080d7cf`). Paths and symbols are given; line numbers where useful.
- **from official docs (link)**: read on the vendor's own documentation page during this job.
- **unverified: must be checked on a real machine**: not confirmed by code in this repo or a doc page I could open.

Scope notes. Anything that would leave the user's machine is a separate opt-in decision and is out of scope. No real `.osa/` run folder exists in this checkout (`.osa/` is git-ignored, `.gitignore`), so every format below comes from the zod schemas and the code that writes them, not from a sample file. Whether a given field is actually populated in practice is unverified.

---

## Part 1. What Harnessify records per run

Everything local lives under `<repo>/.osa/runs/<id>/` (never committed) unless noted. Two kinds of run id exist: the OSA run id (one per `harnessify`/`osa` run) and a per-phase dispatch run id used for hand-over records (`src/util/paths.ts:35`).

### 1.0 Summary table

| # | Signal | File | Structured? | Reliability | Privacy |
|---|--------|------|-------------|-------------|---------|
| 1 | Event log | `events.jsonl` | yes, fixed names | high for what it logs; fail-soft | mixed: mostly counts, some free text |
| 2 | Measurement record | `measurements.json` | yes, strict schema | high; says what it cannot see | low (no text) |
| 3 | Turn ledger | `build-turns.json` | yes, strict schema | high (written before the spawn, fsynced) | low (commit ids, session ids) |
| 4 | Suite runs and gate | `suite-runs.json`, `test-command.json`, `suite-output/<id>.log` | yes (log tail is not) | high: Harnessify runs the command itself | log tail may hold code and output |
| 5 | Reviewer verdict | hand-over JSON in `handoff/<phase>/` | partly: status enum plus free text | medium: no per-finding structure | medium: free text about the code |
| 6 | Pre-mortem | `premortem_*` events; findings in reports | yes for counts | high for counts | findings hold commands and output (secret-screened) |
| 7 | Red team, implication, application check | events; `application/evidence.json`, `report.md` | yes | medium-high | medium |
| 8 | Spec gate | `spec-gate.json` | yes | high | low (hashes, paths) |
| 9 | Assumption decisions | `assumption_accepted`, `assumption_corrected` events | yes | **the best preference signal**; see caveats | high: the person's own words |
| 10 | Process level | `process-level.json` | yes | high | low (ids and fixed strings) |
| 11 | Chat log | `.osa/chat-log/<id>.jsonl` | yes, but write-only by design | verbatim | **highest**: full prompts and provider output |
| 12 | Step-14 hand-overs, run summary | `runs/<id>/step14/*.md`, `runs/<id>/summary.md` | prose | medium | medium: describes the work; **committed to git** |
| 13 | Tokens | `token_breakdown` events, `token-totals.json` | yes | estimates (chars/4) | low |
| 14 | Config and seats | `harnessify.config.json`, `seats_resolved`, `feature_state` | yes | high | low |
| 15 | Global memory | `~/.osa/memory.db` | SQLite, free-text facts | medium | medium-high: derived from the person's choices |

### 1.1 Event log (`events.jsonl`)

- Written by: `FileEventSink` in `src/osa/events.ts:120`; path `eventsPath()` (`events.ts:115`) = `.osa/runs/<run-id>/events.jsonl`.
- Format: one JSON object per line, `{schema_version: 1, at, run_id, event, data}` (`events.ts:101-107`). Append-only; a write failure never fails the run (`lastError`, `events.ts:123,136`).
- Vocabulary: a closed list `OSA_EVENT_NAMES` of 81 names (`events.ts:11-95`). The `data` payload is `Record<string, unknown>`, so per-event fields are not typed in one place; read the emitting call.
- What it says about the user: which stages ran, what was configured, what the person decided, how many findings each checking stage produced.
- Structured: the envelope yes; payload by convention.
- Reliability: only what call sites choose to emit. Not a complete trace.
- Privacy: mostly counts and ids. Exceptions that carry the person's words: `assumption_accepted` (`assumptions` array), `assumption_corrected` (`assumption` and `correction`), `spec_assumption` (`text`), `premortem_fix_phase`. `run_started` carries only `prompt_chars`, `files`, `unattended` (`src/osa/pipeline.ts:1064`), not the prompt.

Events with the highest adaptation value, with the fields I read at the emit site:

| Event | Fields | Emit site |
|-------|--------|-----------|
| `run_started` | `prompt_chars`, `files`, `unattended` | `pipeline.ts:1064` |
| `config_loaded` | `source`, `warnings` | `pipeline.ts:1065` |
| `seats_resolved` | `pair`, `seatModels`, `auto`, `notes`, `roles`, `reseated` | `pipeline.ts:1069` |
| `review_independence` | `author`, `reviewer`, `level` | `pipeline.ts:1081` |
| `feature_state` | `feature`, `state`, `value`, `source` (config or default) | `pipeline.ts:1086` |
| `assumptions_generated` | `total`, `risky`, `safe`, `defaulted`, `upgradedByBackstop`, `provider` | `src/osa/intake.ts:341` |
| `prd_locked` | `path`, `sha256`, `unattended` | `src/osa/lock.ts:85` |
| `assumption_accepted` | `count`, `assumptions[]` | `pipeline.ts:1836` |
| `assumption_corrected` | `assumption`, `correction` (one event per correction) | `pipeline.ts:1837` |
| `process_level_decided` | `level`, `classified`, `source`, `signals[]` | `pipeline.ts:743` |
| `parallel_decided` | `phase`, `parallel`, `reason` | `pipeline.ts:2251` |
| `test_suite_run` | `kind`, `phase`, `result`, `duration_ms` | `pipeline.ts:582` (baseline; phase runs are emitted by the gate) |
| `red_team_done` | `findings`, `critical`, `high`, `acceptanceAdded` | `src/agents/red-team.ts:226` |
| `application_check` | `criteria`, `met`, `unmet`, `passed`, `couldNotRun` | `src/agents/application.ts:204` |
| `premortem_check` | `confirmed`, `closed`, `open`, `refuted`, `unverified`, `suite` | `src/premortem/premortem.ts:334` |
| `step14_done` | `phase`, `ok`, `handoffTokens`, `rawTokens`, `trimApplied` | `src/osa/step14.ts:453` |
| `token_breakdown` | `scope` (`run` or `phase-N`), six categories | `src/osa/tokens.ts:388-391` |
| `build_paused`, `build_turn_resumed`, `build_turn_commits_accepted` | person-driven interruptions; the last has `accepted_by: "person"` | `pipeline.ts:2327,2068,2061` |

### 1.2 Measurement record (`measurements.json`)

- Written by: `MeasurementRecorder` in `src/osa/measurements.ts`; path `measurementsPath()` (`src/util/paths.ts:103`). Documented for people in `docs/osa/MEASURING.md`.
- Format: strict zod object `MeasurementRecord` (`measurements.ts:148`). Fields: `sessions[]`, `environment`, `seats` (providers and model names), `osa_process` (`level`, `per_phase_full_suite`, `parallel_parts`), `stages[]` (wall time per stage: intake, research, spec, gate, baseline, build, application, summary), `phases[]` (dispatch and phase wall time, `ok`, `exit_code`, `resumed`), `turns[]` (copy of the ledger with wall time), `osa_suite_runs[]`, `spec_sizes[]` (bytes), `process_level`, `agent_test_reports[]`, `agent_reported_test_runs[]`, and a fixed `not_observable` list.
- Says about the user: how long their runs take, which seats and models they use, how often phases resume, how big their specs are.
- Reliability: high. The header states it is a fail-soft side channel, holds no prompt text, secret values or test output (`measurements.ts:1-3`). It also states four things it cannot see (`NOT_OBSERVABLE`, `measurements.ts:12-17`), most importantly agent test runs inside provider sessions (only unverified self-reports) and where wall time goes inside a turn.
- Privacy: low. Model names, timestamps, counts.
- Gap: **no token numbers here.** Tokens are in `token-totals.json` and events (1.13).

### 1.3 Build-turn ledger (`build-turns.json`)

- Written by: `src/dispatch/turn-ledger.ts`; path `buildTurnsPath()` (`paths.ts:98`).
- Format: `BuildTurnLedger {schema_version, osa_run_id, entries[]}`; each `TurnLedgerEntry` (`turn-ledger.ts:42`) has `phase`, `phase_run_id`, `part`, `turn_index`, `slot_index`, `archetype` (executor or reviewer), `provider`, `model`, `session {support, id, mode}`, `state` (started, completed, failed, stopped), `head_before`, `head_after`, `commits[]`, `handoff_path`, `purpose` (`fix` or `spec_fix`), `failure_kind`, `started_at`, `ended_at`.
- Says about the user: which provider and model did each turn, how many attempts a phase needed, which turns were fix turns, which failed and why (timeout, stalled, rate_limit, auth ... see `KNOWN_FAILURE_KINDS`, `measurements.ts:42`).
- Reliability: high. Written and fsynced before the provider process starts (`turn-ledger.ts:3-6`); entries are never deleted (`:16`).
- Privacy: low. Commit ids and provider session ids. The session id is the join key to the provider's own transcript (Part 2).

### 1.4 Test suite runs and the suite gate

- Written by: `src/osa/test-runner.ts` (store), `src/osa/suite-gate.ts` (decision), `src/osa/test-command.ts` (the pinned command).
- `suite-runs.json` (`paths.ts:167`): `SuiteRunStore {schema_version, run_id, runs[]}`; each `SuiteRunEntry` (`test-runner.ts:27`) has `id`, `kind` (baseline or phase), `phase`, `phase_run_id`, `tested_commit`, `result`, `exit_code`, `duration_ms`, `output_log`, `failed_tests[]`, `flaky_tests[]`, `rerun {status, note}`, `note`.
- `result` is one of `passed, flaky, failed, timed_out, cancelled, could_not_start, no_command, no_tests` (`src/osa/suite-results.ts`). `flaky` is never counted as a pass; `could_not_start` and `no_tests` are neither a pass nor a failure. `skipped_tests` is there when the runner skipped some.
- The gate's verdict type (`src/dispatch/suite-gate-types.ts`) adds a comparison with the baseline: `pre_existing`, `new`, `cannot_compare`, `cannot_tell`, and which failing tests are new.
- `test-command.json` (`paths.ts:108`): `TestCommandPin` (`test-command.ts:32`): `status`, `argv`, `source` (config, package.json, pytest, go, cargo), `timeout_ms`, `approved`, `approved_at`, `drift[]`. The pin is built only from config and repo files, never from model text (`test-command.ts:2-3`).
- Says about the user: what their project's test command is, how long it takes, how often the suite fails, whether failures are new or already there, whether they approved the command and whether it drifted.
- Reliability: the strongest outcome signal in the system, because Harnessify runs the command itself on a known commit.
- Privacy: JSON is low. `suite-output/<id>.log` (`paths.ts:172`) is a local output tail and can contain code paths, test names and anything the tests print.

### 1.5 Reviewer findings and verdicts

- Where: each turn writes a hand-over record, `.osa/runs/<phase-run-id>/handoff/<phase>/<turn>-<role>-<provider>.json` (`paths.ts:35`). Schema `HandoffRecord` (`src/domain/relay.ts:87`): `role`, `provider`, `model_tier`, `status` (completed, blocked, halted), `work_done` (max 4000 chars), `next_steps[]`, `open_questions[]`, `halt {code, message}`, git ground truth, and `artifacts_read/written` with hashes. Git facts and artifact hashes are overwritten with ground truth by `src/dispatch/record.ts`; the free text is the agent's own.
- What counts as a "reviewer finding" today: `docs/osa/MEASURING.md` names it as the `status`, `work_done` and `open_questions` of the reviewer's hand-over. **There is no per-finding structured record** (no severity, no category, no count). A reviewer-findings-per-run metric would first need a new structured field. This is the largest gap in the inventory.
- Related structured things: `purpose: "spec_fix"` turns in the ledger (a corrective reviewer attempt after an unmapped criterion), and a `fix` turn after a failing suite. Counting those is a usable proxy for "review caused rework".
- The step-14 note carries a deterministic line `Review: ...` built from the ledger only (`reviewLine`, `src/osa/step14.ts:181`): did a reviewer run, and was it told the tests failed.
- **Trap:** `reviewVerdict` in the status view (`src/cli/harnessify/run-store.ts:8,200`) is `report.review.level`, the independence level of author vs reviewer (`pipeline.ts:1204`), not a verdict on the code. Do not use it as a quality signal.
- Reliability: medium. Privacy: medium; free text about the user's code.

### 1.6 Pre-mortem

- `src/premortem/premortem.ts`. The model's report is validated by `PremortemReportSchema` (`:62`): hypotheses with `severity` (critical, high, medium, low), `status` (confirmed, refuted, unverified), `location`, `evidence {command, output}`, `regression_test`; rechecks with `status` (fixed, still-failing, unverified).
- Kept in the event log as counts only: `premortem_check` (`:334`) with `confirmed, closed, open, refuted, unverified, downgraded, couldNotRun, suite, unconfirmed`. Also `premortem_fix_phase` (finding ids, `stage.ts:117`), `premortem_skipped` (`reason: "token_cap"`, `stage.ts:150`), `premortem_repo_changed`.
- Says: how many real problems the pre-mortem proves per phase, and how many are closed by the fix phase. This is an outcome signal independent of the reviewer.
- Reliability: high for counts (findings need evidence, `hasEvidence`, and closing needs a passing repro plus the suite). Privacy: evidence text is replaced with `[withheld: looks like a secret]` when `findSecret` fires (`premortem.ts:25-34`). Where the full report text is stored on disk beyond events: not checked.

### 1.7 Red team, implication and application check

- Red team: `red_team_done` with finding counts by severity (`src/agents/red-team.ts:226`). Findings are folded into the spec as acceptance criteria and out-of-scope lines, so they end up in tracked spec files.
- Application check (after build): `runs/<id>/application/evidence.json` and `report.md` (`src/agents/application.ts:269-282`), plus `application_check` with `criteria`, `met`, `unmet`, `passed`, `downgraded`. Says whether the finished build met the locked acceptance criteria. Reliability: medium-high (a model exercises the build; it can be downgraded or "could not run"). Privacy: medium; written under `runs/`, which is tracked.
- Spec checks: `spec_declaration_reasked`, `spec_critic_done`, and the criteria-to-spec mapping check (`src/osa/spec-mapping-check.ts`; unmapped criterion leads to a `spec_fix` turn). I did not read these in detail.

### 1.8 Spec gate

- `spec-gate.json` (`src/osa/spec-gate.ts:15`): `SpecGateRecord {run_id, prd_sha256, spec_gate_sha256, spec_files[{path, sha256}], created_at}`. A manifest of the spec files plus a hash, used so a later run can resume from the spec.
- Says: that a spec was locked, and which files. Reuse is visible as `spec_reused` / `run_resumed` events. Reliability high; privacy low (hashes and paths). It holds no decision content. The content is in `runs/<id>/spec/*.md` (tracked).

### 1.9 The approval step: accept, correct, lock

This is the closest thing to a "like or dislike" the harness has.

- The plan lists assumptions, each tagged `risky`, `safe` or `defaulted` (`src/osa/intake.ts:341`). The person accepts risky ones one by one (by 1-based number or exact text) or all at once, or corrects one with replacement text (`src/osa/assumptions.ts`; MCP inputs `accepted_assumptions` and `assumption_corrections`, `src/mcp/tools/osa.ts:129-130`). A correction never edits the locked PRD; it is an additive overlay (`assumptions.ts:6-7`).
- Recorded as `assumption_accepted` and `assumption_corrected` events (`pipeline.ts:1836-1837`), `prd_locked` (`lock.ts:85`), and `lockedRiskyAssumptions` in `choices.md`, beside `summary.md` (`src/osa/summary.ts`).
- The PRD itself is `runs/<id>/baby-prd.md` (tracked). Global memory derives "preferences" from the difference between the generated PRD and the locked one: wanted or did-not-want in scope, added acceptance criteria, "treats as safe" (`src/memory/derive.ts:97-104`). This is an existing, deterministic, no-model extractor of the same signal.
- Reliability and caveats (important for any adapter):
  - With `--yes` plus accept-risky, items are accepted by default (`defaulted`; `run_started.unattended`, `prd_locked.unattended`). Those are not human decisions and must be filtered out.
  - A person pasting "accept all" tells you little. Counts of per-item accepts and corrections are the real signal.
  - `assumptions_generated` has counts only (`total`, `risky`, `safe`), not text, so the rate "risky assumptions corrected / risky generated" can be computed from events alone.
- Privacy: high. These strings are the person's own wording of preferences and constraints.

### 1.10 Process level

- `process-level.json` (`src/osa/process-level.ts:459`): `level` (light or full), `classified`, `source` (classifier, config, flag, gate), `signals[{id, points, detail}]`, `acknowledgement {at, by, signals}`. The header says it holds ids and fixed reason strings only, never prompt or model text (`:5-7`).
- Signal ids seen in code: `assessment_risky_areas`, `risky_assumption`, `risk_keyword`, `risky_path`, `path_escapes_repo`, `size`, `no_tests`.
- Says: how risky Harnessify judged the task, and whether the person overrode it (`source: flag|config|gate`, `acknowledgement.by`). Overrides are a preference signal. Privacy low.

### 1.11 Chat log

- `.osa/chat-log/<chat-log-id>.jsonl` (`paths.ts:213`), written by `src/dispatch/chat-log.ts`, schema `ChatLogEntry` (`src/domain/chat-log.ts`): one `prompt` entry and one `response` entry per dispatched turn, with `transcript {prompt, stdout, stderr}` verbatim and **no length cap**, plus `outcome {ok, exit_code, signal, timed_out, duration_ms, failure_message}`.
- It is **write-only by design**: no reader exists anywhere in `src/` and none may be added (`chat-log.ts:3-5`; `domain/chat-log.ts` header, PRD FM16). The directory has a managed `.gitignore` of `*` (`CHAT_LOG_GITIGNORE_CONTENT`), switchable by `chat_log_gitignored: false` (`src/domain/run.ts:201`).
- A credential-shaped check is run on entries and warns; secrets are redacted when an entry is written.
- Consequence for adaptation: **the richest signal is deliberately off limits.** Any adapter that reads it reverses a stated invariant. Prefer the structured files above. Privacy: highest.

### 1.12 Step-14 hand-overs and run summary

- `runs/<id>/step14/phase-N-handoff.md` (machine-facing, trimmed) and `phase-N-summary.md` (plain language), written and **committed** by `src/osa/step14.ts` (header, lines 12-17; commit at `:451`). `runs/<id>/summary.md` is assembled with no model call (`src/osa/summary.ts:1-5`): outcome, warnings, what is uncertain, at most five choices (all of them, with the locked risky assumptions and the spec decisions, are in `choices.md` beside it), per-stage `Tests:` and `Review:` lines, token total against the cap.
- The hand-over text is built from the hand-over records: turns with role, provider, status, continuity verdict, `retried`; `work_done`; `next_steps`; `open_questions`; changed files; commit subjects (`step14.ts:gatherPhaseFacts`, `renderHandoffText`).
- Says: what happened per phase in prose. Reliability medium (prose). Privacy medium, and because these files are tracked, they travel with the repo if it is pushed.

### 1.13 Token and wall-time measurements

- Wall time: `measurements.json` stages, phases, turns (1.2).
- Tokens: `TokenAccountant` (`src/osa/tokens.ts`) puts estimated tokens (characters / 4, `tokensOf`) into six categories: `file_exploration, research_input, handoffs, spec_prd, tool_output, model_output` (`tokens.ts:25`). Emitted as `token_breakdown` per phase and per run (`:388-391`). Per-session totals are summed in `token-totals.json` (`src/osa/token-totals.ts`: `sessions[{session_id, recorded_at, total, categories}]`).
- It also keeps the providers' own reported usage next to the estimate for calibration (`ReportedUsage`: input, output, cache read, cache creation).
- How it gets them: it reads Claude Code's transcript by `session_id` (`findClaudeTranscript`, `tokens.ts:281`, under `~/.claude/projects/*/<id>.jsonl`; parser `parseClaudeTranscript`, `:123`) and Codex's `--json` event stream (`parseCodexEvents`, `:178`). For other providers I found no token parser; whether they report usage is unverified.
- Reliability: estimates, not billing. Fine for relative comparison between two variants of the same run shape; not for absolute cost. Privacy low.

### 1.14 Config and seat choices

- Config: `harnessify.config.json`, else the older `osa.config.json`, merged over the user file `~/.osa/config.json` (`src/util/config-file.ts:1-6,50`). Strict zod schema `OsaConfig` (`src/domain/osa-config.ts:436`) with groups `intake, research, trim, agents, index, memory, providers, premortem, tests, process, level, build, roles`.
- Adaptation-relevant keys I read: `roles.{planner,builder,reviewer,redTeam,application,premortem,...}` (provider plus model, `osa-config.ts:40`); `build.testScope` (`touched` default or `full`, `:426`); `build.reviewDuringSuite` (default false); `build.parallel.*` (default off); `tests.*`; `agents.redTeam` template, focus areas and extra instructions (`:165-172`); `intake` option to quote stated rules into acceptance criteria (off by default, `:107`); `providers.maxRunTokens`.
- Seats: `planSeats` (`src/osa/seats.ts`) chooses providers and models when the person has not; the result is the `seats_resolved` event. The distinction `auto: true/false` matters: an explicit choice is a preference, an automatic one is not.
- Says: what the person chose on purpose. Because every key has a default and `feature_state` records `source`, "set by the person" can be told apart from "default". Privacy low.

### 1.15 Global memory

- `~/.osa/memory.db`, one SQLite file (`src/memory/global/db.ts:42`; schema version 3). Tables `sources, chunks, snapshots, sessions, facts` plus `research_items` (`db.ts:118-228`). Only `facts` and `research_items` have write paths per the file header.
- `facts` has `project, kind (fact|decision|note), source, text, created_at`. Captured at run end by `src/memory/global/capture.ts` from the run record, not from the chat log, max 40 facts per run (`MAX_RUN_FACTS`), with redaction of secret-shaped spans (`redact.ts`) and refusal of instruction-like text.
- Says: durable per-project conventions, decisions, failures and "preferences" (1.9). It already crosses runs, which a per-run folder does not.
- Privacy: medium-high, and the fact text is free language. Capture is config-gated (`memory`).

### 1.16 Smaller signals worth knowing

- Run location index: `~/.osa/harnessify/runs/<run-id>.json` = `{runId, repoDir}` (`src/cli/harnessify/run-index.ts:24,40`). Useful as the list of all repos the user has run Harnessify in. Foreground runs only; MCP runs are not indexed (`run-index.ts:9-10`).
- Final state files: `mcp-result.json` or `cli-result.json` (report, error, cancelled), `cli-run.json`, `cancel-request.json`, `progress.json` (`src/cli/harnessify/run-store.ts:1-10`). A cancel request is an explicit "stop" signal.
- `review-during-suite.json`, `worktrees.json`, `parts.json`, `combine/phase-N.json`: parallel-part bookkeeping; only relevant if parallel parts are turned on (default off).
- `~/.osa/parallel-gate.json` (`src/osa/parallel-gate.ts:66`): read by the parallel decision; I did not read what it holds.

### 1.17 What is not recorded at all (relevant gaps)

1. Per-finding reviewer data (1.5).
2. Why a person pressed Edit or Cancel at the lock step (only that they did).
3. Escaped defects found after the run. `MEASURING.md` says no file holds this and a person counts it by hand.
4. What the agent actually did inside a turn (tools, files read, commands). Harnessify keeps only counts and sizes; the chat log is write-only. The provider's own transcript has it (Part 2) but Harnessify reads it only for token estimates.
5. Agent test runs inside a turn (`NOT_OBSERVABLE`, `measurements.ts:13`).
6. Anything about what the person does outside Harnessify.

---

## Part 2. What the provider tools write locally

Providers wired into Harnessify (`PROVIDER_PREFERENCE`, `src/osa/seats.ts`): claude-code, codex-cli, opencode-cli, copilot-cli, antigravity-cli, kiro-cli. This part covers the four requested.

**Network note.** During this job only `code.claude.com` could be fetched. `developers.openai.com`, `kiro.dev` and `opencode.ai` did not resolve from this session (outside its allowed domains). Claims about Codex, Kiro and OpenCode therefore rest on this repo's code, or are marked unverified. They need to be checked from a session that can reach those hosts, or on a real machine.

### 2.1 Claude Code

| Claim | Evidence |
|-------|----------|
| Session transcript: `~/.claude/projects/<project>/<session-id>.jsonl`; subagents under `<session-id>/subagents/*.jsonl`. | verified in this repo: `sessionLogTargets` (`src/dispatch/activity.ts:210-223`) and `findClaudeTranscript` (`src/osa/tokens.ts:276-286`). Also from official docs (https://code.claude.com/docs/en/claude-directory, "Application data"). |
| `<project>` is the working directory path encoded into a folder name; `CLAUDE_CONFIG_DIR` relocates `~/.claude`. | verified in this repo (`encodeClaudeProjectDir`, `activity.ts:212`); docs confirm `CLAUDE_CONFIG_DIR`. |
| Transcript line shape: `type: "assistant"` lines with `message.usage {input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens}`, and content blocks `tool_use`, `tool_result`, `text`, `thinking`; `isSidechain` flag. | verified in this repo (`parseClaudeTranscript`, `tokens.ts:123-174`). The docs say transcripts hold "messages, tool calls, and tool results" plus the system prompt, tool definitions and loaded instruction files. |
| Plain text, unencrypted; retention `cleanupPeriodDays`, default 30, then deleted. `history.jsonl` and `stats-cache.json` are kept until the user deletes them. | from official docs (claude-directory page). Implication: **an adapter cannot assume history older than 30 days exists**; it must copy what it wants early or reduce to counts. |
| `~/.claude/history.jsonl`: prompts typed, with timestamp and project path. | from official docs. The per-line field names were not stated on the page: unverified. |
| Settings: `~/.claude/settings.json` (user), `.claude/settings.json` (shared), `.claude/settings.local.json` (local, git-excluded), managed settings; precedence managed > `--settings` > local > shared > user. Hooks and permissions live in these files. | from official docs (https://code.claude.com/docs/en/settings). |
| Rules: `CLAUDE.md`, `.claude/rules/*.md` (optionally path-scoped by a `paths:` frontmatter), `~/.claude/CLAUDE.md`, `~/.claude/rules/`. | from official docs (claude-directory). |
| Skills: `.claude/skills/<name>/SKILL.md` and `~/.claude/skills/`; frontmatter includes `model`, `effort`, `allowed-tools`, `hooks`, `paths`. Subagents: `.claude/agents/*.md` with `model`, `tools`, `memory`. | from official docs (claude-directory). |
| MCP: project `.mcp.json`; personal servers in `~/.claude.json`. | from official docs (claude-directory). |
| Auto memory: `~/.claude/projects/<project>/memory/MEMORY.md`, "your role and preferences, corrections you give it". | from official docs (claude-directory). It is a provider-side preference store that already exists and may overlap with any adapter. |
| `~/.claude/stats-cache.json`: aggregated token and cost counts; `usage-data/` from `/insights`. | from official docs. Field layout: unverified. |
| Harnessify already isolates a build turn from the operator's personal memory: `claudeMdExcludes` for `~/.claude/CLAUDE.md` and `~/.claude/rules/**`, and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. | verified in this repo (`provider-isolation.ts:87,128-135`). **Important for adapters:** a rule placed in the user's personal `~/.claude` memory will not reach Harnessify's build turns; a rule must go in the project's files or in Harnessify's own prompts. |
| Hook events and their payloads. | not verified beyond the docs index; read https://code.claude.com/docs/en/hooks before relying on a hook. |

### 2.2 Codex CLI

| Claim | Evidence |
|-------|----------|
| Home is `$CODEX_HOME`, else `~/.codex`. | verified in this repo (`provider-isolation.ts:36-38`, `activity.ts:236`). |
| Session logs are JSONL under `<home>/sessions/YYYY/MM/DD/*.jsonl`. | verified in this repo (`dayDir`, `sessionLogTargets` `activity.ts:197-249`, watched by file growth only, never read). Per-line content of these files: unverified. |
| The `--json` stream on stdout has `turn.completed` with `usage {input_tokens, output_tokens, cached_input_tokens}` and `item.completed` items such as `command_execution`. | verified in this repo (`parseCodexEvents`, `tokens.ts:178-240`). This is the stream, not the on-disk rollout file; do not assume they match. |
| Config: `<home>/config.toml`, with MCP servers as `[mcp_servers.<name>]` tables. | verified in this repo (`parseMcpServerNames`, `provider-isolation.ts:17-23`). Other keys (model, profiles, hooks): unverified. |
| Global instructions: `<home>/AGENTS.override.md` and `<home>/AGENTS.md` are loaded into every run. | verified in this repo (`codexGlobalInstructionFiles`, `provider-isolation.ts:49-52`). |
| History file, skills directory, rules/prompts folders. | unverified: must be checked on a real machine (official docs unreachable). |
| Harnessify passes `--disable apps` and `-c mcp_servers.<n>.enabled=false` for every MCP server in the operator's `config.toml`, so Codex build turns run without the operator's MCP servers. | verified in this repo (`codexIsolationArgs`, `provider-isolation.ts:28-30`). |

### 2.3 Kiro CLI

| Claim | Evidence |
|-------|----------|
| Headless call: `kiro-cli chat --no-interactive ... --output-format stream-json`, one JSON object per line, outcome on a `runFinished` event; resume with `--resume-id`; Kiro creates its own session ids. | verified in this repo (`src/adapters/kiro-cli.ts` header, against kiro-cli 3.8.0). |
| Project steering: `<project>/.kiro/steering/*.md`, and `AGENTS.md`, are loaded in headless runs. | verified in this repo (`provider-isolation.ts:153-155`, "live-verified, 3.8.0"). |
| Project MCP: `<project>/.kiro/settings/mcp.json`; its servers start automatically in headless mode. | verified in this repo (`kiroProjectMcpFile`, `kiroMcpWarning`, `:185-192`). |
| Personal files: `~/.kiro/steering/**` and `~/.kiro/agents/**` exist as concepts; whether `~/.kiro/steering` is loaded is **not** verified. | verified in this repo that Harnessify only lists their names (`kiroPersonalConfigFiles`, `:162-176`) and says so in its own warning. |
| Session store location and format. | **not known.** `sessionLogTargets` returns no targets for Kiro: "Kiro's session store location was not verified on this machine" (`activity.ts:254-256`). Unverified: must be checked on a real machine. |
| Hooks, settings file, skills, token usage in output. | unverified: must be checked on a real machine (official docs unreachable). |

### 2.4 OpenCode

| Claim | Evidence |
|-------|----------|
| Data directory: `$OPENCODE_DATA`, else `$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode`, also on Windows; `opencode debug paths` reports it. | verified in this repo (`activity.ts:225-228`, observed on opencode 2.1.1 per the code comment). |
| Session data is in a SQLite file `opencode.db` (with a `-wal` file), and logs in `log/*.log` in that directory. | verified in this repo as the files watched (`activity.ts:229-232`). **The table layout of `opencode.db` is not read anywhere in this repo: unverified.** |
| `opencode run --session <id>` continues or creates a session; ids have an OpenCode format; `OPENCODE_CONFIG_CONTENT` carries inline config. | verified in this repo (`session-support.ts:25-30`, `opencode-cli.ts:119,137`). Also `docs/osa/OPENCODE.md`. |
| `opencode.json` location, `AGENTS.md` rules, agents, plugins, skills, MCP block. | unverified: must be checked on a real machine (official docs unreachable). |

### 2.5 What an adapter could rely on today (summary)

- **Safest, already proven here:** the Claude Code transcript (JSONL, join key = the session id from Harnessify's own turn ledger) and the Codex `--json` stream. Both are parsed by existing code for tokens and tool counts.
- **Needs a real-machine check first:** Codex on-disk rollout lines, Kiro session store, OpenCode SQLite schema, and every provider's hook mechanism.
- **Join key:** `TurnLedgerEntry.session.id` + `provider` ties a Harnessify turn to a provider's own log. For providers where Harnessify cannot choose the id (Kiro: "Kiro creates its own session ids"), the id is only known after the turn.
- **Provider logs also contain the user's non-Harnessify work.** An adapter that reads a whole `~/.claude/projects/` folder sees everything the person did in Claude Code, not only Harnessify runs. Restrict reads to sessions whose id appears in a Harnessify ledger unless the person opts in to more.
- **Retention and privacy:** Claude Code stores plaintext and can include credentials that a tool printed (docs, "Plaintext storage"). Any adapter should read counts and categories, not text, and never copy transcript text into its own store.

---

## Part 3. From signals to candidate adaptations

Ordered by risk, lowest first. "Change" means one reversible proposal the person sees evidence for and accepts or declines.

| # | Candidate adaptation | Signal that justifies it | Measure that would show it helped | What could mislead |
|---|----------------------|--------------------------|-----------------------------------|--------------------|
| A | **Add or drop a rule/instruction** that loads for this person's builds (a standing constraint in the plan, an extra instruction for the red team, a project rules file). | The same correction repeated: `assumption_corrected` with similar text in 3+ runs; derived "preferences" in `derive.ts:97-104`; the same `Wanted out of scope` line each run. | Corrections per run and corrected/risky ratio (`assumption_corrected` vs `assumptions_generated.risky`) fall; `application_check.unmet` does not rise; red-team `acceptanceAdded` falls. | Accepted does not mean correct: a person may accept to save time. Unattended (`--yes`) runs make accept look universal. A fall in corrections can be fatigue. Similar text needs a matching rule that is not fuzzy. |
| B | **Skills to load for a kind of work** (a skill or doc target for a stack the person keeps using). | Repeated `research.docsTargets` / technologies in the PRD; same files touched (`measurements`/ledger `commits`, hand-over `artifacts_written`); repeated `research_item_done` for the same topic. | Research-stage wall time and `research_input` tokens fall; reviewer-reported problems on that stack do not rise. | A skill can bloat context and raise tokens (`handoffs`, `spec_prd` categories). Stack repetition is a project fact, not a preference. |
| C | **Which model handles which step** (seats and `roles`). | Explicit seat choices (`seats_resolved.auto == false`); `reseated` events; turns per phase and `failure_kind` per provider/model (ledger); fix turns by seat. | Turns per phase, fix-turn rate, suite pass rate at the first gate, tokens per phase, wall time per phase, all by seat. | Task difficulty varies far more than model effect; one user gives few samples; independence level changes with the seat (`review_independence.level`), so a cheaper reviewer may lower review value without any visible metric. Rate limits and outages look like model quality. |
| D | **Test scope and when to run the suite** (`build.testScope` touched vs full, `reviewDuringSuite`, per-phase suite). | Suite results by phase: `failed` with `new` failures after an agent said tests passed (agent reports are unverified); `flaky`; suite duration; how often the gate demands a fix turn. | First-attempt gate pass rate; fix turns per phase; suite wall time per run; defects escaping to the application check. | `touched` hides failures that only appear in the full run, which the gate catches late and expensively. A small test suite makes both modes look the same. Flaky tests look like a scope problem. |
| E | **Process level and review strictness** (light vs full; premortem on or off). | `process_level_decided.source` overrides; premortem `confirmed` counts per phase being zero for many runs; light-run stops. | Time per run; premortem confirmed per phase; application `unmet` after light runs. | Zero findings can mean the check is weak, not that it is unneeded. Risk is asymmetric: a skipped check that was needed costs a bad build. |
| F | **Later: connectors** (issue tracker, CI, docs). | Provider MCP config in use (Part 2); repeated manual copy of the same external text into prompts (not recorded today). | Time from prompt to locked plan; corrections about missing context. | Needs new signals that do not exist yet. Out of scope here. |

Cross-cutting cautions for every row:

1. Correlation is not cause: a change and a metric moving together over a handful of runs is weak evidence. Compare like with like (`MEASURING.md`: same task, same models, same starting commit, at least 3 interleaved runs).
2. One user gives few samples. A person who runs a few Harnessify jobs a week yields on the order of ten comparable runs a quarter. Ask for far less than a recommender needs: one change at a time, large visible effects only.
3. A metric that is itself an agent's say-so (agent test reports, reviewer prose) must not decide a keep or revert. Prefer the gate's suite result, ledger counts and premortem/application counts.
4. Default vs choice: `feature_state.source` and `seats_resolved.auto` separate what the person chose from what the harness defaulted.
5. A change must be recorded as a diff to a named file or config key so revert is mechanical.

---

## The three most promising first loops, ranked

**1. Repeated assumption corrections become a standing rule (candidate A).**
Why first: the signal is explicit, local, already structured (`assumption_corrected` events and the `derive.ts` preference diff), is written by the person on purpose, and the change (one line of text) is the safest and most reversible kind. The proposal is easy to show with evidence ("you rewrote this assumption in 4 of your last 6 runs").

**2. Test scope per project (candidate D).**
The outcome signal is the strongest one in the system: Harnessify itself runs the suite on a known commit and records `result`, duration, new vs pre-existing failures and flakiness. Effect sizes (fix turns, suite time) are large enough to see in a few runs. Risk is moderate because a wrong choice can let a defect through until the gate.

**3. Seat and model choice per phase (candidate C).**
Real value (cost and time), good data (ledger, tokens per phase), but the noisiest of the three: task difficulty dominates, and review independence is easy to degrade without noticing. It needs the most runs, so it comes last.

### Smallest experiment for loop 1

Question: if a correction the person made repeatedly is turned into a standing constraint, do they correct less, without the final build getting worse?

Data needed (all exist today, none needs a new field):
- `events.jsonl` of each run: `assumptions_generated` (counts), `assumption_corrected` (text), `assumption_accepted` (count and text), `prd_locked.unattended`, `run_started.unattended`.
- `measurements.json` and `suite-runs.json`: guardrails (suite result at first gate, wall time).
- `application_check.unmet` and, if present, `red_team_done.acceptanceAdded`: guardrails.
- `token-totals.json`: a cost guardrail (the rule adds prompt text).

Runs:
1. Baseline: the last 5 or more attended runs (not `unattended`) in one repo, read from existing `events.jsonl` files. If fewer than 5 exist, the loop is not ready and says so.
2. Detect: a correction whose normalised text (exact match after lowercase and whitespace folding, as `factKey` does, `db.ts`) appears in at least 3 of those runs. Fuzzy matching is out for the first version.
3. Propose: show the three corrections and the run ids, and ask to add one constraint line. The person can edit the wording.
4. Trial: the next 5 attended runs in that repo with the line active.
5. Compare: corrections per run on the matching topic, corrected/risky ratio, and the guardrails above. Keep only if the correction rate on that topic drops (for example, from at least 3 of 5 runs to at most 1 of 5) and no guardrail worsens: first-gate suite pass not lower, `application_check.unmet` not higher, tokens per run not more than a set margin higher.

Total: about 10 attended runs in one repo. If the person does not do that many, the honest result is "not enough data", not a guess.

How to revert: the change is one named line in one named file (the project config key or rules file chosen when the loop is built). Record the file, the key and the previous value when the proposal is accepted. Revert deletes the line or restores the value. Because Harnessify never edits the locked PRD (`assumptions.ts:6-7`) the experiment cannot alter an already-locked run.

False conclusions to guard against: the person accepts the rule without reading it (accepted is not correct); corrections fall because the topic stopped coming up, not because the rule worked (check that the topic still appears in generated assumptions); a few runs on one task type; `--yes` runs counted as human decisions (excluded above).

What must be decided before building loop 1 (not decided here): which lever carries the rule into a build, given that Claude Code personal memory is deliberately excluded from Harnessify turns (`provider-isolation.ts:87`), and how the person's correction text is stored locally without copying it anywhere else.

---

## Open items I could not verify

- Real file contents: no `.osa/` run folder was available, so every format is from schemas and writers, not sample files.
- Codex rollout line format, history and skills paths; Kiro session store, hooks and settings; OpenCode `opencode.db` schema, `opencode.json`, rules and skills (official docs for these three were not reachable from this session).
- Claude Code `history.jsonl` and `stats-cache.json` field names; hook payload shapes.
- Whether premortem and red-team full findings are stored on disk beyond the events and tracked spec files.
- What `~/.osa/parallel-gate.json` holds.
