// For the ACP agent, where any message can stop a build at any moment: parts that were being set up when the build stopped.
//
// A part gets its worktree, its branch, its place in the parts index and its lock before its builder starts. A stop in between leaves some of these, and the
// parts path refuses to go on from them: it cannot tell a part that never started from one whose record was lost, so the build could never be carried on.
// Here that is told apart by proof, and the leftovers are cleared, so the part is made again like a new one.
//
// A part never started when no turn is in its own ledger (an entry is written before a builder is started), its branch is still at the commit it was made
// from, and no live process holds its lock. Anything else, and anything that cannot be read, stays exactly as it is.
//
// Nothing in the folder is deleted. It is removed only when it holds nothing but the files of the commit it was made from; with any other file in it, also one
// git ignores, or when it is half made, it is moved aside, next to where it was. A commit made in it that no branch has gets a branch of its own.

import { randomUUID } from "node:crypto";
import { lstat, rename } from "node:fs/promises";
import { join } from "node:path";
import { forgetPart, readPartsIndex } from "../dispatch/parts-index.ts";
import { readTurnLedger } from "../dispatch/turn-ledger.ts";
import { readWorktreeRegistry, recordWorktreeEntry } from "../dispatch/worktree-registry.ts";
import type { WorktreeEntry } from "../dispatch/worktree-registry.ts";
import { runProcess } from "../util/exec.ts";
import { reclaimIfStaleOrThrow } from "../util/lock.ts";
import { partLockPath } from "../util/paths.ts";
import { projectIn } from "../verify/git.ts";
import { removePartWorktree } from "../verify/worktree.ts";

const GIT_TIMEOUT_MS = 60_000;

const git = (repoDir: string, ...args: string[]): ReturnType<typeof runProcess> => runProcess({ command: "git", args, cwd: repoDir, timeoutMs: GIT_TIMEOUT_MS });
const isThere = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);

/** The commit of a branch, null when there is no such branch. Throws when git cannot tell. */
async function tipOf(repoDir: string, branch: string): Promise<string | null> {
  const r = await git(repoDir, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
  if (r.exitCode === 0) return r.stdout.trim();
  if (r.exitCode === 1) return null;
  throw new Error(`git rev-parse failed: ${r.stderr.trim()}`);
}

/** Whether git sees nothing in the folder but the files of its commit. False when git cannot tell. */
async function holdsNothingElse(path: string): Promise<boolean> {
  const r = await git(path, "status", "--porcelain", "--ignored", "--untracked-files=all");
  return r.exitCode === 0 && r.stdout.trim() === "";
}

/** Gives every commit that was made in the folder, and that no branch or tag has, a branch: git forgets it with the folder otherwise. */
async function keepLooseCommits(repoDir: string, runId: string, e: WorktreeEntry): Promise<void> {
  if (!(await isThere(join(e.path, ".git")))) return;
  // Without a readable history (half made) nobody can have committed there.
  const r = await git(e.path, "reflog", "show", "--format=%H", "HEAD");
  if (r.exitCode !== 0) return;
  for (const commit of new Set(r.stdout.split(/\r?\n/).filter((l) => l !== "" && l !== e.base_sha))) {
    const known = await git(repoDir, "for-each-ref", "--count=1", `--contains=${commit}`);
    if (known.exitCode !== 0) throw new Error(`git for-each-ref failed: ${known.stderr.trim()}`);
    if (known.stdout.trim() !== "") continue;
    const branch = `kstack-unused/${runId.slice(0, 8)}-${e.part}-${commit.slice(0, 10)}`;
    const made = await git(repoDir, "branch", branch, commit);
    if (made.exitCode !== 0) throw new Error(`git branch failed: ${made.stderr.trim()}`);
  }
}

async function neverStarted(repoDir: string, runId: string, e: WorktreeEntry): Promise<boolean> {
  await reclaimIfStaleOrThrow(partLockPath(repoDir, runId, e.part));
  // In a project that is a folder of a larger repository the builder works, and keeps its ledger, in that folder of its worktree.
  if (((await readTurnLedger(await projectIn(e.path, repoDir), runId))?.entries.length ?? 0) > 0) return false;
  const tip = await tipOf(repoDir, e.branch);
  return tip === null || tip === e.base_sha;
}

/** Clears the leftovers of every part of the run that never started. Returns their names. The run must have no live job. */
export async function clearUnstartedParts(repoDir: string, runId: string): Promise<string[]> {
  const cleared: string[] = [];
  const registry = await readWorktreeRegistry(repoDir, runId).catch(() => null);
  const index = await readPartsIndex(repoDir, runId).catch(() => undefined);
  if (registry === null || index === undefined) return cleared;
  for (const e of registry.entries) {
    const part = index?.entries.find((p) => p.name === e.part);
    if (part?.state === "built" || (e.state === "removed" && part === undefined)) continue;
    try {
      if (!(await neverStarted(repoDir, runId, e))) continue;
      await keepLooseCommits(repoDir, runId, e);
      const removed = (await holdsNothingElse(e.path)) && (await removePartWorktree({ repoDir, runId, path: e.path, branch: e.branch, phaseBranch: e.base_sha })).removed;
      if (!removed) {
        // A `git worktree add` that was killed leaves its entry locked, and prune passes a locked one over.
        await git(repoDir, "worktree", "unlock", e.path);
        if (await isThere(e.path)) await rename(e.path, `${e.path}.unused-${randomUUID().slice(0, 8)}`);
        await git(repoDir, "worktree", "prune");
      }
      if ((await tipOf(repoDir, e.branch)) !== null && (await git(repoDir, "branch", "-D", e.branch)).exitCode !== 0) continue;
      await recordWorktreeEntry(repoDir, runId, { ...e, state: "removed", reason: "The build was stopped before this part started, so the part is made again.", updated_at: new Date().toISOString() });
      await forgetPart(repoDir, runId, e.part);
      cleared.push(e.part);
    } catch {
      // Left as it is: the parts path says what is wrong with it.
    }
  }
  return cleared;
}
