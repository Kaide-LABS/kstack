// SW5 step 11 harness library: the tasks, the spec OSA is given for them, and one build of a task through the real OSA pipeline
// (runOsaCommand), with fake providers (--fake) or real ones (--real).
//
// Both modes script the text stages (intake, research, spec, the agents between spec and build) from the task, so every run builds from the
// SAME fixed spec, and no research or spec turn is spent. Only the build turns differ:
//   fake  the provider seam of src/osa/parallel-pipeline.test.ts: adapters that build their argv but never start it, and a runProcess that
//         plays the builder and the reviewer in-process (it writes the task's reference files and the hand-over records). No provider
//         process starts. git and the fixture's own `node --test` do run.
//   real  OSA's own adapters and runProcess: each build turn starts the provider CLI (by default Claude Code on claude-haiku-5-5).
//
// A parallel build needs a passed gate record, which is what the gate is trying to earn. For the duration of each build the harness points
// OSA_PARALLEL_GATE at a PROVISIONAL record in a temporary folder (deleted afterwards), carrying the hash of the build under test, exactly as
// src/osa/parallel-pipeline.test.ts does. The real ~/.osa is never read or written here.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ClaudeCodeAdapter } from "../../src/adapters/claude-code.ts";
import { ADAPTER_REGISTRY } from "../../src/adapters/registry.ts";
import { runDispatch, type RunDispatchDeps } from "../../src/dispatch/run-loop.ts";
import { CONTRACT_HEADING } from "../../src/dispatch/phase-shape.ts";
import { readTurnLedger, type TurnLedgerEntry } from "../../src/dispatch/turn-ledger.ts";
import { readWorktreeRegistry } from "../../src/dispatch/worktree-registry.ts";
import { InternalError } from "../../src/domain/errors.ts";
import type { BabyPrd } from "../../src/domain/intake.ts";
import { OsaConfig } from "../../src/domain/osa-config.ts";
import { writeHandoffRecord, type FileRef, type HandoffRecord } from "../../src/domain/relay.ts";
import type { ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../../src/domain/run.ts";
import { FileEventSink, MemoryEventSink, type OsaEventName } from "../../src/osa/events.ts";
import type { GateIO } from "../../src/osa/lock.ts";
import { USER_CONFIG_ENV } from "../../src/util/config-file.ts";
import { PARALLEL_GATE_ENV, runningBuildStamp, usableBuildHash, writeParallelGate } from "../../src/osa/parallel-gate.ts";
import { runOsaCommand, type OsaCommandOptions, type OsaDeps, type OsaRunReport } from "../../src/osa/pipeline.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../../src/ports/provider-adapter.ts";
import type { TextCall } from "../../src/ports/text-provider.ts";
import { MinIntervalLimiter, type FetchFn } from "../../src/research/net/http.ts";
import { NoopTrimmer } from "../../src/trim/trimmer.ts";
import { runCancelScope, type runProcess } from "../../src/util/exec.ts";
import { sha256File, sha256String } from "../../src/util/hash.ts";
import { combinePath, handoffPath } from "../../src/util/paths.ts";
import { BUILD_MARK } from "../../src/util/git-switches.ts";
import type { BuildStamp } from "../../src/verify/build-stamp.ts";
import { blobContentAt } from "../../src/verify/git.ts";
import type { PreflightSummary } from "../../src/verify/preflight.ts";

export const SW5_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SW5_DIR, "..", "..");
export const TASKS_DIR = join(SW5_DIR, "tasks");
export const GATE_FIXTURE_DIR = join(SW5_DIR, "fixtures", "gate");
/** The case in which a test must wait and the first test run after joining is red (docs/osa/TWO_BUILDERS_PLAN.md, step 1, item 5). */
export const MEETING_FIXTURE_DIR = join(SW5_DIR, "fixtures", "meeting");
export const OUT_DIR = join(SW5_DIR, "out");
const RUN_SUITE = join(SW5_DIR, "run-suite.mjs");

/** The stamp the fake mode pretends to be built from. It matches no real build, so a fake gate record can never let a real OSA build in parts. */
export const FAKE_BUILD_HASH = "5".repeat(64);
const FAKE_STAMP: BuildStamp = { schema_version: 1, source_hash: FAKE_BUILD_HASH, built_at: "2026-12-02T00:00:00.000Z", file_count: 1 };

export const PART_LETTERS = ["A", "B", "C", "D"] as const;
const ORDINAL = ["first", "second", "third", "fourth"];

export type Mode = "fake" | "real";

export interface Seats {
  /** The provider of every seat (builders and reviewer). */
  readonly provider: ProviderId;
  /** The model of the builder seats. */
  readonly model: string;
  /** The model of the reviewer. */
  readonly reviewerModel: string;
}

export const DEFAULT_SEATS: Seats = { provider: "claude-code", model: "claude-haiku-5-5", reviewerModel: "claude-haiku-5-5" };

export interface PartDef {
  readonly letter: string;
  readonly title: string;
  readonly description: string;
  readonly criterion: string;
  readonly files: readonly string[];
  /** The part's `After joining:` line. Absent = no such line. */
  readonly afterJoining?: readonly string[];
}

export interface DefectDef {
  readonly part: string;
  readonly file: string;
  readonly description: string;
  /** Absolute path of the hidden checker (outside every build repository). */
  readonly checker: string;
}

export interface TaskDef {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly parts: readonly PartDef[];
  /** Files of the starting repository (repo-relative path -> content). */
  readonly seed: Readonly<Record<string, string>>;
  /** The reference files the fake builder writes. A planted defect's file is not here: the fake builder leaves the seeded (defective) version. */
  readonly solution: Readonly<Record<string, string>>;
  readonly defect: DefectDef | null;
  /** The lines of the contract between the parts. Absent = the parts share nothing, and the spec says so. */
  readonly contract?: readonly string[];
  /** What the fake repair turn after joining writes (null = it deletes the file). Absent = the task has no repair. */
  readonly repair?: Readonly<Record<string, string | null>>;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Tasks

async function readTree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (d: string): Promise<void> => {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      const abs = join(d, entry.name);
      if (entry.isDirectory()) await walk(abs);
      else if (entry.isFile()) out[relative(dir, abs).split("\\").join("/")] = await readFile(abs, "utf8");
    }
  };
  await walk(dir);
  return out;
}

interface TaskJson {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly parts: readonly PartDef[];
  readonly seedFrom?: string;
  readonly seed?: Record<string, string>;
  readonly solution?: Record<string, string>;
  readonly defect?: Omit<DefectDef, "checker"> & { readonly checker: string };
  readonly contract?: readonly string[];
  /** Files of `solution/` that no builder writes and the fake repair turn does. */
  readonly repair?: readonly string[];
}

/** Loads a task: a directory (`task.json`, `repo/`, `solution/`) or a `.json` file with inline files. */
export async function loadTask(path: string): Promise<TaskDef> {
  const isDir = (await stat(path)).isDirectory();
  const base = isDir ? path : dirname(path);
  const json = JSON.parse(await readFile(isDir ? join(path, "task.json") : path, "utf8")) as TaskJson;
  const seed = {
    ...(json.seedFrom !== undefined ? await readTree(resolve(base, json.seedFrom)) : {}),
    ...(isDir && existsSync(join(path, "repo")) ? await readTree(join(path, "repo")) : {}),
    ...(json.seed ?? {}),
  };
  const solution = { ...(isDir && existsSync(join(path, "solution")) ? await readTree(join(path, "solution")) : {}), ...(json.solution ?? {}) };
  const defect = json.defect !== undefined ? { ...json.defect, checker: resolve(base, json.defect.checker) } : null;
  if (json.parts.length < 2) throw new Error(`task ${json.id} has fewer than two parts`);
  json.parts.forEach((p, i) => {
    if (p.letter !== PART_LETTERS[i]) throw new Error(`task ${json.id}: part ${String(i + 1)} must be lettered ${String(PART_LETTERS[i])}`);
  });
  return { id: json.id, title: json.title, prompt: json.prompt, parts: json.parts, seed, solution, defect, ...(json.contract !== undefined ? { contract: json.contract } : {}), ...(json.repair !== undefined ? { repair: Object.fromEntries(json.repair.map((f) => [f, solution[f] ?? null])) } : {}) };
}

export function loadGateTask(): Promise<TaskDef> {
  return loadTask(GATE_FIXTURE_DIR);
}

export function loadMeetingTask(): Promise<TaskDef> {
  return loadTask(MEETING_FIXTURE_DIR);
}

/** The build of `kill-child.ts`: the meeting task on one provider or, with `reviewers`, a task with nothing to repair, on two, with a reviewer for each part. */
export async function killedBuildSpec(reviewers: boolean): Promise<BuildSpec> {
  const base = { parts: 2, parallel: true, mode: "fake", seats: DEFAULT_SEATS } as const;
  if (!reviewers) return { ...base, task: await loadMeetingTask(), oneProvider: true };
  return { ...base, task: await loadTask(join(TASKS_DIR, "t1-strings.json")), parallelSettings: { partReviewers: true } };
}

/** The comparison tasks, in id order. */
export async function loadTasks(dir = TASKS_DIR): Promise<TaskDef[]> {
  const names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort();
  return Promise.all(names.map((n) => loadTask(join(dir, n))));
}

/** The first `n` parts of a task. A planted defect in a part that is left out does not count. */
export function partsOf(task: TaskDef, n: number): readonly PartDef[] {
  if (n < 2 || n > task.parts.length) throw new Error(`task ${task.id} has ${String(task.parts.length)} parts; ${String(n)} were asked for`);
  return task.parts.slice(0, n);
}

export function defectIn(task: TaskDef, n: number): DefectDef | null {
  return task.defect !== null && partsOf(task, n).some((p) => p.letter === task.defect?.part) ? task.defect : null;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The fixed spec and PRD of a task

/**
 * The phase spec: a `## Contract between parts` section and one `## Part X` section per part with its `Files:` line (src/dispatch/part-split.ts). The
 * pipeline builds a spec in parts only when it has both, and asks a real spec author for both (src/dispatch/phase-shape.ts). Pure.
 */
export function renderPhaseSpec(task: TaskDef, n: number): string {
  const parts = partsOf(task, n);
  const lines = ["# Phase 1", `${task.title}. ${task.prompt}`, "", "Node runs the .ts files directly (type stripping); there are no dependencies and no build step.", ""];
  // True of every task without a contract of its own: each part is one helper in its own file, and no helper calls another.
  lines.push(CONTRACT_HEADING, ...(task.contract ?? ["The parts share no code: no part imports, calls or tests anything another part provides."]));
  for (const p of parts) lines.push(`- Part ${p.letter} owns ${p.files.join(" and ")} (${p.title}). No other part uses or changes them.`);
  lines.push("");
  parts.forEach((p, i) => {
    lines.push(`## Part ${p.letter} (${ORDINAL[i] ?? "next"} agent)`, `Files: ${p.files.join(", ")}`, ...(p.afterJoining !== undefined ? [`After joining: ${p.afterJoining.join(", ")}`] : []), p.description, "");
  });
  lines.push("## Acceptance-criteria mapping");
  parts.forEach((p, i) => lines.push(`- AC${String(i + 1)}: ${p.criterion} (Part ${p.letter} test)`));
  lines.push("", "## Documentation sources", "- https://example.org/docs-node-js");
  return lines.join("\n");
}

/** The reply the spec stage gets: the same sections as src/osa/fixtures.test.ts FAKE_SPEC_REPLY, one phase. Pure. */
export function renderSpecReply(task: TaskDef, n: number): string {
  const parts = partsOf(task, n);
  return [
    "=== TOTAL_PHASES ===",
    "1",
    "=== SPEC_ASSUMPTIONS ===",
    "- [safe] Tests use node:test and run with `node --test`.",
    "- [safe] Nothing from the unconfirmed claims was relied on.",
    "=== CONTEXT.MD ===",
    "# Context",
    `A tiny TypeScript project with no dependencies. ${task.title}. The test command is \`node --test\`.`,
    "",
    "## Acceptance-criteria mapping",
    "| Criterion | Phase |",
    "|---|---|",
    ...parts.map((_p, i) => `| AC${String(i + 1)} | 1 |`),
    "=== PHASE_1_SPEC.MD ===",
    renderPhaseSpec(task, n),
  ].join("\n");
}

export function taskPrd(task: TaskDef, n: number): BabyPrd {
  const parts = partsOf(task, n);
  return {
    tldr: [`${task.title} for a tiny TypeScript project.`, "Each helper lives in its own file with node:test tests.", "You will know it works when `node --test` passes and every criterion holds."],
    problem: task.prompt,
    users: "Developers of this small project.",
    inScope: parts.map((p) => `${p.title} (${p.files.join(", ")})`),
    outOfScope: ["Dependencies", "A build step"],
    acceptanceCriteria: parts.map((p) => p.criterion),
    constraints: ["Node.js only", "No dependencies", "No network access"],
    scope: "narrow",
    recommendedQuestions: [],
    researchPlan: {
      topic: "node:test",
      timeRange: "last 3 years",
      items: [
        { slug: "node-test-runner", title: "node:test runner", question: "How does node --test find and run tests?", modules: ["general-web"] },
        { slug: "ts-type-stripping", title: "TypeScript type stripping", question: "Which TypeScript syntax can Node run directly?", modules: ["general-web"] },
      ],
      docsTargets: ["Node.js"],
      academicQueries: [],
      priorArtQueries: [],
    },
    assumptions: [{ text: "The project keeps no dependencies.", risk: "safe" }],
  };
}

/** No network: every research fetch gets an empty answer. */
const offlineFetch: FetchFn = () => Promise.resolve(new Response("", { status: 404 }));

/** The reply the spec merge (the final writer of the spec swarm) gets: the spec reply plus the architecture decision, with the draft assumptions kept. Pure. */
export function renderSpecMergeReply(task: TaskDef, n: number): string {
  return ["=== ARCHITECTURE_DECISION ===", "Chosen: planned", "Why: One file per helper keeps the parts apart.", renderSpecReply(task, n)].join("\n");
}

/** The scripted text model: intake, research, spec and the agents between spec and build answer from the task. Pure apart from the log. */
export function scriptedTextCall(task: TaskDef, n: number): TextCall {
  const prd = taskPrd(task, n);
  const spec = renderSpecReply(task, n);
  const merge = renderSpecMergeReply(task, n);
  return (provider, req, purpose) => {
    const ok = (text: string) => Promise.resolve({ provider, outcome: { ok: true as const, text, failure: null }, durationMs: 1 });
    if (purpose.startsWith("research:")) {
      const slug = purpose.slice("research:".length);
      const isDocs = slug.startsWith("docs-");
      return ok(
        JSON.stringify({
          summary: `Findings for ${slug}.`,
          key_findings: ["node --test runs *.test.ts files when type stripping is on"],
          recommendations: ["keep each helper in its own file"],
          as_of: "2026-10-01",
          sources: [{ title: "Source", url: `https://example.org/${slug}`, type: isDocs ? "official-docs" : "article", quote: "q" }],
          uncertain: [],
          ...(isDocs ? { current_version: "24", api_surface: ["node:test"], pitfalls: ["none"] } : {}),
        }),
      );
    }
    if (purpose === "intake") return ok(JSON.stringify(prd));
    if (purpose === "spec") return ok(spec);
    if (purpose === "spec-merge") return ok(merge);
    if (purpose === "fidelity") return ok(JSON.stringify({ findings: [] }));
    if (purpose === "lateral-architecture") {
      return ok(JSON.stringify({ alternatives: [{ name: "One module", summary: "Put every helper in one file.", howItDiffers: "One file instead of one per helper.", pros: ["fewer files"], cons: ["parts would overlap"], betterWhen: "never here" }], leaning: "keep-planned", note: "" }));
    }
    if (purpose === "architecture-decision") return ok(["=== ARCHITECTURE_DECISION ===", "Chosen: planned", "Why: One file per helper keeps the parts apart."].join("\n"));
    if (purpose === "implication") return ok(JSON.stringify({ consequences: [{ area: "maintenance", consequence: "Each helper needs its own tests.", material: false, action: "note", text: "Tests sit next to each helper." }] }));
    if (purpose === "plain-choices") return ok("- Each helper is in its own file with its own tests.");
    if (purpose === "github-lookup-summary") return ok("No prior art is needed.");
    if (purpose === "research-crosscheck") return ok(JSON.stringify({ verdict: "pass", summary: "All good.", claims: [{ claim: "node --test runs *.test.ts files when type stripping is on", status: "supported", note: "" }] }));
    if (purpose === "application") return ok(JSON.stringify({ criteria: [], notes: "" }));
    return ok("{}");
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The starting repository

const GIT_ENV = { GIT_AUTHOR_NAME: "sw5", GIT_AUTHOR_EMAIL: "sw5@example.com", GIT_COMMITTER_NAME: "sw5", GIT_COMMITTER_EMAIL: "sw5@example.com" };

export function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...GIT_ENV } }).trim();
}

/** `git` as an AI tool that KStack started runs it: with the mark that tells its commits from a person's. */
export function markedGit(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...GIT_ENV, ...BUILD_MARK } }).trim();
}

/** A fresh git repository in a temporary folder holding the task's seed files, committed once. */
export async function materializeRepo(task: TaskDef): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), `osa-sw5-${task.id}-`));
  git(repo, "init", "-q");
  await writeFile(join(repo, ".git", "config"), `${await readFile(join(repo, ".git", "config"), "utf8")}[user]\n\temail = sw5@example.com\n\tname = sw5\n[commit]\n\tgpgsign = false\n`, "utf8");
  for (const [rel, content] of Object.entries(task.seed)) {
    await mkdir(dirname(join(repo, rel)), { recursive: true });
    await writeFile(join(repo, rel), content, "utf8");
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "initial");
  return repo;
}

/** Runs a task's hidden checker against a tree. */
export async function runChecker(defect: DefectDef, repoDir: string): Promise<{ defectPresent: boolean; detail: string }> {
  const mod = (await import(pathToFileURL(defect.checker).href)) as { check: (dir: string) => Promise<{ defectPresent: boolean; detail: string }> };
  return mod.check(repoDir);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The fake providers (the seam of src/osa/parallel-pipeline.test.ts)

export interface FakeOptions {
  /** The reviewer's provider call fails (exit 1): the review does not pass. */
  readonly failReviewer?: boolean;
  /** The fake reviewer passes a planted defect instead of refusing it (it always runs the hidden checker otherwise). */
  readonly reviewerMissesDefect?: boolean;
  /** Simulated time each fake turn takes, so wall time means something in a fake comparison. */
  readonly turnLatencyMs?: number;
  /**
   * Kill this part's turn: the run's cancel signal is aborted and the turn ends as killed. Used once. With `afterCommit` the turn first commits part of
   * its work (one file, with partial content, and no hand-over record), as a real builder does before it is cut off, so the cancel lands on a turn
   * that has already committed; without it the turn is killed before it commits anything.
   */
  readonly kill?: { readonly letter: string; readonly turnIndex: number; readonly afterCommit?: boolean };
  /**
   * Off by default. Every builder turn of this part (a letter) writes its own hand-over record with `run_id` set to the MAIN OSA run id instead of its
   * own phase run id, as a real Haiku builder did in about half its records. The combine step refuses a part record that is not its own, so only OSA
   * setting the identity fields from the turn itself lets this build pass.
   */
  readonly mainRunIdInPart?: string;
  /** The provider refuses a builder's session while another builder's runs, with these words on stderr. */
  readonly refuseSecondSession?: string;
  /** Called at the named point of the build, with the work of the turn so far in git: what a test does to kill the run there. */
  readonly at?: (point: FakePoint) => void | Promise<void>;
}

/** `part-a`, `part-b`: that builder has committed and not handed over. `repair`: the same for the repair turn. `review`: the reviewer has started and committed nothing; `reviewed`: it has committed. */
export type FakePoint = "part-a" | "part-b" | "repair" | "review" | "reviewed";

export interface FakeCall {
  readonly session: number;
  /** Lower-case part letter for a turn in a part's worktree, null for the main folder. */
  readonly part: string | null;
  /** True for the repair turn after joining. */
  readonly repair?: boolean;
  readonly turnIndex: number;
  readonly archetype: string;
  readonly provider: ProviderId;
  outcome: "running" | "ok" | "killed" | "failed";
}

function okRaw(): RawInvocationResult {
  return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
}

function healthyPreflight(): Promise<PreflightSummary> {
  const all: ProviderId[] = ["claude-code", "codex-cli", "antigravity-cli", "opencode-cli", "copilot-cli"];
  return Promise.resolve({
    node: { found: true, version: process.versions.node, inRange: true },
    git: { found: true, version: "2.54.0", inRange: true },
    providers: all.map((provider) => ({ provider, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated" as const, problems: [] })),
    ok: true,
    problems: [],
  });
}

/** How a turn knows that it is the repair after joining (`joinedRepairNote`). */
const REPAIR_WORDS = "THE WORK OF TWO BUILDERS WAS JUST JOINED";

/** An adapter whose turns are recorded by their prompt, so concurrent turns (the parts) each find their own request. Starts nothing. */
class RecordingAdapter implements ProviderAdapter {
  readonly id: ProviderId;
  private readonly real: ProviderAdapter | null;
  private readonly world: FakeWorld;
  constructor(id: ProviderId, real: ProviderAdapter | null, world: FakeWorld) {
    this.id = id;
    this.real = real;
    this.world = world;
  }
  preflight(): Promise<PreflightReport> {
    return Promise.resolve({ provider: this.id, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] });
  }
  resolveEffort(): string {
    return "low";
  }
  buildInvocation(req: TurnRequest): Invocation {
    this.world.remember(req);
    return this.real !== null ? this.real.buildInvocation(req) : { command: "fake-cli", args: [], env: {}, cwd: req.repoDir, stdin: req.prompt };
  }
  interpretResult(raw: RawInvocationResult): TurnOutcome {
    if (raw.exitCode !== 0) return { ok: false, record: null, failure: new InternalError(raw.stderr || "fake-cli failed") };
    return { ok: true, record: null, failure: null };
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * The fake builders and reviewer. A builder in a part's worktree writes that part's reference files, source and tests, in its one turn.
 * A builder in the main folder (a sequential build) writes every file of the parts its slot takes (slot 0: A and C, slot 1: B
 * and D). The reviewer refuses a planted defect it finds with the hidden checker (unless told to miss it), else commits BUILD_COMPLETE.md and
 * hands over what the phase wrote (the combine record's files, or the parts' files).
 */
export class FakeWorld {
  readonly repo: string;
  readonly runId: string;
  readonly task: TaskDef;
  readonly parts: readonly PartDef[];
  readonly calls: FakeCall[] = [];
  /** The prompt of every turn, in the order of `calls`. */
  readonly prompts: string[] = [];
  options: FakeOptions;
  session = 1;
  /** Called when the kill fires: the harness aborts the run's cancel signal. */
  onKill: (() => void) | null = null;
  private killed = false;
  /** True once the kill fired on a turn that had already committed (fake mode). */
  killedAfterCommit = false;
  /** What the last repair turn wrote, for the reviewer to read. */
  private repaired: FileRef[] = [];
  private readonly byPrompt = new Map<string, TurnRequest>();
  private ids = 0;

  constructor(repo: string, runId: string, task: TaskDef, n: number, options: FakeOptions) {
    this.repo = repo;
    this.runId = runId;
    this.task = task;
    this.parts = partsOf(task, n);
    this.options = options;
  }

  remember(req: TurnRequest): void {
    this.byPrompt.set(req.prompt, req);
  }

  readonly sessionIdFn = (format: "uuid" | "opencode"): string => {
    this.ids += 1;
    const d = String(this.ids).padStart(4, "0");
    return format === "uuid" ? `00000000-0000-4000-8000-00000000${d}` : `ses_${"a".repeat(22)}${d}`;
  };

  readonly runProcessFn = async (opts: Parameters<typeof runProcess>[0]): Promise<RawInvocationResult> => {
    const req = this.byPrompt.get(String(opts.stdin ?? ""));
    if (req === undefined) throw new Error("the fake provider got a turn it did not recognise");
    const dir = req.repoDir;
    const partMatch = /^p\d+-([a-d])$/i.exec(basename(dir));
    const part = dir !== this.repo && partMatch !== null ? (partMatch[1] ?? "").toLowerCase() : null;
    const call: FakeCall = { session: this.session, part, turnIndex: req.turnIndex, archetype: req.archetype, provider: req.provider, outcome: "running", ...(part === null && String(opts.stdin ?? "").includes(REPAIR_WORDS) ? { repair: true } : {}) };
    this.calls.push(call);
    this.prompts.push(String(opts.stdin ?? ""));
    if (part !== null && this.options.refuseSecondSession !== undefined && this.calls.some((c) => c !== call && c.part !== null && c.outcome === "running")) {
      call.outcome = "failed";
      return { exitCode: 1, signal: null, stdout: "", stderr: this.options.refuseSecondSession, durationMs: 1, timedOut: false };
    }
    if ((this.options.turnLatencyMs ?? 0) > 0) await sleep(this.options.turnLatencyMs ?? 0);
    const head = git(dir, "rev-parse", "HEAD");
    const base: FileRef[] = [];
    for (const path of [req.babyPrdPath, req.contextPath, req.specRef.path]) base.push({ path, sha256: sha256String((await blobContentAt(dir, head, path)) ?? "") });

    if (req.archetype === "reviewer") {
      if (this.options.failReviewer === true) {
        call.outcome = "failed";
        return { exitCode: 1, signal: null, stdout: "", stderr: "the fake reviewer failed", durationMs: 1, timedOut: false };
      }
      const defect = defectIn(this.task, this.parts.length);
      if (defect !== null && this.options.reviewerMissesDefect !== true && (await runChecker(defect, dir)).defectPresent) {
        call.outcome = "failed";
        return { exitCode: 1, signal: null, stdout: "", stderr: `the fake reviewer refused the phase: ${defect.description}`, durationMs: 1, timedOut: false };
      }
      await this.options.at?.("review");
      if (part !== null) {
        // The reviewer of one part changes nothing and says so with an empty commit, as it is told to.
        const own = this.parts.find((p) => p.letter.toLowerCase() === part)?.files ?? [];
        const read = await Promise.all(own.filter((rel) => existsSync(join(dir, rel))).map(async (rel) => ({ path: rel, sha256: await sha256File(join(dir, rel)) })));
        markedGit(dir, "commit", "-q", "--allow-empty", "-m", `review of part ${part}`);
        await this.record(req, [...base, ...read], [], head);
        call.outcome = "ok";
        return okRaw();
      }
      const expected = req.expectedArtifactPath as string;
      await this.commit(dir, [[expected, `done ${String(req.phase)} turn ${String(req.turnIndex)}\n`]], `review turn ${String(req.turnIndex)}`);
      await this.options.at?.("reviewed");
      const next = { path: expected, sha256: await sha256File(join(dir, expected)) };
      await this.record(req, [...base, ...(await this.phaseWrites()), ...this.repaired], [next], head);
      call.outcome = "ok";
      return okRaw();
    }

    if (call.repair === true) {
      const read = await this.phaseWrites();
      const writes = Object.entries(this.task.repair ?? {});
      for (const [rel, content] of writes) {
        if (content === null) await rm(join(dir, rel), { force: true });
        else await writeFile(join(dir, rel), content, "utf8");
      }
      if (writes.length > 0) {
        git(dir, "add", "-A", "--", ...writes.map(([rel]) => rel));
        markedGit(dir, "commit", "-q", "-m", "repair after joining");
      }
      await this.options.at?.("repair");
      this.repaired = await Promise.all(writes.filter(([, c]) => c !== null).map(async ([rel]) => ({ path: rel, sha256: await sha256File(join(dir, rel)) })));
      await this.record(req, [...base, ...read], this.repaired, head);
      call.outcome = "ok";
      return okRaw();
    }

    // A builder reads its prompt, as a real one does: in a part's worktree the prompt must say this worktree builds only that part, and must not name
    // another part. (A prompt that gave the second slot "Part B" in part A's worktree let both parts build the whole phase, and no fake turn noticed.)
    const wrongPart = part === null ? null : this.promptNamesWrongPart(part, String(opts.stdin ?? ""));
    if (wrongPart !== null) {
      call.outcome = "failed";
      return { exitCode: 1, signal: null, stdout: "", stderr: wrongPart, durationMs: 1, timedOut: false };
    }

    if (part !== null && this.options.kill !== undefined && !this.killed && this.options.kill.letter.toLowerCase() === part && this.options.kill.turnIndex === req.turnIndex) {
      this.killed = true;
      call.outcome = "killed";
      if (this.options.kill.afterCommit === true) {
        const first = this.filesFor(part, req.turnIndex)[0];
        if (first !== undefined) {
          await this.commit(dir, [[first, "partial work of the turn that was killed\n"]], `turn ${String(req.turnIndex)} (partial, then killed)`);
          this.killedAfterCommit = true;
        }
      }
      // Let every other part start and finish its turn first, so the only turn the kill cuts off is this one. Each part has one builder turn, so
      // the others may not even have started when this one is killed.
      const deadline = Date.now() + 20_000;
      const others = this.parts.map((p) => p.letter.toLowerCase()).filter((l) => l !== part);
      const unfinished = (): boolean => others.some((l) => !this.calls.some((c) => c.part === l)) || this.calls.some((c) => c !== call && c.outcome === "running");
      while (Date.now() < deadline && unfinished()) await sleep(50);
      this.onKill?.();
      return { exitCode: null, signal: "SIGKILL", stdout: "", stderr: "killed by the SW5 gate harness", durationMs: 1, timedOut: false };
    }

    const files = this.filesFor(part, req.turnIndex);
    const read: FileRef[] = [];
    for (const p of this.parts) {
      for (const rel of p.files) if (existsSync(join(dir, rel))) read.push({ path: rel, sha256: await sha256File(join(dir, rel)) });
    }
    const written = await this.commit(dir, files.map((rel) => [rel, this.task.solution[rel] ?? ""] as const), `turn ${String(req.turnIndex)}`);
    if (part === "a" || part === "b") await this.options.at?.(`part-${part}`);
    await this.record(req, [...base, ...read], written, head, part !== null && this.options.mainRunIdInPart?.toLowerCase() === part ? this.runId : undefined);
    call.outcome = "ok";
    return okRaw();
  };

  /** Why a builder turn in the worktree of `part` (lower-case letter) must fail on its prompt, or null when the prompt names only that part. */
  private promptNamesWrongPart(part: string, prompt: string): string | null {
    const own = part.toUpperCase();
    if (!prompt.includes(`this worktree builds Part ${own} of the spec ONLY`)) return `the fake builder in the worktree of Part ${own} was not told that this worktree builds only Part ${own}`;
    // What the turn is TOLD is its part: the assignment sentences and the turn rules. Quoted data (the code index holds the whole spec, both parts) is not.
    const claims = [...prompt.matchAll(/(?:Your own part of the spec is|this worktree builds|status: "completed" means that) (Part [A-D])/g)];
    for (const c of claims) if (c[1] !== `Part ${own}`) return `the fake builder in the worktree of Part ${own} was told its part is ${c[1] ?? "another part"}`;
    if (/Your own part of the spec is Part|one of two coding agents building this phase in sequence/.test(prompt)) return `the fake builder in the worktree of Part ${own} was given the slot-based wording (first builder = Part A, second = Part B)`;
    return null;
  }

  /** The files a builder writes at a turn: see the class comment. Files already in place with the same content are left alone. */
  private filesFor(part: string | null, turnIndex: number): string[] {
    const writable = (p: PartDef): string[] => p.files.filter((f) => this.task.solution[f] !== undefined);
    if (part === null) return this.parts.filter((_p, i) => i % 2 === turnIndex % 2).flatMap(writable);
    const def = this.parts.find((p) => p.letter.toLowerCase() === part);
    if (def === undefined) return [];
    return writable(def);
  }

  private async commit(dir: string, files: readonly (readonly [string, string])[], message: string): Promise<FileRef[]> {
    const refs: FileRef[] = [];
    for (const [rel, content] of files) {
      const abs = join(dir, rel);
      if (existsSync(abs) && (await readFile(abs, "utf8")) === content) continue;
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, content, "utf8");
      git(dir, "add", "--", rel);
      refs.push({ path: rel, sha256: await sha256File(abs) });
    }
    if (refs.length > 0) markedGit(dir, "commit", "-q", "-m", message);
    return refs;
  }

  /** What the phase wrote: the combine record's files when it was built in parts, else every part file in the main folder. */
  private async phaseWrites(): Promise<FileRef[]> {
    try {
      const combine = JSON.parse(await readFile(combinePath(this.repo, this.runId, 1), "utf8")) as HandoffRecord;
      return [...combine.artifacts_written];
    } catch {
      const out: FileRef[] = [];
      for (const p of this.parts) for (const rel of p.files) if (existsSync(join(this.repo, rel))) out.push({ path: rel, sha256: await sha256File(join(this.repo, rel)) });
      return out;
    }
  }

  private async record(req: TurnRequest, read: readonly FileRef[], written: readonly FileRef[], headBefore: string, runIdWritten?: string): Promise<void> {
    const after = git(req.repoDir, "rev-parse", "HEAD");
    const rec: HandoffRecord = {
      schema_version: 1,
      run_id: runIdWritten ?? req.runId,
      phase: req.phase,
      turn_index: req.turnIndex,
      role: req.archetype as "executor" | "reviewer",
      provider: req.provider,
      model_tier: "high-volume-low-effort",
      started_at: "2026-12-02T10:00:00Z",
      completed_at: "2026-12-02T10:05:00Z",
      repo: { branch: git(req.repoDir, "rev-parse", "--abbrev-ref", "HEAD"), head_before: headBefore, head_after: after, commits: after === headBefore ? [] : [after] },
      spec_ref: { path: req.specRef.path, sha256: req.specRef.sha256 },
      artifacts_read: [...read],
      artifacts_written: [...written],
      status: "completed",
      work_done: "did the part's work",
      next_steps: [],
      open_questions: [],
      halt: null,
    };
    await writeHandoffRecord(handoffPath(req.repoDir, req.runId, req.phase, req.turnIndex, req.archetype, req.provider), rec);
  }

  adapters(): Record<string, ProviderAdapter> {
    return { "codex-cli": new RecordingAdapter("codex-cli", null, this), "claude-code": new RecordingAdapter("claude-code", new ClaudeCodeAdapter(), this) };
  }

  readonly dispatchFn = (rc: RunConfig, d?: RunDispatchDeps) =>
    runDispatch(rc, {
      ...(d ?? {}),
      adapters: this.adapters() as never,
      preflightFn: healthyPreflight,
      sessionIdFn: this.sessionIdFn,
      monitorOverride: { stallMs: 1_500, pollMs: 100, ceilingMs: 60_000 },
    });
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// One build of a task

export interface BuildSpec {
  readonly task: TaskDef;
  /** How many of the task's parts the spec has (2 to 4). */
  readonly parts: number;
  /** build.parallel.enabled. */
  readonly parallel: boolean;
  readonly mode: Mode;
  readonly seats: Seats;
  readonly fake?: FakeOptions;
  /** One provider on every seat and no `providers.pool`, as a person with one AI tool has it. A real build of two parts always runs so. */
  readonly oneProvider?: boolean;
  /** With `oneProvider`: a `providers.pool` the person set, with this many places for the provider. Absent = no pool. */
  readonly poolPlaces?: number;
  /** The project's test command. Absent = `run-suite.mjs`; null = none is known. */
  readonly testCommand?: readonly string[] | null;
  /** Extra settings of `build.parallel`. */
  readonly parallelSettings?: Readonly<Record<string, unknown>>;
  /** The events also go to the run's own events.jsonl, as in a real build: a carry-on reads there which phases are finished. */
  readonly eventsFile?: boolean;
  /** Fake mode: what the pre-mortem's AI answers, one reply per call. Absent, or used up = `{}`, which no report can be read from. */
  readonly premortemReplies?: readonly string[];
  /** Told of every event as it happens. */
  readonly onEvent?: (event: string, data: Readonly<Record<string, unknown>>) => void;
}

export interface BuildChecks {
  /** The phase was decided to be built in parts (parallel builds only; true for a sequential build). */
  readonly parallelUsed: boolean;
  readonly bothPartsBuilt: boolean;
  readonly combinedWithoutConflict: boolean;
  readonly suiteGreen: boolean;
  readonly reviewPassed: boolean;
  readonly allContinued: boolean;
  readonly noHumanStepIn: boolean;
}

export interface BuildOutcome {
  readonly runId: string;
  readonly repo: string;
  /** The folder the part worktrees were made under (see `--keep`). */
  readonly worktreeRoot?: string;
  readonly parallel: boolean;
  readonly ok: boolean;
  readonly wallMs: number;
  /** OSA's own estimate for the run (token_breakdown, scope "run"), summed over its sessions; null when none was logged. */
  readonly tokens: number | null;
  /** The providers' own reported usage, where OSA could read it (input + output + cache), summed; 0 when none was reported. */
  readonly reportedTokens: number;
  readonly checks: BuildChecks;
  readonly continuity: readonly string[];
  readonly stepIns: number;
  /** What the pipeline decided about building in parts, with its own reason when it did not (null when it recorded no decision). */
  readonly partsDecision?: { readonly parallel: boolean; readonly reason: string | null } | null;
  /** What the reviewer's hand-over records say, one line per review turn; [] when no review left a record. */
  readonly reviewSaid?: readonly string[];
  /** The result of every test run on the joined work, in order; for a finished build the last one is on the finished files, after the review. */
  readonly suiteResults?: readonly string[];
  /** The repair turns that ran after joining. */
  readonly repairTurns?: number;
  /** The test files the repair changed, as KStack listed them for the reviewer. */
  readonly repairedTests?: readonly { readonly path: string; readonly change: string; readonly skip_marks: number; readonly expected: boolean }[];
  /** When each builder really ran, by KStack's own clock (`parts_balance`), one entry per builder turn. */
  readonly builderTimes?: readonly { readonly part: string; readonly from: string | null; readonly to: string | null }[];
  readonly warnings?: readonly string[];
  /** What `inspect` found wrong in the finished repository. */
  readonly found?: readonly string[];
  readonly defect: { readonly present: boolean; readonly caught: boolean; readonly detail: string } | null;
  /** The run report's problems, then at least one line for every check that is false (see {@link explainFailedChecks}); [] when everything passed. */
  readonly problems: readonly string[];
}

/** Where a build lies, so that another process can carry it on. */
export interface BuildPlace {
  readonly runId: string;
  readonly repo: string;
  readonly worktreeRoot: string;
}

/** The facts behind the checks of one build. */
export interface CheckFacts {
  readonly parts: number;
  readonly partsDecision: { readonly parallel: boolean; readonly reason: string | null } | null;
  /** The end state of each part, from `parts_finished`; null when the parts never ran. */
  readonly partStates: Readonly<Record<string, string>> | null;
  readonly combineStopped: string | null;
  readonly suiteResult: string | null;
  /** `ok` of the combined review; null when none ran. */
  readonly combinedReviewOk: boolean | null;
  readonly reviewSaid: readonly string[];
  readonly continuity: readonly string[];
  readonly stepIns: number;
}

/** Why each failed check failed: at least one line for every check that is false, and none for a check that passed. Pure. */
export function explainFailedChecks(checks: BuildChecks, f: CheckFacts): string[] {
  const out: string[] = [];
  const inParts = f.partsDecision?.parallel === true;
  if (!checks.parallelUsed) out.push(f.partsDecision === null ? "parallelUsed: the pipeline recorded no decision about building in parts (no parallel_decided event)" : `parallelUsed: the pipeline did not build in parts. Its reason: ${f.partsDecision.reason ?? "(none given)"}`);
  if (!checks.bothPartsBuilt) {
    const states = Object.entries(f.partStates ?? {}).map(([name, state]) => `${name} ${state}`);
    out.push(`bothPartsBuilt: ${!inParts ? "no part was built, because the phase was not built in parts" : f.partStates === null ? "the parts did not finish" : `${String(f.parts)} built parts were expected; got ${states.length > 0 ? states.join(", ") : "none"}`}`);
  }
  if (!checks.combinedWithoutConflict) out.push(`combinedWithoutConflict: ${f.combineStopped !== null ? `the combine step stopped: ${f.combineStopped}` : `nothing was combined${inParts ? "" : ", because the phase was not built in parts"}`}`);
  if (!checks.suiteGreen) out.push(`suiteGreen: ${f.suiteResult === null ? "the test suite never ran for the phase" : `the last run of the test suite ended as: ${f.suiteResult}`}`);
  if (!checks.reviewPassed) {
    const what = f.combinedReviewOk === null ? `no combined review ran${inParts ? "" : ", because the phase was not built in parts"}` : f.combinedReviewOk ? "the combined review passed, but the build did not" : "the combined review did not pass";
    out.push(`reviewPassed: ${what}. ${f.reviewSaid.length > 0 ? `The reviewer said: ${f.reviewSaid.join(" | ")}` : "No reviewer left a hand-over record."}`);
  }
  if (!checks.allContinued) out.push(`allContinued: ${f.continuity.length === 0 ? "no continuity check was recorded" : `the continuity checks were: ${f.continuity.join(", ")}`}`);
  if (!checks.noHumanStepIn) out.push(`noHumanStepIn: ${f.stepIns > 0 ? `the build asked a person ${String(f.stepIns)} time(s) after it started` : "the run did not finish by itself"}`);
  return out;
}

const REVIEW_TEXT_MAX = 600;

/** What every review turn of phase 1 left in its hand-over record: status, work done and open questions, on one line, cut at 600 characters. */
async function readReviewSaid(repo: string): Promise<string[]> {
  const runs = join(repo, ".osa", "runs");
  const out: string[] = [];
  for (const run of (await readdir(runs).catch(() => [])).sort()) {
    const dir = join(runs, run, "handoff", "1");
    for (const name of (await readdir(dir).catch(() => [])).filter((x) => /^\d+-reviewer-.*\.json$/.test(x)).sort()) {
      try {
        const rec = JSON.parse(await readFile(join(dir, name), "utf8")) as Partial<HandoffRecord>;
        const text = [rec.work_done ?? "", ...(rec.open_questions ?? [])].join(" ").replace(/\s+/g, " ").trim();
        out.push(`[${rec.status ?? "no status"}] ${text.length > REVIEW_TEXT_MAX ? `${text.slice(0, REVIEW_TEXT_MAX)}...` : text}`);
      } catch {
        out.push(`(the review record ${name} could not be read)`);
      }
    }
  }
  return out;
}

interface Invocation_ {
  readonly report: OsaRunReport | null;
  readonly error: string | null;
  readonly events: MemoryEventSink;
  readonly wallMs: number;
  readonly stepIns: number;
}

/**
 * Points OSA_PARALLEL_GATE at a provisional passed gate for `hash` while `fn` runs; the folder is removed afterwards. It also points OSA_USER_CONFIG
 * at a file that does not exist, so a developer's user-level `~/.osa/config.json` (for example `build.parallel.enabled: true`) can never reach a build
 * the harness runs: these runs are not under the node test runner, whose own guard would not apply. The sequential runs of the comparison also set
 * `build.parallel.enabled` false explicitly (`config()` below), and the harness hands the pipeline its config directly.
 */
async function withProvisionalGate<T>(hash: string | null, fn: () => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "osa-sw5-provisional-gate-"));
  const path = join(dir, "parallel-gate.json");
  const saved = process.env[PARALLEL_GATE_ENV];
  const savedUser = process.env[USER_CONFIG_ENV];
  if (hash !== null) {
    await writeParallelGate(path, { schema_version: 1, passed_at: new Date().toISOString(), osa_build_hash: hash, runs_passed: 3, runs_total: 3, resume_checked: true });
  }
  process.env[PARALLEL_GATE_ENV] = path;
  process.env[USER_CONFIG_ENV] = join(dir, "no-user-config.json");
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env[PARALLEL_GATE_ENV];
    else process.env[PARALLEL_GATE_ENV] = saved;
    if (savedUser === undefined) delete process.env[USER_CONFIG_ENV];
    else process.env[USER_CONFIG_ENV] = savedUser;
    await rm(dir, { recursive: true, force: true });
  }
}

/** The build hash a real run is checked against, or a reason it has none. */
export function realBuildHash(): { readonly hash: string } | { readonly refused: string } {
  const hash = usableBuildHash(runningBuildStamp());
  if (hash === null) return { refused: "this OSA checkout has no usable build stamp (dist/build-stamp.json matching src/). Run `npm run build` first, so the gate record can name the build it was passed by." };
  return { hash };
}

/** The verdicts of the step-14 hand-over's turn list ("- turn N role/provider: status, continuity X"), in order. */
export async function continuityVerdicts(repo: string, runId: string): Promise<string[] | null> {
  let text: string;
  try {
    text = await readFile(join(repo, "runs", runId, "step14", "phase-1-handoff.md"), "utf8");
  } catch {
    return null;
  }
  const start = text.indexOf("## Turns");
  if (start < 0) return null;
  const section = text.slice(start + "## Turns".length).split(/\n## /)[0] ?? "";
  return [...section.matchAll(/^- turn \d+ [^\n]*?continuity ([A-Z_]+)/gm)].map((m) => m[1] as string);
}

/** A memory sink that also tells a listener of each event as it happens. */
class ToldEventSink extends MemoryEventSink {
  private readonly tell: BuildSpec["onEvent"];
  private readonly file: FileEventSink | null;
  constructor(runId: string, tell: BuildSpec["onEvent"], file: FileEventSink | null) {
    super(runId);
    this.tell = tell;
    this.file = file;
  }
  override async emit(event: OsaEventName, data: Readonly<Record<string, unknown>> = {}): Promise<void> {
    await super.emit(event, data);
    await this.file?.emit(event, data);
    this.tell?.(event, data);
  }
}

/** The builder turns of a `parts_balance` event, with the clock times KStack took. Pure. */
export function builderTimesOf(balance: Readonly<Record<string, unknown>> | undefined): { part: string; from: string | null; to: string | null }[] {
  const rows = (balance?.["parts"] ?? []) as readonly { readonly part: string; readonly builder_turns?: readonly { readonly slot_granted_at: string | null; readonly process_ended_at: string | null }[] | null }[];
  return rows.flatMap((r) => (r.builder_turns ?? []).map((t) => ({ part: r.part, from: t.slot_granted_at, to: t.process_ended_at })));
}

/** One build session of a task: a fresh repository, then one or more invocations of the pipeline (a carry-on after a stop). */
export class BuildSession {
  readonly spec: BuildSpec;
  readonly runId: string;
  repo = "";
  world: FakeWorld | null = null;
  private worktreeRoot = "";
  /** The build was begun by another process, which is gone: the first invocation here carries it on. */
  private readonly begun: boolean;
  private readonly invocations: Invocation_[] = [];
  private gateHash: string | null = null;
  /** Real mode: the build turns OSA asked the real adapters for (fake mode records them in the world). */
  readonly observed: FakeCall[] = [];
  /**
   * Real mode: abort the run in the first invocation only, once part `letter`'s turn `turnIndex` has COMMITTED (its ledger entry is `started` and the
   * part's HEAD has moved past `head_before`), or `afterMs` after the turn was started if it has not committed by then.
   */
  realKill: { readonly letter: string; readonly turnIndex: number; readonly afterMs: number; readonly abort: () => void } | null = null;

  /** Real mode: the kill fired on a turn that had committed (false when the ceiling passed first). Fake mode reads the world. */
  private realKilledAfterCommit = false;

  /** True when the kill cut off a turn that had already committed. */
  killedAfterCommit(): boolean {
    return this.world !== null ? this.world.killedAfterCommit : this.realKilledAfterCommit;
  }

  /** When each invocation started (ISO-8601), in order. */
  readonly invocationStarts: string[] = [];

  /** The turn-ledger entries of part `letter` (phase 1), read from its worktree through the worktree registry; [] when there are none. */
  async partLedger(letter: string): Promise<readonly TurnLedgerEntry[]> {
    const registry = await readWorktreeRegistry(this.repo, this.runId).catch(() => null);
    const entry = registry?.entries.find((e) => e.part === `p1-${letter.toLowerCase()}`);
    if (entry === undefined) return [];
    const ledger = await readTurnLedger(entry.path, this.runId).catch(() => null);
    return [...(ledger?.entries ?? [])].filter((e) => e.phase === 1).sort((a, b) => a.turn_index - b.turn_index);
  }

  /** The build turns started so far, from the fake world or the observed real adapters. */
  turnCalls(): readonly FakeCall[] {
    return this.world !== null ? this.world.calls : this.observed;
  }

  /** Polls until the killed turn has committed, then aborts; at the ceiling (`afterMs` from now) it aborts anyway. */
  private armRealKill(kill: NonNullable<BuildSession["realKill"]>, req: TurnRequest): void {
    const startedAt = Date.now();
    const poll = async (): Promise<void> => {
      let committed = false;
      try {
        const ledger = await readTurnLedger(req.repoDir, this.runId);
        const entry = ledger?.entries.find((e) => e.phase === req.phase && e.turn_index === req.turnIndex);
        committed = entry?.state === "started" && git(req.repoDir, "rev-parse", "HEAD") !== entry.head_before;
      } catch {
        committed = false;
      }
      if (committed || Date.now() - startedAt >= kill.afterMs) {
        this.realKilledAfterCommit = committed;
        kill.abort();
        return;
      }
      setTimeout(() => void poll(), 250).unref();
    };
    setTimeout(() => void poll(), 250).unref();
  }

  /** The real adapter of `provider`, recording every turn it is asked to build (and arming the kill), otherwise untouched. */
  private observedAdapter(provider: ProviderId): ProviderAdapter {
    const real = ADAPTER_REGISTRY[provider] as ProviderAdapter;
    const onRequest = (req: TurnRequest): void => {
      const m = /^p\d+-([a-d])$/i.exec(basename(req.repoDir));
      const part = req.repoDir !== this.repo && m !== null ? (m[1] ?? "").toLowerCase() : null;
      const session = this.invocations.length + 1;
      this.observed.push({ session, part, turnIndex: req.turnIndex, archetype: req.archetype, provider: req.provider, outcome: "running" });
      const kill = this.realKill;
      if (kill !== null && session === 1 && part === kill.letter.toLowerCase() && req.turnIndex === kill.turnIndex) {
        this.realKill = null;
        this.armRealKill(kill, req);
      }
    };
    return new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === "buildInvocation") {
          return (req: TurnRequest) => {
            onRequest(req);
            return target.buildInvocation(req);
          };
        }
        const v: unknown = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
  }

  constructor(spec: BuildSpec, begun?: BuildPlace) {
    this.spec = spec;
    this.runId = begun?.runId ?? randomUUID();
    this.repo = begun?.repo ?? "";
    this.worktreeRoot = begun?.worktreeRoot ?? "";
    this.begun = begun !== undefined;
  }

  /** Where this build is, for another process to carry it on. */
  place(): BuildPlace {
    return { runId: this.runId, repo: this.repo, worktreeRoot: this.worktreeRoot };
  }

  async prepare(): Promise<void> {
    if (!this.begun) {
      this.repo = await materializeRepo(this.spec.task);
      this.worktreeRoot = join(await mkdtemp(join(tmpdir(), "osa-sw5-wt-")), "parts");
    }
    if (this.spec.mode === "fake") {
      this.world = new FakeWorld(this.repo, this.runId, this.spec.task, this.spec.parts, this.spec.fake ?? {});
      this.gateHash = FAKE_BUILD_HASH;
    } else {
      const real = realBuildHash();
      if ("refused" in real) throw new Error(real.refused);
      this.gateHash = real.hash;
    }
  }

  config(): OsaConfig {
    const { parts, parallel, mode, seats } = this.spec;
    const slots = Math.min(4, Math.max(2, parts));
    // Two builders on one provider need no pool: that default is part of what a real run has to show.
    const alone = this.spec.oneProvider === true || (mode === "real" && parts === 2);
    const providers =
      mode === "fake" && !alone
        ? { pair: ["codex-cli", "claude-code"], pool: [{ provider: "codex-cli", maxConcurrent: slots }, { provider: "claude-code", maxConcurrent: slots }] }
        : {
            pair: [seats.provider, seats.provider],
            seatModels: [seats.model, seats.model],
            independence: "off",
            builderModel: seats.model,
            reviewerModel: seats.reviewerModel,
            ...(alone && this.spec.poolPlaces === undefined ? {} : { pool: [{ provider: seats.provider, model: seats.model, maxConcurrent: this.spec.poolPlaces ?? slots }] }),
          };
    return OsaConfig.parse({
      providers,
      agents: { application: false },
      memory: { global: { capture: false, reuse: { enabled: false } } },
      // Explicit for the sequential runs too (`enabled: false`), whatever any user-level default says.
      build: { parallel: { enabled: parallel, maxParts: parts, worktreeRoot: this.worktreeRoot, ...(this.spec.parallelSettings ?? {}) } },
      tests: this.spec.testCommand === null ? { detect: false } : { command: [...(this.spec.testCommand ?? [process.execPath, RUN_SUITE])] },
    });
  }

  private textCall(): TextCall {
    const scripted = scriptedTextCall(this.spec.task, this.spec.parts);
    const replies = [...(this.spec.premortemReplies ?? [])];
    return (provider, req, purpose) => {
      const reply = purpose === "premortem" ? replies.shift() : undefined;
      return reply === undefined ? scripted(provider, req, purpose) : Promise.resolve({ provider, outcome: { ok: true as const, text: reply, failure: null }, durationMs: 1 });
    };
  }

  private deps(events: MemoryEventSink, onStepIn: () => void): OsaDeps {
    const gateIo: GateIO = {
      show: () => undefined,
      // The harness gives the standing approvals a person gives before the build starts (the plan lock and the spec gate). Anything asked
      // once the build has started is a person stepping in.
      confirm: () => {
        if (events.names().includes("build_started")) onStepIn();
        return Promise.resolve(true);
      },
    };
    const base: OsaDeps = {
      events,
      interactive: true,
      runId: this.runId,
      config: this.config(),
      textCall: this.textCall(),
      research: { http: { fetchFn: offlineFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
      trimmer: { trimmer: new NoopTrimmer("SW5 harness: no trimming"), note: null },
      gateIo,
    };
    const world = this.world;
    if (world === null) return { ...base, drive: { adapters: { [this.spec.seats.provider]: this.observedAdapter(this.spec.seats.provider) } as never } };
    return {
      ...base,
      buildStamp: FAKE_STAMP,
      drive: { runDispatchFn: world.dispatchFn as never, runProcessFn: world.runProcessFn, adapters: world.adapters() as never, preflightFn: healthyPreflight },
    };
  }

  /** Runs the pipeline once: the first time from the prompt, afterwards as a carry-on of the stopped build. */
  async invoke(signal?: AbortSignal): Promise<Invocation_> {
    const carryOn = this.begun || this.invocations.length > 0;
    if (this.world !== null) this.world.session = this.invocations.length + 1;
    const events = new ToldEventSink(this.runId, this.spec.onEvent, this.spec.eventsFile === true ? new FileEventSink(this.repo, this.runId) : null);
    let stepIns = 0;
    const deps = this.deps(events, () => (stepIns += 1));
    const options: OsaCommandOptions = carryOn
      ? { prompt: this.spec.task.prompt, files: [], repoDir: this.repo, yes: true, json: false, build: true, fromDraft: true, fromSpec: true, resumeBuild: true }
      : { prompt: this.spec.task.prompt, files: [], repoDir: this.repo, yes: false, json: false };
    const started = Date.now();
    this.invocationStarts.push(new Date(started).toISOString());
    let report: OsaRunReport | null = null;
    let error: string | null = null;
    try {
      report = await withProvisionalGate(this.gateHash, () => (signal !== undefined ? runCancelScope(signal, () => runOsaCommand(options, deps)) : runOsaCommand(options, deps)));
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const inv: Invocation_ = { report, error, events, wallMs: Date.now() - started, stepIns };
    this.invocations.push(inv);
    return inv;
  }

  /** What the session ended with, judged on its last invocation (tokens, wall time and step-ins over all of them). */
  async outcome(): Promise<BuildOutcome> {
    const last = this.invocations[this.invocations.length - 1];
    if (last === undefined) throw new Error("the build was never run");
    const all = (name: string) => last.events.events.filter((e) => e.event === name);
    const lastOf = (name: string) => all(name).at(-1)?.data;
    const n = this.spec.parts;
    let tokens: number | null = null;
    let reported = 0;
    for (const inv of this.invocations) {
      const run = inv.events.events.filter((e) => e.event === "token_breakdown" && e.data["scope"] === "run").at(-1)?.data;
      if (run !== undefined) {
        tokens = (tokens ?? 0) + Number(run["total"] ?? 0);
        const r = (run["reported"] ?? {}) as Record<string, number>;
        reported += (r["inputTokens"] ?? 0) + (r["outputTokens"] ?? 0) + (r["cacheReadTokens"] ?? 0) + (r["cacheCreationTokens"] ?? 0);
      }
    }
    const decided = this.invocations.flatMap((inv) => inv.events.events.filter((e) => e.event === "parallel_decided"));
    const parallelUsed = this.spec.parallel ? decided.some((e) => e.data["parallel"] === true) : true;
    const states = (lastOf("parts_finished")?.["states"] ?? {}) as Record<string, string>;
    const partsBuilt = this.spec.parallel ? Object.values(states).filter((s) => s === "built").length === n && Object.keys(states).length === n : true;
    const combined = this.spec.parallel ? (all("combine_done").length > 0 || ((this.begun || this.invocations.length > 1) && existsSync(combinePath(this.repo, this.runId, 1)))) && all("combine_stopped").length === 0 : true;
    const suite = last.events.events.filter((e) => e.event === "test_suite_run" && e.data["kind"] === "phase").at(-1)?.data;
    const suiteGreen = suite?.["result"] === "passed";
    const reviewPassed = this.spec.parallel ? lastOf("combined_review_done")?.["ok"] === true && last.report?.build?.ok === true : last.report?.build?.ok === true;
    const verdicts = (await continuityVerdicts(this.repo, this.runId)) ?? [];
    const allContinued = verdicts.length > 0 && verdicts.every((v) => v === "CONTINUED");
    const stepIns = this.invocations.reduce((s, inv) => s + inv.stepIns, 0);
    const noHumanStepIn = stepIns === 0 && last.report?.ok === true;
    const defectDef = defectIn(this.spec.task, n);
    let defect: BuildOutcome["defect"] = null;
    if (defectDef !== null) {
      const found = await runChecker(defectDef, this.repo);
      defect = { present: found.defectPresent, caught: !(found.defectPresent && reviewPassed), detail: found.detail };
    }
    const checks: BuildChecks = { parallelUsed, bothPartsBuilt: partsBuilt, combinedWithoutConflict: combined, suiteGreen, reviewPassed, allContinued, noHumanStepIn };
    const decision = (decided.find((e) => e.data["parallel"] === true) ?? decided.at(-1))?.data;
    const partsDecision = decision === undefined ? null : { parallel: decision["parallel"] === true, reason: typeof decision["reason"] === "string" ? decision["reason"] : null };
    const reviewSaid = await readReviewSaid(this.repo);
    const finished = lastOf("parts_finished");
    const stopped = lastOf("combine_stopped")?.["reason"];
    const reviewOk = lastOf("combined_review_done")?.["ok"];
    const why = explainFailedChecks(checks, {
      parts: n,
      partsDecision,
      partStates: finished === undefined ? null : states,
      combineStopped: typeof stopped === "string" ? stopped : null,
      suiteResult: suite === undefined ? null : String(suite["result"]),
      combinedReviewOk: typeof reviewOk === "boolean" ? reviewOk : null,
      reviewSaid,
      continuity: verdicts,
      stepIns,
    });
    const problems = [...(last.report?.problems ?? []), ...(last.error !== null ? [last.error] : []), ...why];
    return {
      runId: this.runId,
      repo: this.repo,
      worktreeRoot: this.worktreeRoot,
      parallel: this.spec.parallel,
      ok: last.report?.ok === true,
      wallMs: this.invocations.reduce((s, inv) => s + inv.wallMs, 0),
      tokens,
      reportedTokens: reported,
      checks,
      continuity: verdicts,
      stepIns,
      partsDecision,
      reviewSaid,
      suiteResults: last.events.events.filter((e) => e.event === "test_suite_run" && e.data["kind"] === "phase").map((e) => String(e.data["result"])),
      repairTurns: ((await readTurnLedger(this.repo, this.runId).catch(() => null))?.entries ?? []).filter((e) => e.purpose === "fix").length,
      repairedTests: (lastOf("repair_changed_tests")?.["tests"] ?? []) as NonNullable<BuildOutcome["repairedTests"]>,
      builderTimes: builderTimesOf(lastOf("parts_balance")),
      warnings: last.report?.warnings ?? [],
      defect,
      problems,
    };
  }

  /** Removes the session's repository and worktrees (best effort; git may hold files on Windows for a moment). */
  async cleanup(): Promise<void> {
    for (const dir of [this.repo, dirname(this.worktreeRoot)]) if (dir !== "" && dir !== ".") await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }
}

/** One build from start to finish. The seam tests and runners replace to observe or forbid builds. */
export async function runBuild(spec: BuildSpec, opts: { readonly keep?: boolean; /** Looks at the finished repository before it is removed; what it finds goes to `BuildOutcome.found`. */ readonly inspect?: (repo: string) => Promise<readonly string[]> } = {}): Promise<BuildOutcome> {
  const session = new BuildSession(spec);
  await session.prepare();
  try {
    await session.invoke();
    const outcome = await session.outcome();
    return opts.inspect === undefined ? outcome : { ...outcome, found: await opts.inspect(session.repo) };
  } finally {
    if (opts.keep !== true) await session.cleanup();
  }
}

export type RunBuildFn = typeof runBuild;

/** Writes a file under evals/sw5/out (or anywhere given), creating its folder. */
export async function writeOut(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Command-line arguments shared by the runners

export class UsageError extends Error {}

export type RunMode = Mode | "dry-run";

export interface CommonArgs {
  readonly mode: RunMode;
  readonly yesSpend: boolean;
  readonly seats: Seats;
  /** `--keep`: leave each build's temporary repository and part worktrees in place for inspection (absent = they are removed). */
  readonly keep?: boolean;
  /** Flags this parser did not take, with their values, for the runner's own parser. */
  readonly rest: readonly string[];
}

const PROVIDERS: readonly ProviderId[] = ["claude-code", "codex-cli", "antigravity-cli", "opencode-cli", "copilot-cli"];

/** Parses --fake / --real / --dry-run, --yes-spend, --keep and the seat flags (--provider, --model, --reviewer-model). Throws UsageError. */
export function parseCommon(argv: readonly string[]): CommonArgs {
  const modes = new Set<RunMode>();
  let yesSpend = false;
  let provider: string = DEFAULT_SEATS.provider;
  let model = DEFAULT_SEATS.model;
  let reviewerModel: string | null = null;
  let keep = false;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    const value = (): string => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new UsageError(`${a} needs a value`);
      i += 1;
      return v;
    };
    if (a === "--fake") modes.add("fake");
    else if (a === "--real") modes.add("real");
    else if (a === "--dry-run") modes.add("dry-run");
    else if (a === "--yes-spend") yesSpend = true;
    else if (a === "--provider") provider = value();
    else if (a === "--model") model = value();
    else if (a === "--reviewer-model") reviewerModel = value();
    else if (a === "--keep") keep = true;
    else rest.push(a);
  }
  if (modes.size > 1) throw new UsageError(`choose one of --fake, --real and --dry-run (got ${[...modes].map((m) => `--${m}`).join(", ")})`);
  if (!(PROVIDERS as readonly string[]).includes(provider)) throw new UsageError(`--provider must be one of ${PROVIDERS.join(", ")}`);
  return { mode: [...modes][0] ?? "fake", yesSpend, seats: { provider: provider as ProviderId, model, reviewerModel: reviewerModel ?? model }, ...(keep ? { keep: true } : {}), rest };
}

/** True when the given maxParts is accepted by this OSA build's configuration schema. */
export function maxPartsAllowed(parts: number): boolean {
  return OsaConfig.safeParse({ build: { parallel: { maxParts: parts } } }).success;
}

export interface RunnerDeps {
  /** Where lines go (default: stdout). */
  readonly out?: (line: string) => void;
  /** The build function (default: runBuild). Tests pass one that throws, to prove a path starts no build. */
  readonly runBuildFn?: RunBuildFn;
}

export function printer(deps: RunnerDeps): (line: string) => void {
  return deps.out ?? ((l: string) => void process.stdout.write(`${l}\n`));
}
