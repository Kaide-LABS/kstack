// A run cancelled while the worktree retry is working: createPartWorktree returns the cancelled shape (never a throw) and the entry is not left `intended`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import { readWorktreeRegistry } from "../dispatch/worktree-registry.ts";
import { afterApproval, runCancelScope, runProcess } from "../util/exec.ts";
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

test("a stop while git writes the branch of a part lets git finish: no .lock file stays, and nothing new is started", { timeout: 60_000 }, async () => {
  const repoDir = await tempGitRepo();
  const root = await mkdtemp(join(tmpdir(), "osa-wt-cancel-"));
  try {
    const baseSha = (await git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
    // Git runs this hook while it holds the lock of the branch.
    const marker = join(repoDir, ".git", "writing").replaceAll("\\", "/");
    await mkdir(join(repoDir, ".git", "hooks"), { recursive: true });
    await writeFile(join(repoDir, ".git", "hooks", "reference-transaction"), `#!/bin/sh\ncat > /dev/null\nif [ "$1" = prepared ] && [ ! -e "${marker}" ]; then echo x > "${marker}"; sleep 1; fi\n`);
    await chmod(join(repoDir, ".git", "hooks", "reference-transaction"), 0o755);
    const ac = new AbortController();
    // Parts are made after the approval; before it git would not run the repository's hook.
    const making = afterApproval(() => runCancelScope(ac.signal, () => createPartWorktree({ repoDir, root, runId: RUN, part: "p1-a", baseSha }))).then((r) => r.created, () => false);
    while (!existsSync(marker)) await new Promise((r) => setTimeout(r, 20));
    ac.abort();
    await making;
    const left = (await readdir(join(repoDir, ".git"), { recursive: true })).filter((f) => f.endsWith(".lock"));
    assert.deepEqual(left, []);
    const begun = await runCancelScope(ac.signal, () => createPartWorktree({ repoDir, root, runId: RUN, part: "p1-b", baseSha })).then((r) => r.created, () => false);
    assert.equal(begun, false);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
