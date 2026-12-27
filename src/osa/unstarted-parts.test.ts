import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { forgetPart, readPartsIndex, upsertPart } from "../dispatch/parts-index.ts";
import { ensureTurnLedger, readTurnLedger } from "../dispatch/turn-ledger.ts";
import { readWorktreeRegistry } from "../dispatch/worktree-registry.ts";
import { acquireLockAt, releaseLockAt } from "../util/lock.ts";
import { partLockPath } from "../util/paths.ts";
import { createPartWorktree } from "../verify/worktree.ts";
import { tempGitRepo } from "./fixtures.test.ts";
import { clearUnstartedParts } from "./unstarted-parts.ts";

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" }).trim();

/** A run with one part, set up as far as `running`, whose builder has not started. */
async function setUp(state: "none" | "pending" | "running" | "built" = "running"): Promise<{ repoDir: string; runId: string; path: string; branch: string; root: string }> {
  const repoDir = await realpath(await tempGitRepo());
  const root = await realpath(await mkdtemp(join(tmpdir(), "kstack-unstarted-")));
  const runId = randomUUID();
  const made = await createPartWorktree({ repoDir, root, runId, part: "p1-a", baseSha: git(repoDir, "rev-parse", "HEAD") });
  if (!made.created) throw new Error(made.reason);
  const entry = { phase: 1, part: "A" as const, name: "p1-a", phase_run_id: randomUUID(), updated_at: "2026-12-01T10:00:00.000Z" };
  const order = ["pending", "running", "built"] as const;
  if (state !== "none") for (const s of order.slice(0, order.indexOf(state) + 1)) await upsertPart(repoDir, runId, { ...entry, state: s });
  return { repoDir, runId, path: made.path, branch: made.branch, root };
}
/** What a builder's ledger in `dir` holds once its first turn has started. */
async function writeStartedTurn(dir: string, runId: string): Promise<void> {
  const path = join(dir, ".osa", "runs", runId, "build-turns.json");
  await mkdir(dirname(path), { recursive: true });
  const entry = {
    phase: 1, phase_run_id: randomUUID(), part: "p1-a", turn_index: 0, slot_index: 0, archetype: "executor", provider: "codex-cli", session: { support: "none", id: null, mode: "none" }, state: "started",
    head_before: git(dir, "rev-parse", "HEAD"), commits: [], handoff_path: "x.json", failure_kind: null, started_at: "2026-12-01T10:00:00.000Z", ended_at: null,
  };
  await writeFile(path, JSON.stringify({ schema_version: 1, osa_run_id: runId, entries: [entry] }));
  assert.equal((await readTurnLedger(dir, runId))?.entries.length, 1);
}
const branches = (repoDir: string): string => git(repoDir, "branch", "--list", "osa/*");

for (const state of ["none", "pending", "running"] as const) {
  test(`a part that never started (${state} in the index) is cleared, so it can be made again`, async () => {
    const r = await setUp(state);
    assert.deepEqual(await clearUnstartedParts(r.repoDir, r.runId), ["p1-a"]);
    assert.ok(!existsSync(r.path));
    assert.equal(branches(r.repoDir), "");
    assert.deepEqual((await readPartsIndex(r.repoDir, r.runId))?.entries ?? [], []);
    assert.equal((await readWorktreeRegistry(r.repoDir, r.runId))?.entries[0]?.state, "removed");
    assert.deepEqual(await clearUnstartedParts(r.repoDir, r.runId), [], "and only once");
    assert.equal((await createPartWorktree({ repoDir: r.repoDir, root: r.root, runId: r.runId, part: "p1-a", baseSha: git(r.repoDir, "rev-parse", "HEAD") })).created, true);
  });
}

test("a project in a folder of a larger repository: the builder's ledger is found there, so a builder that has started stays as it is", async () => {
  const top = await realpath(await tempGitRepo());
  const project = join(top, "pkg");
  await mkdir(project);
  await writeFile(join(project, "a.txt"), "x\n");
  git(top, "add", "-A");
  git(top, "commit", "-qm", "project");
  const baseSha = git(top, "rev-parse", "HEAD");
  for (const started of [true, false]) {
    const root = await realpath(await mkdtemp(join(tmpdir(), "kstack-unstarted-")));
    const runId = randomUUID();
    const made = await createPartWorktree({ repoDir: project, root, runId, part: "p1-a", baseSha });
    if (!made.created) throw new Error(made.reason);
    const entry = { phase: 1, part: "A" as const, name: "p1-a", phase_run_id: randomUUID(), updated_at: "2026-12-01T10:00:00.000Z" };
    for (const state of ["pending", "running"] as const) await upsertPart(project, runId, { ...entry, state });
    if (started) await writeStartedTurn(join(made.path, "pkg"), runId);
    assert.deepEqual(await clearUnstartedParts(project, runId), started ? [] : ["p1-a"]);
    assert.equal(existsSync(made.path), started);
  }
});

test("a half made worktree and files left in one are moved aside, never deleted", async () => {
  const r = await setUp("pending");
  await writeFile(join(r.path, "from-the-install.txt"), "keep me\n");
  git(r.repoDir, "worktree", "lock", r.path);
  assert.deepEqual(await clearUnstartedParts(r.repoDir, r.runId), ["p1-a"]);
  const [aside] = (await readdir(r.root)).filter((n) => n.startsWith("p1-a.unused-"));
  assert.equal(await readFile(join(r.root, aside as string, "from-the-install.txt"), "utf8"), "keep me\n");
  assert.equal((await createPartWorktree({ repoDir: r.repoDir, root: r.root, runId: r.runId, part: "p1-a", baseSha: git(r.repoDir, "rev-parse", "HEAD") })).created, true);
});

test("nothing somebody left in the folder is deleted: not a file git ignores, and not a commit without a branch", async () => {
  const r = await setUp();
  await writeFile(join(r.repoDir, ".git", "info", "exclude"), ".env\n");
  await writeFile(join(r.path, ".env"), "KEEP=1\n");
  git(r.path, "checkout", "-q", "--detach");
  git(r.path, "commit", "--allow-empty", "-m", "first of mine");
  git(r.path, "commit", "--allow-empty", "-m", "second of mine");
  const mine = git(r.path, "rev-parse", "HEAD");
  git(r.path, "checkout", "-q", r.branch);
  assert.deepEqual(await clearUnstartedParts(r.repoDir, r.runId), ["p1-a"]);
  const [aside] = (await readdir(r.root)).filter((n) => n.startsWith("p1-a.unused-"));
  assert.equal(await readFile(join(r.root, aside as string, ".env"), "utf8"), "KEEP=1\n");
  const kept = git(r.repoDir, "for-each-ref", "--format=%(objectname)", "refs/heads/kstack-unused/");
  assert.equal(kept, mine, "one branch for the two commits");
  assert.equal(branches(r.repoDir), "");
});

test("a part with any sign of work, a live lock, or a record that cannot be read stays as it is", async () => {
  const signs: Record<string, (r: Awaited<ReturnType<typeof setUp>>) => Promise<void> | void> = {
    "a commit on its branch": (r) => void git(r.path, "commit", "--allow-empty", "-m", "work"),
    "a turn in its ledger, with nothing committed yet": (r) => writeStartedTurn(r.path, r.runId),
    "a ledger that cannot be read": async (r) => {
      const path = join(r.path, ".osa", "runs", r.runId, "build-turns.json");
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "{");
    },
    "a live lock": async (r) => {
      const path = partLockPath(r.repoDir, r.runId, "p1-a");
      await mkdir(dirname(path), { recursive: true });
      await acquireLockAt(path, r.runId);
    },
  };
  for (const [name, sign] of Object.entries(signs)) {
    const r = await setUp();
    await sign(r);
    assert.deepEqual(await clearUnstartedParts(r.repoDir, r.runId), [], name);
    assert.ok(existsSync(r.path), name);
    assert.notEqual(branches(r.repoDir), "", name);
    assert.equal((await readPartsIndex(r.repoDir, r.runId))?.entries.length, 1, name);
  }
  const built = await setUp("built");
  assert.deepEqual(await clearUnstartedParts(built.repoDir, built.runId), []);
  await assert.rejects(forgetPart(built.repoDir, built.runId, "p1-a"), /is built/);
});

/** A folder held for a moment, as Windows does right after a kill: the move fails that many times. */
const held = (times: number): typeof rename => {
  let left = times;
  return async (from, to) => {
    if (left-- > 0) throw Object.assign(new Error(`EPERM: ${String(from)}`), { code: "EPERM" });
    await rename(from, to);
  };
};

test("a part whose folder is held for a moment is cleared on a later try", async () => {
  const r = await setUp("pending");
  await writeFile(join(r.path, "from-the-install.txt"), "keep me\n");
  assert.deepEqual(await clearUnstartedParts(r.repoDir, r.runId, { rename: held(2), waitsMs: [1, 1, 1] }), ["p1-a"]);
  assert.equal((await createPartWorktree({ repoDir: r.repoDir, root: r.root, runId: r.runId, part: "p1-a", baseSha: git(r.repoDir, "rev-parse", "HEAD") })).created, true);
});

test("a part that stays held is said plainly, without a path, and nothing is deleted", async () => {
  const r = await setUp("pending");
  await writeFile(join(r.path, "from-the-install.txt"), "keep me\n");
  await assert.rejects(clearUnstartedParts(r.repoDir, r.runId, { rename: held(99), waitsMs: [1, 1] }), (err: Error) => {
    assert.match(err.message, /^Part p1-a was set up, and KStack could not clear it away[^\n]*\(EPERM\)[^\n]*Nothing was built\.$/);
    assert.ok(!err.message.includes(r.root) && !err.message.includes(r.repoDir), err.message);
    return true;
  });
  assert.equal(await readFile(join(r.path, "from-the-install.txt"), "utf8"), "keep me\n");
});

test("a part branch that git will not delete stops the clearing with a reason, and it is finished once the branch is free", async () => {
  const r = await setUp();
  const other = join(r.root, "elsewhere");
  git(r.repoDir, "worktree", "add", "-q", "-f", other, r.branch);
  await assert.rejects(clearUnstartedParts(r.repoDir, r.runId, { waitsMs: [1] }), /git would not delete its branch/);
  git(r.repoDir, "worktree", "remove", other);
  assert.deepEqual(await clearUnstartedParts(r.repoDir, r.runId, { waitsMs: [1] }), ["p1-a"]);
  assert.equal(branches(r.repoDir), "");
});

test("a part that never reached the parts index, whose folder went and whose branch git would not delete, is cleared by the next try, not skipped for good", async () => {
  const r = await setUp("none");
  // Git refuses to delete a branch while another process holds the lock file of its ref.
  const lock = join(r.repoDir, ".git", "refs", "heads", `${r.branch}.lock`);
  await writeFile(lock, "");
  await assert.rejects(clearUnstartedParts(r.repoDir, r.runId, { waitsMs: [1] }), /git would not delete its branch/);
  assert.ok(!existsSync(r.path), "the folder is gone, the branch is not");
  assert.equal((await readWorktreeRegistry(r.repoDir, r.runId))?.entries[0]?.state, "removed");
  await assert.rejects(clearUnstartedParts(r.repoDir, r.runId, { waitsMs: [1] }), /git would not delete its branch/, "said again, and nothing is built, while the branch is held");
  await rm(lock);
  assert.deepEqual(await clearUnstartedParts(r.repoDir, r.runId, { waitsMs: [1] }), ["p1-a"]);
  assert.equal(branches(r.repoDir), "");
  assert.equal((await createPartWorktree({ repoDir: r.repoDir, root: r.root, runId: r.runId, part: "p1-a", baseSha: git(r.repoDir, "rev-parse", "HEAD") })).created, true);
});

test("a branch of a removed part that somebody has committed on stays as it is", async () => {
  const r = await setUp("none");
  const lock = join(r.repoDir, ".git", "refs", "heads", `${r.branch}.lock`);
  await writeFile(lock, "");
  await assert.rejects(clearUnstartedParts(r.repoDir, r.runId, { waitsMs: [] }), /git would not delete its branch/);
  await rm(lock);
  git(r.repoDir, "switch", "-q", r.branch);
  git(r.repoDir, "commit", "-q", "--allow-empty", "-m", "mine");
  const mine = git(r.repoDir, "rev-parse", "HEAD");
  git(r.repoDir, "switch", "-q", "-");
  assert.deepEqual(await clearUnstartedParts(r.repoDir, r.runId, { waitsMs: [] }), []);
  assert.equal(git(r.repoDir, "rev-parse", r.branch), mine);
});

test("a part that is not in the parts index and cannot be checked stops the build with the reason; a lock let go in time does not", async () => {
  const r = await setUp("none");
  const lock = partLockPath(r.repoDir, r.runId, "p1-a");
  await mkdir(dirname(lock), { recursive: true });
  await acquireLockAt(lock, r.runId);
  await assert.rejects(clearUnstartedParts(r.repoDir, r.runId, { waitsMs: [1] }), /Part p1-a was set up[^\n]*\(another process seems to hold its lock\)/);
  assert.ok(existsSync(r.path));
  setTimeout(() => void releaseLockAt(lock), 100);
  assert.deepEqual(await clearUnstartedParts(r.repoDir, r.runId, { waitsMs: [200, 400, 800] }), ["p1-a"]);
});

test("a build that is carried on clears only a part it cannot go on from: not one that is noted and not started, nor one with a list of turns, nor another phase's", async () => {
  const only = { onlyUnlisted: ["p1-a"] };
  for (const [state, ledger, cleared] of [["none", false, true], ["running", false, true], ["pending", false, false], ["running", true, false]] as const) {
    const r = await setUp(state);
    if (ledger) await ensureTurnLedger(r.path, r.runId);
    assert.deepEqual(await clearUnstartedParts(r.repoDir, r.runId, { onlyUnlisted: ["p2-a"] }), [], "not asked for");
    assert.deepEqual(await clearUnstartedParts(r.repoDir, r.runId, only), cleared ? ["p1-a"] : [], `${state}, ${ledger ? "with" : "without"} a list of turns`);
    assert.equal(existsSync(r.path), !cleared);
  }
});
