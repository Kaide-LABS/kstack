// OSA project configuration (`osa.config.json`). Every OSA feature is config-gated with the default
// stated in OSA_DIRECTIVE.md ("Logging / config summary"). The schema is a strict object so a typo'd key
// is a loud error rather than a silently ignored setting. Pure: no I/O (see src/util/config-file.ts).

import { z } from "zod";
import { DEFAULT_REVIEWER_STYLE, ProviderIdSchema, ReviewerStyle, RolePinSchema, SecondPass, TestScope } from "./run.ts";
import type { ProviderId, RolePin } from "./run.ts";
import { UsageError } from "./errors.ts";
import { MAX_PARTS } from "./part-limits.ts";
import { DEFAULT_TURN_BUSY_CHILD_MS, DEFAULT_TURN_CHURN_CHILD_MS, NoProgressWindow } from "./turn-limits.ts";

/** Short aliases accepted in config (the directive writes `"codex"`), normalised to canonical ids. */
const PROVIDER_ALIASES: Readonly<Record<string, ProviderId>> = {
  claude: "claude-code",
  codex: "codex-cli",
  opencode: "opencode-cli",
  copilot: "copilot-cli",
  "github-copilot": "copilot-cli",
  antigravity: "antigravity-cli",
  agy: "antigravity-cli",
  kiro: "kiro-cli",
};

/** Accepts a canonical provider id or a short alias; yields the canonical id. */
export const ProviderRefSchema = z.preprocess(
  (v) => (typeof v === "string" ? (PROVIDER_ALIASES[v] ?? v) : v),
  ProviderIdSchema,
);

/** One role's assignment: a provider and, optionally, a model (absent = that provider's own default). */
export const RoleRefSchema = z.strictObject({
  provider: ProviderRefSchema,
  model: z.string().min(1).optional(),
});
export type RoleRef = z.infer<typeof RoleRefSchema>;

/**
 * Per-role assignments (`roles` in osa.config.json). Every role is optional; a role left out keeps the behaviour it had before `roles` existed.
 * `roles` is expanded into the lower-level keys (`providers.pair`, `providers.seatModels`, `providers.rolePins`, `providers.builderModel`,
 * `providers.reviewerModel`, `research.researcher`, `research.crossChecker`, `agents.*Provider`/`*Model`) by {@link applyRoles}, and wins over them.
 */
export const RolesConfig = z.strictObject({
  /** Writes the plan and the spec. May be on any provider; it need not take part in the build. */
  planner: RoleRefSchema.optional(),
  /** Does the web research for the spec. Must have a built-in web search. */
  researcher: RoleRefSchema.optional(),
  /** Independently checks the research report against its cited sources. */
  crossChecker: RoleRefSchema.optional(),
  /** Writes the code in every build phase. */
  builder: RoleRefSchema.optional(),
  /** Reviews each phase's diff and writes the next phase spec. */
  reviewer: RoleRefSchema.optional(),
  /** Proposes a materially different architecture. */
  lateralArchitecture: RoleRefSchema.optional(),
  /** Attacks the spec for second-order consequences (before build). */
  implication: RoleRefSchema.optional(),
  /** Red team: tries to break the spec (constraint violations, abuse, failure under reality) before build. Naming this role switches the agent on. */
  redTeam: RoleRefSchema.optional(),
  /** Exercises the finished build against the acceptance criteria (after build). */
  application: RoleRefSchema.optional(),
  /** Pre-mortem: after each build phase, imagines how the build fails and proves it with commands. Naming it does not switch it on; `premortem.mode` does. */
  premortem: RoleRefSchema.optional(),
});
export type RolesConfig = z.infer<typeof RolesConfig>;

/** Closed set of context-trimming engines. `trim1` degrades to the no-op trimmer when its binary is absent. */
export const TRIM_ENGINES = ["trim1", "noop"] as const;

/** trim-1's three documented operating points (docs/osa/TRIM1_NOTES.md). */
export const TRIM_POINTS = ["conservative", "balanced", "aggressive"] as const;

/** Caps a light run applies (process level, B2). Integers >= 1. */
export const LightLimitsSchema = z.strictObject({
  maxResearchItems: z.number().int().min(1).max(64).default(3),
  maxDocsTargets: z.number().int().min(1).max(64).default(3),
  maxSourcesPerTarget: z.number().int().min(1).max(20).default(3),
  maxPhases: z.number().int().min(1).max(8).default(2),
  maxCriteria: z.number().int().min(1).max(40).default(10),
  maxInScope: z.number().int().min(1).max(30).default(6),
});
export type LightLimits = z.infer<typeof LightLimitsSchema>;

const ProcessConfig = z.strictObject({
  /** `auto` lets the classifier decide; `light` / `full` override it (the `--level` flag wins over this). */
  level: z.enum(["auto", "light", "full"]).default("auto"),
  /** Extra path globs that count as a risky area. Added to the built-in list, never replacing it. */
  riskyPaths: z.array(z.string().min(1).max(300)).max(200).default([]),
  light: LightLimitsSchema.prefault({}),
});

/**
 * How a light run treats risk (`level.lightRisk`). `warn` (default): a light run proceeds, the plan shows the risk reasons at the single confirmation,
 * and approving the plan accepts them; only the hard list refuses. `refuse`: any flagged risk refuses light unless it is acknowledged (the earlier behaviour).
 */
export const LIGHT_RISK_MODES = ["warn", "refuse"] as const;
const LevelConfig = z.strictObject({
  lightRisk: z.enum(LIGHT_RISK_MODES).default("warn"),
  /** Extra path globs that always refuse light (added to the built-in secrets, CI/release and migration paths). */
  hardPaths: z.array(z.string().min(1).max(300)).max(200).default([]),
  /** Extra phrases in the request that always refuse light (added to the built-in destructive-git and data-migration phrases). */
  hardKeywords: z.array(z.string().min(1).max(100)).max(200).default([]),
});
export type LevelConfig = z.infer<typeof LevelConfig>;

const IntakeConfig = z.strictObject({
  /** Auto-lock (unattended / `--yes`) only when there are zero `risky` assumptions. */
  autoLockWhenNoRisky: z.boolean().default(true),
  /**
   * Quote the rules the person stated into the acceptance criteria, word for word (intake asks for them, only quotes that really occur in the
   * prompt are kept, each becomes a criterion). OFF by default: in the test-hardening runs most of those criteria were trivial ("Build a small
   * Python command-line tool called wordstat") and cost tokens without catching anything (docs/osa/TEST_REPORT.md, Suite 9).
   */
  quoteStatedRules: z.boolean().default(false),
});

const ResearchConfig = z.strictObject({
  enabled: z.boolean().default(true),
  /** A spec with zero documentation sources fails the phase. */
  docsRequired: z.boolean().default(true),
  /** arXiv + OpenAlex search in the spec phase. */
  academic: z.boolean().default(true),
  /** Sent as the OpenAlex `mailto` parameter (polite pool). Empty = omit. */
  openalexMailto: z.string().default(""),
  /** Optional Semantic Scholar source; additionally requires `S2_API_KEY` in the environment. */
  semanticScholar: z.boolean().default(false),
  githubLookup: z.boolean().default(true),
  /** Reviewer on a different provider checks report.md against its cited sources. */
  crossProviderCheck: z.boolean().default(true),
  /**
   * The most research runs of one build: the plan's free items and its documentation targets together (src/research/limit.ts says which are kept). 20 is the
   * largest of the 15 real plans in `runs/`, and its spec cited 19 of them (docs/osa/DEFAULT_CHANGES.md).
   */
  maxItems: z.number().int().min(1).max(64).default(20),
  /** Research agents dispatched concurrently per batch. */
  batchSize: z.number().int().min(1).max(16).default(4),
  /** Pins who researches (and on which model). Absent = chosen from the two seats. The provider must have a built-in web search. */
  researcher: RoleRefSchema.optional(),
  /** Pins who cross-checks the research (and on which model). Absent = the other seat. */
  crossChecker: RoleRefSchema.optional(),
});

const TrimConfig = z.strictObject({
  /**
   * The switch for the whole trim-1 plug-in. OFF by default: when off, no trim-1 module is loaded, no binary is probed or spawned, and the
   * handoffs use the no-op trimmer. (It removed 0.3-2.8 % of a run's tokens in the test-hardening measurements.)
   */
  enabled: z.boolean().default(false),
  engine: z.enum(TRIM_ENGINES).default("trim1"),
  /** Path to a locally-installed trim-1 `trim` binary. Empty = look it up on PATH. */
  binaryPath: z.string().default(""),
  /** trim-1 operating point to start from (it has no token-budget knob; budget is met by stepping up). */
  point: z.enum(TRIM_POINTS).default("balanced"),
  /** Default token budget for a handoff when the caller supplies none. */
  budgetTokens: z.number().int().min(100).default(6000),
});

const AgentsConfig = z.strictObject({
  /** After the spec, before build: second-order consequences -> acceptance criteria / out-of-scope lines in the SPEC. */
  implication: z.boolean().default(true),
  /** Default: the second seat's provider (an independent read of the spec). */
  implicationProvider: ProviderRefSchema.optional(),
  /** The model for the implication agent. Absent = the model of the seat that provider holds (`providers.seatModels`), else that provider's default. */
  implicationModel: z.string().min(1).optional(),
  /** After the spec and the implication review, before build: an adversarial pass that tries to break the spec; findings become R<n> acceptance criteria / out-of-scope lines. OFF by default. */
  redTeam: z.boolean().default(false),
  /** Default: the second seat's provider. */
  redTeamProvider: ProviderRefSchema.optional(),
  /** The model for the red team. Absent = the model of the seat that provider holds, else that provider's default. */
  redTeamModel: z.string().min(1).optional(),
  /** The customisation layer over the red team's built-in template prompt (see src/agents/red-team.ts for the layers). */
  redTeamPrompt: z
    .strictObject({
      /** Repo-relative path of a template that REPLACES the built-in role prompt. Keep {{FOCUS_AREAS}} and {{EXTRA_INSTRUCTIONS}} in it. */
      templateFile: z.string().min(1).optional(),
      /** Free text for where the template says {{EXTRA_INSTRUCTIONS}}. */
      extraInstructions: z.string().max(8000).default(""),
      /** Areas to attack hardest; listed where the template says {{FOCUS_AREAS}}. */
      focus: z.array(z.string().trim().min(1).max(300)).max(20).default([]),
    })
    .prefault({}),
  /** Proposes a materially different architecture; the planner records which was chosen and why. */
  lateralArchitecture: z.boolean().default(true),
  /**
   * Which provider runs the lateral agent. Absent = OSA picks the most independent seat available (a different model family if there is one,
   * else a different capability class, else a different model) and says how independent it is. Any provider and any model can be named;
   * naming the planner's own is allowed (it is reported, never refused).
   */
  lateralArchitectureProvider: ProviderRefSchema.optional(),
  /** The model for the lateral agent when `lateralArchitectureProvider` is named. Absent = that provider's default. */
  lateralArchitectureModel: z.string().min(1).optional(),
  /** After build: exercises the result against the acceptance criteria; unmet criteria fail the run. */
  application: z.boolean().default(true),
  /** Default: the provider of the pair that can run commands, preferring `providers.pair[1]`. */
  applicationProvider: ProviderRefSchema.optional(),
  /** The model for the application agent. Absent = the model of the seat that provider holds (`providers.seatModels`), else that provider's default. */
  applicationModel: z.string().min(1).optional(),
  /** The code reviewers of the build (the phase review, the combined review, each part's reviewer and the early review of a part). */
  reviewer: z
    .strictObject({
      /**
       * "adversarial" (default): the reviewer is told to assume the code is broken, to prove a defect with a script before reporting it, and (where it may
       * edit) to fix it with a regression test; a reviewer that must not edit reports instead. "standard": the reviewer prompt as it was before this mode.
       */
      style: ReviewerStyle.default(DEFAULT_REVIEWER_STYLE),
    })
    .prefault({}),
});

const IndexConfig = z.strictObject({
  enabled: z.boolean().default(true),
  /** "local" = built-in hashed-TF-IDF embedder (no network, no dependency). */
  embedder: z.enum(["local"]).default("local"),
  /** Hits injected into each phase's handoff context ("where to look first"). */
  topK: z.number().int().min(1).max(30).default(8),
  /**
   * Which engine ranks the results. "lexical" (default) is OSA's own offline index. "hybrid" re-ranks the lexical candidates by MEANING with an
   * embeddings model you configure under `index.semantic` (docs/osa/SEMANTIC.md); it needs an endpoint and is off until you set one. "cbm" is
   * codebase-memory-mcp with a model-written query rewrite and a tuned channel mix (docs/osa/CBM_NOTES.md); it needs the CBM binary, so it is OFF by default.
   */
  engine: z.enum(["lexical", "cbm", "hybrid"]).default("lexical"),
  /** The embeddings endpoint for engine "hybrid": any OpenAI-compatible `/embeddings` API (hosted with a key, or a local server without one). */
  semantic: z
    .strictObject({
      /** The base URL of the API (a hosted one, or a local server on localhost such as an Ollama or LM Studio endpoint). https is required except for localhost. */
      baseUrl: z.string().default(""),
      model: z.string().default(""),
      /** The NAME of the environment variable holding the key (the key itself is never written in a file). Empty = send no key. */
      apiKeyEnv: z.string().default("OSA_EMBEDDINGS_API_KEY"),
      /** How many chunks are considered per query (lexical top hits, then the rest of the index up to this many). */
      candidateLimit: z.number().int().min(10).max(2000).default(300),
      batchSize: z.number().int().min(1).max(256).default(64),
      timeoutMs: z.number().int().min(1000).max(300_000).default(30_000),
    })
    .prefault({}),
  /**
   * Query rewriting for engine "cbm": a small model turns the question into the identifiers and keywords the code likely contains, and those are
   * searched IN ADDITION to the question (the question is never dropped). One cheap call per new question, cached in .osa/index/rewrites.json. Unavailable
   * or failing = the search runs on the question alone. On 70 labelled queries it lifted right-file-in-top-5 from 64% to 79% (docs/osa/CBM_NOTES.md, section 6).
   */
  rewrite: z
    .strictObject({
      enabled: z.boolean().default(true),
      /** Default: the first seat's provider. */
      provider: ProviderRefSchema.optional(),
      /** Default: the provider's cheapest known model, else its own default. */
      model: z.string().min(1).optional(),
      timeoutMs: z.number().int().min(1000).max(300_000).default(60_000),
    })
    .prefault({}),
  /** Where the codebase-memory-mcp binary and its private work directory live (both required for engine "cbm"; docs/osa/CBM_NOTES.md). */
  cbm: z
    .strictObject({
      binaryPath: z.string().default(""),
      workDir: z.string().default(""),
      indexMode: z.enum(["full", "moderate"]).default("full"),
      /**
       * Abstain-and-fall-back mode (the original design): when a confidence guard doubts the top hit the engine answers from the lexical index instead.
       * OFF by default: it cut confident-wrong answers but abstained on 65% of questions and lowered right-file-in-top-5 from 72% to 47% (an agent can
       * open a file and check it, so it is better served by a ranked list than by silence).
       */
      abstain: z.boolean().default(false),
    })
    .prefault({}),
});

const MemoryConfig = z.strictObject({
  enabled: z.boolean().default(true),
  /** Oldest facts are dropped beyond this many per memory file. */
  maxFactsPerFile: z.number().int().min(10).max(2000).default(200),
  /** Cap on the memory block handed to intake / the spec author. */
  readBudgetChars: z.number().int().min(200).max(20000).default(3000),
  /** The ONE global memory store (docs/osa/memory-phase2). */
  global: z
    .strictObject({
      /** Capture each finished or stopped run's facts into the global store. Fail-soft; never affects the run. */
      capture: z.boolean().default(true),
      /** Reuse documentation research across runs (docs/osa/memory-phase3). Fail-soft; a stale or unverified result is never served. */
      reuse: z
        .strictObject({
          /** Read a prior run's documentation research back into this run. With it off, the store is never read and no database is created by the research stage. */
          enabled: z.boolean().default(true),
          /** A remembered result older than this many days is not served; the agent researches afresh. */
          maxAgeDays: z.number().int().min(1).max(365).default(30),
        })
        .prefault({}),
    })
    .prefault({}),
});

const PremortemConfig = z.strictObject({
  mode: z.enum(["off", "on"]).default("on"),
  maxHypotheses: z.number().int().min(1).max(30).default(8),
  fixPhases: z.number().int().min(0).max(4).default(2),
  timeoutMs: z.number().int().min(1000).max(7_200_000).default(1_800_000),
  provider: ProviderRefSchema.optional(),
  /** The pre-mortem's model (absent = that provider's model in the run's seats). Set by `roles.premortem` too. */
  model: z.string().min(1).optional(),
});

/** One provider in `providers.pool`: a provider, an optional model (absent = that provider's default), and how many of its turns may run at once. */
const PoolEntryConfig = z.strictObject({
  provider: ProviderRefSchema,
  model: z.string().min(1).optional(),
  maxConcurrent: z.number().int().min(1).max(4).default(1),
});

const ProvidersConfig = z.strictObject({
  /**
   * The two seats a run uses: seat 0 plans, writes the first executor turn and (by default) reviews; seat 1 writes the second executor turn,
   * whose work seat 0 then reviews. The two may be the SAME provider on different models (`seatModels`), which is how one subscription is
   * enough. If a config FILE does not set `pair` at all, OSA picks the seats itself from the providers that are installed and signed in.
   */
  pair: z.tuple([ProviderRefSchema, ProviderRefSchema]).default(["claude-code", "codex-cli"]),
  /** The model each seat uses (`null` = that provider's own default). With the pair set and a model left null, OSA may choose one (see `independence`). */
  seatModels: z.tuple([z.string().min(1).nullable(), z.string().min(1).nullable()]).default([null, null]),
  /**
   * Models a provider may be asked to use, for choosing a reviewer from a different model class. Absent = the provider's well-known aliases
   * (Claude Code: opus, sonnet, haiku). Name them here for providers whose models differ per account (Codex, OpenCode, Copilot).
   */
  models: z.partialRecord(ProviderIdSchema, z.array(z.string().min(1)).min(1)).optional(),
  /**
   * "auto" (default): where the config leaves a seat's model open and the two seats would otherwise be the same model, OSA picks models from
   * different capability classes. "off": use `pair` and `seatModels` exactly as written. Neither mode ever refuses a configuration; a
   * weak review is reported in the log and the run summary, with advice on how to make it more independent.
   */
  independence: z.enum(["auto", "off"]).default("auto"),
  /**
   * The planner's own seat, when it is not one of the two build seats. Absent = the planner is `pair[0]`. Set by {@link applyRoles}
   * when `roles` puts the builder and the reviewer on providers other than the planner's.
   */
  planner: RoleRefSchema.optional(),
  /** Optional exclusive-role pins, same semantics as RunConfig.role_pins. */
  rolePins: z.partialRecord(ProviderIdSchema, RolePinSchema).optional(),
  /**
   * Per-provider model override (same semantics as RunConfig.model_overrides), applied to every OSA text
   * call and every build turn. Needed when a provider CLI's own configured default is unusable -- e.g. a
   * Codex default the account no longer supports.
   */
  modelOverrides: z.partialRecord(ProviderIdSchema, z.string().min(1)).optional(),
  /** The model for every builder (executor) turn, whichever seat writes it. Absent = that seat's model (`seatModels`). */
  builderModel: z.string().min(1).optional(),
  /** The model for the build reviewer turn, whichever seat reviews. Absent = that seat's model (`seatModels`). Lets the planner and the reviewer share a provider on different models. */
  reviewerModel: z.string().min(1).optional(),
  /**
   * Hard ceiling for one build-phase turn (total run time, whatever its activity). Formerly a fixed limit (default 30 min); a value set in an
   * existing config now caps the turn at that value.
   */
  turnTimeoutMs: z.number().int().min(1000).max(7_200_000).default(7_200_000),
  /** Build-turn stall window: stopped after this long with no sign of life. */
  turnStallMs: z.number().int().min(1000).max(7_200_000).default(600_000),
  /**
   * No-progress window for child processes that only use CPU. A build turn whose only sign of life is its child processes using CPU, with no output,
   * commit, file change or session-log growth for this long, is stopped (and its processes killed), long before the hard ceiling. Never shorter than
   * `turnStallMs`. 0 switches it off: such a turn is then kept alive until the hard ceiling, as before this setting existed.
   */
  turnBusyChildMs: NoProgressWindow.default(DEFAULT_TURN_BUSY_CHILD_MS),
  /**
   * The same when the child processes also start and end commands, which do not restart this window (a loop that keeps launching short commands).
   * Never shorter than `turnStallMs`. 0 switches it off.
   */
  turnChildChurnMs: NoProgressWindow.default(DEFAULT_TURN_CHURN_CHILD_MS),
  /** Timeout for intake / research / agent text calls. */
  textTimeoutMs: z.number().int().min(1000).max(7_200_000).default(900_000),
  /**
   * The providers a run may draw on, each with its own concurrency. Absent = the two `pair` seats, one at a time. When present, every provider in
   * `pair` must be in it (see {@link resolvePool}).
   */
  pool: z.array(PoolEntryConfig).min(1).max(3).optional(),
  /** "off" (default) or "auto". "auto": a builder attempt that fails with cli_missing, auth or rate_limit is run once on a backup provider from the pool. */
  fallback: z.enum(["off", "auto"]).default("off"),
  /**
   * Token ceiling (an estimate) for one whole run, over all its sessions: plan, spec, build and every resume (`.osa/runs/<id>/token-totals.json`). Absent =
   * no ceiling. Once it is reached no new call or turn starts; one already running is not stopped.
   */
  maxRunTokens: z.number().int().min(1000).optional(),
});

/** Ref names a CI branch may be built from: plain path-like characters only, so a prefix can never smuggle in a flag, a space or a ref trick. */
const CI_BRANCH_PREFIX = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const GIT_REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const WORKFLOW_FILE = /^[A-Za-z0-9][A-Za-z0-9._ -]*\.ya?ml$/;

/** Settings for `tests.runner: "github-actions"`. Ignored while the runner is "local". See docs/osa/REMOTE_TESTS.md. */
const RemoteTestsConfig = z.strictObject({
  /** Name of the git remote the test branch is pushed to. */
  remote: z.string().regex(GIT_REMOTE_NAME, { message: "remote must be a git remote name" }).default("origin"),
  /**
   * Prefix of the temporary branch pushed for each remote run: `<branchPrefix><run id>-p<phase>`. Only a branch with this new name is ever pushed
   * (never forced, never an existing branch) and it is deleted afterwards. The repository's workflow must trigger on push to branches with this prefix.
   */
  branchPrefix: z.string().max(60).regex(CI_BRANCH_PREFIX, { message: "branchPrefix must be plain ref characters (letters, digits, . _ - /)" }).refine((p) => !p.includes("..") && !p.includes("//") && !p.endsWith(".lock"), { message: "branchPrefix is not a valid ref prefix" }).default("osa-ci/"),
  /** File name of the workflow to wait for (for example `ci.yml`). Absent = every workflow run triggered by the push is waited for. */
  workflow: z.string().regex(WORKFLOW_FILE, { message: "workflow must be a workflow file name such as ci.yml" }).optional(),
  /** Longest wait, in ms, for the remote run to finish. After it the tests are reported as unverified. */
  waitMs: z.number().int().min(10_000).max(14_400_000).default(3_600_000),
  /** Seconds between checks of the remote run's state. */
  pollSeconds: z.number().int().min(1).max(600).default(20),
});

/** The flat default limit of one test-suite run, the bounds of `tests.timeoutMs`. */
export const DEFAULT_TEST_TIMEOUT_MS = 1_800_000;
export const MIN_TEST_TIMEOUT_MS = 10_000;
export const MAX_TEST_TIMEOUT_MS = 14_400_000;

const TestsConfig = z.strictObject({
  /** The project's test command as an argv: element 0 is the program, the rest are arguments. No shell parsing. Absent = detect it. */
  command: z.array(z.string().min(1)).min(1).optional(),
  /**
   * Total run time allowed for one test-suite run. No stall window applies to the test process. Absent = the default limit (30 minutes) for the
   * baseline run, and for the phase runs max(30 minutes, 2 x the measured baseline duration), capped at the maximum. Set = used as is, every run.
   */
  timeoutMs: z.number().int().min(MIN_TEST_TIMEOUT_MS).max(MAX_TEST_TIMEOUT_MS).optional(),
  /** After approval, run the suite once on the starting commit to tell pre-existing failures from new ones. */
  baseline: z.boolean().default(true),
  /** Detect the command from project files when `command` is absent. When false and no command is set, tests are reported as unverified. */
  detect: z.boolean().default(true),
  /** Longest wait, in ms, for a test-suite run in the queue. */
  queueWaitMs: z.number().int().min(0).default(1_800_000),
  /**
   * Where the suite runs: "local" (default, on this machine) or "github-actions" (opt in: the commit is pushed to a temporary branch on `remote.remote`
   * and the repository's own workflow runs the tests there; the result is read back with the `gh` CLI). Never falls back to a local run.
   */
  runner: z.enum(["local", "github-actions"]).default("local"),
  /** Settings of the "github-actions" runner. */
  remote: RemoteTestsConfig.prefault({}),
});

const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/;

const BuildParallelConfig = z.strictObject({
  /**
   * Off by default. When true, a phase whose spec has independent parts (and passes the other checks in `decideParallel`) is built in parts at the same time in
   * separate git worktrees and combined; otherwise, or when any check fails, the phase is built one part after another and the run says why.
   */
  enabled: z.boolean().default(false),
  /**
   * The most parts one phase may be split into and built at the same time (integer 1 to 5; default 2). The planner gets the many-parts rule (three or more parts only for units that import nothing from each other and share nothing; a two-part split is judged by the old rules) only when `enabled` is true, the process level is full and this
   * is above 2; at 2 or below, or with `enabled` false, it gets the old two-part rules. It is told to use the fewest parts that stay correct and not to split work for its own sake. Parts beyond what `providers.pool` `maxConcurrent` lets run together wait for a free slot, and the run warns.
   */
  maxParts: z.number().int().min(1).max(MAX_PARTS).default(2),
  /**
   * Whether a part gets a second builder turn: "when-blocked" (only after a first turn that ended "blocked"), "never", or "always" (two turns per
   * part, as before). A part keeps the value it started with.
   */
  secondPass: SecondPass.default("when-blocked"),
  /** Absolute directory for part worktrees. Absent = the default root under the user temp directory. Counts only in the person's own config. */
  worktreeRoot: z.string().min(1).refine((p) => ABSOLUTE_PATH.test(p), { message: "worktreeRoot must be an absolute path" }).optional(),
  /**
   * Argv of the install step run ONCE in each part's worktree before its builder starts, e.g. ["npm", "ci"]. Element 0 is the program; no shell runs it.
   * Absent = no install step runs anywhere. Only this file may set it.
   */
  installCommand: z.array(z.string().min(1)).min(1).optional(),
  /**
   * Off by default (absent = off, so a default config is exactly what it was). When true (and `enabled` is true), a part that finishes while another part is still building gets its own review at once, on the
   * reviewer seat and in the part's own worktree, instead of waiting for the combined review. The combined review still runs and is still mandatory: it
   * checks how the parts fit together and covers any part whose early review did not finish. A reviewer that would take a slot a builder needs is not used
   * early; the build then goes on as it does with this off.
   */
  overlapReview: z.boolean().optional(),
  /**
   * Off by default (absent = off). When true (and `enabled` is true), each part gets its own reviewer as soon as its builder finishes, in the part's own
   * worktree, on a provider other than the part's builder when there is one. The reviewer reads only that part's declared files against the spec and the
   * contract between parts, may fix them, and runs the part's tests. After the merge and the suite, ONE short reviewer turn checks only the seams between
   * the parts. A part whose reviewer could not run gets the full combined review. Supersedes `overlapReview`: with both set, this one is used.
   */
  partReviewers: z.boolean().optional(),
  /**
   * Only used with `partReviewers`. "deterministic" (absent = this): when every part was reviewed, the seams are first checked in code (the suite on the merge,
   * each part's files, the contract's declared names, no open part-reviewer problem). When all pass, the review turn that follows is narrowed to writing the
   * next phase's artifact and hand-over record; it does not review. When any check fails, the model seam check runs as before. "model": always the model seam check.
   */
  seamCheck: z.enum(["deterministic", "model"]).optional(),
  /**
   * On unless set to false (absent = on). Only used with `partReviewers` and `seamCheck` "deterministic". When the cheap seam checks pass, the full suite on
   * the merge runs BESIDE the narrowed turn that writes the next phase's spec, instead of before it, and its result is applied after the turn: a phase is
   * never accepted without a pass for its final code, and a turn that changes anything but its own artifact makes the suite run again. When the suite fails,
   * the one fix turn runs and the phase stops as not accepted in this run (the old order ran the model seam check and could pass in the same run). Not used
   * when no approved test command is pinned. `false` = the suite runs first, as before.
   */
  tailOverlap: z.boolean().optional(),
  /**
   * "code" (absent = this). Only used when the seam checks were made in code and passed (`partReviewers` with `seamCheck` "deterministic"). Harnessify writes the
   * hand-over record of the turn that follows from what it can prove (git history, the part records, the seam check results), and the last phase's
   * `BUILD_COMPLETE.md`, in code: the last phase then runs no model turn. A phase that is not the last still runs a model turn, which is told what is already
   * written and asked only for the next phase's spec. A fact the code cannot establish runs the model turn as it is today, and an event says so.
   * "model": the turn writes its own hand-over record, as before.
   */
  handover: z.enum(["code", "model"]).optional(),
  /**
   * On unless set to false (absent = on). The spec author, and the reviewer that writes each next spec, are told to make the parts about the same size
   * and how to judge it, without adding parts or splitting work for its own sake. `false` = no size rule in those prompts. Needs `enabled`.
   */
  similarSizedParts: z.boolean().optional(),
  /**
   * On unless set to false (absent = on). The parts' worktrees are created at the same time: only the registry updates are taken one at a time, not the
   * whole `git worktree add`. `false` = one whole creation at a time, as before.
   */
  concurrentWorktrees: z.boolean().optional(),
  /**
   * On unless set to false (absent = on). With `installCommand` of an npm command (pnpm, yarn and bun run it in every part), the first part runs it; when it leaves exactly one new
   * ignored folder, `node_modules`, that folder is copied into the other parts' worktrees instead of running the command again. Any other result, or any
   * mismatch, runs the command in that worktree as before. `false` = every part runs the command.
   */
  sharedInstall: z.boolean().optional(),
  /**
   * Off by default (absent = off). A part's builder is told which lines of the spec it does not need (the other parts' sections; the shared sections, its
   * own section and the contract stay) and may skip them. The spec file itself is not changed. Estimated to save under 1% of a builder turn's tokens.
   */
  partSpecFocus: z.boolean().optional(),
});

const BuildConfig = z.strictObject({
  parallel: BuildParallelConfig.prefault({}),
  /**
   * Which tests the builder and fix agents run during a phase: "touched" (default) only the tests that cover the files they changed, because Harnessify
   * runs the whole suite once at the end of the phase through the suite gate; "full" lets them run the whole suite as before. A phase keeps the value it started with.
   */
  testScope: TestScope.default("touched"),
  /**
   * Off by default. When true, a phase's full test suite and its reviewer turn run at the same time on the same code state, instead of one after the
   * other: the reviewer is told the suite is running and that Harnessify applies its result. A suite that failed still sends the phase to a fix turn and
   * the phase is not accepted; a reviewer that commits changes makes the suite run again on the new HEAD before acceptance. A phase keeps the value it started with.
   */
  reviewDuringSuite: z.boolean().default(false),
});

/**
 * The spec discussion (docs/osa/spec-discussion-v2.md): several debaters think about the plan alone, attack one another's plan in a fixed rotation,
 * defend, and one writer writes the spec. Held only on large tasks by default (`auto`). Everything below is read only when a discussion is held.
 */
const SpecDiscussionConfig = z.strictObject({
  /**
   * `"auto"` (default): held when the task's grade is large and the run is full (docs/osa/TASK_GRADE.md). `true` (on): every full run holds it. `false` (off):
   * never, and the run is exactly what it was before the discussion and the grade existed. A light run never holds it.
   */
  enabled: z.union([z.boolean(), z.literal("auto")]).default("auto"),
  /**
   * How many debaters. 2 to 4; default 2. Each debater makes three calls (brainstorm, attack, defend) whatever the number, because each one attacks only
   * the next debater's plan, so the cost grows by a fixed amount per debater, not with the square of the number. Why 4 is the top: docs/osa/spec-discussion-v2.md section 12.
   */
  debaters: z.number().int().min(2).max(4).default(2),
  /**
   * The seat of each debater, in order (a provider and optionally a model). Absent = the seats of the run's pool (`providers.pool`, else `providers.pair`) in
   * order; when that is one provider with one model, KStack adds a second model of it, one that costs no more where there is one. When there are fewer seats than debaters, the list is used again from the start, so two debaters then share a provider and run one after the other
   * unless the pool lets that provider run more than one call at once.
   */
  seats: z.array(RoleRefSchema).min(1).max(4).optional(),
  /** The writer's seat. Absent = the planner's seat, as for the one-agent spec. */
  writer: RoleRefSchema.optional(),
  /**
   * The ambition push (docs/osa/spec-discussion-v2.md section 5): every debater's brainstorm prompt, and no other prompt, asks for a less obvious design.
   * No default, so that a config that does not set it parses as it did: unset, the push comes with every discussion; false switches it off. With `enabled: false` a push of true does nothing but a warning.
   */
  push: z.boolean().optional(),
  /**
   * Lets the very same model sit on every debater's seat. False (default): the debaters must be at least two different models, or the one-agent spec is written
   * instead. One provider is enough either way: the name is older than that rule and is kept so that existing configs still load.
   */
  allowSingleProvider: z.boolean().default(false),
  /** Token budget of the discussion itself (all debater calls and the writer), kept by the discussion between its steps. The run's own `providers.maxRunTokens` is separate and also counts these calls. */
  maxTokens: z.number().int().min(1000).default(300_000),
  /**
   * The discussion starts no new step when the time spent plus twice the last step's time would pass this. 30 minutes: two debaters on one provider run one after
   * the other, and at 170 s a call (the slow end of the paper range) their third step only starts under a limit of at least 22 min 40 s.
   */
  maxStageMs: z.number().int().min(10_000).max(7_200_000).default(1_800_000),
  /** Timeout of one debater call (shorter than `providers.textTimeoutMs`: a debater call has one job). The writer call keeps `providers.textTimeoutMs`. */
  callTimeoutMs: z.number().int().min(1000).max(7_200_000).default(300_000),
});

export type SpecDiscussionConfig = z.infer<typeof SpecDiscussionConfig>;

/** The discussion's settings of a config, with the defaults when the config has no `spec` key. Pure. */
export function specDiscussionOf(config: { readonly spec?: { readonly discussion: SpecDiscussionConfig } | undefined }): SpecDiscussionConfig {
  return config.spec?.discussion ?? SpecDiscussionConfig.parse({});
}

/** Settings of the spec stage. The whole key is absent unless the config sets it. */
const SpecConfig = z.strictObject({
  discussion: SpecDiscussionConfig.prefault({}),
});

/** Live view of running turns. Observation only: it never stops or restarts a turn. */
const MonitorConfig = z.strictObject({
  /** A running turn with no provider output for this many seconds is marked quiet and one `turn_quiet` event is logged. Default 120. */
  stallSeconds: z.number().int().min(10).max(86_400).default(120),
});

/** The full OSA project configuration. Every key defaults, so `{}` is a valid config. */
export const OsaConfig = z
  .strictObject({
    intake: IntakeConfig.prefault({}),
    research: ResearchConfig.prefault({}),
    trim: TrimConfig.prefault({}),
    agents: AgentsConfig.prefault({}),
    index: IndexConfig.prefault({}),
    memory: MemoryConfig.prefault({}),
    providers: ProvidersConfig.prefault({}),
    premortem: PremortemConfig.prefault({}),
    tests: TestsConfig.prefault({}),
    process: ProcessConfig.prefault({}),
    level: LevelConfig.prefault({}),
    build: BuildConfig.prefault({}),
    monitor: MonitorConfig.prefault({}),
    /** Spec stage settings. Optional with no default, so a config that does not set it parses to exactly what it did before the spec discussion existed. */
    spec: SpecConfig.optional(),
    /** Per-role provider + model assignments; expanded into the keys above by {@link applyRoles}. */
    roles: RolesConfig.optional(),
    /** Desktop notification when a run ends (harnessify). Accepts any value here; the loader turns a non-boolean into false with a warning. */
    notify: z.unknown().optional(),
    /** Folders whose own Claude Code settings may name programs and addresses (src/util/claude-settings.ts). Only in the person's own config; the loader refuses it in a project's. */
    allowProjectSettings: z.array(z.string()).optional(),
  });

/** The parsed (defaults applied) configuration. */
export type OsaConfig = z.infer<typeof OsaConfig>;

/** The all-defaults configuration. */
export function defaultOsaConfig(): OsaConfig {
  return OsaConfig.parse({});
}

/** True when `roles` names the planner, builder or reviewer, i.e. the seats come from `roles` and OSA must not choose them from what is installed. */
export function rolesSetSeats(config: OsaConfig): boolean {
  const r = config.roles;
  return r !== undefined && (r.planner !== undefined || r.builder !== undefined || r.reviewer !== undefined);
}

/**
 * Expands `roles` into the lower-level keys the engine reads. Pure; returns the config unchanged when `roles` is absent. Where `roles` and a
 * lower-level key both say something, `roles` wins.
 *
 * The build runs on two seats. When the planner's provider is one of them it is seat 0. When the builder and the reviewer are BOTH named on
 * other providers, they make up the two seats (reviewer first, builder second) and the planner gets its own seat, `providers.planner`, so
 * planner, builder and reviewer may be on any providers. Models are set per role: `builderModel` / `reviewerModel` override the seat model,
 * so two roles can share a provider on different models.
 */
export function applyRoles(config: OsaConfig): OsaConfig {
  const roles = config.roles;
  if (roles === undefined) return config;
  let providers: OsaConfig["providers"] = config.providers;
  let research: OsaConfig["research"] = config.research;
  let agents: OsaConfig["agents"] = config.agents;
  let premortem: OsaConfig["premortem"] = config.premortem;

  if (rolesSetSeats(config)) {
    const legacyPair = config.providers.pair;
    const legacyModels = config.providers.seatModels;
    const planner: { provider: ProviderId; model: string | null } = roles.planner !== undefined ? { provider: roles.planner.provider, model: roles.planner.model ?? null } : { provider: legacyPair[0], model: legacyModels[0] };
    const builder = roles.builder;
    const reviewer = roles.reviewer;

    // The planner takes no part in the build when both build roles are named and neither is on its provider.
    const apart = builder !== undefined && reviewer !== undefined && builder.provider !== planner.provider && reviewer.provider !== planner.provider;

    let pair: [ProviderId, ProviderId];
    let seatModels: [string | null, string | null];
    if (apart) {
      pair = [reviewer.provider, builder.provider];
      seatModels = [reviewer.model ?? null, builder.model ?? null];
    } else {
      const others = [builder?.provider, reviewer?.provider].filter((p): p is ProviderId => p !== undefined && p !== planner.provider);
      const other: ProviderId = others[0] ?? (builder === undefined && reviewer === undefined ? legacyPair[1] : planner.provider);
      pair = [planner.provider, other];
      const otherModel = (builder?.provider === other ? builder.model : undefined) ?? (reviewer?.provider === other ? reviewer.model : undefined) ?? null;
      seatModels = [planner.model, otherModel];
    }

    let rolePins: Partial<Record<ProviderId, RolePin>> | undefined;
    if (pair[0] !== pair[1]) {
      rolePins = {};
      if (builder !== undefined) rolePins[builder.provider] = "executor";
      if (reviewer !== undefined) rolePins[reviewer.provider] = "reviewer";
    }

    const { rolePins: _legacyPins, planner: _legacyPlanner, ...rest } = providers;
    const plannerSeat: RoleRef | undefined = apart ? { provider: planner.provider, ...(planner.model !== null ? { model: planner.model } : {}) } : undefined;
    providers = { ...rest, pair, seatModels, ...(rolePins !== undefined ? { rolePins } : {}), ...(plannerSeat !== undefined ? { planner: plannerSeat } : {}) };
  }
  if (roles.builder?.model !== undefined) providers = { ...providers, builderModel: roles.builder.model };
  if (roles.reviewer?.model !== undefined) providers = { ...providers, reviewerModel: roles.reviewer.model };

  if (roles.researcher !== undefined) research = { ...research, researcher: roles.researcher };
  if (roles.crossChecker !== undefined) research = { ...research, crossChecker: roles.crossChecker };

  const agent = (r: RoleRef | undefined, providerKey: "lateralArchitectureProvider" | "implicationProvider" | "applicationProvider", modelKey: "lateralArchitectureModel" | "implicationModel" | "applicationModel"): Partial<OsaConfig["agents"]> =>
    r === undefined ? {} : { [providerKey]: r.provider, ...(r.model !== undefined ? { [modelKey]: r.model } : {}) };
  agents = {
    ...agents,
    ...agent(roles.lateralArchitecture, "lateralArchitectureProvider", "lateralArchitectureModel"),
    ...agent(roles.implication, "implicationProvider", "implicationModel"),
    ...agent(roles.application, "applicationProvider", "applicationModel"),
    ...(roles.redTeam !== undefined ? { redTeam: true, redTeamProvider: roles.redTeam.provider, ...(roles.redTeam.model !== undefined ? { redTeamModel: roles.redTeam.model } : {}) } : {}),
  };
  if (roles.premortem !== undefined) premortem = { ...premortem, provider: roles.premortem.provider, ...(roles.premortem.model !== undefined ? { model: roles.premortem.model } : {}) };
  return { ...config, providers, research, agents, premortem };
}

/** One entry of the resolved pool. `model` null = that provider's own default. */
export interface PoolSeat {
  readonly provider: ProviderId;
  readonly model: string | null;
  readonly maxConcurrent: number;
}

/** The two seats the run plans: `SeatPlan` in src/osa/seats.ts, typed structurally here so this domain module imports nothing from osa/. */
export interface SeatChoice {
  readonly pair: readonly [ProviderId, ProviderId];
  readonly seatModels: readonly [string | null, string | null];
}

/** The model a provider's pool entry runs on when the entry names none: the plan's model for its seat, or the operator's override when the provider holds no seat. */
function planModelFor(config: OsaConfig, plan: SeatChoice, provider: ProviderId): string | null {
  const models = [0, 1].filter((i) => plan.pair[i] === provider).map((i) => plan.seatModels[i]);
  if (models.length === 0) return config.providers.modelOverrides?.[provider] ?? null;
  if (models.some((m) => m !== models[0])) {
    throw new UsageError(`providers.pool lists ${provider} without a model, but the plan puts ${provider} on two seats with different models; name a model for ${provider} in providers.pool`);
  }
  return models[0] ?? null;
}

/**
 * The providers and models a run draws on. Without `providers.pool`, the two seats of the plan with their models, one at a time. With it, the
 * pool as written: each provider once, holding both seats of the plan. An entry's own model wins; an entry without one takes the plan's model.
 * Pure. MUST be given the seat plan the run produces (planSeats, as applied by applySeatPlan), never the config as loaded: a config that does not
 * set `providers.pair` loads with the schema default pair, which is not what the run uses.
 */
export function resolvePool(config: OsaConfig, plan: SeatChoice): PoolSeat[] {
  const { pool } = config.providers;
  if (pool === undefined) {
    return plan.pair.map((provider, i) => ({ provider, model: plan.seatModels[i] ?? null, maxConcurrent: 1 }));
  }
  const listed = new Set<ProviderId>();
  for (const entry of pool) {
    if (listed.has(entry.provider)) throw new UsageError(`providers.pool lists ${entry.provider} more than once; each provider may appear once, because a repeated provider makes the seat plan ambiguous`);
    listed.add(entry.provider);
  }
  for (const provider of plan.pair) {
    if (!listed.has(provider)) throw new UsageError(`providers.pool must include ${provider}, which is one of providers.pair`);
  }
  return pool.map((entry) => ({ provider: entry.provider, model: entry.model ?? planModelFor(config, plan, entry.provider), maxConcurrent: entry.maxConcurrent }));
}
