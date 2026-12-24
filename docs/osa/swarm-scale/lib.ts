// Throw-away helpers for the swarm-scale simulations (docs/osa/SWARM_SCALE_DESIGN.md). Not product code, not a test, never calls a model.
// The fake provider is the one `src/dispatch/parts-limits.test.ts` uses: a fake adapter and a fake process that commits a file and writes a hand-over record.

import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { InternalError, TurnTimeoutError } from "../../../src/domain/errors.ts";
import type { FileRef, HandoffRecord } from "../../../src/domain/relay.ts";
import { writeHandoffRecord } from "../../../src/domain/relay.ts";
import type { ProviderId, RawInvocationResult, TurnOutcome, TurnRequest } from "../../../src/domain/run.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../../../src/ports/provider-adapter.ts";
import type { PreflightSummary } from "../../../src/verify/preflight.ts";
import { runProcess } from "../../../src/util/exec.ts";
import { sha256File } from "../../../src/util/hash.ts";
import { handoffPath } from "../../../src/util/paths.ts";

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ command: "git", args, cwd, timeoutMs: 120_000 });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed (exit ${String(result.exitCode)}): ${result.stderr}`);
  return result.stdout;
}

export async function commitFile(dir: string, relPath: string, content: string, message: string): Promise<void> {
  await writeFile(join(dir, relPath), content, "utf8");
  await git(dir, ["add", relPath]);
  await git(dir, ["commit", "--quiet", "-m", message]);
}

/** A small git repository with the three files every turn must read, plus `extraFiles` filler files so a checkout costs something. */
export async function makeRepo(extraFiles = 0): Promise<{ repoDir: string; baseSha: string; rootDir: string }> {
  const repoDir = await realpath(await mkdtemp(join(tmpdir(), "swarm-scale-repo-")));
  const rootDir = await realpath(await mkdtemp(join(tmpdir(), "swarm-scale-root-")));
  await git(repoDir, ["init", "--quiet", "-b", "main"]);
  await git(repoDir, ["config", "user.email", "sim@example.invalid"]);
  await git(repoDir, ["config", "user.name", "Sim"]);
  await writeFile(join(repoDir, "PHASE_1_SPEC.md"), "spec content\n");
  await writeFile(join(repoDir, "baby_prd.md"), "baby prd content\n");
  await writeFile(join(repoDir, "context.md"), "context content\n");
  for (let i = 0; i < extraFiles; i++) await writeFile(join(repoDir, `filler-${String(i)}.txt`), `${"line\n".repeat(200)}`);
  await git(repoDir, ["add", "-A"]);
  await git(repoDir, ["commit", "--quiet", "-m", "base"]);
  return { repoDir, baseSha: (await git(repoDir, ["rev-parse", "HEAD"])).trim(), rootDir };
}

export async function cleanup(...dirs: string[]): Promise<void> {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export function healthyPreflight(): Promise<PreflightSummary> {
  return Promise.resolve({
    node: { found: true, version: "24.15.0", inRange: true },
    git: { found: true, version: "2.54.0", inRange: true },
    providers: [
      { provider: "claude-code", cliFound: true, version: "2.1.211", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] },
      { provider: "codex-cli", cliFound: true, version: "0.128.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] },
    ],
    ok: true,
    problems: [],
  });
}

class FakeAdapter implements ProviderAdapter {
  readonly id: ProviderId;
  constructor(id: ProviderId) {
    this.id = id;
  }
  preflight(): Promise<PreflightReport> {
    return Promise.resolve({ provider: this.id, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] });
  }
  resolveEffort(): string {
    return "low";
  }
  buildInvocation(req: TurnRequest): Invocation {
    return { command: "fake-cli", args: [req.provider], env: {}, cwd: req.repoDir, stdin: req.prompt };
  }
  interpretResult(raw: RawInvocationResult): TurnOutcome {
    if (raw.timedOut) return { ok: false, record: null, failure: new TurnTimeoutError("fake-cli timed out") };
    if (raw.exitCode !== 0) return { ok: false, record: null, failure: new InternalError(raw.stderr || "fake-cli failed") };
    return { ok: true, record: null, failure: null };
  }
}

export function adapters(): Partial<Record<ProviderId, ProviderAdapter>> {
  return { "claude-code": new FakeAdapter("claude-code"), "codex-cli": new FakeAdapter("codex-cli") };
}

const EXIT_OK: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };

export interface FakeSpan {
  readonly part: string;
  /** Real epoch ms, taken by this script (never by the "model"). */
  readonly from: number;
  readonly to: number;
}

/**
 * A fake provider process per part: it "works" for `workMs(part)` real milliseconds, commits one file and writes the hand-over record. The two
 * timestamps in that record are what `stamp(part, from, to)` returns: that is the fake standing in for whatever a model types there.
 */
export function fakeProvider(opts: {
  readonly runIdOf: (part: string) => string;
  readonly workMs: (part: string) => number;
  readonly stamp: (part: string, from: number, to: number) => { started_at: string; completed_at: string };
  /** The files the part's builder writes (repo-relative path and content). Absent = one file `<part>.txt`. */
  readonly files?: (part: string) => readonly { readonly path: string; readonly content: string }[];
  /** Runs in the part's worktree before it "works": throws when something the part needs is not there. Absent = no check. */
  readonly check?: (part: string, cwd: string) => Promise<void>;
}) {
  const spans: FakeSpan[] = [];
  let inFlight = 0;
  let peak = 0;
  const runProcessFn: typeof runProcess = async (o) => {
    const part = basename(o.cwd);
    const provider = (o.args[0] ?? "claude-code") as ProviderId;
    const from = Date.now();
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    try {
      if (opts.check !== undefined) await opts.check(part, o.cwd);
      await sleep(opts.workMs(part));
      const files = opts.files?.(part) ?? [{ path: `${part}.txt`, content: `${part}\n` }];
      for (const f of files) {
        await mkdir(dirname(join(o.cwd, f.path)), { recursive: true });
        await writeFile(join(o.cwd, f.path), f.content, "utf8");
        await git(o.cwd, ["add", f.path]);
      }
      await git(o.cwd, ["commit", "--quiet", "-m", `${part} work`]);
      const file = files[0]?.path ?? `${part}.txt`;
      const reads: FileRef[] = [
        { path: "baby_prd.md", sha256: await sha256File(join(o.cwd, "baby_prd.md")) },
        { path: "context.md", sha256: await sha256File(join(o.cwd, "context.md")) },
        { path: "PHASE_1_SPEC.md", sha256: await sha256File(join(o.cwd, "PHASE_1_SPEC.md")) },
      ];
      const to = Date.now();
      const record: HandoffRecord = {
        schema_version: 1,
        run_id: opts.runIdOf(part),
        phase: 1,
        turn_index: 0,
        role: "executor",
        provider,
        model_tier: "high-volume-low-effort",
        ...opts.stamp(part, from, to),
        repo: { branch: "placeholder", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: ["1".repeat(40)] },
        spec_ref: { path: "PLACEHOLDER.md", sha256: "0".repeat(64) },
        artifacts_read: reads,
        artifacts_written: [{ path: file, sha256: "a".repeat(64) }],
        status: "completed",
        work_done: "did work",
        next_steps: [],
        open_questions: [],
        halt: null,
      };
      await writeHandoffRecord(handoffPath(o.cwd, opts.runIdOf(part), 1, 0, "executor", provider), record);
      spans.push({ part, from, to: Date.now() });
      return EXIT_OK;
    } finally {
      inFlight -= 1;
    }
  };
  return { runProcessFn, spans, peak: () => peak };
}

/** The most spans in flight at one moment (half open, as the benchmark counts). */
export function peakOf(spans: readonly { readonly from: number; readonly to: number }[]): number {
  const edges = spans.flatMap((s) => [{ at: s.from, d: 1 }, { at: s.to, d: -1 }]).sort((a, b) => a.at - b.at || a.d - b.d);
  let now = 0;
  let best = 0;
  for (const e of edges) {
    now += e.d;
    best = Math.max(best, now);
  }
  return best;
}
