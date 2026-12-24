// Shared shapes of the KStack-against-plain-Claude-Code test. One Row is one arm working once on one task.
import type { CheckResult } from "../../lib/types.ts";

export const ARMS = ["plain", "plain-review", "kstack", "kstack-swarm"] as const;
export type Arm = (typeof ARMS)[number];
export const ARM_LETTER: Readonly<Record<Arm, string>> = { plain: "A", "plain-review": "A2", kstack: "B", "kstack-swarm": "C" };
export const ARM_NAME: Readonly<Record<Arm, string>> = {
  plain: "A plain Claude Code",
  "plain-review": "A2 plain, then a second session that reviews",
  kstack: "B KStack, default settings",
  "kstack-swarm": "C KStack, swarm on",
};

export const SIZES = ["small", "medium", "large"] as const;
export type Size = (typeof SIZES)[number];

export interface WrongSolution {
  readonly name: string;
  readonly why: string;
  readonly base?: "reference" | "start" | undefined;
  readonly edits?: readonly { readonly file: string; readonly find: string; readonly replace: string }[] | undefined;
  /** Exactly the checks this solution fails; "all" = every one. */
  readonly must_fail: "all" | readonly string[];
}

export interface Task {
  readonly id: string;
  readonly title: string;
  readonly size: Size;
  readonly kind: "new" | "change";
  /** "fixture": the task's own fixture/ folder. "mizan": the pinned mizan commit. */
  readonly base: "fixture" | "mizan";
  /** True when the work needs changes in several files that depend on each other. */
  readonly coupled: boolean;
  readonly checks: string;
  /** What every arm is given, word for word. */
  readonly request: string;
  readonly wrong: readonly WrongSolution[];
  readonly dir: string;
}

export interface Tokens {
  readonly input: number;
  readonly output: number;
  readonly cache_write: number;
  readonly cache_read: number;
}
export const NO_TOKENS: Tokens = { input: 0, output: 0, cache_write: 0, cache_read: 0 };

/** One `claude -p` process, seen by the recording wrapper. */
export interface Session {
  readonly id: string;
  /** What it was for: "plain", "review", or a KStack stage (intake, research, spec, agents, build, review, other). */
  readonly role: string;
  readonly started_at: string;
  readonly wall_ms: number | null;
  readonly exit_code: number | null;
  /** The model asked for on the command line, before the wrapper fixed it. null = none was named. */
  readonly asked_model: string | null;
  readonly tokens: Tokens;
  /** "cli": the CLI's own report. "transcript": added up from the session file, because the process was stopped before it reported. "none": unknown. */
  readonly token_source: "cli" | "transcript" | "none";
  readonly cost_usd: number;
  /** "cli": total_cost_usd as the CLI reported it. "list": tokens x list price. "none": unknown, counted as 0. */
  readonly cost_source: "cli" | "list" | "none";
  readonly limit_hit: boolean;
  /** The CLI itself said that the session ended in an error. */
  readonly failed: boolean;
}

/** How a run ended. Everything but "finished" counts as a failure and scores 0. */
export type Outcome = "finished" | "stopped" | "timeout" | "crashed" | "saw-checks";

export interface Row {
  readonly task: string;
  readonly arm: Arm;
  readonly repeat: number;
  readonly outcome: Outcome;
  /** Why it did not finish, or a remark; null when there is nothing to say. */
  readonly note: string | null;
  /** The main measure: share of hidden checks passed, 0 for a run that did not finish. */
  readonly score: number;
  /** The same share without the rule that an unfinished run scores 0. */
  readonly score_as_left: number;
  readonly checks: readonly CheckResult[];
  /** Checks on behaviour that worked before the task and fails now. */
  readonly regressions: number;
  readonly wall_ms: number;
  readonly sessions: readonly Session[];
  readonly tokens: Tokens;
  readonly cost_usd: number;
  /** True when some session's cost is unknown, so the total is too low. */
  readonly cost_incomplete: boolean;
  readonly lines: { readonly added: number; readonly removed: number; readonly files: number; readonly paperwork_added: number };
  readonly kstack: { readonly exit_code: number | null; readonly level: string | null; readonly parts_made: number; readonly builders_at_once: number } | null;
  readonly started_at: string;
}
