// Resuming a build at its unfinished turn, end to end through the osa_* tools and the real pipeline, with fake provider processes and short
// injected stall windows: the finished turns are not run again, the cut-off turn's commit and files survive, the unfinished turn reopens its
// recorded conversation (or runs in a new one), a run recorded before the ledger existed resumes too, the operator's session id is honoured or
// refused, an unsafe repository is refused without a provider call, and a cancelled run stays final.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import type { TestOptions } from "node:test";
import { ClaudeCodeAdapter } from "../adapters/claude-code.ts";
import { runDispatch } from "../dispatch/run-loop.ts";
import type { RunDispatchDeps } from "../dispatch/run-loop.ts";
import { readTurnLedger } from "../dispatch/turn-ledger.ts";
import { InternalError } from "../domain/errors.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import { writeHandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../domain/run.ts";
import { cancelOsaRun, forgetJobsAsIfRestarted, osaRunStatus, planOsaRun, runningJobs, startOsaBuild, startOsaSpec, waitForJobs } from "../mcp/tools/osa.ts";
import type { OsaToolDeps } from "../mcp/tools/osa.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import { MinIntervalLimiter } from "../research/net/http.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { runProcess } from "../util/exec.ts";
import { sha256File, sha256String } from "../util/hash.ts";
import { runLockPath, handoffPath } from "../util/paths.ts";
import { blobContentAt } from "../verify/git.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import type { OsaRunReport } from "./pipeline.ts";
import { withoutProcessTreeProbe } from "../dispatch/fake-provider-kit.test.ts";
import { FAKE_SPEC_REPLY, fakeModel, researchFetch, samplePrd, tempGitRepo } from "./fixtures.test.ts";

const ALL_PROVIDERS: readonly ProviderId[] = ["claude-code", "codex-cli", "antigravity-cli", "opencode-cli", "copilot-cli"];
const MONITOR = { stallMs: 1_500, pollMs: 100, ceilingMs: 20_000 };

// The templates are built once (see `before` below), so a test copies one and carries the run on. A carry-on that finishes the build runs the pipeline's
// dispatch, step 14 and final check: about 150 git calls (the fakes' own commits and checks included), each a process start, 14 to 38 s where a start takes
// twice as long as on an idle machine. The limits are about 2.5 times that (the whole pipeline cannot be made cheaper without changing it). A test that
// only refuses the carry-on, or only reads a run's state, does a few dozen calls and takes 2 to 5 s.
const CARRY_ON_LONG_TEST_MS = 90_000;
const CARRY_ON_TEST_MS = 60_000;
const REFUSED_TEST_MS = 30_000;
const ONE_PHASE = FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2\n", "=== TOTAL_PHASES ===\n1\n");
const UUID_OPERATOR = "00000000-0000-4000-8000-0000000000cc";

const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...GIT_ENV } }).trim();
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

/** Argv from the real adapter (claude-code) or a stub; a generic result reading with Claude's "no conversation found" text marked as a refused session. */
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
    if (raw.exitCode !== 0) {
      const rejected = /No conversation found with session ID/.test(raw.stderr);
      return { ok: false, record: null, failure: new InternalError(raw.stderr || "fake-cli failed", rejected ? { sessionRejected: true } : {}) };
    }
    return { ok: true, record: null, failure: null };
  }
}

type Behaviour = "ok" | "stall" | "hang";

interface Call {
  readonly req: TurnRequest;
  readonly args: readonly string[];
  readonly stdin: string | null;
}

/** One fake world: every provider call is recorded, and `behave` decides what the second executor slot (claude-code) does. */
class World {
  readonly log: TurnRequest[] = [];
  calls: Call[] = [];
  behave: (req: TurnRequest) => Behaviour = () => "ok";
  readonly aRefs = new Map<number, FileRef>();
  readonly bRefs = new Map<number, FileRef>();
  repo = "";
  /** Set once a cut-off turn has made all its commits and files, so the repository has stopped changing under it. */
  cutOffWorkDone = false;
  private ids = 0;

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

  readonly runProcessFn: typeof runProcess = async (o) => {
    const req = this.log.at(-1) as TurnRequest;
    this.calls.push({ req, args: [...o.args], stdin: typeof o.stdin === "string" ? o.stdin : null });
    const ok: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    const p = String(req.phase);
    const base = await this.baseRefs(req);
    if (req.archetype === "reviewer") {
      await this.commitFile(req.expectedArtifactPath as string, "# next\n", `turn ${String(req.turnIndex)}`);
      const next = { path: req.expectedArtifactPath as string, sha256: await sha256File(join(this.repo, req.expectedArtifactPath as string)) };
      await this.record(req, [...base, this.bRefs.get(req.phase) as FileRef], [next]);
      return ok;
    }
    if (req.provider === "codex-cli") {
      await this.commitFile(`a-p${p}.txt`, "a\n", `turn ${String(req.turnIndex)}`);
      const aRef = { path: `a-p${p}.txt`, sha256: await sha256File(join(this.repo, `a-p${p}.txt`)) };
      this.aRefs.set(req.phase, aRef);
      await this.record(req, base, [aRef]);
      return ok;
    }
    const behaviour = this.behave(req);
    if (behaviour !== "ok") {
      // The cut-off turn also commits an edit to the file the previous turn's record lists in artifacts_written, which used to fail C5 on every resume.
      await this.commitFile(`a-p${p}.txt`, "a\nedited by the cut-off turn\n", `turn ${String(req.turnIndex)} edits a-p${p}.txt`);
      await this.commitFile(`half-p${p}.txt`, "half of the turn\n", `turn ${String(req.turnIndex)} part`);
      await writeFile(join(this.repo, `loose-p${p}.txt`), "uncommitted work of the cut-off turn\n", "utf8");
      this.cutOffWorkDone = true;
      if (behaviour === "hang") return new Promise<RawInvocationResult>(() => undefined);
      return runProcess(withoutProcessTreeProbe({ ...o, command: process.execPath, args: ["-e", "setTimeout(() => undefined, 60000)"] }));
    }
    await this.commitFile(`b-p${p}.txt`, `b ${String(req.turnIndex)}\n`, `turn ${String(req.turnIndex)}`);
    const bRef = { path: `b-p${p}.txt`, sha256: await sha256File(join(this.repo, `b-p${p}.txt`)) };
    this.bRefs.set(req.phase, bRef);
    const aRef = this.aRefs.get(req.phase) ?? { path: `a-p${p}.txt`, sha256: await sha256File(join(this.repo, `a-p${p}.txt`)) };
    await this.record(req, [...base, aRef], [bRef]);
    return ok;
  };

  /** The dispatcher the pipeline's drive uses: the real runDispatch with fake adapters, for every phase. */
  dispatchFn(): never {
    return (async (rc: RunConfig, d?: RunDispatchDeps) =>
      runDispatch(rc, {
        ...(d ?? {}),
        adapters: { "codex-cli": new RecordingAdapter("codex-cli", null, this.log), "claude-code": new RecordingAdapter("claude-code", new ClaudeCodeAdapter(), this.log) },
        preflightFn: healthyPreflight,
        sessionIdFn: this.sessionIdFn,
        monitorOverride: MONITOR,
      })) as never;
  }

  deps(): OsaToolDeps {
    return {
      pipeline: {
        config: OsaConfig.parse({ providers: { pair: ["codex-cli", "claude-code"] } }),
        textCall: fakeModel({ prd: samplePrd({ risky: false }), spec: ONE_PHASE }).call,
        research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
        trimmer: { trimmer: new NoopTrimmer("noop"), note: null },
        drive: { runDispatchFn: this.dispatchFn(), runProcessFn: this.runProcessFn },
      },
    };
  }
}

// How long a template build waits for the pipeline to reach a point (not a delay: it goes on as soon as it is there). Generous because every
// git call in the pipeline is a process start.
const PIPELINE_WAIT_MS = 300_000;

async function awaitingGate(repo: string, runId: string): Promise<string> {
  for (const end = Date.now() + PIPELINE_WAIT_MS; Date.now() < end; ) {
    const st = await osaRunStatus({ repo_dir: repo, run_id: runId });
    if (!("refusal" in st) && st.state === "awaiting_confirmation" && st.stage === "spec") return st.spec_sha256 as string;
    if (!("refusal" in st) && (st.state === "stopped" || st.state === "finished")) throw new Error(`the run ended before the gate: ${st.message}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the run never reached the post-spec gate");
}

interface Started {
  readonly repo: string;
  readonly runId: string;
  readonly specSha: string;
  readonly world: World;
  readonly deps: OsaToolDeps;
}

/** Phase 1 stalls at its claude-code turn after one commit and one loose file; the run ends stopped with an error. */
const stallAtSlot1 = (req: TurnRequest): Behaviour => (req.phase === 1 && req.archetype === "executor" && req.provider === "claude-code" ? "stall" : "ok");

/**
 * Plans, specs and approves a one-phase build in a fresh repository and lets its second turn (claude-code) stall or hang. Building one takes a
 * while on a slow machine, so each kind is built once and every test works on its own copy.
 */
async function buildTemplate(behave: (req: TurnRequest) => Behaviour, hang: boolean): Promise<Started> {
  const repo = await tempGitRepo();
  const world = new World();
  world.repo = repo;
  world.behave = behave;
  const deps = world.deps();
  const plan = await planOsaRun({ repo_dir: repo, prompt: "make a word counter", files: [], answers: {} }, deps);
  await startOsaSpec({ repo_dir: repo, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" }, deps);
  const specSha = await awaitingGate(repo, plan.run_id);
  const approved = await startOsaBuild({ repo_dir: repo, run_id: plan.run_id, spec_sha256: specSha, decision: "lock", accept_risky_assumptions: false }, deps);
  assert.ok(!("refusal" in approved) && approved.status === "started", JSON.stringify(approved));
  if (hang) {
    // Not just until the call is made: the hung turn goes on to commit, and a copy taken meanwhile holds half its work or git's lock.
    for (const end = Date.now() + PIPELINE_WAIT_MS; Date.now() < end && !world.cutOffWorkDone; ) await new Promise((r) => setTimeout(r, 100));
    assert.ok(world.cutOffWorkDone, "the hung turn never finished its work");
    // The server "died" while the turn ran: its jobs are gone, and the run lock names a process that no longer exists.
    forgetJobsAsIfRestarted();
  } else {
    await waitForJobs();
  }
  return { repo, runId: plan.run_id, specSha, world, deps };
}

type Kind = "stalled" | "hung";
const templates = new Map<Kind, Promise<Started>>();

/** The template of a kind, built the first time it is asked for. A build that failed is not kept: the next ask builds again. */
function templateOf(kind: Kind): Promise<Started> {
  let t = templates.get(kind);
  if (t === undefined) {
    const built =
      kind === "stalled"
        ? buildTemplate(stallAtSlot1, false)
        : buildTemplate((req) => (req.phase === 1 && req.provider === "claude-code" && req.archetype === "executor" ? "hang" : "ok"), true);
    t = built;
    templates.set(kind, built);
    built.catch(() => {
      if (templates.get(kind) === built) templates.delete(kind);
    });
  }
  return t;
}

// Building the two templates (a whole plan, spec and build through the real pipeline, each git call a process start) is most of this file's work, so
// it is done here under its own limit and no test's limit has to cover it. A template that could not be built here is built again by the first
// test that needs it, so one failed build does not fail every test. The pipeline's job table is per process, so the builds run one after the other.
before(
  async () => {
    for (const kind of ["stalled", "hung"] as const) await templateOf(kind).catch(() => undefined);
  },
  { timeout: 600_000 },
);

after(async () => {
  for (const kind of ["stalled", "hung"] as const) {
    const t = await templates.get(kind)?.catch(() => undefined);
    if (t !== undefined) await rm(t.repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }
});

const copies: Started[] = [];

/** A private copy of a template: its repository (history, files, ledger, records) plus a fresh fake world that carries on from there. */
async function copyOf(kind: Kind): Promise<Started> {
  const t = await templateOf(kind);
  const repo = await mkdtemp(join(tmpdir(), "osa-turn-resume-"));
  // The hung template's live monitor is still ticking, so its temporary files come and go.
  await cp(t.repo, repo, { recursive: true, filter: (path) => !path.endsWith(".tmp") });
  const world = new World();
  world.repo = repo;
  const copy = { repo, runId: t.runId, specSha: t.specSha, world, deps: world.deps() };
  copies.push(copy);
  return copy;
}

const bodies: Promise<void>[] = [];

/**
 * `test`, remembering how the body ends. A test that times out is reported at once, but its body goes on running, and a body that is still working
 * when the next test starts would be working on the same run id (see below).
 */
function scenario(name: string, options: TestOptions, body: () => Promise<void>): void {
  test(name, options, () => {
    const run = body();
    bodies.push(run.then(() => undefined, () => undefined));
    return run;
  });
}

// Every copy carries the template's run id, and the job table is per process and keyed by run id, so a job left running by one test (or started by
// the body of a test that already timed out) would be found by the next one. After each test, whatever its copy still has running is stopped until
// the body has ended, then the table is emptied and the repository removed, so a slow or failed test cannot make another one fail.
afterEach(async () => {
  const mine = copies.splice(0);
  let ended = false;
  const bodiesEnded = Promise.all(bodies.splice(0)).then(() => {
    ended = true;
  });
  for (const end = Date.now() + 60_000; !ended && Date.now() < end; ) {
    for (const c of mine) {
      if (runningJobs().includes(c.runId)) await cancelOsaRun({ repo_dir: c.repo, run_id: c.runId }, { waitMs: 10_000 }).catch(() => undefined);
    }
    await Promise.race([bodiesEnded, new Promise((r) => setTimeout(r, 250))]);
  }
  forgetJobsAsIfRestarted();
  for (const c of mine) await rm(c.repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
});

const eventsOf = async (repo: string, runId: string): Promise<{ event: string; data: Record<string, unknown> }[]> =>
  (await readFile(`${repo}/.osa/runs/${runId}/events.jsonl`, "utf8")).split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as { event: string; data: Record<string, unknown> });

/** The repository's state as git and the working tree show it, for "nothing changed" checks. */
function repoState(repo: string): string {
  // The tool renames its own result file and records that it owns the run when it starts a carry-on; that is not the repository's state.
  const status = git(repo, "status", "--porcelain", "--untracked-files=all").split("\n").filter((l) => !/mcp-result|owner\.\d+\.json/.test(l)).join("\n");
  return [git(repo, "rev-parse", "HEAD"), git(repo, "rev-parse", "--all"), status].join("\n");
}

function adjacent(args: readonly string[], flag: string, value: string): boolean {
  return args.some((a, i) => a === flag && args[i + 1] === value);
}

function reflogMoves(repo: string): string[] {
  return git(repo, "reflog", "--format=%gs").split("\n").filter((l) => l !== "");
}

scenario("AC12/AC13/AC17: a stalled phase is carried on at the stalled turn: nothing finished runs again, the recorded conversation is reopened with the cut-off note, and the cut-off commit and file survive", { timeout: CARRY_ON_LONG_TEST_MS }, async () => {
  const s = await copyOf("stalled");
  const stopped = await osaRunStatus({ repo_dir: s.repo, run_id: s.runId });
  assert.ok(!("refusal" in stopped) && stopped.state === "stopped", JSON.stringify(stopped));

  const ledger = (await readTurnLedger(s.repo, s.runId))?.entries ?? [];
  const cutOff = ledger.find((e) => e.slot_index === 1);
  assert.equal(cutOff?.state, "stopped");
  assert.equal(cutOff?.failure_kind, "stalled");
  const recordedId = cutOff?.session.id as string;
  assert.match(recordedId, /^[0-9a-f-]{36}$/);
  const cutOffCommit = git(s.repo, "rev-parse", "HEAD");
  assert.equal(git(s.repo, "log", "-1", "--format=%s", "--grep", "part"), "turn 1 part");
  s.world.calls = [];
  s.world.behave = () => "ok";
  const reflogBefore = reflogMoves(s.repo).length;

  const carried = await startOsaBuild({ repo_dir: s.repo, run_id: s.runId, spec_sha256: s.specSha, decision: "lock", accept_risky_assumptions: false }, s.deps);
  assert.ok(!("refusal" in carried) && carried.status === "started", JSON.stringify(carried));
  await waitForJobs();

  const first = await firstCallOf(s);
  assert.equal(first.req.archetype, "executor");
  assert.equal(first.req.provider, "claude-code", "the first call on resume is the stalled turn");
  assert.ok(adjacent(first.args, "--resume", recordedId), `--resume ${recordedId}: ${first.args.join(" ")}`);
  assert.ok(!first.args.includes("--session-id"));
  assert.match(first.stdin ?? "", /RESUME NOTICE: this turn was cut off before it finished \(it stalled\)\. Your earlier conversation has been reopened\./);
  assert.ok(!s.world.calls.some((c) => c.req.provider === "codex-cli" && c.req.archetype === "executor" && c.req.phase === 1), "slot 0 of phase 1 is never dispatched again");

  const done = await osaRunStatus({ repo_dir: s.repo, run_id: s.runId });
  assert.ok(!("refusal" in done) && done.state === "finished", JSON.stringify(done));
  const report = done.report as OsaRunReport;
  assert.equal(report.ok, true, JSON.stringify(report.problems));
  assert.ok(report.warnings.some((w) => /carried on at turn 2 of phase 1/.test(w) && /nothing was reset/.test(w) && /reopened its earlier conversation/.test(w)), JSON.stringify(report.warnings));
  const resumed = (await eventsOf(s.repo, s.runId)).filter((e) => e.event === "build_turn_resumed");
  assert.equal(resumed.length, 1);
  assert.deepEqual(resumed[0]?.data, { phase: 1, slot_index: 1, reopened: true, reason: "it stalled" });

  git(s.repo, "merge-base", "--is-ancestor", cutOffCommit, "HEAD");
  assert.equal(await readFile(join(s.repo, "half-p1.txt"), "utf8"), "half of the turn\n");
  assert.equal(await readFile(join(s.repo, "loose-p1.txt"), "utf8"), "uncommitted work of the cut-off turn\n");
  const moves = reflogMoves(s.repo).slice(0, reflogMoves(s.repo).length - reflogBefore);
  assert.ok(moves.length > 0 && moves.every((m) => !/^(reset|checkout|clean)\b/.test(m)), `no reset or checkout during the resume: ${moves.join(" | ")}`);
  const after = (await readTurnLedger(s.repo, s.runId))?.entries ?? [];
  const resumedEntry = after.find((e) => e.slot_index === 1 && e.turn_index > (cutOff?.turn_index ?? 0));
  assert.deepStrictEqual(resumedEntry?.session, { support: "caller-chosen", id: recordedId, mode: "reopen" });
  // The ledger recorded where the cut-off turn stopped, so its commits are proven the turn's own and no acceptance was needed; its record covers the whole turn.
  const stoppedAt = git(s.repo, "log", "-1", "--format=%H", "--grep", "turn 1 part");
  assert.equal(cutOff?.head_after, stoppedAt, "the stop was recorded at the cut-off turn's last commit, before OSA's own closing commits");
  assert.ok(report.warnings.some((w) => /commit\(s\) since the turn first started are counted as its work: by Harnessify's record they were made while it ran\. A commit that a person made in that time is counted too/.test(w)), JSON.stringify(report.warnings));
  const slot0 = after.find((e) => e.slot_index === 0 && e.state === "completed");
  const resumedRecord = JSON.parse(await readFile(handoffPath(s.repo, resumedEntry?.phase_run_id as string, 1, resumedEntry?.turn_index as number, "executor", "claude-code"), "utf8")) as HandoffRecord;
  assert.equal(resumedRecord.repo.head_before, slot0?.head_after, "reconciled from where the turn first started");
  assert.ok(resumedRecord.repo.commits.includes(stoppedAt));
  assert.equal(await readFile(join(s.repo, "a-p1.txt"), "utf8"), "a\nedited by the cut-off turn\n");
});

/** The first provider call of a carry-on. If it ended without one, the failure says what the run reported, not a TypeError on `undefined`. */
async function firstCallOf(s: Started): Promise<Call> {
  if (s.world.calls.length === 0) {
    assert.fail(`the carry-on called no provider; the run says: ${JSON.stringify(await osaRunStatus({ repo_dir: s.repo, run_id: s.runId }).catch((e: unknown) => `(status unavailable: ${String(e)})`))}`);
  }
  return s.world.calls[0] as Call;
}

/** Starts the carry-on, waits for its job, and returns the run's status text. */
async function carryOn(s: Started, extra: { accept_cut_off_head?: string; session_id?: string } = {}): Promise<string> {
  const carried = await startOsaBuild({ repo_dir: s.repo, run_id: s.runId, spec_sha256: s.specSha, decision: "lock", accept_risky_assumptions: false, ...extra }, s.deps);
  assert.ok(!("refusal" in carried) && carried.status === "started", JSON.stringify(carried));
  await waitForJobs();
  const status = await osaRunStatus({ repo_dir: s.repo, run_id: s.runId });
  assert.ok(!("refusal" in status));
  return JSON.stringify(status);
}

scenario("simulated crash: a turn left started has commits OSA cannot show are its own, so the carry-on is refused (nothing run, nothing changed) until a person names the HEAD they reviewed; then the lock is reclaimed and the build finishes", { timeout: CARRY_ON_LONG_TEST_MS }, async () => {
  const s = await copyOf("hung");
  const ledger = (await readTurnLedger(s.repo, s.runId))?.entries ?? [];
  assert.equal(ledger.find((e) => e.slot_index === 1)?.state, "started", "the entry was written before the spawn and never ended");
  assert.equal(ledger.find((e) => e.slot_index === 1)?.head_after, undefined, "and no stop was recorded");
  const recordedId = ledger.find((e) => e.slot_index === 1)?.session.id as string;

  // The server "died" while the turn ran: the lock names a process that no longer exists.
  const dead = execFileSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).trim();
  await writeFile(runLockPath(s.repo), JSON.stringify({ pid: Number(dead), runId: s.runId, host: hostname(), acquiredAt: "2026-08-16T10:00:00.000Z" }), "utf8");
  s.world.calls = [];
  s.world.behave = () => "ok";
  const head = git(s.repo, "rev-parse", "HEAD");
  const before = repoState(s.repo);

  const refused = await carryOn(s);
  assert.match(refused, /cannot be shown to be its own work/);
  assert.match(refused, /never saw attempt 1 of this turn stop/);
  assert.ok(refused.includes(`accept_cut_off_head set to the current HEAD commit id ${head}`), refused);
  assert.match(refused, /turn 1 part/, "the commits are listed with their subjects");
  assert.match(refused, /osa_build/);
  assert.equal(s.world.calls.length, 0, "no provider was called");
  assert.equal(repoState(s.repo), before, "nothing changed");
  assert.equal((await eventsOf(s.repo, s.runId)).at(-1)?.event, "build_resume_refused");

  // A stale id (the branch is not where the person looked) is refused the same way, and still changes nothing.
  const stale = await carryOn(s, { accept_cut_off_head: git(s.repo, "rev-parse", "HEAD~1") });
  assert.match(stale, /was not accepted: it is not the current HEAD/);
  assert.equal(s.world.calls.length, 0);
  assert.equal(repoState(s.repo), before);

  const done = await carryOn(s, { accept_cut_off_head: head });
  assert.ok(s.world.calls.length > 0, `the accepted carry-on called the provider; the run says: ${done}`);
  const first = s.world.calls[0] as Call;
  assert.equal(first.req.provider, "claude-code");
  assert.ok(adjacent(first.args, "--resume", recordedId));
  assert.match(first.stdin ?? "", /cut off before it finished \(OSA stopped before the turn finished \(for example a crash or a server restart\)\)/);
  assert.match(done, /"state":"finished"/);
  const report = (await osaRunStatus({ repo_dir: s.repo, run_id: s.runId })) as { report: OsaRunReport };
  assert.ok(report.report.warnings.some((w) => /A person accepted \d+ commit\(s\) as the work of the cut-off turn 2 of phase 1/.test(w) && w.includes(head) && /turn 1 part/.test(w)), JSON.stringify(report.report.warnings));
  const accepted = (await eventsOf(s.repo, s.runId)).filter((e) => e.event === "build_turn_commits_accepted");
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0]?.data["head"], head);
  assert.equal(accepted[0]?.data["accepted_by"], "person");
  assert.equal(await readFile(join(s.repo, "half-p1.txt"), "utf8"), "half of the turn\n");
  const resumed = ((await readTurnLedger(s.repo, s.runId))?.entries ?? []).find((e) => e.slot_index === 1 && e.state === "completed");
  const slot0 = ((await readTurnLedger(s.repo, s.runId))?.entries ?? []).find((e) => e.slot_index === 0);
  assert.equal(resumed?.reconcile_from, slot0?.head_after);
});

scenario("AC15: a run recorded before the ledger existed resumes at the first unfinished turn found from its hand-over records, on the kept files, with no session flag", { timeout: CARRY_ON_TEST_MS }, async () => {
  const s = await copyOf("stalled");
  await rm(`${s.repo}/.osa/runs/${s.runId}/build-turns.json`);
  s.world.calls = [];
  s.world.behave = () => "ok";
  const carried = await startOsaBuild({ repo_dir: s.repo, run_id: s.runId, spec_sha256: s.specSha, decision: "lock", accept_risky_assumptions: false, accept_cut_off_head: git(s.repo, "rev-parse", "HEAD") }, s.deps);
  assert.ok(!("refusal" in carried) && carried.status === "started", JSON.stringify(carried));
  await waitForJobs();
  const first = await firstCallOf(s);
  assert.equal(first.req.provider, "claude-code", "slot 0 finished (its record is on the branch), so the first call is slot 1");
  assert.ok(!first.args.includes("--resume") && !first.args.includes("--session-id") || adjacent(first.args, "--session-id", "00000000-0000-4000-8000-000000000001"), first.args.join(" "));
  assert.ok(!first.args.includes("--resume"), "no conversation is reopened for a run with no recorded session id");
  assert.match(first.stdin ?? "", /could not be reopened \(no session id was recorded for it\), so this is a new session/);
  const done = await osaRunStatus({ repo_dir: s.repo, run_id: s.runId });
  assert.ok(!("refusal" in done) && done.state === "finished", JSON.stringify(done));
  assert.equal(await readFile(join(s.repo, "half-p1.txt"), "utf8"), "half of the turn\n");
  assert.equal(await readFile(join(s.repo, "loose-p1.txt"), "utf8"), "uncommitted work of the cut-off turn\n");
});

scenario("AC16: an operator-supplied session id reopens that conversation for a pre-change run; an invalid id is refused with the repository unchanged", { timeout: REFUSED_TEST_MS }, async () => {
  const s = await copyOf("stalled");
  await rm(`${s.repo}/.osa/runs/${s.runId}/build-turns.json`);
  s.world.calls = [];
  s.world.behave = () => "ok";

  const before = repoState(s.repo);
  const refused = await startOsaBuild({ repo_dir: s.repo, run_id: s.runId, spec_sha256: s.specSha, decision: "lock", accept_risky_assumptions: false, session_id: "not-a-uuid" }, s.deps);
  assert.ok(!("refusal" in refused) && refused.status === "started", "the call itself is accepted; the pipeline refuses the id");
  await waitForJobs();
  const stopped = await osaRunStatus({ repo_dir: s.repo, run_id: s.runId });
  assert.ok(!("refusal" in stopped));
  assert.match(JSON.stringify(stopped), /session id is not valid for claude-code: it expects a UUID/);
  assert.equal(s.world.calls.length, 0, "no provider was called");
  assert.equal(repoState(s.repo).split("\n")[0], before.split("\n")[0], "HEAD is unchanged");
});

scenario("AC16: with a valid session_id the first call on resume carries --resume <that id>", { timeout: CARRY_ON_TEST_MS }, async () => {
  const s = await copyOf("stalled");
  await rm(`${s.repo}/.osa/runs/${s.runId}/build-turns.json`);
  s.world.calls = [];
  s.world.behave = () => "ok";
  const carried = await startOsaBuild({ repo_dir: s.repo, run_id: s.runId, spec_sha256: s.specSha, decision: "lock", accept_risky_assumptions: false, session_id: UUID_OPERATOR, accept_cut_off_head: git(s.repo, "rev-parse", "HEAD") }, s.deps);
  assert.ok(!("refusal" in carried) && carried.status === "started", JSON.stringify(carried));
  assert.match(carried.message, /session_id is used only if the build is carried on at an unfinished turn/);
  await waitForJobs();
  const first = s.world.calls[0] as Call;
  assert.ok(adjacent(first.args, "--resume", UUID_OPERATOR), first.args.join(" "));
  assert.match(first.stdin ?? "", /Your earlier conversation has been reopened/);
  const done = await osaRunStatus({ repo_dir: s.repo, run_id: s.runId });
  assert.ok(!("refusal" in done) && done.state === "finished", JSON.stringify(done));
});

for (const unsafe of ["merge", "index.lock", "reset"] as const) {
  scenario(`AC18: ${unsafe === "merge" ? "a merge in progress" : unsafe === "index.lock" ? "a held .git/index.lock" : "the commit that closed the setup no longer on the branch"} refuses the resume, explains why, calls no provider and changes nothing`, { timeout: REFUSED_TEST_MS }, async () => {
    const s = await copyOf("stalled");
    s.world.calls = [];
    s.world.behave = () => "ok";
    if (unsafe === "merge") {
      git(s.repo, "branch", "-M", "main");
      git(s.repo, "checkout", "-q", "-b", "side", "HEAD~1");
      await writeFile(join(s.repo, "clash.txt"), "side\n", "utf8");
      git(s.repo, "add", "clash.txt");
      git(s.repo, "commit", "-q", "-m", "side");
      git(s.repo, "checkout", "-q", "main");
      await writeFile(join(s.repo, "clash.txt"), "main\n", "utf8");
      git(s.repo, "add", "clash.txt");
      git(s.repo, "commit", "-q", "-m", "main");
      try {
        git(s.repo, "merge", "side");
      } catch {
        // the conflict is the point
      }
    } else if (unsafe === "index.lock") {
      await writeFile(join(s.repo, ".git", "index.lock"), "", "utf8");
    } else {
      // Rewrites the history under the build: the same files, but the commits it recorded are gone from the branch.
      const boundary = git(s.repo, "log", "-1", "--format=%H", "--grep", "initial phase context");
      git(s.repo, "reset", "-q", "--soft", `${boundary}~1`);
      git(s.repo, "commit", "-q", "-m", "squashed");
    }
    const before = repoState(s.repo);
    const carried = await startOsaBuild({ repo_dir: s.repo, run_id: s.runId, spec_sha256: s.specSha, decision: "lock", accept_risky_assumptions: false }, s.deps);
    assert.ok(!("refusal" in carried) && carried.status === "started", JSON.stringify(carried));
    await waitForJobs();
    const result = await osaRunStatus({ repo_dir: s.repo, run_id: s.runId });
    assert.ok(!("refusal" in result));
    const text = JSON.stringify(result);
    // A held index.lock is also hit by git itself earlier in the carry-on, which says the same thing in its own words.
    assert.match(text, unsafe === "merge" ? /The build cannot be resumed safely: .*a merge is in progress.*Nothing was changed\./ : unsafe === "index.lock" ? /index\.lock/ : /no longer (contains|holds) the commit that closed the setup before phase 1.*Nothing was changed\./);
    assert.equal(s.world.calls.length, 0, "no provider was called");
    assert.equal(repoState(s.repo), before, "HEAD, refs, index and working tree are as they were");
  });
}

scenario("AC19: a run stopped with osa_cancel stays final even when it has a turn ledger", { timeout: REFUSED_TEST_MS }, async () => {
  const s = await copyOf("stalled");
  assert.ok((await readTurnLedger(s.repo, s.runId))?.entries.some((e) => e.slot_index === 1), "the run has a ledger entry for the cut-off turn");
  // What osa_cancel leaves behind: a result file marked cancelled (see startOsaBuild's own cancel record).
  await writeFile(`${s.repo}/.osa/runs/${s.runId}/mcp-result.json`, JSON.stringify({ finished_at: new Date().toISOString(), report: null, error: null, cancelled: true }, null, 2) + "\n", "utf8");
  const before = repoState(s.repo);
  const again = await startOsaBuild({ repo_dir: s.repo, run_id: s.runId, spec_sha256: s.specSha, decision: "lock", accept_risky_assumptions: false }, s.deps);
  assert.ok("refusal" in again, "a cancelled build is not carried on");
  assert.equal(s.world.calls.length, 0);
  assert.equal(repoState(s.repo), before);
  const st = await osaRunStatus({ repo_dir: s.repo, run_id: s.runId });
  assert.ok(!("refusal" in st) && st.state === "cancelled", JSON.stringify(st));
});
