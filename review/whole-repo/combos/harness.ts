// Combination harness for the whole-repo review. NOT product code and NOT part of the test suite (the suite globs src/** and bench/** only).
//
// It drives the real pipeline (runOsaCommand -> runDrive -> runDispatch / runParallelPhase) with fake providers: no model, no network, no paid API.
// The fake builder/reviewer is adapted from src/osa/parallel-pipeline.test.ts (FakeBuild) and generalised to several phases and to a cancellable turn.
//
// Run one scenario file with:  node review/whole-repo/combos/run-combos.ts

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeAdapter } from "../../../src/adapters/claude-code.ts";
import { runDispatch } from "../../../src/dispatch/run-loop.ts";
import type { RunDispatchDeps } from "../../../src/dispatch/run-loop.ts";
import { combinePath, handoffPath } from "../../../src/util/paths.ts";
import { InternalError } from "../../../src/domain/errors.ts";
import type { FileRef, HandoffRecord } from "../../../src/domain/relay.ts";
import { writeHandoffRecord } from "../../../src/domain/relay.ts";
import { OsaConfig } from "../../../src/domain/osa-config.ts";
import type { BuildStamp } from "../../../src/verify/build-stamp.ts";
import type { ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../../../src/domain/run.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../../../src/ports/provider-adapter.ts";
import type { TextCall, TextRequest } from "../../../src/ports/text-provider.ts";
import { MinIntervalLimiter } from "../../../src/research/net/http.ts";
import { NoopTrimmer } from "../../../src/trim/trimmer.ts";
import { cancellableSleep, runProcess } from "../../../src/util/exec.ts";
import { sha256File, sha256String } from "../../../src/util/hash.ts";
import { blobContentAt } from "../../../src/verify/git.ts";
import type { PreflightSummary } from "../../../src/verify/preflight.ts";
import { FAKE_SPEC_REPLY, fakeModel, researchFetch, samplePrd, tempGitRepo } from "../../../src/osa/fixtures.test.ts";
import { FileEventSink, MemoryEventSink } from "../../../src/osa/events.ts";
import type { OsaEventName } from "../../../src/osa/events.ts";
import type { GateIO } from "../../../src/osa/lock.ts";
import { writeParallelGate } from "../../../src/osa/parallel-gate.ts";
import { runOsaCommand } from "../../../src/osa/pipeline.ts";
import type { OsaCommandOptions, OsaDeps, OsaRunReport } from "../../../src/osa/pipeline.ts";
import type { BabyPrd } from "../../../src/domain/intake.ts";

export const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const ALL_PROVIDERS: readonly ProviderId[] = ["claude-code", "codex-cli", "antigravity-cli", "opencode-cli", "copilot-cli"];
const GATE_HASH = "e".repeat(64);
export const STAMP: BuildStamp = { schema_version: 1, source_hash: GATE_HASH, built_at: "2026-12-01T09:00:00.000Z", file_count: 200 };

export function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...GIT_ENV } }).trim();
}

/** A phase spec with two parts and a Files line each (so the swarm may split it). `n` is the phase number. */
export function phaseSpec(n: number): string {
  return [
    `# Phase ${String(n)}`,
    "Build the counter.",
    "",
    "## Contract between parts",
    "Part A provides what Part B uses; Part A owns it.",
    "",
    "## Part A (first agent)",
    `Files: a-p${String(n)}.txt`,
    "Implement countWords and the CLI entry point.",
    "",
    "## Part B (second agent)",
    `Files: b-p${String(n)}.txt`,
    "Add edge-case tests, error handling for missing files, and the README.",
    "",
    "## Acceptance-criteria mapping",
    "- AC1: the counter prints the word count (Part A test)",
    "- AC2: a missing file prints an error and exits non-zero (Part B test)",
    "",
    "## Documentation sources",
    "- https://example.org/docs-node-js",
    "",
  ].join("\n");
}

/** The spec-stage reply for a build of `phases` phases whose phase 1 has two parts with Files lines. */
export function specReply(phases: number): string {
  return FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2\n", `=== TOTAL_PHASES ===\n${String(phases)}\n`)
    .replace("## Part A (first agent)\n", "## Contract between parts\nPart A provides what Part B uses; Part A owns it.\n\n## Part A (first agent)\nFiles: a-p1.txt\n")
    .replace("## Part B (second agent)\n", "## Part B (second agent)\nFiles: b-p1.txt\n");
}

function healthyPreflight(): Promise<PreflightSummary> {
  return Promise.resolve({
    node: { found: true, version: "24.15.0", inRange: true },
    git: { found: true, version: "2.54.0", inRange: true },
    providers: ALL_PROVIDERS.map((provider) => ({ provider, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated" as const, problems: [] })),
    ok: true,
    problems: [],
  });
}

class RecordingAdapter implements ProviderAdapter {
  readonly id: ProviderId;
  private readonly real: ProviderAdapter | null;
  private readonly world: FakeBuild;
  constructor(id: ProviderId, real: ProviderAdapter | null, world: FakeBuild) {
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

function ok(): RawInvocationResult {
  return { exitCode: 0, signal: null, stdout: "x".repeat(400), stderr: "", durationMs: 1, timedOut: false };
}

/** The fake builder and reviewer (see the file header). All switches are off by default. */
export class FakeBuild {
  repo = "";
  runId = "";
  readonly calls: TurnRequest[] = [];
  private readonly byPrompt = new Map<string, TurnRequest>();
  private ids = 0;
  private writes = 0;
  /** The reviewer's provider call fails (once per `true`; reset by the scenario). */
  failReviewer = false;
  /** A builder in this part's worktree halts by itself. */
  haltPart: "a" | "b" | null = null;
  /** A builder turn (in a worktree, or in the main folder when `hangWhere` is "main") waits until the run is cancelled. Calls `onHang` once when it starts waiting. */
  hang: "part" | "main-executor" | "reviewer" | null = null;
  onHang: () => void = () => undefined;
  /** Phase after which the sequential reviewer fails (0 = never). */
  failReviewerAtPhase = 0;

  remember(req: TurnRequest): void {
    this.calls.push(req);
    this.byPrompt.set(req.prompt, req);
  }

  readonly sessionIdFn = (format: "uuid" | "opencode"): string => {
    this.ids += 1;
    const d = String(this.ids).padStart(2, "0");
    return format === "uuid" ? `00000000-0000-4000-8000-0000000000${d}` : `ses_${"a".repeat(24)}${d}`;
  };

  readonly runProcessFn = async (opts: Parameters<typeof runProcess>[0]): Promise<RawInvocationResult> => {
    const req = this.byPrompt.get(String(opts.stdin ?? ""));
    if (req === undefined) throw new Error("the fake provider got a turn it did not recognise");
    return this.turn(req);
  };

  private async waitForCancel(): Promise<never> {
    this.onHang();
    // cancellableSleep rejects with RunCancelledError the moment the surrounding cancel scope aborts: the same error a killed provider child surfaces as.
    await cancellableSleep(60_000);
    throw new Error("the hung fake turn was never cancelled");
  }

  private async turn(req: TurnRequest): Promise<RawInvocationResult> {
    const dir = req.repoDir;
    const head = git(dir, "rev-parse", "HEAD");
    const base: FileRef[] = [];
    for (const path of [req.babyPrdPath, req.contextPath, req.specRef.path]) base.push({ path, sha256: sha256String((await blobContentAt(dir, head, path)) ?? "") });
    const p = String(req.phase);
    if (req.archetype === "reviewer") {
      if (this.failReviewer || this.failReviewerAtPhase === req.phase) return { exitCode: 1, signal: null, stdout: "", stderr: "the fake reviewer failed", durationMs: 1, timedOut: false };
      if (this.hang === "reviewer") await this.waitForCancel();
      const expected = req.expectedArtifactPath as string;
      this.writes += 1;
      const content = /PHASE_\d+_SPEC\.md$/.test(expected) ? phaseSpec(req.phase + 1) : `done ${p} turn ${String(req.turnIndex)} ${this.runId} write ${String(this.writes)}\n`;
      await this.commit(dir, expected, content, `review turn ${String(req.turnIndex)}`);
      const next = { path: expected, sha256: await sha256File(join(dir, expected)) };
      await this.record(req, [...base, ...(await this.phaseWrites(req.phase))], [next], head);
      return ok();
    }
    const inWorktree = dir !== this.repo;
    const m = /p\d+-([a-d])$/.exec(dir);
    const letter = inWorktree ? (m?.[1] ?? "a") : req.provider === "codex-cli" ? "a" : "b";
    const file = `${letter}-p${p}.txt`;
    if (inWorktree && this.haltPart === letter) {
      await this.halted(req, head, base);
      return ok();
    }
    if ((inWorktree && this.hang === "part" && letter === "b") || (!inWorktree && this.hang === "main-executor")) await this.waitForCancel();
    const read: FileRef[] = [];
    for (const rel of [`a-p${p}.txt`, `b-p${p}.txt`]) if (existsSync(join(dir, rel))) read.push({ path: rel, sha256: await sha256File(join(dir, rel)) });
    this.writes += 1;
    const written = await this.commit(dir, file, `${letter} ${req.provider} ${String(req.turnIndex)} ${this.runId} write ${String(this.writes)}\n`, `turn ${String(req.turnIndex)}`);
    await this.record(req, [...base, ...read], [written], head);
    return ok();
  }

  private async halted(req: TurnRequest, head: string, read: readonly FileRef[]): Promise<void> {
    const rec: HandoffRecord = {
      schema_version: 1,
      run_id: req.runId,
      phase: req.phase,
      turn_index: req.turnIndex,
      role: "executor",
      provider: req.provider,
      model_tier: "high-volume-low-effort",
      started_at: "2026-12-01T10:00:00Z",
      completed_at: "2026-12-01T10:05:00Z",
      repo: { branch: git(req.repoDir, "rev-parse", "--abbrev-ref", "HEAD"), head_before: head, head_after: head, commits: [] },
      spec_ref: { path: req.specRef.path, sha256: req.specRef.sha256 },
      artifacts_read: [...read],
      artifacts_written: [],
      status: "halted",
      work_done: "the fake builder stopped for the test",
      next_steps: [],
      open_questions: [],
      halt: { code: "TEST_HALT", message: "the fake builder halted for the test" },
    };
    await writeHandoffRecord(handoffPath(req.repoDir, req.runId, req.phase, req.turnIndex, req.archetype, req.provider), rec);
  }

  private async commit(dir: string, rel: string, content: string, message: string): Promise<FileRef> {
    await mkdir(join(dir, rel, ".."), { recursive: true });
    await writeFile(join(dir, rel), content, "utf8");
    git(dir, "add", "--", rel);
    git(dir, "commit", "-q", "-m", message);
    return { path: rel, sha256: await sha256File(join(dir, rel)) };
  }

  private async phaseWrites(phase: number): Promise<FileRef[]> {
    try {
      const combine = JSON.parse(await readFile(combinePath(this.repo, this.runId, phase), "utf8")) as HandoffRecord;
      return [...combine.artifacts_written];
    } catch {
      const out: FileRef[] = [];
      for (const rel of [`a-p${String(phase)}.txt`, `b-p${String(phase)}.txt`]) if (existsSync(join(this.repo, rel))) out.push({ path: rel, sha256: await sha256File(join(this.repo, rel)) });
      return out;
    }
  }

  private async record(req: TurnRequest, read: readonly FileRef[], written: readonly FileRef[], headBefore: string): Promise<void> {
    const after = git(req.repoDir, "rev-parse", "HEAD");
    const rec: HandoffRecord = {
      schema_version: 1,
      run_id: req.runId,
      phase: req.phase,
      turn_index: req.turnIndex,
      role: req.archetype as "executor" | "reviewer",
      provider: req.provider,
      model_tier: "high-volume-low-effort",
      started_at: "2026-12-01T10:00:00Z",
      completed_at: "2026-12-01T10:05:00Z",
      repo: { branch: git(req.repoDir, "rev-parse", "--abbrev-ref", "HEAD"), head_before: headBefore, head_after: after, commits: after === headBefore ? [] : [after] },
      spec_ref: { path: req.specRef.path, sha256: req.specRef.sha256 },
      artifacts_read: [...read],
      artifacts_written: [...written],
      status: "completed",
      work_done: "did work",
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
      monitorOverride: { stallMs: 1_500, pollMs: 100, ceilingMs: 20_000 },
    });
}

/** Events go to the real file (resume reads `.osa/runs/<id>/events.jsonl`: seats and finished phases come from it) AND to memory for the scenario to inspect. */
export class TeeEventSink extends MemoryEventSink {
  private readonly file: FileEventSink;
  constructor(repoDir: string, runId: string) {
    super(runId);
    this.file = new FileEventSink(repoDir, runId);
  }
  override async emit(event: OsaEventName, data: Readonly<Record<string, unknown>> = {}): Promise<void> {
    await super.emit(event, data);
    await this.file.emit(event, data);
  }
}

export async function fakeSuite(exit = 0): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "kreview-suite-"));
  const script = join(dir, "suite.cjs");
  // The suite fails with `exit` until a file named "fixed" appears beside it: a fix that does not change the approved command.
  await writeFile(script, `process.exit(require("node:fs").existsSync(require("node:path").join(__dirname, "fixed")) ? 0 : ${String(exit)});\n`, "utf8");
  return [process.execPath, script];
}

/** Makes a failing {@link fakeSuite} pass from now on (the command itself is unchanged). */
export async function fixSuite(argv: readonly string[]): Promise<void> {
  await writeFile(join(argv[1] as string, "..", "fixed"), "", "utf8");
}

export function yesGate(): GateIO {
  return { show: () => undefined, confirm: () => Promise.resolve(true) };
}

/** A session = one target repository and one run id, across a first run and any carry-on. */
export interface Session {
  readonly repo: string;
  readonly runId: string;
  readonly world: FakeBuild;
  readonly worktreeRoot: string;
  readonly suite: string[];
  readonly gateHome: string;
  /** Every text call (purpose, provider, prompt) of every run in this session. */
  readonly textLog: { purpose: string; provider: string; prompt: string }[];
}

let sessionCount = 0;

export async function newSession(repo?: string): Promise<Session> {
  sessionCount += 1;
  const theRepo = repo ?? (await tempGitRepo("kreview-"));
  const runId = `efefefef-efef-4fef-8fef-${String(sessionCount).padStart(12, "0")}`;
  const world = new FakeBuild();
  world.repo = theRepo;
  world.runId = runId;
  const gateHome = await mkdtemp(join(tmpdir(), "kreview-gate-"));
  process.env["OSA_PARALLEL_GATE"] = join(gateHome, "parallel-gate.json");
  await writeParallelGate(join(gateHome, "parallel-gate.json"), { schema_version: 1, passed_at: "2026-12-01T10:00:00.000Z", osa_build_hash: GATE_HASH, runs_passed: 3, runs_total: 3, resume_checked: true });
  return { repo: theRepo, runId, world, worktreeRoot: join(await mkdtemp(join(tmpdir(), "kreview-wt-")), "parts"), suite: await fakeSuite(), gateHome, textLog: [] };
}

export interface RunOptions {
  /** Deep-merged over the base config (see `baseConfig`). */
  readonly config?: Record<string, unknown>;
  readonly phases?: number;
  readonly command?: Partial<OsaCommandOptions>;
  readonly light?: boolean;
  /** The pre-mortem agent's reply (JSON text). Default: no hypotheses. */
  readonly premortemReply?: string | ((n: number) => string);
  /** Extra per-purpose replies for text calls (wins over the fake model). */
  readonly replies?: (purpose: string, req: TextRequest) => string | null;
  readonly deps?: Partial<OsaDeps>;
}

function merge(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const cur = out[k];
    out[k] = v !== null && typeof v === "object" && !Array.isArray(v) && cur !== null && typeof cur === "object" && !Array.isArray(cur) ? merge(cur as Record<string, unknown>, v as Record<string, unknown>) : v;
  }
  return out;
}

/** The base config of every combination: the two fake providers, global memory off (it would write to the real home folder), everything else at its DEFAULT. */
export function baseConfig(s: Session, over: Record<string, unknown> = {}): OsaConfig {
  return OsaConfig.parse(
    merge(
      {
        providers: { pair: ["codex-cli", "claude-code"] },
        memory: { global: { capture: false, reuse: { enabled: false } } },
        build: { parallel: { worktreeRoot: s.worktreeRoot } },
        tests: { command: s.suite },
      },
      over,
    ),
  );
}

export interface RunResult {
  readonly report: OsaRunReport | null;
  readonly thrown: unknown;
  readonly events: MemoryEventSink;
}

export async function run(s: Session, o: RunOptions = {}): Promise<RunResult> {
  const events = new TeeEventSink(s.repo, s.runId);
  const prd = samplePrd({ risky: false });
  const lightAssessment = { level: "light", smallSize: true, easyToReverse: true, riskyAreas: [], declaredPaths: ["**/*.txt", "**/*.md"], reason: "small text change" };
  const model = fakeModel({ prd: o.light === true ? ({ ...prd, assumptions: [], processAssessment: lightAssessment } as unknown as BabyPrd) : prd, ...(o.light === true ? {} : { spec: specReply(o.phases ?? 1) }) });
  let premortemN = 0;
  const textCall: TextCall = (provider, req, purpose) => {
    s.textLog.push({ purpose, provider, prompt: req.prompt });
    const scripted = o.replies?.(purpose, req) ?? null;
    if (scripted !== null) return Promise.resolve({ provider, outcome: { ok: true, text: scripted, failure: null }, durationMs: 1 });
    // The spec swarm (on whenever providers.pool is set): the fidelity critic and the final writer, answered as src/osa/spec-swarm-pipeline.test.ts does.
    if (purpose === "fidelity") return Promise.resolve({ provider, outcome: { ok: true, text: JSON.stringify({ findings: [] }), failure: null }, durationMs: 1 });
    if (purpose === "spec-merge") {
      const merged = ["=== ARCHITECTURE_DECISION ===", "Chosen: planned", "Why: The planned architecture is simpler and meets every criterion.", "=== FIDELITY_DISPOSITIONS ===", specReply(o.phases ?? 1)].join("\n");
      return Promise.resolve({ provider, outcome: { ok: true, text: merged, failure: null }, durationMs: 1 });
    }
    if (purpose === "premortem") {
      premortemN += 1;
      const reply = typeof o.premortemReply === "function" ? o.premortemReply(premortemN) : (o.premortemReply ?? JSON.stringify({ hypotheses: [], rechecks: [] }));
      return Promise.resolve({ provider, outcome: { ok: true, text: reply, failure: null }, durationMs: 1 });
    }
    return model.call(provider, req, purpose);
  };
  const deps: OsaDeps = {
    events,
    interactive: true,
    runId: s.runId,
    buildStamp: STAMP,
    config: baseConfig(s, o.config ?? {}),
    textCall,
    sandboxFactory: async () => ({ dir: await mkdtemp(join(tmpdir(), "kreview-sandbox-")), cleanup: () => Promise.resolve() }),
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
    drive: { runDispatchFn: s.world.dispatchFn as never, runProcessFn: s.world.runProcessFn, adapters: s.world.adapters() as never, preflightFn: healthyPreflight },
    gateIo: yesGate(),
    planOut: { write: () => undefined },
    ...(o.deps ?? {}),
  };
  const command: OsaCommandOptions = { prompt: "make a word counter", files: [], repoDir: s.repo, yes: false, json: false, ...(o.light === true ? { level: "light" as const } : {}), ...(o.command ?? {}) };
  try {
    return { report: await runOsaCommand(command, deps), thrown: null, events };
  } catch (err) {
    return { report: null, thrown: err, events };
  }
}

export const RESUME: Partial<OsaCommandOptions> = { yes: true, build: true, fromDraft: true, fromSpec: true, resumeBuild: true };

export function eventNames(r: RunResult): string[] {
  return r.events.events.map((e) => e.event);
}

export function count(r: RunResult, name: string): number {
  return r.events.events.filter((e) => e.event === name).length;
}

export function turnsOf(s: Session, from = 0): string[] {
  return s.world.calls.slice(from).map((c) => `p${String(c.phase)} ${c.repoDir === s.repo ? "main" : c.repoDir.slice(-4)} ${c.archetype} ${c.provider}`);
}

export function describe(r: RunResult): string {
  if (r.thrown !== null) return `THREW ${r.thrown instanceof Error ? `${r.thrown.name}: ${r.thrown.message.slice(0, 200)}` : String(r.thrown)}`;
  const rep = r.report as OsaRunReport;
  return `${rep.ok ? "ok" : "NOT ok"} exit=${String(rep.exit_code)} stage=${rep.stage}${rep.problems.length > 0 ? ` problems=${JSON.stringify(rep.problems).slice(0, 300)}` : ""}`;
}
