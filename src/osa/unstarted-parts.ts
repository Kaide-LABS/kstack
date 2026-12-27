// Parts that were being set up when the build stopped: by a kill, or in the ACP agent, where any message can stop a build at any moment.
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
import { LockHeldError, RunCancelledError } from "../domain/errors.ts";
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

/** The waits before another try, in ms: right after a stop or a kill, Windows can hold a folder or a file for a moment longer. */
const CLEAR_WAITS_MS: readonly number[] = [200, 400, 800, 1600, 3200];

const SLOW_TRY_MS = 10_000;
const NOT_DELETED = "git would not delete its branch";

/** A part that was set up could not be cleared away, so a build cannot make it again yet. The message holds no path: it is shown to the person. */
export class UnclearedPartError extends Error {}

/** Takes away what one part that never started left. Safe to run again after it failed half way. */
async function clearPart(repoDir: string, runId: string, e: WorktreeEntry, move: typeof rename): Promise<void> {
  await keepLooseCommits(repoDir, runId, e);
  const removed = (await isThere(e.path)) && (await holdsNothingElse(e.path)) && (await removePartWorktree({ repoDir, runId, path: e.path, branch: e.branch, phaseBranch: e.base_sha })).removed;
  if (!removed) {
    // A `git worktree add` that was killed leaves its entry locked, and prune passes a locked one over.
    await git(repoDir, "worktree", "unlock", e.path);
    if (await isThere(e.path)) await move(e.path, `${e.path}.unused-${randomUUID().slice(0, 8)}`);
    await git(repoDir, "worktree", "prune");
  }
  if ((await tipOf(repoDir, e.branch)) !== null && (await git(repoDir, "branch", "-D", e.branch)).exitCode !== 0) throw new Error(NOT_DELETED);
  await recordWorktreeEntry(repoDir, runId, { ...e, state: "removed", reason: "The build was stopped before this part started, so the part is made again.", updated_at: new Date().toISOString() });
  await forgetPart(repoDir, runId, e.part);
}

/** Whether the part's folder has no turn ledger at all. False when it cannot be told. */
function hasNoLedger(repoDir: string, runId: string, e: WorktreeEntry): Promise<boolean> {
  return projectIn(e.path, repoDir).then((dir) => readTurnLedger(dir, runId)).then((ledger) => ledger === null, () => false);
}

/**
 * Clears the leftovers of every part of the run that never started. Returns their names. The run must have no live job. A step that fails is tried a few times.
 * What cannot be proven never to have started stays as it is. When a part still cannot be checked or cleared after those tries, and it was proven never to have
 * started or is not in the parts index (the parts path would then refuse it for sure), this throws {@link UnclearedPartError}.
 *
 * `onlyUnlisted`: of these parts only the ones that the parts path cannot go on from: not in the parts index yet, or noted as started by an older KStack
 * with no list of turns. Every other part goes on in its own folder.
 */
export async function clearUnstartedParts(repoDir: string, runId: string, deps: { readonly rename?: typeof rename; readonly waitsMs?: readonly number[]; readonly onlyUnlisted?: readonly string[] } = {}): Promise<string[]> {
  const cleared: string[] = [];
  const registry = await readWorktreeRegistry(repoDir, runId).catch(() => null);
  const index = await readPartsIndex(repoDir, runId).catch(() => undefined);
  if (registry === null || index === undefined) return cleared;
  for (const e of registry.entries) {
    const part = index?.entries.find((p) => p.name === e.part);
    if (part?.state === "built") continue;
    if (deps.onlyUnlisted !== undefined && (!deps.onlyUnlisted.includes(e.part) || (part !== undefined && !(part.state === "running" && (await hasNoLedger(repoDir, runId, e)))))) continue;
    // The folder is recorded as removed before its branch is deleted. A branch that is still there blocks the part from being made again, so the clearing goes on.
    if (e.state === "removed" && part === undefined && (await tipOf(repoDir, e.branch).catch(() => null)) === null) continue;
    let proven = false;
    for (let attempt = 0; ; attempt++) {
      const began = Date.now();
      try {
        // Asked again on every try: what was true before a wait need not be true after it.
        if (!(await neverStarted(repoDir, runId, e))) break;
        proven = true;
        await clearPart(repoDir, runId, e, deps.rename ?? rename);
        cleared.push(e.part);
        break;
      } catch (err) {
        if (err instanceof RunCancelledError) throw err;
        const wait = (deps.waitsMs ?? CLEAR_WAITS_MS)[attempt];
        // A try that was slow already waited (a lock from before a restart is watched for half a minute), so it is not repeated.
        if (wait !== undefined && Date.now() - began < SLOW_TRY_MS) {
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }
        // Not proven, and the parts index knows the part: left as it is, and the parts path says what is wrong with it.
        if (!proven && part !== undefined) break;
        const why = err instanceof LockHeldError ? "another process seems to hold its lock" : ((err as NodeJS.ErrnoException).code ?? (err instanceof Error && err.message === NOT_DELETED ? NOT_DELETED : "a step failed"));
        throw new UnclearedPartError(`Part ${e.part} was set up, and KStack could not clear it away to make it again (${why}). Something may still be using its folder or its branch ${e.branch}. Nothing was built.`);
      }
    }
  }
  return cleared;
}
