// SW5 step 10 through the real pipeline: `build.parallel.enabled` decides each phase. The gate record lives in the user's OSA folder, here a temporary
// one set through OSA_PARALLEL_GATE (the real home is never touched). With the gate absent, invalid, built by another OSA build, short of three runs, or
// without a checked resume, the build names the reason in one warning (and no phase is built in parts), and no worktree registry or parts.json is
// written. With the gate passed and a spec that declares its parts' files, a two-part phase is built in parts, combined, reviewed, and ends with the
// same files as a sequential build of the same spec; step 14 reads what the phase changed from the combine record. The gate is read once per run.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeAdapter } from "../adapters/claude-code.ts";
import { runDispatch } from "../dispatch/run-loop.ts";
import type { RunDispatchDeps } from "../dispatch/run-loop.ts";
import { partsIndexPath, worktreeRegistryPath, combinePath, handoffPath } from "../util/paths.ts";
import { upsertPart } from "../dispatch/parts-index.ts";
import { InternalError } from "../domain/errors.ts";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import type { BabyPrd } from "../domain/intake.ts";
import { writeHandoffRecord } from "../domain/relay.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import type { BuildStamp } from "../verify/build-stamp.ts";
import type { ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../domain/run.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import type { TextCall } from "../ports/text-provider.ts";
import { MinIntervalLimiter } from "../research/net/http.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { runProcess } from "../util/exec.ts";
import { sha256File, sha256String } from "../util/hash.ts";
import { blobContentAt } from "../verify/git.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import { FAKE_LIGHT_SPEC_REPLY, FAKE_SPEC_REPLY, fakeModel, researchFetch, samplePrd, tempGitRepo } from "./fixtures.test.ts";
import { MemoryEventSink } from "./events.ts";
import type { GateIO } from "./lock.ts";
import { writeParallelGate } from "./parallel-gate.ts";
import type { ParallelGate } from "./parallel-gate.ts";
import { phaseStartedSequentially, runOsaCommand } from "./pipeline.ts";
import type { OsaCommandOptions, OsaDeps, OsaRunReport } from "./pipeline.ts";
import { TurnLedgerEntry, upsertTurnLedgerEntry, writeDurably } from "../dispatch/turn-ledger.ts";
import type { TurnResumeStart } from "../dispatch/turn-resume.ts";
import { buildTurnsPath, combineReviewPath } from "../util/paths.ts";

const RUN_ID = "efefefef-efef-4fef-8fef-efefefefefef";
const ALL_PROVIDERS: readonly ProviderId[] = ["claude-code", "codex-cli", "antigravity-cli", "opencode-cli", "copilot-cli"];
const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const E2E_TEST_MS = 360_000;
/** The build this test process pretends to be: its stamp's hash is what a passed gate must carry. */
const GATE_HASH = "e".repeat(64);
const STAMP: BuildStamp = { schema_version: 1, source_hash: GATE_HASH, built_at: "2026-12-01T09:00:00.000Z", file_count: 200 };
/**
 * Every warning that talks about parallel parts or sequential building, whatever its words (the tests count all of them, not one prefix). The
 * path-length notice on a long worktree root names the build.parallel setting but is not about parallel building; it appears on CI, where
 * temporary folders are long.
 */
const PARALLEL_LINE = /^(?!The worktree root is )(?=[\s\S]*(?:parallel|sequential|one part at a time|one part after the other))/i;

let gateHome = "";
let savedGateEnv: string | undefined;

before(async () => {
  gateHome = await mkdtemp(join(tmpdir(), "osa-pp-gate-"));
  savedGateEnv = process.env["OSA_PARALLEL_GATE"];
  process.env["OSA_PARALLEL_GATE"] = join(gateHome, "parallel-gate.json");
});

after(async () => {
  if (savedGateEnv === undefined) delete process.env["OSA_PARALLEL_GATE"];
  else process.env["OSA_PARALLEL_GATE"] = savedGateEnv;
  await rm(gateHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

function gatePath(): string {
  return join(gateHome, "parallel-gate.json");
}

/** Sets the gate record of this test: a record, a text as found on disk, or nothing (the record is removed). */
async function setGate(record: ParallelGate | null, text: string | null = null): Promise<void> {
  await rm(gatePath(), { force: true });
  if (text !== null) await writeFile(gatePath(), text, "utf8");
  else if (record !== null) await writeParallelGate(gatePath(), record);
}
/** The one-phase spec with a `Files:` line for each part: each part writes its own root file, the parts are disjoint. */
const TWO_PARTS_ONE_PHASE = FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2\n", "=== TOTAL_PHASES ===\n1\n")
  .replace("## Part A (first agent)\n", "## Contract between parts\nPart A provides what Part B uses; Part A owns it.\n\n## Part A (first agent)\nFiles: a-p1.txt\n")
  .replace("## Part B (second agent)\n", "## Part B (second agent)\nFiles: b-p1.txt\n");

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...GIT_ENV } }).trim();
}

function configWith(enabled: boolean, tests: Record<string, unknown>, worktreeRoot?: string, secondPass?: string, premortem: Record<string, unknown> = { mode: "off" }, application = false): OsaConfig {
  return OsaConfig.parse({
    providers: { pair: ["codex-cli", "claude-code"] },
    agents: { application },
    memory: { global: { capture: false, reuse: { enabled: false } } },
    build: { parallel: { enabled, ...(worktreeRoot !== undefined ? { worktreeRoot } : {}), ...(secondPass !== undefined ? { secondPass } : {}) } },
    // These tests were written before the pre-mortem existed and count warnings and turns; the pre-mortem's own cases are asked for with `options.premortem`.
    premortem,
    tests,
  });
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

/** An adapter whose turns are recorded by their prompt, so concurrent turns (the parts) each find their own request. */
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

/**
 * The fake builder and reviewer. An executor turn in a part's worktree commits that part's declared file (`a-p1.txt` for Part A, `b-p1.txt` for
 * Part B). In the main repository an executor writes the same two files (codex: a, claude: b), so a sequential build ends with the same files. The
 * reviewer commits BUILD_COMPLETE.md and reads what the phase wrote: the combine record's files, or the two files of a sequential build.
 */
class FakeBuild {
  repo = "";
  readonly calls: TurnRequest[] = [];
  /** When each turn started and ended, in the order it happened: `start <part or main> <role>` / `end ...`. */
  readonly order: string[] = [];
  private readonly byPrompt = new Map<string, TurnRequest>();
  private ids = 0;
  /** Stops of a build, all off by default: the reviewer's provider call fails; a builder in this part's worktree halts; a builder also dirties the main folder. */
  failReviewer = false;
  haltPart: "a" | "b" | null = null;
  files = { a: "a-p1.txt", b: "b-p1.txt" };
  strayFile: string | null = null;
  /** Each builder also writes this file, counted from its working folder: one beside a project in a subfolder. */
  besideFile: string | null = null;
  /** The builders commit without naming their files, against what they are told in a subfolder. */
  commitsEverything = false;
  /** The first builder turn in this part's worktree ends "blocked", with nothing committed. */
  blockPart: "a" | "b" | null = null;
  /** When set, each part's first turn waits until both have started; the times they started are kept. */
  barrier = false;
  readonly partStarts = new Map<string, number>();
  private bothStarted: () => void = () => undefined;
  private readonly started = new Promise<void>((resolve) => {
    this.bothStarted = resolve;
  });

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
    const who = `${req.repoDir === this.repo ? "main" : req.repoDir.slice(-4)} ${req.archetype}`;
    this.order.push(`start ${who}`);
    const result = await this.turn(req);
    this.order.push(`end ${who}`);
    return result;
  };

  private async turn(req: TurnRequest): Promise<RawInvocationResult> {
    const dir = req.repoDir;
    const head = git(dir, "rev-parse", "HEAD");
    const base: FileRef[] = [];
    for (const path of [req.babyPrdPath, req.contextPath, req.specRef.path]) base.push({ path, sha256: sha256String((await blobContentAt(dir, head, path)) ?? "") });
    if (req.archetype === "reviewer" && this.failReviewer) return { exitCode: 1, signal: null, stdout: "", stderr: "the fake reviewer failed", durationMs: 1, timedOut: false };
    if (req.archetype === "reviewer") {
      const expected = req.expectedArtifactPath as string;
      await this.commit(dir, expected, `done ${String(req.phase)} turn ${String(req.turnIndex)}\n`, `review turn ${String(req.turnIndex)}`);
      const next = { path: expected, sha256: await sha256File(join(dir, expected)) };
      await this.record(req, [...base, ...(await this.phaseWrites())], [next], head);
      return ok();
    }
    const inWorktree = dir !== this.repo;
    const letter = inWorktree ? (/p1-b(?![^/\\])/.test(dir) ? "b" : "a") : req.provider === "codex-cli" ? "a" : "b";
    const file = this.files[letter];
    if (inWorktree && this.haltPart === letter) {
      await this.halted(req, head, base);
      return ok();
    }
    if (inWorktree && this.strayFile !== null) await writeFile(join(this.repo, this.strayFile), "stray\n", "utf8");
    if (this.besideFile !== null) await writeFile(join(dir, this.besideFile), "by a builder\n", "utf8");
    if (inWorktree && this.barrier && !this.partStarts.has(letter)) {
      this.partStarts.set(letter, Date.now());
      if (this.partStarts.size === 2) this.bothStarted();
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("the other part's turn never started")), 10_000);
      });
      await Promise.race([this.started, timedOut]).finally(() => clearTimeout(timer));
    }
    if (inWorktree && this.blockPart === letter) {
      this.blockPart = null;
      await this.halted(req, head, base, "blocked");
      return ok();
    }
    const read: FileRef[] = [];
    for (const rel of [this.files.a, this.files.b]) {
      if (existsSync(join(dir, rel))) read.push({ path: rel, sha256: await sha256File(join(dir, rel)) });
    }
    const written = await this.commit(dir, file, `${letter} ${req.provider}\n`, `turn ${String(req.turnIndex)}`);
    await this.record(req, [...base, ...read], [written], head);
    return ok();
  }

  /** The hand-over record of a builder that stops by itself: halted, with nothing committed. */
  private async halted(req: TurnRequest, head: string, read: readonly FileRef[], status: "halted" | "blocked" = "halted"): Promise<void> {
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
      status,
      work_done: "the fake builder stopped for the test",
      next_steps: [],
      open_questions: [],
      halt: status === "halted" ? { code: "TEST_HALT", message: "the fake builder halted for the test" } : null,
    };
    await writeHandoffRecord(handoffPath(req.repoDir, req.runId, req.phase, req.turnIndex, req.archetype, req.provider), rec);
  }

  private async commit(dir: string, rel: string, content: string, message: string): Promise<FileRef> {
    await mkdir(join(dir, rel, ".."), { recursive: true });
    await writeFile(join(dir, rel), content, "utf8");
    git(dir, "add", "--", rel);
    // As a turn is told to: in a subfolder a commit without the path would take in what the person has staged elsewhere.
    git(dir, "commit", "-q", "-m", message, ...(this.commitsEverything ? [] : ["--", rel]));
    return { path: rel, sha256: await sha256File(join(dir, rel)) };
  }

  /** What the phase wrote: the combine record's files when the phase was built in parts, else the two files of a sequential build. */
  private async phaseWrites(): Promise<FileRef[]> {
    try {
      const combine = JSON.parse(await readFile(combinePath(this.repo, RUN_ID, 1), "utf8")) as HandoffRecord;
      return [...combine.artifacts_written];
    } catch {
      const out: FileRef[] = [];
      // A phase with one builder turn writes one of the two files only.
      for (const rel of [this.files.a, this.files.b]) if (existsSync(join(this.repo, rel))) out.push({ path: rel, sha256: await sha256File(join(this.repo, rel)) });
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

  readonly dispatchFn = (rc: RunConfig, d?: RunDispatchDeps) =>
    runDispatch(rc, {
      ...(d ?? {}),
      adapters: { "codex-cli": new RecordingAdapter("codex-cli", null, this), "claude-code": new RecordingAdapter("claude-code", new ClaudeCodeAdapter(), this) },
      preflightFn: healthyPreflight,
      sessionIdFn: this.sessionIdFn,
      monitorOverride: { stallMs: 1_500, pollMs: 100, ceilingMs: 20_000 },
    });
}

function ok(): RawInvocationResult {
  return { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
}

async function fakeSuite(): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "osa-pp-suite-"));
  const script = join(dir, "suite.cjs");
  await writeFile(script, 'console.log("# pass 1");\n', "utf8");
  return [process.execPath, script];
}

function gate(): GateIO {
  return { show: () => undefined, confirm: () => Promise.resolve(true) };
}

function passedGate(over: Partial<ParallelGate> = {}): ParallelGate {
  return { schema_version: 1, passed_at: "2026-12-01T10:00:00.000Z", osa_build_hash: GATE_HASH, runs_passed: 3, runs_total: 3, resume_checked: true, ...over };
}

interface Built {
  readonly repo: string;
  readonly report: OsaRunReport;
  readonly events: MemoryEventSink;
  readonly world: FakeBuild;
  /** The text calls (intake, research, spec and so on) the run made. */
  readonly model: ReturnType<typeof fakeModel>;
  /** The pre-mortem agent's calls (provider and prompt), when `options.premortem` was given. */
  readonly premortemCalls: { readonly provider: string; readonly prompt: string }[];
}

interface BuildOptions {
  readonly level?: "light";
  /** A gate record written into the project's own `.osa/` folder, as an agent could write it: it must have no effect. */
  readonly projectGateText?: string;
  readonly secondPass?: "never" | "when-blocked" | "always";
  readonly setup?: (world: FakeBuild) => void;
  /** The folder of the project inside a larger repository. Default: the project is the whole repository. */
  readonly subfolder?: string;
  /** The names of the two files the builders write. Default: `a-p1.txt` and `b-p1.txt`. */
  readonly files?: { readonly a: string; readonly b: string };
  /** Switches the pre-mortem on with this config and a scripted agent that always sends `reply`. */
  readonly premortem?: { readonly config: Record<string, unknown>; readonly reply: string };
}

async function buildWith(spec: string, enabled: boolean, gateRecord: ParallelGate | null, gateText: string | null = null, options: BuildOptions = {}): Promise<Built> {
  const top = await tempGitRepo();
  const repo = options.subfolder === undefined ? top : join(top, options.subfolder);
  if (repo !== top) {
    await mkdir(repo);
    await writeFile(join(repo, "README.md"), "# the project\n", "utf8");
    git(top, "add", "-A");
    await mkdir(join(top, "other"));
    for (const name of ["changed", "staged"]) await writeFile(join(top, "other", name), "committed\n", "utf8");
    git(top, "add", "-A");
    git(top, "commit", "-q", "-m", "a project in a subfolder");
    for (const name of ["changed", "staged", "private"]) await writeFile(join(top, "other", name), `the person's ${name} work\n`, "utf8");
    git(top, "add", "other/staged");
  }
  const suite = await fakeSuite();
  const world = new FakeBuild();
  world.repo = repo;
  if (options.files !== undefined) world.files = options.files;
  options.setup?.(world);
  await setGate(gateRecord, gateText);
  if (options.projectGateText !== undefined) {
    await mkdir(join(repo, ".osa"), { recursive: true });
    await writeFile(join(repo, ".osa", "parallel-gate.json"), options.projectGateText, "utf8");
  }
  const events = new MemoryEventSink(RUN_ID);
  const prd = samplePrd({ risky: false });
  // A light run is accepted only for paths its intake declared.
  const light = { level: "light", smallSize: true, easyToReverse: true, riskyAreas: [], declaredPaths: ["**/*.txt", "**/*.md"], reason: "small text change" };
  const model = fakeModel({ prd: options.level === "light" ? ({ ...prd, assumptions: [], processAssessment: light } as unknown as BabyPrd) : prd, spec });
  const worktreeRoot = join(await mkdtemp(join(tmpdir(), "osa-pp-wt-")), "parts");
  const premortemCalls: { provider: string; prompt: string }[] = [];
  const premortemCall: TextCall = (provider, req, purpose) => {
    if (purpose !== "premortem") return model.call(provider, req, purpose);
    premortemCalls.push({ provider, prompt: req.prompt });
    return Promise.resolve({ provider, outcome: { ok: true, text: options.premortem?.reply ?? "{}", failure: null }, durationMs: 1 });
  };
  const deps: OsaDeps = {
    events,
    interactive: true,
    runId: RUN_ID,
    buildStamp: STAMP,
    config: configWith(enabled, { command: suite }, worktreeRoot, options.secondPass, options.premortem?.config, options.subfolder !== undefined),
    textCall: options.premortem === undefined ? model.call : premortemCall,
    ...(options.premortem === undefined ? {} : { sandboxFactory: async () => ({ dir: await mkdtemp(join(tmpdir(), "osa-pp-sandbox-")), cleanup: () => Promise.resolve() }) }),
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
    drive: {
      runDispatchFn: world.dispatchFn as never,
      runProcessFn: world.runProcessFn,
      adapters: { "codex-cli": new RecordingAdapter("codex-cli", null, world), "claude-code": new RecordingAdapter("claude-code", new ClaudeCodeAdapter(), world) } as never,
      preflightFn: healthyPreflight,
    },
    gateIo: gate(),
  };
  const commandOptions: OsaCommandOptions = { prompt: "make a word counter", files: [], repoDir: repo, yes: false, json: false, ...(options.level !== undefined ? { level: options.level } : {}) };
  const report = await runOsaCommand(commandOptions, deps);
  return { repo, report, events, world, model, premortemCalls };
}

/** A build with a fake dispatch that writes the next spec, as parallel-fallback-pipeline.test.ts does: no provider, no parts. */
function fakeDispatch(repoDir: string): NonNullable<OsaDeps["drive"]> {
  return {
    runDispatchFn: (async (rc: { spec_path: string; phase: number; is_final_phase: boolean }) => {
      const dir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
      await mkdir(`${repoDir}/${dir}`, { recursive: true });
      await writeFile(rc.is_final_phase ? `${repoDir}/BUILD_COMPLETE.md` : `${repoDir}/${dir}PHASE_${String(rc.phase + 1)}_SPEC.md`, "x\n", "utf8");
      return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
    }) as never,
  };
}

async function gatedRun(gateRecord: ParallelGate | null, gateText: string | null = null, before?: (repo: string) => Promise<void>): Promise<{ report: OsaRunReport; repo: string; events: MemoryEventSink }> {
  const repo = await tempGitRepo();
  await before?.(repo);
  await setGate(gateRecord, gateText);
  const events = new MemoryEventSink(RUN_ID);
  const model = fakeModel({ prd: samplePrd({ risky: false }) });
  const report = await runOsaCommand(
    { prompt: "make a word counter", files: [], repoDir: repo, yes: true, json: false, build: true },
    {
      events,
      io: { show: () => undefined, choose: () => Promise.resolve("cancel" as const), edit: () => Promise.resolve() },
      interactive: false,
      runId: RUN_ID,
      buildStamp: STAMP,
      config: configWith(true, {}),
      textCall: model.call,
      research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
      trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
      drive: fakeDispatch(repo),
    },
  );
  return { report, repo, events };
}

for (const [label, gateRecord, gateText, reason] of [
  ["the gate record is absent", null, null, "the parallel-parts gate has not been passed"],
  ["the gate record is invalid", null, "{ not json", "the parallel-parts gate record is not valid (it is not valid JSON)"],
  ["the gate was passed by another OSA build", passedGate({ osa_build_hash: "d".repeat(64) }), null, "the parallel-parts gate was passed by a different KStack build"],
  ["the gate passed fewer than three runs", passedGate({ runs_passed: 2, runs_total: 2 }), null, "the parallel-parts gate recorded 2 run(s); at least 3 are needed"],
  ["the gate did not check a resume", passedGate({ resume_checked: false }), null, "the parallel-parts gate did not check resuming a stopped part"],
] as const) {
  test(`parallel parts enabled, but ${label}: the phase is built one part at a time, with one warning naming the reason, and nothing parallel is written`, async () => {
    const run = await gatedRun(gateRecord, gateText);
    assert.equal(run.report.ok, true, JSON.stringify(run.report.problems));
    const warnings = run.report.warnings.filter((w) => PARALLEL_LINE.test(w));
    assert.equal(warnings.length, 1, JSON.stringify(run.report.warnings));
    assert.ok(warnings[0]?.includes(reason), String(warnings[0]));
    const decided = run.events.events.filter((e) => e.event === "parallel_decided");
    assert.ok(decided.length >= 1);
    assert.ok(decided.every((e) => e.data["parallel"] === false));
    // The chat says it while the phase is built.
    assert.match(String(decided[0]?.data["to_person"]), /^Phase \d+ is built one part after the other, not two parts at the same time/);
    const said = String(decided[0]?.data["to_person"]);
    assert.ok(said.includes(reason.replace("the parallel-parts gate record", "the record of the safety check for two builders").replace("the parallel-parts gate", "the safety check for two builders")), said);
    assert.doesNotMatch(said, /parallel-parts|gate/, "no word of KStack's own code");
    assert.equal(existsSync(worktreeRegistryPath(run.repo, RUN_ID)), false, "no worktree registry");
    assert.equal(existsSync(partsIndexPath(run.repo, RUN_ID)), false, "no parts.json");
  });
}

test("a phase that two builders began, and two builders are not allowed any more: the build stops, and the chat does not say that it is built one part after the other", async () => {
  const part = { phase: 1, part: "A" as const, name: "p1-a", phase_run_id: "11111111-1111-4111-8111-111111111111", state: "pending" as const, updated_at: "2026-12-01T10:00:00.000Z" };
  const run = await gatedRun(null, null, (repo) => upsertPart(repo, RUN_ID, part).then(() => undefined));
  assert.equal(run.report.ok, false);
  assert.match(run.report.problems.join("\n"), /was built in parts, so it cannot go on one part at a time/);
  const decided = run.events.events.filter((e) => e.event === "parallel_decided");
  assert.equal(decided.length, 1);
  assert.equal(decided[0]?.data["to_person"], undefined);
});

test("parallel parts enabled with a passed gate, but a spec without Files lines: the phase is built one part at a time, with the reason", async () => {
  const run = await buildWith(FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2\n", "=== TOTAL_PHASES ===\n1\n"), true, passedGate());
  assert.equal(run.report.ok, true, JSON.stringify(run.report.problems));
  const warnings = run.report.warnings.filter((w) => PARALLEL_LINE.test(w));
  assert.equal(warnings.length, 1, JSON.stringify(run.report.warnings));
  assert.match(warnings[0] ?? "", /Part A has no 'Files:' line/);
  assert.equal(warnings[0]?.replace(/^phase \d+: /, ""), run.events.events.find((e) => e.event === "parallel_decided")?.data["to_person"], "the end of the run says it in the same words as the chat did");
  assert.equal(existsSync(partsIndexPath(run.repo, RUN_ID)), false);
  assert.equal(run.world.calls.some((c) => c.repoDir !== run.repo), false, "no turn ran in a part worktree");
});

test(
  "a two-part phase with the gate passed is built in parts, combined and reviewed, ends with the same files as a sequential build, and step 14 reads the combine record",
  { timeout: E2E_TEST_MS },
  async () => {
    const parallel = await buildWith(TWO_PARTS_ONE_PHASE, true, passedGate());
    assert.equal(parallel.report.ok, true, JSON.stringify(parallel.report.problems));
    assert.equal(parallel.report.warnings.some((w) => PARALLEL_LINE.test(w)), false, `no parallel or sequential warning when the phase is built in parts: ${JSON.stringify(parallel.report.warnings)}`);
    assert.equal(JSON.stringify(parallel.report).includes("not available"), false, "no line says parallel parts are unavailable when they are in use");

    const decided = parallel.events.events.filter((e) => e.event === "parallel_decided");
    assert.deepEqual(decided.map((e) => e.data["parallel"]), [true]);
    assert.deepEqual(parallel.events.names().filter((n) => ["parts_started", "parts_finished", "combine_done", "combined_review_done"].includes(n)), ["parts_started", "parts_finished", "combine_done", "combined_review_done"]);
    assert.ok(parallel.world.calls.some((c) => c.repoDir !== parallel.repo), "the parts ran in their worktrees");
    assert.equal(existsSync(combinePath(parallel.repo, RUN_ID, 1)), true, "the combine record is stored");

    const handoff = await readFile(join(parallel.repo, "runs", RUN_ID, "step14", "phase-1-handoff.md"), "utf8");
    const changed = handoff.slice(handoff.indexOf("## Files changed"));
    assert.match(changed, /^- a-p1\.txt$/m, "step 14 lists what the phase changed, from the combine base");
    assert.match(changed, /^- b-p1\.txt$/m);

    const sequential = await buildWith(TWO_PARTS_ONE_PHASE, false, null);
    assert.equal(sequential.report.ok, true, JSON.stringify(sequential.report.problems));
    const files = (repo: string): string[] => git(repo, "ls-files").split("\n").filter((f) => !f.startsWith("runs/") && f !== "README.md").sort();
    assert.deepEqual(files(parallel.repo), files(sequential.repo), "the parallel build leaves the same files as a sequential build of the same spec");
    assert.ok(existsSync(join(parallel.repo, "runs", RUN_ID, "BUILD_COMPLETE.md")), "the marker is kept with the run's files");
  },
);

for (const parts of [false, true]) {
  test(`a project in a subfolder of a larger repository is built to the end, ${parts ? "in parts" : "by one builder at a time"}, with spaces and non-English letters in the names`, { timeout: E2E_TEST_MS }, async () => {
    const files = { a: "zähler ä.txt", b: "données/été 数.txt" };
    const spec = TWO_PARTS_ONE_PHASE.replace("Files: a-p1.txt", `Files: ${files.a}`).replace("Files: b-p1.txt", `Files: ${files.b}`);
    const built = await buildWith(spec, parts, parts ? passedGate() : null, null, { subfolder: "mein prøjekt", files });
    assert.equal(built.report.ok, true, JSON.stringify(built.report.problems));
    assert.deepEqual(built.events.events.filter((e) => e.event === "parallel_decided").map((e) => e.data["parallel"]), parts ? [true] : []);
    const handoff = await readFile(join(built.repo, "runs", RUN_ID, "step14", "phase-1-handoff.md"), "utf8");
    for (const name of [files.a, files.b]) assert.ok(handoff.includes(`\n- ${name}\n`), `step 14 names ${name} as the project does:\n${handoff}`);
    const names = git(built.repo, "ls-files", "-z", "--full-name", ":(top)").split("\0").filter((f) => f !== "" && !f.startsWith("mein prøjekt/runs/"));
    assert.deepEqual(names.sort(), ["README.md", "other/changed", "other/staged", "mein prøjekt/README.md", ...[files.a, files.b].map((f) => `mein prøjekt/${f}`)].sort(), "everything is in the project's folder, and nothing of .osa/");
    assert.equal(git(built.repo, "log", "--format=", "--name-only", "--diff-filter=M", "--", "../other"), "", "no commit holds the person's work beside the project");
    assert.deepEqual(git(built.repo, "status", "--porcelain", "--", "../other").split("\n").map((l) => l.trim()).sort(), ["?? other/private", "M  other/staged", "M other/changed"], "and it is as the person left it");
    assert.ok(!built.report.warnings.some((w) => w.includes("outside the project")), JSON.stringify(built.report.warnings));
    if (parts) assert.ok(built.world.calls.some((c) => c.repoDir !== built.repo), "the parts ran in their worktrees");
    assert.equal(built.report.agents?.application?.passed, true);
    assert.match(built.model.log.find((l) => l.purpose === "application")?.req.cwd ?? "", /mein prøjekt$/, "the application check worked in the project's folder of its copy");
  });
}

test("a builder that changes a file beside a project in a subfolder: the file is named to the person, and neither committed nor undone", { timeout: E2E_TEST_MS }, async () => {
  const built = await buildWith(TWO_PARTS_ONE_PHASE, false, null, null, { subfolder: "app", setup: (world) => (world.besideFile = "../other/by builder.txt") });
  assert.equal(built.report.ok, true, JSON.stringify(built.report.problems));
  assert.ok(built.report.warnings.some((w) => /files outside the project's folder changed: \.\.\/other\/by builder\.txt\. KStack did not commit or undo them/.test(w)), JSON.stringify(built.report.warnings));
  assert.equal(await readFile(join(built.repo, "../other/by builder.txt"), "utf8"), "by a builder\n");
  assert.equal(git(built.repo, "log", "--format=", "--name-only", "--", "../other/by builder.txt"), "");
  assert.ok(built.world.calls.every((c) => c.prompt.includes('commit with "git commit -m <message> -- ."')), "every turn is told to keep to its folder");
});

test("a builder whose own commit takes in what the person has staged beside the project: the person is told which files", { timeout: E2E_TEST_MS }, async () => {
  const built = await buildWith(TWO_PARTS_ONE_PHASE, false, null, null, { subfolder: "app", setup: (world) => (world.commitsEverything = true) });
  assert.ok(built.report.warnings.some((w) => /Commits made while \S+ worked on turn \d+ hold files outside the project's folder: \.\.\/other\/staged\./.test(w)), JSON.stringify(built.report.warnings));
});

test(
  "the pre-mortem on a phase built in parts: it runs once, after the parts were combined and reviewed, and its findings are carried to the run summary",
  { timeout: E2E_TEST_MS },
  async () => {
    const reply = JSON.stringify({ hypotheses: [{ claim: "the combined counter drops words", severity: "high", status: "confirmed", location: null, evidence: { command: "node repro.mjs", output: "got 4, wanted 5" }, regression_test: null }], rechecks: [] });
    const built = await buildWith(TWO_PARTS_ONE_PHASE, true, passedGate(), null, { premortem: { config: { mode: "on", fixPhases: 0 }, reply } });
    const names = built.events.names();
    assert.ok(names.indexOf("combined_review_done") >= 0 && names.indexOf("premortem_check") > names.indexOf("combined_review_done"), `the check comes after the combined review: ${names.join(",")}`);
    assert.equal(built.premortemCalls.length >= 1, true);
    assert.equal(built.events.events.filter((e) => e.event === "premortem_check" && e.data["phase"] === 1).length, 1, "the parts phase was checked once");
    assert.equal(built.premortemCalls.length, 1, "one call for the one phase");
    assert.equal(built.events.events.filter((e) => e.event === "premortem_fix_phase").length, 0, "premortem.fixPhases is 0");
    assert.deepEqual(built.events.events.filter((e) => e.event === "parallel_decided").map((e) => e.data["parallel"]), [true]);
    assert.ok(built.report.warnings.some((w) => /Pre-mortem finding still open: the combined counter drops words/.test(w)), JSON.stringify(built.report.warnings));
  },
);

test("the gate is read once per run: a gate removed between phases does not change the decision of the phases after it", { timeout: E2E_TEST_MS }, async () => {
  const repo = await tempGitRepo();
  await setGate(passedGate());
  const events = new MemoryEventSink(RUN_ID);
  const model = fakeModel({ prd: samplePrd({ risky: false }), spec: FAKE_SPEC_REPLY });
  const specWriter = async (rc: { spec_path: string; phase: number; is_final_phase: boolean }) => {
    const dir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
    await mkdir(`${repo}/${dir}`, { recursive: true });
    await writeFile(rc.is_final_phase ? `${repo}/BUILD_COMPLETE.md` : `${repo}/${dir}PHASE_${String(rc.phase + 1)}_SPEC.md`, "x\n", "utf8");
    if (rc.phase === 1) await setGate(null);
    return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
  };
  const report = await runOsaCommand(
    { prompt: "make a word counter", files: [], repoDir: repo, yes: true, json: false, build: true },
    {
      events,
      io: { show: () => undefined, choose: () => Promise.resolve("cancel" as const), edit: () => Promise.resolve() },
      interactive: false,
      runId: RUN_ID,
      buildStamp: STAMP,
      config: configWith(true, {}),
      textCall: model.call,
      research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
      trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
      drive: { runDispatchFn: specWriter as never },
    },
  );
  const decided = events.events.filter((e) => e.event === "parallel_decided");
  assert.deepEqual(decided.map((e) => e.data["phase"]), [1, 2], JSON.stringify(report.problems));
  const second = String(decided[1]?.data["reason"] ?? "");
  assert.match(second, /^Parallel parts are not used: /, "phase 2 is refused for its spec, as the gate was passed when the run began");
  assert.doesNotMatch(second, /gate/, "phase 2 does not see the gate removed after phase 1");
  assert.equal(report.warnings.filter((w) => PARALLEL_LINE.test(w)).length, 1, JSON.stringify(report.warnings));
});

test("a gate record an agent writes into the project's own .osa folder has no effect: the build is refused as if none existed", async () => {
  const run = await buildWith(FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2\n", "=== TOTAL_PHASES ===\n1\n"), true, null, null, { projectGateText: JSON.stringify(passedGate()) });
  assert.equal(run.report.ok, true, JSON.stringify(run.report.problems));
  const warnings = run.report.warnings.filter((w) => PARALLEL_LINE.test(w));
  assert.equal(warnings.length, 1, JSON.stringify(run.report.warnings));
  assert.match(warnings[0] ?? "", /the parallel-parts gate has not been passed/);
  assert.equal((run.events.events.filter((e) => e.event === "parallel_decided")).some((e) => e.data["parallel"] === true), false);
  assert.equal(existsSync(join(run.repo, ".osa", "parallel-gate.json")), true, "the project file is left as the agent wrote it, and is not read");
  assert.equal(existsSync(partsIndexPath(run.repo, RUN_ID)), false);
});

/** A repository whose history is `subjects` (empty commits, oldest first). Returns the repository and the commit of each subject. */
async function historyOf(subjects: readonly string[]): Promise<{ repo: string; commits: string[] }> {
  const repo = await tempGitRepo();
  const commits: string[] = [];
  for (const subject of subjects) {
    git(repo, "commit", "-q", "--allow-empty", "-m", subject);
    commits.push(git(repo, "rev-parse", "HEAD"));
  }
  return { repo, commits };
}

const LEDGER_TURN = { phase: 1, turn_index: 0, slot_index: 0, archetype: "executor" as const, provider: "codex-cli" as const, session: { support: "none" as const, id: null, mode: "none" as const }, state: "started" as const, head_before: "a".repeat(40), commits: [], handoff_path: "runs/h.json", failure_kind: null, started_at: "2026-12-01T10:00:00.000Z", ended_at: null };

function turnOf(phaseRunId: string, phase = 1) {
  return TurnLedgerEntry.parse({ ...LEDGER_TURN, phase, phase_run_id: phaseRunId });
}

test("a phase counts as started when its ledger has an entry no part or review attempt owns", async () => {
  const { repo } = await historyOf(["chore: initial phase context for OSA run " + RUN_ID]);
  await upsertTurnLedgerEntry(repo, RUN_ID, turnOf(RUN_ID));
  assert.equal(await phaseStartedSequentially(repo, RUN_ID, 1, undefined), true);
});

test("a phase whose ledger entries belong only to its combined review attempts is not sequential", async () => {
  const { repo } = await historyOf(["chore: initial phase context for OSA run " + RUN_ID]);
  await writeDurably(combineReviewPath(repo, RUN_ID, 1), `${JSON.stringify({ schema_version: 1, attempts: [{ run_id: RUN_ID, state: "started", started_at: "2026-12-01T10:00:00.000Z" }] })}\n`);
  await upsertTurnLedgerEntry(repo, RUN_ID, turnOf(RUN_ID));
  assert.equal(await phaseStartedSequentially(repo, RUN_ID, 1, undefined), false);
});

test("a turn-level resume defined for the phase counts as started, and one for another phase does not", async () => {
  const { repo } = await historyOf(["chore: initial phase context for OSA run " + RUN_ID]);
  assert.equal(await phaseStartedSequentially(repo, RUN_ID, 1, { phase: 1 } as unknown as TurnResumeStart), true);
  assert.equal(await phaseStartedSequentially(repo, RUN_ID, 1, { phase: 2 } as unknown as TurnResumeStart), false);
});

test("HEAD past the commit a phase started from counts as started; HEAD at it does not", async () => {
  const fresh = await historyOf(["chore: initial phase context for OSA run " + RUN_ID]);
  assert.equal(await phaseStartedSequentially(fresh.repo, RUN_ID, 1, undefined), false, "a fresh phase, with HEAD at its start, is not started");
  const past = await historyOf(["chore: initial phase context for OSA run " + RUN_ID, "work past the start"]);
  assert.equal(await phaseStartedSequentially(past.repo, RUN_ID, 1, undefined), true);
});

test("a ledger that cannot be read counts as started, so the phase stays sequential rather than being guessed at", async () => {
  const { repo } = await historyOf(["chore: initial phase context for OSA run " + RUN_ID]);
  await writeDurably(buildTurnsPath(repo, RUN_ID), "{ not a ledger");
  assert.equal(await phaseStartedSequentially(repo, RUN_ID, 1, undefined), true);
});

test("a run carried on from before the ledger existed, with commits past the phase boundary, counts as started", async () => {
  const boundary = "chore: step 14 handoff for phase 1 of OSA run " + RUN_ID;
  const at = await historyOf([boundary]);
  assert.equal(await phaseStartedSequentially(at.repo, RUN_ID, 2, undefined), false, "phase 2 with HEAD at the phase 1 boundary is not started");
  const past = await historyOf([boundary, "phase 2 work from an earlier attempt"]);
  assert.equal(await phaseStartedSequentially(past.repo, RUN_ID, 2, undefined), true, "commits past the boundary: the phase had started");
});

// ---- Round 3: a phase built in parts that stops gets no step 14, so the carry-on is not blocked by step 14's own commit ----

interface Session {
  readonly repo: string;
  readonly world: FakeBuild;
  readonly worktreeRoot: string;
  readonly suite: string[];
}

async function newSession(): Promise<Session> {
  const repo = await tempGitRepo();
  const world = new FakeBuild();
  world.repo = repo;
  await setGate(passedGate());
  return { repo, world, worktreeRoot: join(await mkdtemp(join(tmpdir(), "osa-pp-wt-")), "parts"), suite: await fakeSuite() };
}

function sessionDeps(s: Session): { deps: OsaDeps; events: MemoryEventSink } {
  const events = new MemoryEventSink(RUN_ID);
  const model = fakeModel({ prd: samplePrd({ risky: false }), spec: TWO_PARTS_ONE_PHASE });
  const deps: OsaDeps = {
    events,
    interactive: true,
    runId: RUN_ID,
    buildStamp: STAMP,
    config: configWith(true, { command: s.suite }, s.worktreeRoot),
    textCall: model.call,
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
    drive: {
      runDispatchFn: s.world.dispatchFn as never,
      runProcessFn: s.world.runProcessFn,
      adapters: { "codex-cli": new RecordingAdapter("codex-cli", null, s.world), "claude-code": new RecordingAdapter("claude-code", new ClaudeCodeAdapter(), s.world) } as never,
      preflightFn: healthyPreflight,
    },
    gateIo: gate(),
  };
  return { deps, events };
}

async function firstRun(s: Session): Promise<{ report: OsaRunReport; events: MemoryEventSink }> {
  const { deps, events } = sessionDeps(s);
  return { report: await runOsaCommand({ prompt: "make a word counter", files: [], repoDir: s.repo, yes: false, json: false }, deps), events };
}

async function carryOn(s: Session): Promise<{ report: OsaRunReport; events: MemoryEventSink }> {
  const { deps, events } = sessionDeps(s);
  const options: OsaCommandOptions = { prompt: "make a word counter", files: [], repoDir: s.repo, yes: true, json: false, build: true, fromDraft: true, fromSpec: true, resumeBuild: true };
  return { report: await runOsaCommand(options, deps), events };
}

function subjects(repo: string): string[] {
  return git(repo, "log", "--format=%s").split("\n");
}

async function registeredBase(repo: string): Promise<string> {
  const registry = JSON.parse(await readFile(worktreeRegistryPath(repo, RUN_ID), "utf8")) as { entries: { base_sha: string }[] };
  const base = registry.entries[0]?.base_sha;
  if (base === undefined) throw new Error("the worktree registry has no entry");
  return base;
}

const STEP14_SUBJECT = `chore: step 14 handoff for phase 1 of OSA run ${RUN_ID}`;

test(
  "through the pipeline: a part that stops writes no step 14 commit, HEAD stays at the base, and the build carried on from there finishes the phase",
  { timeout: E2E_TEST_MS },
  async () => {
    const s = await newSession();
    s.world.haltPart = "a";
    const first = await firstRun(s);
    assert.equal(first.report.ok, false, "the first build stopped");
    assert.equal(first.events.names().includes("parts_finished"), true, "the phase was built in parts");
    assert.equal(first.events.names().includes("step14_done"), false, "step 14 did not run for the stopped phase");
    assert.equal(subjects(s.repo).includes(STEP14_SUBJECT), false, "no step 14 commit was made");
    assert.equal(git(s.repo, "rev-parse", "HEAD"), await registeredBase(s.repo), "HEAD is still the base the parts were made from: " + git(s.repo, "log", "--format=%h %s", "-5"));
    assert.equal(existsSync(combinePath(s.repo, RUN_ID, 1)), false, "nothing was combined");

    s.world.haltPart = null;
    const again = await carryOn(s);
    assert.equal(again.report.ok, true, JSON.stringify(again.report.problems));
    assert.equal(again.events.names().includes("combine_done"), true, "the parts were combined after the carry-on");
    assert.equal(again.events.names().includes("step14_done"), true, "step 14 ran once the phase finished");
    assert.equal(subjects(s.repo).includes(STEP14_SUBJECT), true);
  },
);

test(
  "through the pipeline: a combined review that fails with no reviewer commit writes no step 14 commit, and the carry-on runs a new review attempt over the same merge",
  { timeout: E2E_TEST_MS },
  async () => {
    const s = await newSession();
    s.world.failReviewer = true;
    const first = await firstRun(s);
    assert.equal(first.report.ok, false, "the first build stopped at the review");
    assert.equal(first.events.names().includes("combined_review_done"), true);
    assert.equal(first.events.names().includes("step14_done"), false, "step 14 did not run for the stopped phase");
    assert.equal(subjects(s.repo).includes(STEP14_SUBJECT), false, "no step 14 commit was made");
    const merge = git(s.repo, "rev-parse", "HEAD");
    assert.equal(git(s.repo, "rev-list", "--parents", "-n", "1", merge).split(" ").length, 4, "HEAD is still the combine's merge commit");

    s.world.failReviewer = false;
    const again = await carryOn(s);
    assert.equal(again.report.ok, true, JSON.stringify(again.report.problems));
    const attempts = JSON.parse(await readFile(combineReviewPath(s.repo, RUN_ID, 1), "utf8")) as { attempts: { state: string }[] };
    assert.deepEqual(attempts.attempts.map((a) => a.state), ["failed", "passed"], "a new attempt ran after the failed one");
    assert.equal(subjects(s.repo).includes(STEP14_SUBJECT), true, "step 14 ran once the review passed");
  },
);

test(
  "through the pipeline: a refused combine writes no step 14 commit, and once the main folder is clean the carry-on combines the parts it already built",
  { timeout: E2E_TEST_MS },
  async () => {
    const s = await newSession();
    s.world.strayFile = "stray.txt";
    const first = await firstRun(s);
    assert.equal(first.report.ok, false, "the first build stopped at the combine");
    assert.equal(first.events.names().includes("combine_stopped"), true);
    assert.equal(first.events.names().includes("step14_done"), false, "step 14 did not run for the stopped phase");
    assert.equal(subjects(s.repo).includes(STEP14_SUBJECT), false, "no step 14 commit was made");
    assert.equal(git(s.repo, "rev-parse", "HEAD"), await registeredBase(s.repo), "HEAD is still the base");
    const builderTurns = s.world.calls.filter((c) => c.repoDir !== s.repo).length;

    await rm(join(s.repo, "stray.txt"));
    s.world.strayFile = null;
    const again = await carryOn(s);
    assert.equal(again.report.ok, true, JSON.stringify(again.report.problems));
    assert.equal(s.world.calls.filter((c) => c.repoDir !== s.repo).length, builderTurns, "no part was built again");
    assert.equal(again.events.names().includes("combine_done"), true);
  },
);

/** The turns of a build, as `<where> <archetype> <provider>`, sorted so concurrent parts compare the same. */
function turnsOf(built: Built): string[] {
  return built.world.calls.map((c) => `${c.repoDir === built.repo ? "main" : c.repoDir.slice(-4)} ${c.archetype} ${c.provider}`).sort();
}

test("a two-part phase is exactly two builder turns on two different seats, started together, and one review", { timeout: E2E_TEST_MS }, async () => {
  const built = await buildWith(TWO_PARTS_ONE_PHASE, true, passedGate(), null, {
    setup: (world) => {
      world.barrier = true;
    },
  });
  assert.equal(built.report.ok, true, JSON.stringify(built.report.problems));
  assert.deepEqual(turnsOf(built), ["main reviewer codex-cli", "p1-a executor codex-cli", "p1-b executor claude-code"]);
  // Recorded order: both builders started before either ended, and the review started after both ended.
  assert.deepEqual(built.world.order.slice(0, 2).sort(), ["start p1-a executor", "start p1-b executor"], built.world.order.join(" | "));
  assert.deepEqual(built.world.order.slice(2, 4).sort(), ["end p1-a executor", "end p1-b executor"], built.world.order.join(" | "));
  assert.deepEqual(built.world.order.slice(4), ["start main reviewer", "end main reviewer"]);
  const [a, b] = [built.world.partStarts.get("a"), built.world.partStarts.get("b")];
  assert.ok(a !== undefined && b !== undefined);
  assert.ok(Math.abs(a - b) < 2_000, `the parts started ${String(Math.abs(a - b))} ms apart`);
});

test("only the part whose first turn ended blocked gets a second turn, on the other seat", { timeout: E2E_TEST_MS }, async () => {
  const built = await buildWith(TWO_PARTS_ONE_PHASE, true, passedGate(), null, {
    setup: (world) => {
      world.blockPart = "a";
    },
  });
  assert.equal(built.report.ok, true, JSON.stringify(built.report.problems));
  assert.deepEqual(turnsOf(built), ["main reviewer codex-cli", "p1-a executor claude-code", "p1-a executor codex-cli", "p1-b executor claude-code"]);
  const second = built.world.calls.find((c) => c.repoDir.endsWith("p1-a") && c.provider === "claude-code");
  assert.match(second?.prompt ?? "", /The first turn on Part A ended "blocked"/);
});

test('with secondPass "never" a blocked part stops the build, and no second turn runs', { timeout: E2E_TEST_MS }, async () => {
  const built = await buildWith(TWO_PARTS_ONE_PHASE, true, passedGate(), null, {
    secondPass: "never",
    setup: (world) => {
      world.blockPart = "a";
    },
  });
  assert.equal(built.report.ok, false);
  assert.deepEqual(turnsOf(built), ["p1-a executor codex-cli", "p1-b executor claude-code"]);
});

test('with secondPass "always" each part runs two turns', { timeout: E2E_TEST_MS }, async () => {
  const built = await buildWith(TWO_PARTS_ONE_PHASE, true, passedGate(), null, { secondPass: "always" });
  assert.equal(built.report.ok, true, JSON.stringify(built.report.problems));
  assert.equal(built.world.calls.filter((c) => c.archetype === "executor").length, 4);
});

// ---- the part shape: `Files:` declarations that cannot be used, and a light phase ----

const withFiles = (a: string, b: string): string =>
  FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2\n", "=== TOTAL_PHASES ===\n1\n")
    .replace("## Part A (first agent)\n", `## Part A (first agent)\n${a}\n`)
    .replace("## Part B (second agent)\n", `## Part B (second agent)\n${b}\n`);

for (const [label, spec, reason] of [
  ["two parts name the same file", withFiles("Files: a-p1.txt", "Files: b-p1.txt, A-P1.txt"), /overlap/],
  ["one part has two Files lines", withFiles("Files: a-p1.txt\nFiles: c-p1.txt", "Files: b-p1.txt"), /Part A.*'Files:'/],
  ["a path cannot be read", withFiles("Files: /abs/a-p1.txt", "Files: b-p1.txt"), /\/abs\/a-p1\.txt/],
  ["the spec has no contract between the parts", withFiles("Files: a-p1.txt", "Files: b-p1.txt"), /Contract between parts/],
  ["the spec says the parts are not independent", withFiles("Files: a-p1.txt\nParts are not independent.", "Files: b-p1.txt"), /^Phase 1 is built one part after the other[^.]*does not name the file or function that prevents a cut\.$/],
] as const) {
  test(`parallel parts enabled with a passed gate, but ${label}: the spec stage completes, the build is sequential, with one warning`, { timeout: E2E_TEST_MS }, async () => {
    const run = await buildWith(spec, true, passedGate());
    assert.equal(run.report.ok, true, JSON.stringify(run.report.problems));
    assert.equal(run.model.log.filter((l) => l.purpose === "spec").length, 2, "the refused declaration was sent back once; the same reply came back and was used as it is");
    const warnings = run.report.warnings.filter((w) => PARALLEL_LINE.test(w));
    assert.equal(warnings.length, 1, JSON.stringify(run.report.warnings));
    assert.match(warnings[0] ?? "", reason);
    assert.deepEqual(turnsOf(run), ["main executor claude-code", "main executor codex-cli", "main reviewer codex-cli"]);
    assert.equal(existsSync(partsIndexPath(run.repo, RUN_ID)), false);
  });
}

test("a plan that names the file that prevents every cut: no repeat, a sequential build that finishes, and one sentence with that reason", { timeout: E2E_TEST_MS }, async () => {
  const run = await buildWith(withFiles("Parts are not independent.\nReason: both parts must change src/store.ts.", ""), true, passedGate());
  assert.equal(run.report.ok, true, JSON.stringify(run.report.problems));
  assert.equal(run.model.log.filter((l) => l.purpose === "spec").length, 1, "a named reason is respected at once");
  assert.match(run.model.log.find((l) => l.purpose === "spec")?.req.prompt ?? "", /LOOK FOR ANOTHER CUT/);
  const warnings = run.report.warnings.filter((w) => PARALLEL_LINE.test(w));
  assert.deepEqual(warnings, ['Phase 1 is built one part after the other, not two parts at the same time, because the plan found no sound way to cut the work in two: "both parts must change src/store.ts".']);
  assert.match(String(run.events.events.find((e) => e.event === "parallel_decided")?.data["reason"]), /both parts must change src\/store\.ts/);
  assert.deepEqual(turnsOf(run), ["main executor claude-code", "main executor codex-cli", "main reviewer codex-cli"]);
});

test("a spec reply with a Files line in each part: the spec prompt asked for them, and the same run decides to build in parallel", { timeout: E2E_TEST_MS }, async () => {
  const run = await buildWith(TWO_PARTS_ONE_PHASE, true, passedGate());
  assert.equal(run.report.ok, true, JSON.stringify(run.report.problems));
  const asked = run.model.log.find((l) => l.purpose === "spec")?.req.prompt ?? "";
  assert.match(asked, /'Files: <comma-separated repo-relative paths>'/);
  assert.deepEqual(run.events.events.filter((e) => e.event === "parallel_decided").map((e) => e.data["parallel"]), [true]);
});

for (const enabled of [false, true]) {
  test(`a light run (parallel ${enabled ? "on" : "off"}): the single builder is assigned the whole phase, and the review is told no part is unassigned`, { timeout: E2E_TEST_MS }, async () => {
    const spec = FAKE_LIGHT_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2\n", "=== TOTAL_PHASES ===\n1\n");
    const run = await buildWith(spec, enabled, passedGate(), null, { level: "light" });
    assert.equal(run.report.ok, true, JSON.stringify(run.report.problems));
    const asked = run.model.log.find((l) => l.purpose === "spec")?.req.prompt ?? "";
    assert.match(asked, /ONE coding agent/);
    assert.doesNotMatch(asked, /Part A \(first agent\)|Files:/);
    assert.deepEqual(run.world.calls.map((c) => c.archetype), ["executor", "reviewer"]);
    const [builder, review] = run.world.calls;
    assert.match(builder?.prompt ?? "", /you are the ONLY builder turn/);
    assert.match(builder?.prompt ?? "", /Your assigned work is the whole phase/);
    assert.match(builder?.prompt ?? "", /status: "completed" means that the whole phase is done/);
    assert.doesNotMatch(builder?.prompt ?? "", /two coding agents|Part B \(second agent\)|the (FIRST|SECOND) of the two/);
    assert.match(review?.prompt ?? "", /ONE builder, so it is one part[\s\S]*no part counts as unassigned/);
    assert.equal(existsSync(partsIndexPath(run.repo, RUN_ID)), false);
  });
}
