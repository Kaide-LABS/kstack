// The fake world the legacy-run tests build on (PHASE_7_SPEC.md, Part B): fake provider turns through the real dispatch, a fake test command that
// only writes a marker, and a claude-code executor turn that can be stopped for real by the stall watchdog. No real provider is used. This file
// holds fixtures only and registers no tests.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeAdapter } from "../adapters/claude-code.ts";
import { runDispatch } from "../dispatch/run-loop.ts";
import type { RunDispatchDeps } from "../dispatch/run-loop.ts";
import { InternalError } from "../domain/errors.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import { writeHandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../domain/run.ts";
import { MinIntervalLimiter } from "../research/net/http.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { runProcess } from "../util/exec.ts";
import { sha256File, sha256String } from "../util/hash.ts";
import { handoffPath, measurementsPath, suiteRunsPath, testCommandPath, worktreeRegistryPath } from "../util/paths.ts";
import { blobContentAt } from "../verify/git.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import { fakeModel, researchFetch } from "./fixtures.test.ts";
import type { GateIO } from "./lock.ts";
import type { OsaCommandOptions, OsaDeps } from "./pipeline.ts";
import { processLevelPath } from "./process-level.ts";
import { buildSpecManifest, SpecGateRecord, specGateRecordPath } from "./spec-gate.ts";

const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const ALL_PROVIDERS: readonly ProviderId[] = ["claude-code", "codex-cli", "antigravity-cli", "opencode-cli", "copilot-cli"];
const HANG = ["-e", "setTimeout(() => undefined, 60000)"];
const MONITOR = { stallMs: 1_500, pollMs: 100, ceilingMs: 20_000 };

/**
 * A run saved before the acceptance-criteria mapping check: its context.md has no mapping section, and its spec gate record is re-sealed over the files
 * as they now are (a carry-on compares the gate with the spec files on disk, so an edited context alone would be refused).
 */
export async function removeContextMapping(repo: string, runId: string): Promise<void> {
  const contextPath = join(repo, "runs", runId, "spec", "context.md");
  const text = await readFile(contextPath, "utf8");
  const at = text.indexOf("## Acceptance-criteria mapping");
  if (at < 0) throw new InternalError("context.md has no mapping section to remove");
  await writeFile(contextPath, text.slice(0, at).trimEnd() + "\n", "utf8");
  const gatePath = specGateRecordPath(repo, runId);
  const record = SpecGateRecord.parse(JSON.parse(await readFile(gatePath, "utf8")));
  const manifest = await buildSpecManifest(repo, runId);
  await writeFile(gatePath, JSON.stringify({ ...record, spec_files: manifest.files, spec_gate_sha256: manifest.gateHash }, null, 2) + "\n", "utf8");
}

/** The state files later phases added. A run saved before them has none of these. */
export async function dropNewStateFiles(repo: string, runId: string, keep: readonly string[] = []): Promise<void> {
  const all = [testCommandPath(repo, runId), suiteRunsPath(repo, runId), measurementsPath(repo, runId), worktreeRegistryPath(repo, runId), processLevelPath(repo, runId)];
  for (const path of all) {
    if (!keep.some((k) => path.endsWith(k))) await rm(path, { force: true });
  }
}

/** A fake test command: appends one line to its marker file each time it runs, and exits 0. */
export async function fakeSuite(): Promise<{ argv: string[]; marker: string }> {
  const dir = await mkdtemp(join(tmpdir(), "osa-legacy-suite-"));
  const script = join(dir, "suite.cjs");
  const marker = join(dir, "runs.txt");
  await writeFile(script, 'const fs = require("node:fs");\nfs.appendFileSync(process.argv[2], "run\\n");\nconsole.log("# pass 1");\n', "utf8");
  return { argv: [process.execPath, script, marker], marker };
}

export async function markerLines(marker: string): Promise<number> {
  return existsSync(marker) ? (await readFile(marker, "utf8")).split("\n").filter((l) => l !== "").length : 0;
}

export function configWith(suiteArgv: readonly string[]): OsaConfig {
  return OsaConfig.parse({
    providers: { pair: ["codex-cli", "claude-code"] },
    agents: { application: false },
    memory: { global: { capture: false, reuse: { enabled: false } } },
    tests: { command: [...suiteArgv] },
  });
}

export function healthyPreflight(): Promise<PreflightSummary> {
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
  private readonly log: TurnRequest[];
  constructor(id: ProviderId, real: ProviderAdapter | null, log: TurnRequest[]) {
    this.id = id;
    this.real = real;
    this.log = log;
  }
  preflight(): Promise<PreflightReport> {
    return Promise.resolve({ provider: this.id, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] });
  }
  resolveEffort(): string {
    return "low";
  }
  buildInvocation(req: TurnRequest): Invocation {
    this.log.push(req);
    return this.real !== null ? this.real.buildInvocation(req) : { command: "fake-cli", args: [], env: {}, cwd: req.repoDir, stdin: req.prompt };
  }
  interpretResult(raw: RawInvocationResult): TurnOutcome {
    if (raw.exitCode !== 0) return { ok: false, record: null, failure: new InternalError(raw.stderr || "fake-cli failed") };
    return { ok: true, record: null, failure: null };
  }
}

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...GIT_ENV } }).trim();
}

/**
 * Fake turns: slot 0 (codex-cli) commits a file per phase; slot 1 (claude-code) commits a file per executor attempt, unless `hangClaudeTurns` is set, in
 * which case that many attempts commit and then stop as a real child process the stall watchdog kills; the reviewer writes the next phase spec.
 */
export class FakeWorld {
  readonly log: TurnRequest[] = [];
  readonly runProcessFn: typeof runProcess = async (o) => {
    const req = this.log.at(-1) as TurnRequest;
    const ok: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    const p = String(req.phase);
    const base = await this.baseRefs(req);
    if (req.archetype === "reviewer") {
      await this.commitFile(req.expectedArtifactPath as string, `# next\n\nThe next phase.\n`, `turn ${String(req.turnIndex)}`);
      const next = { path: req.expectedArtifactPath as string, sha256: await sha256File(`${this.repo}/${req.expectedArtifactPath as string}`) };
      const written = this.lastWritten.get(req.phase);
      await this.record(req, [...base, ...(written !== undefined ? [written] : [])], [next]);
      return ok;
    }
    if (req.provider === "codex-cli") {
      await this.commitFile(`a-p${p}.txt`, "a\n", `turn ${String(req.turnIndex)}`);
      await this.record(req, base, [{ path: `a-p${p}.txt`, sha256: await sha256File(`${this.repo}/a-p${p}.txt`) }]);
      return ok;
    }
    await this.commitFile(`b-p${p}.txt`, `b ${String(req.turnIndex)}\n`, `turn ${String(req.turnIndex)}`);
    if (this.hangClaudeTurns > 0) {
      this.hangClaudeTurns -= 1;
      const hangOpts = o.activity === undefined ? o : { ...o, activity: { ...o.activity, probes: o.activity.probes.filter((probe) => probe.kind !== "child_process") } };
      return runProcess({ ...hangOpts, command: process.execPath, args: HANG });
    }
    const bRef = { path: `b-p${p}.txt`, sha256: await sha256File(`${this.repo}/b-p${p}.txt`) };
    this.lastWritten.set(req.phase, bRef);
    const aPath = `a-p${p}.txt`;
    const reads = existsSync(join(this.repo, aPath)) ? [...base, { path: aPath, sha256: await sha256File(`${this.repo}/${aPath}`) }] : base;
    await this.record(req, reads, [bRef]);
    return ok;
  };
  private readonly lastWritten = new Map<number, FileRef>();
  repo: string;
  runId: string;
  /** How many of the next claude-code executor attempts commit and then stop. */
  hangClaudeTurns = 0;
  private ids = 0;

  constructor(repo: string, runId: string) {
    this.repo = repo;
    this.runId = runId;
  }

  readonly sessionIdFn = (format: "uuid" | "opencode"): string => {
    this.ids += 1;
    const d = String(this.ids).padStart(2, "0");
    return format === "uuid" ? `00000000-0000-4000-8000-0000000000${d}` : `ses_${"a".repeat(24)}${d}`;
  };

  private async commitFile(rel: string, content: string, message: string): Promise<void> {
    await mkdir(join(this.repo, rel, ".."), { recursive: true });
    await writeFile(join(this.repo, rel), content, "utf8");
    git(this.repo, "add", "--", rel);
    git(this.repo, "commit", "-q", "-m", message);
  }

  private async baseRefs(req: TurnRequest): Promise<FileRef[]> {
    const head = git(this.repo, "rev-parse", "HEAD");
    const refs: FileRef[] = [];
    for (const path of [req.babyPrdPath, req.contextPath, req.specRef.path]) {
      refs.push({ path, sha256: sha256String((await blobContentAt(this.repo, head, path)) ?? "") });
    }
    return refs;
  }

  private async record(req: TurnRequest, read: readonly FileRef[], written: readonly FileRef[]): Promise<void> {
    const rec: HandoffRecord = {
      schema_version: 1,
      run_id: req.runId,
      phase: req.phase,
      turn_index: req.turnIndex,
      role: req.archetype as "executor" | "reviewer",
      provider: req.provider,
      model_tier: "high-volume-low-effort",
      started_at: "2026-08-16T10:00:00Z",
      completed_at: "2026-08-16T10:05:00Z",
      repo: { branch: "placeholder", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: ["1".repeat(40)] },
      spec_ref: { path: "PLACEHOLDER.md", sha256: "0".repeat(64) },
      artifacts_read: [...read],
      artifacts_written: [...written],
      status: "completed",
      work_done: "did work",
      next_steps: [],
      open_questions: [],
      halt: null,
    };
    await writeHandoffRecord(handoffPath(this.repo, req.runId, req.phase, req.turnIndex, req.archetype, req.provider), rec);
  }

  readonly dispatchFn = (rc: RunConfig, d?: RunDispatchDeps) =>
    runDispatch(rc, {
      ...(d ?? {}),
      adapters: { "codex-cli": new RecordingAdapter("codex-cli", null, this.log), "claude-code": new RecordingAdapter("claude-code", new ClaudeCodeAdapter(), this.log) },
      preflightFn: healthyPreflight,
      sessionIdFn: this.sessionIdFn,
      monitorOverride: MONITOR,
    });

  deps(config: OsaConfig, spec: string, extra: Partial<OsaDeps> = {}): OsaDeps {
    return {
      interactive: true,
      runId: this.runId,
      config,
      textCall: fakeModel({ spec }).call,
      research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
      trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
      drive: { runDispatchFn: this.dispatchFn as never, runProcessFn: this.runProcessFn },
      ...extra,
    };
  }
}

export function gate(): GateIO {
  return { show: () => undefined, confirm: () => Promise.resolve(true) };
}

export function opts(repoDir: string, extra: Partial<OsaCommandOptions> = {}): OsaCommandOptions {
  return { prompt: "make a word counter", files: [], repoDir, yes: false, json: false, ...extra };
}
