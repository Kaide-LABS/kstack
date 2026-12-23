// The worktree retry against REAL git: another worktree's `commondir` is half written (empty) while the part's `git worktree add -b` runs, and a timer
// restores it. git makes the branch and then fails; the clean-up's `branch -D` reads the same admin files and fails the same way until the file is back.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import { readWorktreeRegistry } from "../dispatch/worktree-registry.ts";
import { runProcess } from "../util/exec.ts";
import { worktreeRunPrefix } from "../util/paths.ts";
import { ADD_RACE_RETRIES, createPartWorktree } from "./worktree.ts";

const RUN = "11111111-2222-4333-8444-555555555555";
const BRANCH = `osa/${worktreeRunPrefix(RUN)}/part-p1-b`;

async function git(cwd: string, args: readonly string[]) {
  return runProcess({ command: "git", args, cwd, timeoutMs: 60_000 });
}

/** A repository with a second worktree `other`, a base commit, and a real `git worktree add` that empties `other`'s commondir on its first call. */
async function setup(holdMs: number) {
  const repoDir = await tempGitRepo();
  const root = await mkdtemp(join(tmpdir(), "osa-wt-real-"));
  const baseSha = (await git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
  assert.equal((await git(repoDir, ["worktree", "add", "-b", "other", join(root, "other"), baseSha])).exitCode, 0);
  const commondir = join(repoDir, ".git", "worktrees", "other", "commondir");
  const saved = await readFile(commondir, "utf8");
  let adds = 0;
  let restored: Promise<void> = Promise.resolve();
  const runAdd = async (dir: string, br: string, path: string, sha: string) => {
    adds += 1;
    if (adds === 1) {
      await writeFile(commondir, "");
      restored = new Promise<void>((resolve) => setTimeout(() => void writeFile(commondir, saved).then(resolve), holdMs));
    }
    const done = await git(dir, ["-c", "core.autocrlf=false", "worktree", "add", "-b", br, path, sha]);
    return { exitCode: done.exitCode, stderr: done.stderr };
  };
  const cleanup = async (): Promise<void> => {
    await restored;
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  return { repoDir, root, baseSha, runAdd, adds: () => adds, restored: () => restored, cleanup };
}

for (const holdMs of [10, 20, 60, 150]) {
  test(`a real half-written commondir that lasts ${String(holdMs)} ms is waited out: one worktree, one branch`, { timeout: 60_000 }, async () => {
    const t = await setup(holdMs);
    try {
      const result = await createPartWorktree({ repoDir: t.repoDir, root: t.root, runId: RUN, part: "p1-b", baseSha: t.baseSha }, { runAdd: t.runAdd });
      await t.restored();
      assert.equal(result.created, true, JSON.stringify(result));
      // A short hold may be over before git reads the file (one add); a longer one needs the retry. Either way it is created, with a bounded number of adds.
      assert.ok(t.adds() >= 1 && t.adds() <= ADD_RACE_RETRIES + 1, `adds: ${String(t.adds())}`);
      assert.equal((await git(t.repoDir, ["branch", "--list", BRANCH])).stdout.split("\n").filter((l) => l.trim() !== "").length, 1, "the branch exists exactly once");
      assert.equal((await readWorktreeRegistry(t.repoDir, RUN))?.entries.find((e) => e.part === "p1-b")?.state, "created");
      const listed = (await git(t.repoDir, ["worktree", "list", "--porcelain"])).stdout.split("\n").filter((l) => l === `branch refs/heads/${BRANCH}`);
      assert.equal(listed.length, 1, "git lists the part's worktree once");
    } finally {
      await t.cleanup();
    }
  });
}

test("a real half-written commondir that outlasts the whole back-off: the part fails with the race message and nothing is silently left behind", { timeout: 60_000 }, async () => {
  const t = await setup(2_000);
  try {
    const started = Date.now();
    const result = await createPartWorktree({ repoDir: t.repoDir, root: t.root, runId: RUN, part: "p1-b", baseSha: t.baseSha }, { runAdd: t.runAdd });
    const waitedMs = Date.now() - started;
    assert.equal(result.created, false);
    const reason = result.created ? "" : result.reason;
    assert.match(reason, /failed to read .*worktrees\/other\/commondir/);
    assert.ok(t.adds() <= ADD_RACE_RETRIES + 1, `adds: ${String(t.adds())}`);
    assert.ok(waitedMs < 1_900, `the back-off is bounded: ${String(waitedMs)} ms`);
    await t.restored();
    const left = (await git(t.repoDir, ["rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`])).exitCode === 0;
    assert.ok(!left || /left behind/.test(reason), `a branch left behind must be said in the error: ${reason}`);
  } finally {
    await t.cleanup();
  }
});
