// A run cancelled while the worktree retry is working: createPartWorktree returns the cancelled shape (never a throw) and the entry is not left `intended`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import { readWorktreeRegistry } from "../dispatch/worktree-registry.ts";
import { runCancelScope, runProcess } from "../util/exec.ts";
import { createPartWorktree } from "./worktree.ts";

const RUN = "11111111-2222-4333-8444-555555555555";

async function git(cwd: string, args: readonly string[]) {
  return runProcess({ command: "git", args, cwd, timeoutMs: 60_000 });
}

test("a run cancelled while the retry works returns the cancelled shape, never a throw, and the entry is not left intended", { timeout: 60_000 }, async () => {
  const repoDir = await tempGitRepo();
  const root = await mkdtemp(join(tmpdir(), "osa-wt-cancel-"));
  try {
    const baseSha = (await git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
    const ac = new AbortController();
    const race = "fatal: failed to read .git/worktrees/p1-a/commondir: No error\n";
    const result = await runCancelScope(ac.signal, () => createPartWorktree({ repoDir, root, runId: RUN, part: "p1-b", baseSha }, {
      runAdd: async () => {
        setImmediate(() => ac.abort());
        return { exitCode: 128, stderr: race };
      },
    }));
    assert.deepEqual({ created: result.created, cancelled: "cancelled" in result ? result.cancelled : undefined }, { created: false, cancelled: true });
    const state = (await readWorktreeRegistry(repoDir, RUN))?.entries[0]?.state;
    assert.ok(state === "removed" || state === "kept", `state: ${String(state)}`);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
