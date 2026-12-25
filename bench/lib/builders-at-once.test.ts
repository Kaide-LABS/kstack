// How many builders ran at once is what the harness's clock says, whatever the builder models type into their hand-over records. The real `runParts` (real
// scheduler, worktrees, run loop and ledger) with fake providers; then the benchmark's own reader on the files that run leaves. From the simulation
// `docs/osa/swarm-scale/sim-builders-at-once.ts` (branch docs/swarm-scale), where the old count was 1 to 4 for a run that truly had 4. No model is called.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { runParts } from "../../src/dispatch/parts-swarm.ts";
import { runDispatch, type RunDispatchDeps } from "../../src/dispatch/run-loop.ts";
import { readTurnLedger } from "../../src/dispatch/turn-ledger.ts";
import { InternalError } from "../../src/domain/errors.ts";
import { writeHandoffRecord } from "../../src/domain/relay.ts";
import { RunConfig, type ProviderId, type RawInvocationResult } from "../../src/domain/run.ts";
import { partsBalanceData } from "../../src/osa/parallel-phase.ts";
import type { ProviderAdapter } from "../../src/ports/provider-adapter.ts";
import { runProcess } from "../../src/util/exec.ts";
import { sha256File } from "../../src/util/hash.ts";
import { buildTurnsPath, handoffPath } from "../../src/util/paths.ts";
import { fakeBuild } from "./fake.ts";
import { collectRun } from "./measure.ts";
import { LARGE_TASKS_DIR, loadTask } from "./tasks.ts";

const OSA_RUN = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";
const LETTERS = ["A", "B", "C", "D"] as const;
const runIdOf = (letter: string): string => `3fa85f64-5717-4562-b3fc-2c963f66afa${String("abcd".indexOf(letter.toLowerCase()) + 1)}`;
const INPUTS = ["baby_prd.md", "context.md", "PHASE_1_SPEC.md"] as const;
const EXIT_OK: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const at = (ms: number): string => new Date(ms).toISOString();

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await runProcess({ command: "git", args, cwd, timeoutMs: 120_000 });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

async function tempDir(t: TestContext): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "osa-at-once-")));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

async function makeRepo(t: TestContext): Promise<string> {
  const repo = join(await tempDir(t), "repo");
  await mkdir(repo);
  await git(repo, "init", "--quiet", "-b", "main");
  await git(repo, "config", "user.email", "t@example.invalid");
  await git(repo, "config", "user.name", "t");
  for (const f of INPUTS) await writeFile(join(repo, f), `${f}\n`);
  await git(repo, "add", "-A");
  await git(repo, "commit", "--quiet", "-m", "base");
  return repo;
}

const configFor = (repoDir: string): RunConfig =>
  RunConfig.parse({
    run_id: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    repo_dir: repoDir,
    executor_providers: ["claude-code", "claude-code"],
    turn_timeout_ms: 60_000,
    phase: 1,
    spec_path: "PHASE_1_SPEC.md",
    baby_prd_path: "baby_prd.md",
    context_path: "context.md",
  });

const healthy = { cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] } as const;
const adapter: ProviderAdapter = {
  id: "claude-code",
  preflight: () => Promise.resolve({ provider: "claude-code", ...healthy }),
  resolveEffort: () => "low",
  buildInvocation: (req) => ({ command: "fake-cli", args: [], env: {}, cwd: req.repoDir, stdin: req.prompt }),
  interpretResult: (raw) => (raw.exitCode === 0 ? { ok: true, record: null, failure: null } : { ok: false, record: null, failure: new InternalError("fake-cli failed") }),
};

/** A fake builder process per part. The first `together` of them wait until that many are running, so the overlap is certain and not a matter of timing. */
function fakeBuilders(together: number): { readonly deps: Pick<RunDispatchDeps, "adapters" | "runProcessFn" | "preflightFn" | "sleepFn" | "networkRetryDelaysMs">; peak(): number } {
  let running = 0;
  let peak = 0;
  const runProcessFn: typeof runProcess = async (o) => {
    const part = basename(o.cwd);
    running += 1;
    peak = Math.max(peak, running);
    try {
      for (let i = 0; i < 3000 && peak < together; i++) await sleep(10);
      await sleep(20);
      await writeFile(join(o.cwd, `${part}.txt`), `${part}\n`);
      await git(o.cwd, "add", `${part}.txt`);
      await git(o.cwd, "commit", "--quiet", "-m", `${part} work`);
      const runId = part === "repo" ? configFor(o.cwd).run_id : runIdOf(part.slice(-1));
      await writeHandoffRecord(handoffPath(o.cwd, runId, 1, 0, "executor", "claude-code"), {
        schema_version: 1,
        run_id: runId,
        phase: 1,
        turn_index: 0,
        role: "executor",
        provider: "claude-code",
        model_tier: "high-volume-low-effort",
        started_at: at(0),
        completed_at: at(1000),
        repo: { branch: "x", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: ["1".repeat(40)] },
        spec_ref: { path: "x.md", sha256: "0".repeat(64) },
        artifacts_read: await Promise.all(INPUTS.map(async (path) => ({ path, sha256: await sha256File(join(o.cwd, path)) }))),
        artifacts_written: [{ path: `${part}.txt`, sha256: "a".repeat(64) }],
        status: "completed",
        work_done: "did work",
        next_steps: [],
        open_questions: [],
        halt: null,
      });
      return EXIT_OK;
    } finally {
      running -= 1;
    }
  };
  return {
    deps: {
      adapters: { "claude-code": adapter },
      runProcessFn,
      preflightFn: () =>
        Promise.resolve({ node: { found: true, version: "24.0.0", inRange: true }, git: { found: true, version: "2.54.0", inRange: true }, providers: [{ provider: "claude-code", ...healthy }], ok: true, problems: [] }),
      sleepFn: () => Promise.resolve(),
      networkRetryDelaysMs: [],
    },
    peak: () => peak,
  };
}

/** What a builder model might type as its start and end, for part `i` of a run around `now`. */
const TYPED: Readonly<Record<string, (i: number, now: number) => readonly [number, number]>> = {
  "one clock read, start = end": (i, now) => [now + i * 1000, now + i * 1000],
  "a guessed minute, one after another": (i, now) => [now + i * 60_000, now + (i + 1) * 60_000],
  "two overlap, two do not": (i, now) => (i < 2 ? [now, now + 60_000] : [now + i * 100_000, now + i * 100_000 + 60_000]),
  "all copy one made-up pair": (_i, now) => [now, now + 300_000],
};

const CASES = [
  { name: "4 seats, worktrees made together", seats: 4, concurrentWorktrees: true, builders: 4 },
  { name: "4 seats, worktrees made one at a time", seats: 4, concurrentWorktrees: false, builders: 4 },
  { name: "1 seat", seats: 1, concurrentWorktrees: true, builders: 1 },
] as const;

for (const c of CASES) {
  test(`${c.name}: ${String(c.builders)} at once, whatever the models type`, async (t) => {
    const repo = await makeRepo(t);
    const fake = fakeBuilders(c.seats);
    const baseSha = await git(repo, "rev-parse", "HEAD");
    const out = await runParts(
      {
        repoDir: repo,
        osaRunId: OSA_RUN,
        phase: 1,
        baseSha,
        baseConfig: configFor("/template/unused"),
        worktreeRoot: join(repo, "..", "worktrees"),
        parts: LETTERS.map((letter) => ({ letter, phaseRunId: runIdOf(letter), files: [`p1-${letter.toLowerCase()}.txt`] })),
        secondPass: "never",
        concurrentWorktrees: c.concurrentWorktrees,
      },
      { limits: { "claude-code": c.seats } as Partial<Record<ProviderId, number>>, dispatchDeps: fake.deps },
    );
    assert.equal(out.halted, false, out.reason ?? "");
    assert.equal(fake.peak(), c.builders, "the truth: fake processes in flight");

    for (const p of out.parts) {
      const [entry] = (await readTurnLedger(p.worktreePath ?? "", OSA_RUN))?.entries ?? [];
      const order = [entry?.started_at, entry?.slot_granted_at, entry?.process_ended_at, entry?.ended_at];
      assert.ok(order.every((x) => typeof x === "string"), `${p.name} has all four times`);
      assert.deepEqual([...order].sort(), order, `${p.name}: started, got its slot, process ended, closed`);
    }

    // The run folder as the pipeline leaves it: the parts index is there already; the fake benchmark run lends its measurement record.
    const task = await loadTask("fourmods", LARGE_TASKS_DIR);
    const lender = await tempDir(t);
    const lent = await fakeBuild({ task, variant: "sequential", repeat: 0, profile: "typical", seed: "s", repoDir: lender });
    const runDir = join(repo, ".osa", "runs", OSA_RUN);
    await writeFile(join(runDir, "measurements.json"), await readFile(join(lender, ".osa", "runs", lent, "measurements.json"), "utf8"));
    const balance = await partsBalanceData({ repoDir: repo, osaRunId: OSA_RUN, phase: 1, baseSha }, out);
    const events = (data: unknown): Promise<void> => writeFile(join(runDir, "events.jsonl"), `${JSON.stringify({ event: "parts_balance", data })}\n`);
    const read = async (): Promise<readonly [number | null | undefined, boolean | null | undefined]> => {
      const got = await collectRun(repo);
      return [got?.partInfo.builders_overlapped, got?.measured.parallel_engaged];
    };
    const now = Date.now();
    const typeInto = async (stamp: (i: number, now: number) => readonly [number, number]): Promise<void> => {
      for (const [i, p] of out.parts.entries()) {
        const dir = join(runDir, "parts", p.name, "handoff", "1");
        await mkdir(dir, { recursive: true });
        const [from, to] = stamp(i, now);
        await writeFile(join(dir, "000-executor-claude-code.json"), JSON.stringify({ role: "executor", started_at: at(from), completed_at: at(to) }));
      }
    };

    await events(balance);
    for (const [label, stamp] of Object.entries(TYPED)) {
      await typeInto(stamp);
      assert.deepEqual(await read(), [c.builders, c.builders > 1], label);
    }

    // The same run from a harness that did not record the two times: its ledgers are still read, and the count is unknown, whatever was typed.
    for (const p of out.parts) {
      const path = buildTurnsPath(p.worktreePath ?? "", OSA_RUN);
      const ledger = JSON.parse(await readFile(path, "utf8")) as { entries: Record<string, unknown>[] };
      for (const e of ledger.entries) {
        delete e["slot_granted_at"];
        delete e["process_ended_at"];
      }
      await writeFile(path, JSON.stringify(ledger));
      assert.equal((await readTurnLedger(p.worktreePath ?? "", OSA_RUN))?.entries.length, 1, "an old ledger is read");
    }
    await events(await partsBalanceData({ repoDir: repo, osaRunId: OSA_RUN, phase: 1, baseSha }, out));
    assert.deepEqual(await read(), [null, null], "an old ledger");
    await events({ ...balance, parts: balance.parts.map(({ builder_turns: _, ...old }) => old) });
    assert.deepEqual(await read(), [null, null], "an old event log");
  });
}

test("a turn that is not a part's builder is recorded exactly as before: neither new field is written", async (t) => {
  const repo = await makeRepo(t);
  // The same builder turn as a part's, but not labelled as one.
  const result = await runDispatch({ ...configFor(repo), builder_only: true, part_plan: { letter_index: 0, second_pass: "never" }, ledger_run_id: OSA_RUN }, fakeBuilders(1).deps);
  assert.equal(result.ok, true, result.problems.join("; "));
  const [entry] = (await readTurnLedger(repo, OSA_RUN))?.entries ?? [];
  assert.ok(entry !== undefined && entry.ended_at !== null);
  assert.ok(!("slot_granted_at" in entry) && !("process_ended_at" in entry));
});
