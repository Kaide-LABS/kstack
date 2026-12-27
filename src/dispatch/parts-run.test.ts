// The part runner (SW5 build plan, step 4): one runDispatch per part worktree, with the part's state recorded in parts.json. Real temporary git
// repositories; runDispatch is always an injected fake, so no provider is spawned.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode, InternalError, RunCancelledError } from "../domain/errors.ts";
import { RunConfig } from "../domain/run.ts";
import { runProcess } from "../util/exec.ts";
import { buildTurnsPath, partLockPath } from "../util/paths.ts";
import { readPartsIndex, upsertPart } from "./parts-index.ts";
import { runPart, type PartRunInput } from "./parts-run.ts";
import type { RunDispatchDeps, RunResult } from "./run-loop.ts";
import { readTurnLedger } from "./turn-ledger.ts";

const GIT_TIMEOUT_MS = 120_000;
const OSA_RUN = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";
const PHASE_RUN = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
const OTHER_RUN = "2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e";
const TEMPLATE_RUN = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const MISSING_COMMIT = "f".repeat(40);

const TEMPLATE: RunConfig = RunConfig.parse({
  run_id: TEMPLATE_RUN,
  repo_dir: "/template/unused",
  executor_providers: ["claude-code", "codex-cli"],
  turn_timeout_ms: 60_000,
  phase: 1,
  spec_path: "PHASE_1_SPEC.md",
  baby_prd_path: "baby_prd.md",
  context_path: "context.md",
});

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ command: "git", args, cwd, timeoutMs: GIT_TIMEOUT_MS });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function makeRepo(): Promise<{ repoDir: string; baseSha: string; rootDir: string }> {
  const repoDir = await mkdtemp(join(tmpdir(), "osa-part-run-repo-"));
  const rootDir = await mkdtemp(join(tmpdir(), "osa-part-run-root-"));
  await git(repoDir, ["init", "--quiet", "-b", "main"]);
  await git(repoDir, ["config", "user.email", "test@example.com"]);
  await git(repoDir, ["config", "user.name", "Test"]);
  await git(repoDir, ["commit", "--quiet", "--allow-empty", "-m", "base"]);
  return { repoDir, baseSha: await git(repoDir, ["rev-parse", "HEAD"]), rootDir };
}

async function cleanup(...dirs: string[]): Promise<void> {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

function runInput(repoDir: string, baseSha: string, rootDir: string, overrides: Partial<PartRunInput> = {}): PartRunInput {
  return {
    repoDir,
    osaRunId: OSA_RUN,
    phaseRunId: PHASE_RUN,
    phase: 1,
    letter: "A",
    baseSha,
    baseConfig: TEMPLATE,
    worktreeRoot: join(rootDir, "worktrees"),
    ...overrides,
  };
}

function result(overrides: Partial<RunResult> = {}): RunResult {
  return { ok: true, exitCode: ExitCode.OK, turns: [], halt: null, problems: [], warnings: [], ...overrides };
}

interface Call {
  readonly turnPlanDuringRun: unknown;
  readonly config: RunConfig;
  readonly deps: RunDispatchDeps | undefined;
  readonly stateDuringRun: string | undefined;
}

function fakeDispatch(repoDir: string, outcome: RunResult | Error) {
  const calls: Call[] = [];
  const fn = async (config: RunConfig, deps?: RunDispatchDeps): Promise<RunResult> => {
    const index = await readPartsIndex(repoDir, OSA_RUN);
    calls.push({ config, deps, stateDuringRun: index?.entries[0]?.state, turnPlanDuringRun: index?.entries[0]?.turn_plan });
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  return { fn, calls };
}

test("a part whose run succeeds is recorded built, and was running while it ran", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const dispatch = fakeDispatch(repoDir, result());
    const out = await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: dispatch.fn });
    assert.equal(out.state, "built");
    assert.equal(out.reason, null);
    assert.ok(out.worktreePath !== null && existsSync(out.worktreePath));
    assert.equal(out.branch, `osa/${OSA_RUN.slice(0, 8)}/part-p1-a`);
    assert.equal(dispatch.calls.length, 1);
    assert.equal(dispatch.calls[0]?.stateDuringRun, "running");
    const index = await readPartsIndex(repoDir, OSA_RUN);
    assert.deepEqual(index?.entries.map((e) => ({ name: e.name, state: e.state, phase_run_id: e.phase_run_id })), [{ name: "p1-a", state: "built", phase_run_id: PHASE_RUN }]);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a part whose run fails is recorded failed, and the failure is returned without throwing", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const dispatch = fakeDispatch(repoDir, result({ ok: false, exitCode: ExitCode.TURN_TIMEOUT, problems: ["the turn timed out"] }));
    const out = await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: dispatch.fn });
    assert.equal(out.state, "failed");
    assert.equal(out.runResult?.exitCode, ExitCode.TURN_TIMEOUT);
    assert.equal((await readPartsIndex(repoDir, OSA_RUN))?.entries[0]?.state, "failed");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a part whose run is stopped by the token cap is recorded stopped", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const stop = result({ ok: false, exitCode: ExitCode.RUN_HALTED, stopReason: "the token cap of 1000 was reached", problems: ["the token cap of 1000 was reached"] });
    const dispatch = fakeDispatch(repoDir, stop);
    const out = await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: dispatch.fn });
    assert.equal(out.state, "stopped");
    assert.equal((await readPartsIndex(repoDir, OSA_RUN))?.entries[0]?.state, "stopped");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a part whose run is cancelled is recorded stopped, not thrown", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const dispatch = fakeDispatch(repoDir, new RunCancelledError("the run was cancelled"));
    const out = await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: dispatch.fn });
    assert.equal(out.state, "stopped");
    assert.equal(out.runResult?.exitCode, ExitCode.RUN_CANCELLED);
    assert.equal((await readPartsIndex(repoDir, OSA_RUN))?.entries[0]?.state, "stopped");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a refused worktree returns a failed result with the reason, never calls runDispatch, and never records the part as running", async () => {
  const { repoDir, rootDir } = await makeRepo();
  try {
    const dispatch = fakeDispatch(repoDir, result());
    const out = await runPart(runInput(repoDir, MISSING_COMMIT, rootDir), { runDispatchFn: dispatch.fn });
    assert.equal(out.state, "failed");
    assert.equal(out.worktreePath, null);
    assert.equal(out.branch, null);
    assert.equal(out.runResult, null);
    assert.match(out.reason ?? "", /is not a commit in this repository/);
    assert.equal(dispatch.calls.length, 0);
    assert.equal(await readPartsIndex(repoDir, OSA_RUN), null);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("the run config for a part is the worktree, the phase run id, the OSA run as ledger, and no reviewer", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const dispatch = fakeDispatch(repoDir, result());
    const out = await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: dispatch.fn });
    const config = dispatch.calls[0]?.config;
    assert.ok(config !== undefined);
    assert.equal(config.repo_dir, out.worktreePath);
    assert.equal(config.run_id, PHASE_RUN);
    assert.equal(config.ledger_run_id, OSA_RUN);
    assert.equal(config.reviewer_provider, null);
    assert.equal(config.phase, 1);
    assert.equal(config.spec_path, TEMPLATE.spec_path);
    assert.ok(RunConfig.safeParse(config).success, "the part's run config is a valid RunConfig");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("the run config for a part is builder-only, even when the template is not", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const dispatch = fakeDispatch(repoDir, result());
    await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: dispatch.fn });
    assert.equal(dispatch.calls[0]?.config.builder_only, true);
    assert.equal(dispatch.calls[0]?.config.reviewer_provider, null);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("the run gets no suite gate, even when the caller's dispatch deps carry none", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const dispatch = fakeDispatch(repoDir, result());
    await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: dispatch.fn, dispatchDeps: { maxRunTokens: 1000 } });
    assert.equal(dispatch.calls[0]?.deps?.suiteGate, undefined);
    assert.equal(dispatch.calls[0]?.deps?.maxRunTokens, 1000);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a part keeps the phase run id it was given: a different one is refused before any worktree or runDispatch", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    await upsertPart(repoDir, OSA_RUN, { phase: 1, part: "A", name: "p1-a", phase_run_id: OTHER_RUN, state: "pending", updated_at: "2026-12-01T10:00:00.000Z" });
    const dispatch = fakeDispatch(repoDir, result());
    await assert.rejects(runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: dispatch.fn }), InternalError);
    assert.equal(dispatch.calls.length, 0);
    assert.equal((await readPartsIndex(repoDir, OSA_RUN))?.entries[0]?.state, "pending");
    assert.equal(existsSync(join(rootDir, "worktrees", "p1-a")), false, "the refused part has no worktree folder");
    assert.equal(await git(repoDir, ["branch", "--list", `osa/${OSA_RUN.slice(0, 8)}/part-p1-a`]), "", "the refused part has no branch");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a template whose phase differs from the part's phase is refused before anything is created", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const dispatch = fakeDispatch(repoDir, result());
    await assert.rejects(runPart(runInput(repoDir, baseSha, rootDir, { phase: 2 }), { runDispatchFn: dispatch.fn }), InternalError);
    assert.equal(dispatch.calls.length, 0);
    assert.equal(await readPartsIndex(repoDir, OSA_RUN), null);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

/** A pid of a process that has already exited: a child started and waited for, so no live process holds it. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" });
  return child.pid ?? 0;
}

/** The state of a part after a process was killed while it ran: recorded `running`, with its lock held by `pid`. */
async function killedWhileRunning(repoDir: string, pid: number): Promise<void> {
  await upsertPart(repoDir, OSA_RUN, { phase: 1, part: "A", name: "p1-a", phase_run_id: PHASE_RUN, state: "running", updated_at: "2026-12-01T10:00:00.000Z" });
  await mkdir(join(repoDir, ".osa", "runs", OSA_RUN, "parts", "p1-a"), { recursive: true });
  await writeFile(partLockPath(repoDir, OSA_RUN, "p1-a"), `${JSON.stringify({ pid, runId: OSA_RUN, host: hostname(), acquiredAt: "2026-12-01T10:00:00.000Z" }, null, 2)}\n`, "utf8");
}

test("a part is noted as started only when its list of turns exists, so one that was killed before its first turn is carried on in its own worktree", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const install = [process.execPath, "-e", "require('fs').writeFileSync('installed.txt', 'x'); process.exit(require('fs').existsSync('fail') ? 1 : 0)"];
    const seen: (number | null)[] = [];
    // The first thing after the part is noted as started is its install step: what is on disk there is what a kill leaves.
    const share = { run: async (input: { readonly worktreeDir: string }) => {
      seen.push((await readTurnLedger(input.worktreeDir, OSA_RUN))?.entries.length ?? null);
      assert.equal((await readPartsIndex(repoDir, OSA_RUN))?.entries[0]?.state, "running");
      throw new Error("stopped here");
    } };
    const first = fakeDispatch(repoDir, result());
    await assert.rejects(runPart({ ...runInput(repoDir, baseSha, rootDir), installCommand: install, installShare: share as never }, { runDispatchFn: first.fn }), /stopped here/);
    assert.deepEqual(seen, [0], "the list is there, with no turn in it");
    await killedWhileRunning(repoDir, deadPid());
    const second = fakeDispatch(repoDir, result());
    const out = await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: second.fn });
    assert.equal(out.state, "built", out.reason ?? "");
    assert.equal(second.calls.length, 1);
    assert.equal(second.calls[0]?.deps?.turnResume?.completed.length, 0);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a part recorded running by a process that was killed: its stale lock is reclaimed, and the part is then carried on only from its own ledger, so with its ledger lost it is refused, nothing runs, and the lock is released", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const first = fakeDispatch(repoDir, result({ ok: false, exitCode: ExitCode.RUN_HALTED, stopReason: "the token cap of 1000 was reached", problems: ["the token cap of 1000 was reached"] }));
    const made = await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: first.fn });
    assert.equal(made.state, "stopped");
    await rm(buildTurnsPath(made.worktreePath ?? "", OSA_RUN));
    await killedWhileRunning(repoDir, deadPid());

    const second = fakeDispatch(repoDir, result());
    const out = await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: second.fn });
    assert.equal(out.state, "failed");
    assert.doesNotMatch(out.reason ?? "", /held by a live process/, "the dead holder's lock is not a reason to refuse");
    assert.match(out.reason ?? "", /cannot be carried on/, out.reason ?? "");
    assert.match(out.reason ?? "", /Nothing was changed/);
    assert.equal(second.calls.length, 0, "nothing ran without a proven position");
    assert.equal(existsSync(partLockPath(repoDir, OSA_RUN, "p1-a")), false, "its lock is released");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a part recorded running whose lock is held by a live process is refused with that reason, and nothing is run or changed", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const first = fakeDispatch(repoDir, result({ ok: false, exitCode: ExitCode.RUN_HALTED, stopReason: "the token cap of 1000 was reached", problems: ["the token cap of 1000 was reached"] }));
    await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: first.fn });
    await killedWhileRunning(repoDir, process.pid);

    const second = fakeDispatch(repoDir, result());
    const out = await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: second.fn });
    assert.equal(out.state, "failed");
    assert.match(out.reason ?? "", /its lock is held by a live process/);
    assert.match(out.reason ?? "", /Nothing was changed/);
    assert.equal(second.calls.length, 0);
    assert.equal((await readPartsIndex(repoDir, OSA_RUN))?.entries[0]?.state, "running");
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a part recorded failed does not claim it resumes: it is refused with the reason and not run again", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const first = fakeDispatch(repoDir, result({ ok: false, exitCode: ExitCode.TURN_TIMEOUT, problems: ["the turn timed out"] }));
    await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: first.fn });
    const second = fakeDispatch(repoDir, result());
    const out = await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: second.fn });
    assert.equal(out.state, "failed");
    assert.equal(second.calls.length, 0);
    assert.doesNotMatch(out.reason ?? "", /resumes from its own record/);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("the part's letter and declared files reach its runDispatch, for each part", async () => {
  for (const [letter, files] of [["A", ["src/clamp.ts", "src/clamp.test.ts"]], ["B", ["src/edge.ts"]]] as const) {
    const { repoDir, baseSha, rootDir } = await makeRepo();
    try {
      const dispatch = fakeDispatch(repoDir, result());
      const phaseRunId = letter === "A" ? PHASE_RUN : OTHER_RUN;
      const out = await runPart(runInput(repoDir, baseSha, rootDir, { letter, phaseRunId, files }), { runDispatchFn: dispatch.fn });
      assert.equal(out.state, "built");
      assert.equal(dispatch.calls.length, 1);
      assert.deepEqual(dispatch.calls[0]?.deps?.partLabel, { name: `p1-${letter.toLowerCase()}`, worktree: out.worktreePath, letter, files });
    } finally {
      await cleanup(repoDir, rootDir);
    }
  }
});

test("a part run without declared files passes no part label, as before", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const dispatch = fakeDispatch(repoDir, result());
    await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: dispatch.fn });
    assert.equal(dispatch.calls[0]?.deps?.partLabel, undefined);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("a part not yet recorded gets its letter's turn plan, written to parts.json and kept through later states", async () => {
  const { repoDir, baseSha, rootDir } = await makeRepo();
  try {
    const dispatch = fakeDispatch(repoDir, result());
    await runPart(runInput(repoDir, baseSha, rootDir, { letter: "B" }), { runDispatchFn: dispatch.fn });
    assert.deepEqual(dispatch.calls[0]?.config.part_plan, { letter_index: 1, second_pass: "when-blocked" });
    // Already on disk when the part's run starts, so a crash during the first turn leaves a plan to resume from.
    assert.deepEqual(dispatch.calls[0]?.turnPlanDuringRun, { second_pass: "when-blocked", providers: ["codex-cli", "claude-code"] });
    const entry = (await readPartsIndex(repoDir, OSA_RUN))?.entries[0];
    assert.equal(entry?.state, "built");
    assert.deepEqual(entry?.turn_plan, { second_pass: "when-blocked", providers: ["codex-cli", "claude-code"] });
    assert.ok(entry !== undefined);
    await assert.rejects(upsertPart(repoDir, OSA_RUN, { ...entry, turn_plan: { second_pass: "never", providers: ["codex-cli"] } }), /keeps the turn plan/);
  } finally {
    await cleanup(repoDir, rootDir);
  }
});

test("an unfinished part with no turn plan, or one planned on other providers, is refused with nothing changed", async () => {
  for (const turn_plan of [undefined, { second_pass: "never" as const, providers: ["codex-cli" as const] }]) {
    for (const state of ["pending", "running"] as const) {
      const { repoDir, baseSha, rootDir } = await makeRepo();
      try {
        const entry = { phase: 1, part: "A" as const, name: "p1-a", phase_run_id: PHASE_RUN, updated_at: "2026-12-01T10:00:00.000Z", ...(turn_plan !== undefined ? { turn_plan } : {}) };
        await upsertPart(repoDir, OSA_RUN, { ...entry, state: "pending" });
        if (state === "running") await upsertPart(repoDir, OSA_RUN, { ...entry, state });
        const before = JSON.stringify(await readPartsIndex(repoDir, OSA_RUN));
        const dispatch = fakeDispatch(repoDir, result());
        const out = await runPart(runInput(repoDir, baseSha, rootDir), { runDispatchFn: dispatch.fn });
        assert.equal(out.state, "failed");
        assert.match(out.reason ?? "", turn_plan === undefined ? /no turn plan.*Nothing was changed/ : /would now run on.*Nothing was changed/);
        assert.equal(dispatch.calls.length, 0);
        assert.equal(JSON.stringify(await readPartsIndex(repoDir, OSA_RUN)), before);
        assert.equal(existsSync(join(rootDir, "worktrees")), false);
      } finally {
        await cleanup(repoDir, rootDir);
      }
    }
  }
});
