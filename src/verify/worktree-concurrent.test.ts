// Five parts create their worktrees at the same moment in ONE repository, the way the parts swarm does with `build.parallel.concurrentWorktrees`
// on: only the registry reads and writes are queued (`serialize`), `git worktree add` itself runs together. Git can fail one of them while another
// is half made ("failed to read .git/worktrees/<part>/commondir", seen on a Windows runner), so every creation must still end up created.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import { readWorktreeRegistry } from "../dispatch/worktree-registry.ts";
import { runProcess } from "../util/exec.ts";
import { worktreeRunPrefix } from "../util/paths.ts";
import { ADD_RACE_RETRIES, createPartWorktree, listWorktrees, type AddWorktree } from "./worktree.ts";

const RUN = "11111111-2222-4333-8444-555555555555";
const PARTS = ["p1-a", "p1-b", "p1-c", "p1-d", "p1-e"] as const;

function inOrder(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn);
    tail = run.catch(() => undefined);
    return run;
  };
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ command: "git", args, cwd, timeoutMs: 60_000 });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

test("five parts start at once on one repository and every worktree is created", { timeout: 120_000 }, async () => {
  const repoDir = await tempGitRepo();
  const root = await mkdtemp(join(tmpdir(), "osa-wt-concurrent-"));
  try {
    const baseSha = await git(repoDir, ["rev-parse", "HEAD"]);
    const serialize = inOrder();
    const results = await Promise.all(PARTS.map((part) => createPartWorktree({ repoDir, root, runId: RUN, part, baseSha }, { serialize })));
    assert.deepEqual(
      results.map((r) => (r.created ? "created" : r.reason)),
      PARTS.map(() => "created"),
    );
    for (const r of results) assert.ok(r.created && existsSync(join(r.path, ".git")), "the worktree has its .git file");
    const registry = await readWorktreeRegistry(repoDir, RUN);
    assert.deepEqual(registry?.entries.map((e) => e.state).sort(), PARTS.map(() => "created"));
    const listed = await listWorktrees(repoDir);
    assert.equal(listed.length, PARTS.length + 1, "git lists the main working tree and the five parts");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

const RACE_STDERR = "Preparing worktree (new branch 'x')\nfatal: failed to read .git/worktrees/p1-a/commondir: No error\n";

// The race itself cannot be made to happen on demand, so git's answer is scripted: the first tries fail the way the Windows runner's did, and leave
// the branch that `git worktree add -b` had already made; the next try is the real command.
test("git's failed-to-read-commondir race is tried again: the branch it left is removed and the worktree is then created", { timeout: 60_000 }, async () => {
  const repoDir = await tempGitRepo();
  const root = await mkdtemp(join(tmpdir(), "osa-wt-race-"));
  try {
    const baseSha = await git(repoDir, ["rev-parse", "HEAD"]);
    const branch = `osa/${worktreeRunPrefix(RUN)}/part-p1-b`;
    let tries = 0;
    const runAdd: AddWorktree = async (dir, br, path, sha) => {
      tries += 1;
      if (tries <= 2) {
        await git(dir, ["branch", br, sha]);
        return { exitCode: 128, stderr: RACE_STDERR };
      }
      const real = await runProcess({ command: "git", args: ["-c", "core.autocrlf=false", "worktree", "add", "-b", br, path, sha], cwd: dir, timeoutMs: 60_000 });
      return { exitCode: real.exitCode, stderr: real.stderr };
    };
    const result = await createPartWorktree({ repoDir, root, runId: RUN, part: "p1-b", baseSha }, { runAdd });
    assert.equal(result.created, true, JSON.stringify(result));
    assert.equal(tries, 3);
    assert.equal(await git(repoDir, ["rev-parse", "--verify", `refs/heads/${branch}`]), baseSha);
    assert.equal((await readWorktreeRegistry(repoDir, RUN))?.entries[0]?.state, "created");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("any other git failure is not tried again, and a race that never ends is reported after the last try", { timeout: 60_000 }, async () => {
  const repoDir = await tempGitRepo();
  const root = await mkdtemp(join(tmpdir(), "osa-wt-race-"));
  try {
    const baseSha = await git(repoDir, ["rev-parse", "HEAD"]);
    let other = 0;
    const once = await createPartWorktree({ repoDir, root, runId: RUN, part: "p1-a", baseSha }, { runAdd: async () => { other += 1; return { exitCode: 128, stderr: "fatal: some other failure\n" }; } });
    assert.equal(once.created, false);
    assert.equal(other, 1);
    let always = 0;
    const never = await createPartWorktree({ repoDir, root, runId: RUN, part: "p1-c", baseSha }, { runAdd: async () => { always += 1; return { exitCode: 128, stderr: RACE_STDERR }; } });
    assert.equal(never.created, false);
    assert.equal(always, ADD_RACE_RETRIES + 1);
    assert.match(never.created ? "" : never.reason, /failed to read .git\/worktrees\/p1-a\/commondir/);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

// The clean-up can also stop for a reason that is not the race: here `branch -D` is refused because the branch is checked out in another worktree.
// The branch stays, so the reason must say that it is left behind (the same message as when the back-off budget runs out).
test("a clean-up that stops with the branch still there for another reason says the branch is left behind", { timeout: 60_000 }, async () => {
  const repoDir = await tempGitRepo();
  const root = await mkdtemp(join(tmpdir(), "osa-wt-race-"));
  try {
    const baseSha = await git(repoDir, ["rev-parse", "HEAD"]);
    const branch = `osa/${worktreeRunPrefix(RUN)}/part-p1-b`;
    const runAdd: AddWorktree = async (dir, br, _path, sha) => {
      await git(dir, ["worktree", "add", "-b", br, join(root, "elsewhere"), sha]);
      return { exitCode: 128, stderr: RACE_STDERR };
    };
    const result = await createPartWorktree({ repoDir, root, runId: RUN, part: "p1-b", baseSha }, { runAdd });
    assert.equal(result.created, false);
    const reason = result.created ? "" : result.reason;
    assert.ok(reason.includes(branch), reason);
    assert.match(reason, /is left behind/);
    assert.equal((await git(repoDir, ["rev-parse", "--verify", `refs/heads/${branch}`])), baseSha, "the branch is indeed still there");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
