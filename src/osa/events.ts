// OSA's JSONL event log. Every config-gated feature logs to it with a *stable event name* (OSA_DIRECTIVE.md
// Ground Rule 6 + "Logging / config summary"). One file per OSA run:
// `.osa/runs/<run-id>/events.jsonl`. Append-only; a logging failure never fails the run (it is
// reported through the sink's `lastError`), exactly like the chat log's contract.

import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { osaDir } from "../util/paths.ts";
import { redactJson } from "../util/redact.ts";

/** The stable event names. The directive's required set first, then the pipeline's own additions. */
export const OSA_EVENT_NAMES = [
  // required by the directive
  "assumptions_generated",
  "prd_locked",
  "research_item_done",
  "research_validated",
  "research_crosscheck",
  "academic_query",
  "github_lookup",
  "trim_applied",
  "trim_skipped",
  "implication_done",
  "red_team_done",
  "lateral_arch_done",
  "application_check",
  "application_check_started",
  "feature_state",
  "seats_resolved",
  "review_independence",
  "application_sandbox_leftover",
  "premortem_check",
  "premortem_sandbox_leftover",
  "premortem_fix_phase",
  "premortem_repo_changed",
  "premortem_skipped",
  "index_updated",
  "memory_written",
  "global_memory_written",
  "global_memory_failed",
  // additions
  "run_started",
  "run_resumed",
  "build_started",
  "config_loaded",
  "text_call",
  "prd_lock_refused",
  "prd_lock_cancelled",
  "prd_integrity_verified",
  "research_routed",
  // `research.maxItems` left part of an approved plan out: the limit is stricter now than when the plan was made (src/research/limit.ts).
  "research_limited",
  "research_swarm",
  "research_docs_checked",
  "research_reused",
  "research_remembered",
  "research_reuse_failed",
  "spec_assumption",
  "spec_written",
  "step14_done",
  "injection_flagged",
  "token_breakdown",
  "code_search_engine",
  "http_rate_limited",
  "run_finished",
  "plan_truncated",
  "request_cut",
  "progress_marked",
  "spec_reused",
  "assumption_accepted",
  "assumption_corrected",
  "build_paused",
  "build_turn_resumed",
  "build_turn_commits_accepted",
  "build_resume_refused",
  "stale_build_marker_archived",
  "measurements_write_failed",
  "test_command_pinned",
  "test_command_approved",
  "test_command_changed",
  "test_limit_changed",
  "test_suite_run",
  // failed tests are run again: when that begins, when the whole suite has to decide, and how it ended (`to_person` says it)
  "test_rerun",
  "review_during_suite_started",
  "review_during_suite_rerun",
  "combined_review_suite_rerun",
  "process_level_decided",
  "spec_swarm_started",
  "spec_critic_done",
  "spec_swarm_merged",
  "spec_swarm_skipped",
  "install_step",
  "parallel_decided",
  "parallel_parts_queued",
  "spec_declaration_reasked",
  "spec_reasked",
  "parts_started",
  "part_retried",
  "part_waits_for_provider",
  "parts_finished",
  "combine_done",
  "part_record_repaired",
  "combine_stopped",
  "combined_review_done",
  "combined_review_retried",
  "repair_changed_tests",
  "review_restarted_from_join",
  "part_review_started",
  "part_review_done",
  "part_review_invalidated",
  "overlap_review_skipped",
  "part_reviewer_skipped",
  "seam_check_started",
  "turn_activity",
  "turn_quiet",
  "turn_failed",
  "turn_no_progress",
  "turn_retried",
  "seam_check_deterministic",
  "tail_overlap_started",
  "tail_overlap_done",
  "parallel_tail",
  "parts_balance",
  "part_setup",
  "part_spec_focus",
  "reviewer_defects",
  "reviewer_scratch_set_aside",
  "handover_facts",
  "handover_fallback",
  "handover_turn",
  "handover_done",
  // the spec discussion (docs/osa/spec-discussion-v2.md); logged only when a discussion is held
  "spec_discussion_started",
  "spec_discussion_progress",
  "spec_discussion_debater_dropped",
  "spec_discussion_settled",
  "spec_discussion_checks",
  "spec_discussion_budget_stop",
  "spec_discussion_fallback",
  "spec_discussion_done",
  // the ambition push (`spec.discussion.push`); logged only when it is on
  "spec_discussion_moves",
  "spec_discussion_push_dropped",
] as const;

/** A member of {@link OSA_EVENT_NAMES}. */
export type OsaEventName = (typeof OSA_EVENT_NAMES)[number];

/** One line of `events.jsonl`. */
export interface OsaEvent {
  readonly schema_version: 1;
  readonly at: string;
  readonly run_id: string;
  readonly event: OsaEventName;
  readonly data: Readonly<Record<string, unknown>>;
}

/** Where pipeline stages report events. Injected so tests can assert on an in-memory list. */
export interface EventSink {
  emit(event: OsaEventName, data?: Readonly<Record<string, unknown>>): Promise<void>;
}

/** The `events.jsonl` path for an OSA run. */
export function eventsPath(repoDir: string, runId: string): string {
  return `${osaDir(repoDir)}/runs/${runId}/events.jsonl`;
}

/** An {@link EventSink} appending to `events.jsonl`. Never throws; failures are kept in `lastError`. */
export class FileEventSink implements EventSink {
  readonly path: string;
  readonly runId: string;
  lastError: string | null = null;

  constructor(repoDir: string, runId: string) {
    this.path = eventsPath(repoDir, runId);
    this.runId = runId;
  }

  async emit(event: OsaEventName, data: Readonly<Record<string, unknown>> = {}): Promise<void> {
    // Secret-shaped text in an event (an error message, a reason, a claim) is redacted before it is written; the keys and the shape are kept.
    const line: OsaEvent = { schema_version: 1, at: new Date().toISOString(), run_id: this.runId, event, data: redactJson(data) };
    try {
      await mkdir(dirname(this.path), { recursive: true });
      await appendFile(this.path, JSON.stringify(line) + "\n", "utf8");
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
    }
  }
}

/** An in-memory {@link EventSink}, for tests and for stages that need to inspect what they emitted. */
export class MemoryEventSink implements EventSink {
  readonly events: OsaEvent[] = [];
  readonly runId: string;

  constructor(runId = "00000000-0000-4000-8000-000000000000") {
    this.runId = runId;
  }

  emit(event: OsaEventName, data: Readonly<Record<string, unknown>> = {}): Promise<void> {
    this.events.push({ schema_version: 1, at: new Date().toISOString(), run_id: this.runId, event, data });
    return Promise.resolve();
  }

  /** The names emitted so far, in order. */
  names(): OsaEventName[] {
    return this.events.map((e) => e.event);
  }
}
