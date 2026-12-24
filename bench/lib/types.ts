// Shared shapes of the swarm benchmark. One RunRow is one build of one task in one variant.

export type Variant = "sequential" | "swarm";
export type RunSource = "fake" | "real";

export interface CheckResult {
  readonly name: string;
  readonly pass: boolean;
}

export interface RunRow {
  readonly task: string;
  readonly variant: Variant;
  /** 0-based; a sequential and a swarm row with the same task and repeat are a pair. */
  readonly repeat: number;
  readonly source: RunSource;
  /** Wall time of the `build` stage of the measurement record (both variants run the same earlier stages). */
  readonly build_wall_ms: number | null;
  /** First stage start to last stage end. */
  readonly total_wall_ms: number | null;
  /** Tokens of the whole run; `token_source` says where they come from. */
  readonly tokens: number | null;
  readonly token_source: "reported" | "estimated" | "none";
  /** Provider attempts in the turn ledger (builder and reviewer). */
  readonly turns: number;
  /** True when two builder turns of one phase overlapped in time, that is, the swarm really ran parts at once. Null when the run does not say. */
  readonly parallel_engaged: boolean | null;
  readonly tests_pass: number;
  readonly tests_fail: number;
  readonly checks: readonly CheckResult[];
  readonly osa_run_id: string | null;
  /**
   * Only in a benchmark started with --max-parts: how many parts the planner made in its busiest phase (0 when the run has no parts record, as in a
   * sequential build or a swarm that did not split). Absent otherwise, so results written before this field read as before.
   */
  readonly parts_made?: number;
  /**
   * Only with --max-parts: the most builder turns that were in flight at the same moment (parts or executor turns of one phase), or null when the run does
   * not hold the harness's own times for every builder. `builders_clock` marks a row counted that way: without it the number of a run in parts came from
   * times the builder models typed, and the report says "unknown".
   */
  readonly builders_overlapped?: number | null;
  readonly builders_clock?: "harness";
  /** Only with --max-parts: the build.parallel.maxParts the run was configured with. */
  readonly max_parts?: number;
  /** Only for a task that states `expect.maxParts`: the most parts a sensible plan makes for it. The report checks `parts_made` against it. */
  readonly expect_max_parts?: number;
  /**
   * True when the run's measurement record has a build stage (the build started, even if it never ended: timeout, crash). Absent in result files
   * written before this field; then `build_wall_ms !== null` is used instead. See `isDeadRun`.
   */
  readonly build_started?: boolean;
  /** Why a run could not be measured or finished, or null. */
  readonly error: string | null;
}

export interface TaskPart {
  readonly name: string;
  readonly files: readonly string[];
}

export interface TaskDef {
  readonly id: string;
  readonly title: string;
  readonly goal: string;
  /** The two-way grouping of the task's files (the shape every task has). */
  readonly parts: readonly TaskPart[];
  /** The independent units of a task made of more than two; absent for two-part tasks. */
  readonly modules?: readonly TaskPart[] | undefined;
  readonly estimate: { readonly sequentialTokens: number };
  /** The most parts a sensible plan makes for this task (task.json `expect.maxParts`); absent when the task states no expectation. */
  readonly expectMaxParts?: number | undefined;
  /** Absolute folder of the task (task.json, fixture/, reference/, acceptance.mjs). */
  readonly dir: string;
}
