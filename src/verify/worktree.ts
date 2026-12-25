// Part worktrees for parallel parts (PHASE_6_SPEC.md, B4a): create, list, junction-safe removal and reconcile. Nothing here builds code. Every git
// call goes through `runProcess` with an argument array and no shell. Refusals are returned with a reason, never thrown, so the caller decides.
//
// Removal never deletes recursively: it removes only the links inside a worktree (a symlink or a junction, each by its own `unlink` or `rmdir`),
// then asks git to remove the worktree without `--force`. Anything git will not remove cleanly is kept and reported, never deleted.

import { lstat, mkdir, readdir, readFile, realpath, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { InternalError, RunCancelledError } from "../domain/errors.ts";
import { ensureWorktreeRegistry, readWorktreeRegistry, recordWorktreeEntry } from "../dispatch/worktree-registry.ts";
import type { WorktreeEntry, WorktreeState } from "../dispatch/worktree-registry.ts";
import { cancellableSleep, currentRunCancelled, runProcess, runToItsEnd } from "../util/exec.ts";
import { defaultWorktreeRoot, worktreeRunPrefix } from "../util/paths.ts";

const GIT_TIMEOUT_MS = 60_000;
const PART_ID = /^[a-z0-9-]{1,32}$/;
const COMMIT_ID = /^[0-9a-f]{40,64}$/;
const WINDOWS_ROOT_WARNING_LENGTH = 60;

async function git(cwd: string, args: readonly string[]) {
  return runProcess({ command: "git", args, cwd, timeoutMs: GIT_TIMEOUT_MS });
}

/** A git command that writes branches or worktrees: a stop of the run lets it finish. */
const gitWrites = (cwd: string, args: readonly string[]): ReturnType<typeof git> => runToItsEnd(() => git(cwd, args));

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0] ?? "";
}

/** git prints progress ("Preparing worktree ...") before its own error line, so the error is the first `fatal:` or `error:` line. */
function gitErrorLine(text: string): string {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  return lines.find((line) => /^(fatal|error):/.test(line)) ?? lines[0] ?? "";
}

/** A path as a comparable string: forward slashes, no trailing separator, case-folded on Windows. */
function comparable(path: string): string {
  const normalised = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? normalised.toLowerCase() : normalised;
}

function isInside(child: string, parent: string): boolean {
  const c = comparable(child);
  const p = comparable(parent);
  return c === p || c.startsWith(`${p}/`);
}

/** The real path of `path`, or of its nearest existing ancestor with the missing names appended. */
async function realPathOrAncestor(path: string): Promise<string> {
  const missing: string[] = [];
  let current = resolve(path);
  for (;;) {
    try {
      const real = await realpath(current);
      return missing.length === 0 ? real : join(real, ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      missing.push(basename(current));
      current = parent;
    }
  }
}

export type RootCheck = { readonly ok: true; readonly root: string; readonly warnings: readonly string[] } | { readonly ok: false; readonly reason: string };

/** Checks a root before any worktree is created under it: absolute, outside the main tree, and not containing it. Pure of state; reads the file system only. */
export async function checkWorktreeRoot(repoDir: string, root: string): Promise<RootCheck> {
  if (!isAbsolute(root)) return { ok: false, reason: `The worktree root ${root} is not an absolute path.` };
  const realRoot = await realPathOrAncestor(root);
  const realRepo = await realpath(repoDir);
  if (isInside(realRoot, realRepo)) return { ok: false, reason: `The worktree root ${realRoot} is inside the main working tree. Set build.parallel.worktreeRoot to a folder outside it.` };
  if (isInside(realRepo, realRoot)) return { ok: false, reason: `The main working tree is inside the worktree root ${realRoot}. Set build.parallel.worktreeRoot to a folder outside it.` };
  const warnings: string[] = [];
  if (process.platform === "win32" && realRoot.length > WINDOWS_ROOT_WARNING_LENGTH) {
    warnings.push(`The worktree root is ${String(realRoot.length)} characters long; Windows path limits may break a part's files. Set build.parallel.worktreeRoot to a shorter folder if they do.`);
  }
  return { ok: true, root: realRoot, warnings };
}

export type RootResolution = { readonly ok: true; readonly root: string; readonly warnings: readonly string[] } | { readonly ok: false; readonly reason: string };

/**
 * The run's worktree root: the one already recorded in its registry when there is one (a later process never recomputes it), otherwise the
 * configured root or the default under the temp directory. A new root is checked and, unless `record` is false (a probe that writes nothing), recorded
 * before it is used.
 */
export async function resolveWorktreeRoot(input: { readonly repoDir: string; readonly runId: string; readonly configuredRoot?: string; readonly tempDir?: string; readonly record?: boolean }): Promise<RootResolution> {
  const recorded = await readWorktreeRegistry(input.repoDir, input.runId);
  if (recorded !== null) {
    const warnings = input.configuredRoot !== undefined && comparable(input.configuredRoot) !== comparable(recorded.root)
      ? [`This run already uses the worktree root ${recorded.root}; the configured root is not used for it.`]
      : [];
    return { ok: true, root: recorded.root, warnings };
  }
  const requested = input.configuredRoot ?? defaultWorktreeRoot(input.tempDir ?? tmpdir(), input.runId);
  const checked = await checkWorktreeRoot(input.repoDir, requested);
  if (!checked.ok) return checked;
  if (input.record !== false) await ensureWorktreeRegistry(input.repoDir, input.runId, checked.root);
  return { ok: true, root: checked.root, warnings: checked.warnings };
}

export interface WorktreeListing {
  readonly path: string;
  readonly head: string;
  readonly branch: string | null;
}

/** `git worktree list --porcelain`, parsed into one entry per worktree (the main working tree included). */
export async function listWorktrees(repoDir: string): Promise<WorktreeListing[]> {
  const result = await git(repoDir, ["worktree", "list", "--porcelain"]);
  if (result.exitCode !== 0) throw new InternalError(`git worktree list failed in ${repoDir}: ${firstLine(result.stderr)}`, { repoDir });
  const listed: WorktreeListing[] = [];
  let current: { path: string; head: string; branch: string | null } | null = null;
  for (const line of result.stdout.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      if (current !== null) listed.push(current);
      current = { path: line.slice("worktree ".length), head: "", branch: null };
    } else if (current !== null && line.startsWith("HEAD ")) {
      current.head = line.slice("HEAD ".length);
    } else if (current !== null && line.startsWith("branch refs/heads/")) {
      current.branch = line.slice("branch refs/heads/".length);
    }
  }
  if (current !== null) listed.push(current);
  return listed;
}

/** True when `baseSha` has a `.gitmodules` file or any gitlink (mode 160000) entry. Parallel parts are refused for such a repository. */
export async function repositoryHasSubmodules(repoDir: string, baseSha = "HEAD"): Promise<boolean> {
  const result = await git(repoDir, ["ls-tree", "-r", "--full-tree", baseSha]);
  if (result.exitCode !== 0) throw new InternalError(`git ls-tree -r ${baseSha} failed in ${repoDir}: ${firstLine(result.stderr)}`, { repoDir, baseSha });
  return result.stdout.split(/\r?\n/).some((line) => line.startsWith("160000 ") || line.endsWith("\t.gitmodules"));
}

/** `cancelled` is set when the run was cancelled while the worktree was being created: nothing was removed, and the part may be created again if nothing was left. */
export type CreateResult = { readonly created: true; readonly path: string; readonly branch: string; readonly warnings: readonly string[] } | { readonly created: false; readonly reason: string; readonly cancelled?: true };

/**
 * Creates `<root>/<part>` on branch `osa/<run8>/part-<part>` from `baseSha`. The entry is recorded as `intended` before git runs and `created`
 * after it succeeds. Refuses a bad identifier, a bad commit id, a repository with submodules, and an existing path or branch.
 */
export async function createPartWorktree(
  input: { readonly repoDir: string; readonly root: string; readonly runId: string; readonly part: string; readonly baseSha: string; readonly tempDir?: string },
  hooks: {
    readonly afterIntent?: () => Promise<void>;
    /**
     * `build.parallel.concurrentWorktrees`: runs every read and write of the worktree registry (which has no lock of its own) through the caller's gate, so
     * `git worktree add`, the slow step, can run at the same time as another part's. Absent = no gate: the caller either runs creations one after another
     * itself or makes one at a time.
     */
    readonly serialize?: <T>(fn: () => Promise<T>) => Promise<T>;
    /** Tests only: runs `git worktree add` in place of the real one (to reproduce git's race with another creation). */
    readonly runAdd?: AddWorktree;
    /** Tests only: called with the length of each back-off sleep (ms) just before it starts, so a test can bound the product's own waiting without timing git. */
    readonly onWait?: (ms: number) => void;
  } = {},
): Promise<CreateResult> {
  const locked = hooks.serialize ?? (<T>(fn: () => Promise<T>): Promise<T> => fn());
  if (!PART_ID.test(input.part)) return { created: false, reason: `The part identifier "${input.part}" is refused: use lower-case letters, digits and hyphens, up to 32 characters.` };
  if (!COMMIT_ID.test(input.baseSha)) return { created: false, reason: "The base commit must be a full lower-case commit id." };
  const commit = await git(input.repoDir, ["cat-file", "-e", `${input.baseSha}^{commit}`]);
  if (commit.exitCode !== 0) return { created: false, reason: `The base commit ${input.baseSha} is not a commit in this repository.` };
  const resolved = await locked(() => resolveWorktreeRoot({ repoDir: input.repoDir, runId: input.runId, configuredRoot: input.root, ...(input.tempDir !== undefined ? { tempDir: input.tempDir } : {}) }));
  if (!resolved.ok) return { created: false, reason: resolved.reason };
  if (await repositoryHasSubmodules(input.repoDir, input.baseSha)) return { created: false, reason: "The repository has submodules; parallel parts are refused for it and the build runs sequentially." };

  const registry = await locked(() => readWorktreeRegistry(input.repoDir, input.runId));
  const earlier = registry?.entries.find((e) => e.part === input.part);
  if (earlier !== undefined && (earlier.state === "created" || earlier.state === "kept" || earlier.state === "removing")) {
    return { created: false, reason: `Part ${input.part} already has a worktree recorded as ${earlier.state}; it is not reused.` };
  }
  const path = join(resolved.root, input.part);
  const branch = `osa/${worktreeRunPrefix(input.runId)}/part-${input.part}`;
  if (await exists(path)) return { created: false, reason: `The path ${path} already exists; it is not overwritten.` };
  const branchCheck = await git(input.repoDir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
  if (branchCheck.exitCode === 0) return { created: false, reason: `The branch ${branch} already exists; it is not reused.` };

  await mkdir(resolved.root, { recursive: true });
  await locked(() => recordWorktreeEntry(input.repoDir, input.runId, entry(input.part, path, branch, input.baseSha, "intended", null)));
  if (hooks.afterIntent !== undefined) await hooks.afterIntent();
  const added = await addWorktreeRetrying(input.repoDir, branch, path, input.baseSha, hooks.runAdd ?? addWorktree, hooks.onWait);
  if (added.exitCode !== 0 && currentRunCancelled()) return locked(() => recordCancelledCreation(input.repoDir, input.runId, input.part, path, branch, input.baseSha));
  if (added.exitCode !== 0) {
    const reason = `git worktree add failed: ${gitErrorLine(added.stderr)}`;
    const state: WorktreeState = (await exists(path)) ? "kept" : "removed";
    await locked(() => recordWorktreeEntry(input.repoDir, input.runId, entry(input.part, path, branch, input.baseSha, state, reason)));
    return { created: false, reason };
  }
  await locked(() => recordWorktreeEntry(input.repoDir, input.runId, entry(input.part, path, branch, input.baseSha, "created", null)));
  return { created: true, path, branch, warnings: resolved.warnings };
}

/**
 * `git worktree add`. A run cancelled before git starts gets exit code -1 rather than a throw, so the caller reads one shape. `core.autocrlf` is off
 * for this checkout: with it on (the Git for Windows default) the files would be written with CRLF, so a spec's hash would differ from the main
 * repository's and every part's record would fail the continuity checks.
 */
async function addWorktree(repoDir: string, branch: string, path: string, baseSha: string): Promise<{ readonly exitCode: number | null; readonly stderr: string }> {
  try {
    return await gitWrites(repoDir, ["-c", "core.autocrlf=false", "worktree", "add", "-b", branch, path, baseSha]);
  } catch (err) {
    if (err instanceof RunCancelledError) return { exitCode: -1, stderr: err.message };
    throw err;
  }
}

type AddResult = { readonly exitCode: number | null; readonly stderr: string };
export type AddWorktree = (repoDir: string, branch: string, path: string, baseSha: string) => Promise<AddResult>;

/**
 * What counts as git's race: it reads every other worktree's admin files (`.git/worktrees/<name>/commondir`) while it checks that a branch is not
 * checked out twice, and a `git worktree add` that another part started at the same moment may not have written them yet: git then fails with
 * "failed to read .git/worktrees/p1-a/commondir" (seen on a Windows runner). When the repository is itself a linked worktree git prints the path in
 * full, and it may contain spaces; `.*?` is lazy and ends at the literal `worktrees`, so one start is scanned in linear time; each further `failed to read ` start adds a scan, so many starts make it quadratic (bounded by git's short stderr).
 */
export const ADD_RACE = /failed to read .*?worktrees[\\/][^\\/]+[\\/](commondir|gitdir|HEAD)\b/i;
/** The wait budget of one creation: waits of 40, 80, 120 and 160 ms (400 ms in all), spent before the next add or inside the clean-up. */
export const ADD_RACE_RETRIES = 4;

/**
 * Runs `runAdd`; when it fails with git's race message, removes the branch the failed add had already made and tries again. The clean-up's own git
 * calls read the same admin files, so a failure of theirs that matches the race is waited out with the same back-off. Every wait draws on one
 * budget (`ADD_RACE_RETRIES`): at most 5 adds run and the waits total at most 400 ms. Any other failure is returned at once. When the clean-up stops
 * with the branch still there, for any reason (budget spent, `branch -D` refused for another reason), the error says that it is left behind. A run cancelled at any point (in a git call or in a wait) gets exit code -1,
 * as `addWorktree` does, never a throw: the caller reads one shape.
 */
async function addWorktreeRetrying(repoDir: string, branch: string, path: string, baseSha: string, runAdd: AddWorktree, onWait?: (ms: number) => void): Promise<AddResult> {
  let waits = 0;
  const wait = async (): Promise<boolean> => {
    if (waits >= ADD_RACE_RETRIES) return false;
    waits += 1;
    onWait?.(40 * waits);
    await cancellableSleep(40 * waits);
    return true;
  };
  // One clean-up round: "gone" (no branch now), "other" (a failure that is not the race), "race" (the race again: wait and repeat).
  const dropBranch = async (): Promise<"gone" | "other" | "race" | "unknown"> => {
    const made = await git(repoDir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    if (made.exitCode === 1) return "gone";
    const step = made.exitCode === 0 ? await gitWrites(repoDir, ["branch", "-D", branch]) : made;
    if (step.exitCode === 0) return "gone";
    if (ADD_RACE.test(step.stderr)) return "race";
    return made.exitCode === 0 ? "other" : "unknown";
  };
  const giveUp = async (added: AddResult): Promise<AddResult> => {
    const last = await dropBranch();
    return last === "gone" ? added : stillThere(added, last);
  };
  // The one message for a clean-up that stops with the branch (possibly) still there. "unknown": rev-parse itself failed, so the branch may not exist.
  const stillThere = (added: AddResult, how: "other" | "race" | "unknown"): AddResult => ({
    exitCode: added.exitCode,
    stderr:
      how === "unknown"
        ? `${gitErrorLine(added.stderr)} (whether the branch ${branch} made by the failed attempt is still there could not be checked)`
        : `${gitErrorLine(added.stderr)} (the branch ${branch} made by the failed attempt could not be removed and is left behind)`,
  });
  const retryLoop = async (): Promise<AddResult> => {
    for (;;) {
      const added = await runAdd(repoDir, branch, path, baseSha);
      if (added.exitCode === 0 || !ADD_RACE.test(added.stderr) || currentRunCancelled()) return added;
      // A folder left behind is kept, as before. Only the branch of this call is removed: createPartWorktree found it absent just before, and its name
      // is per run and part, so in practice nobody else makes it; `branch -D` also refuses a branch that is checked out.
      if (await exists(path)) return added;
      if (waits >= ADD_RACE_RETRIES) return giveUp(added);
      let waited = false;
      for (;;) {
        const dropped = await dropBranch();
        if (dropped === "gone") break;
        if (dropped === "other" || dropped === "unknown") return stillThere(added, dropped);
        if (!(await wait())) return giveUp(added);
        waited = true;
      }
      if (!waited && !(await wait())) return giveUp(added);
    }
  };
  try {
    return await retryLoop();
  } catch (err) {
    if (err instanceof RunCancelledError) return { exitCode: -1, stderr: err.message };
    throw err;
  }
}

/**
 * Whether `refs/heads/<branch>` exists, read from the repository's files: git cannot be run once the run is cancelled. Null when that cannot be told.
 */
async function branchRefExists(repoDir: string, branch: string): Promise<boolean | null> {
  const gitDir = join(repoDir, ".git");
  try {
    if (!(await lstat(gitDir)).isDirectory()) return null;
  } catch {
    return null;
  }
  if (await exists(join(gitDir, "refs", "heads", ...branch.split("/")))) return true;
  try {
    const packed = await readFile(join(gitDir, "packed-refs"), "utf8");
    return packed.split(/\r?\n/).some((line) => line.endsWith(` refs/heads/${branch}`));
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? false : null;
  }
}

/**
 * The run was cancelled while `git worktree add` ran. Only the files are checked. A folder or branch that may have been made is kept and recorded,
 * never removed. When neither exists the entry is `removed` (nothing is left), so a later createPartWorktree may create the part.
 */
async function recordCancelledCreation(repoDir: string, runId: string, part: string, path: string, branch: string, baseSha: string): Promise<CreateResult> {
  const reason = "The run was cancelled while git worktree add was running.";
  if (!(await exists(path)) && (await branchRefExists(repoDir, branch)) === false) {
    await recordWorktreeEntry(repoDir, runId, entry(part, path, branch, baseSha, "removed", `${reason} Nothing was left behind, so the part can be created again.`));
  } else {
    await recordWorktreeEntry(repoDir, runId, entry(part, path, branch, baseSha, "kept", `${reason} What git made is left in place and was not removed.`));
  }
  return { created: false, reason, cancelled: true };
}

export type RemoveResult = { readonly removed: true; readonly warnings: readonly string[] } | { readonly removed: false; readonly reason: string };

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

function entry(part: string, path: string, branch: string, baseSha: string, state: WorktreeState, reason: string | null): WorktreeEntry {
  return { part, path, branch, base_sha: baseSha, state, reason, updated_at: new Date().toISOString() };
}

/**
 * Removes the links under `dir` that git does not track: a symlink is unlinked, a junction removed with rmdir. A tracked link is left for
 * `git worktree remove`, because removing it here would delete a file git tracks before git is asked.
 */
async function removeLinksUnder(root: string, dir: string, tracked: ReadonlySet<string>): Promise<void> {
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    const info = await lstat(path);
    if (info.isSymbolicLink()) {
      if (tracked.has(relative(root, path).split(sep).join("/"))) continue;
      try {
        await unlink(path);
      } catch {
        await rmdir(path);
      }
    } else if (info.isDirectory()) {
      await removeLinksUnder(root, path, tracked);
    }
  }
}

/**
 * Removes one part worktree, in this order: refuse if it has uncommitted changes or the part branch has commits the phase branch lacks; remove
 * its links (never recursively); `git worktree remove` without `--force`; then `git branch -d`. Any refusal or failure leaves the worktree and its
 * commits on disk, records the entry as `kept` with a reason, and returns that reason.
 */
export async function removePartWorktree(input: { readonly repoDir: string; readonly runId: string; readonly path: string; readonly branch: string; readonly phaseBranch: string }): Promise<RemoveResult> {
  const registry = await readWorktreeRegistry(input.repoDir, input.runId);
  const recorded = registry?.entries.find((e) => comparable(e.path) === comparable(input.path));
  if (recorded === undefined) return { removed: false, reason: "The worktree is not recorded in the registry, so it is not removed." };
  const keep = async (reason: string): Promise<RemoveResult> => {
    await recordWorktreeEntry(input.repoDir, input.runId, entry(recorded.part, recorded.path, recorded.branch, recorded.base_sha, "kept", reason));
    return { removed: false, reason };
  };
  await recordWorktreeEntry(input.repoDir, input.runId, entry(recorded.part, recorded.path, recorded.branch, recorded.base_sha, "removing", null));

  if (await exists(input.path)) {
    const status = await git(input.path, ["status", "--porcelain"]);
    if (status.exitCode !== 0) return keep(`git status failed in the worktree: ${firstLine(status.stderr)}`);
    if (status.stdout.trim() !== "") return keep("the worktree has uncommitted or untracked changes");
  }
  const unintegrated = await git(input.repoDir, ["rev-list", "--count", `${input.phaseBranch}..${input.branch}`]);
  if (unintegrated.exitCode !== 0) return keep(`the part branch could not be compared with the phase branch: ${firstLine(unintegrated.stderr)}`);
  const count = Number.parseInt(unintegrated.stdout.trim(), 10);
  if (count > 0) return keep(`the part branch has ${String(count)} commit(s) not on the phase branch`);

  if (await exists(input.path)) {
    const listing = await git(input.path, ["ls-files", "-z"]);
    if (listing.exitCode !== 0) return keep(`git ls-files failed in the worktree: ${firstLine(listing.stderr)}`);
    const tracked = new Set(listing.stdout.split("\0").filter((p) => p !== ""));
    try {
      await removeLinksUnder(input.path, input.path, tracked);
    } catch (err) {
      return keep(`a link in the worktree could not be removed: ${err instanceof Error ? err.message : String(err)}`);
    }
    const removal = await gitWrites(input.repoDir, ["worktree", "remove", input.path]);
    if (removal.exitCode !== 0) return keep(`git worktree remove refused: ${firstLine(removal.stderr)}`);
  }
  const listed = await listWorktrees(input.repoDir);
  if (await exists(input.path) || listed.some((w) => comparable(w.path) === comparable(input.path))) {
    return keep("the directory or git's worktree list still has the worktree after removal");
  }
  await recordWorktreeEntry(input.repoDir, input.runId, entry(recorded.part, recorded.path, recorded.branch, recorded.base_sha, "removed", null));
  const branchDelete = await gitWrites(input.repoDir, ["branch", "-d", input.branch]);
  const warnings = branchDelete.exitCode === 0 ? [] : [`The branch ${input.branch} was not deleted (${firstLine(branchDelete.stderr)}); it is left in place.`];
  return { removed: true, warnings };
}

export interface WorktreeReconcile {
  /** Recorded and git lists them (or they are in the list while still being worked on). */
  readonly recordedPresent: readonly WorktreeEntry[];
  /** Recorded as not removed, but git no longer lists them. */
  readonly recordedMissing: readonly WorktreeEntry[];
  /** Recorded as removed, yet git still lists them. Reported, never deleted. */
  readonly removedButPresent: readonly WorktreeEntry[];
  /** Listed by git under the registry's root but not recorded. */
  readonly unrecorded: readonly string[];
}

/** Compares the registry with `git worktree list`. Changes nothing; callers report its findings. */
export async function reconcileWorktrees(repoDir: string, runId: string): Promise<WorktreeReconcile> {
  const registry = await readWorktreeRegistry(repoDir, runId);
  const listed = await listWorktrees(repoDir);
  const listedKeys = new Set(listed.map((w) => comparable(w.path)));
  const recorded = registry?.entries ?? [];
  const recordedKeys = new Set(recorded.map((e) => comparable(e.path)));
  const present = (e: WorktreeEntry): boolean => listedKeys.has(comparable(e.path));
  return {
    recordedPresent: recorded.filter((e) => e.state !== "removed" && present(e)),
    recordedMissing: recorded.filter((e) => e.state !== "removed" && !present(e)),
    removedButPresent: recorded.filter((e) => e.state === "removed" && present(e)),
    unrecorded: registry === null ? [] : listed.map((w) => w.path).filter((path) => isInside(path, registry.root) && comparable(path) !== comparable(registry.root) && !recordedKeys.has(comparable(path))),
  };
}
