// The backstop for the adversarial review mode: a reviewer is told to keep its throwaway scripts outside the repository, and Harnessify must not commit one
// that it left inside anyway. See `captureTurnLeftovers` in turn.ts.

import { access, mkdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { runProcess } from "../util/exec.ts";
import { OSA_DIR_NAME } from "../util/paths.ts";
import { projectNames, workingTreeChanges } from "../verify/git.ts";

// ---- Throwaway files -------------------------------------------------------------------------------------------------------------------------------
//
// The section tells the reviewer to keep its scripts outside the repository. Harnessify commits whatever a turn leaves uncommitted (`captureTurnLeftovers`
// in turn.ts), so a script left in the repository would be committed under the project's name. This is the backstop: a NEW, uncommitted file that looks
// like a throwaway is moved under `.osa/runs/<id>/reviewer-scratch/` (never deleted, never committed) before that commit. Files the reviewer's fix
// legitimately adds (source and test files) are never matched: the test is on the name, and a test file name is exempt.

const SCRATCH_STEM = /^[._]*(repro|reproduce|reproduction|poc|probe|scratch|throwaway|tmp|temp|debug|demo|exploit|defect|adversarial|demonstrate)([-_.]|\d|$)/i;
const SCRATCH_DIR = /^(scratch|tmp|temp|throwaway|repro|adversarial)$/i;
const TEST_BASE = /[._-](test|spec)([._-]|$)|^test[_-]/i;
const TEST_DIR = /^(__tests__|tests?)$/i;

/** True for a path that looks like a reviewer's throwaway script. Pure. */
export function looksLikeScratch(relPath: string): boolean {
  const parts = relPath.split("/");
  const base = parts[parts.length - 1] ?? "";
  // An installed package is never a reviewer's script, whatever it is called (the npm packages `tmp`, `temp` and `debug` have files that match below). The
  // install of a worktree is normally ignored and so never listed; this covers a project that does not ignore it, on a turn that took no snapshot (a resume).
  if (parts.includes("node_modules")) return false;
  if (TEST_BASE.test(base) || parts.slice(0, -1).some((dir) => TEST_DIR.test(dir))) return false;
  if (parts.slice(0, -1).some((dir) => SCRATCH_DIR.test(dir))) return true;
  return SCRATCH_STEM.test(base);
}

/** Where a run keeps what was set aside from the repository. */
export function reviewerScratchDir(repoDir: string, runId: string): string {
  return `${repoDir}/${OSA_DIR_NAME}/runs/${runId}/reviewer-scratch`;
}

/** What {@link setAsideScratchFiles} is told about the turn. */
export interface SetAsideOptions {
  /** The untracked paths that were already in the working tree before the turn started: the user's own files, never touched. */
  readonly untrackedBefore?: ReadonlySet<string>;
  /** HEAD where the turn started: a file the reviewer ADDED in a commit of its own since then, and that looks like scratch, is taken out of the working tree too. */
  readonly sinceCommit?: string;
}

const GIT_TIMEOUT_MS = 120_000;

function escapeEre(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

/**
 * The candidates that another file of the repository refers to (an import, a path in package.json, a mention of `./name`): a file something else needs is a
 * real file, whatever its name looks like, and is kept. Only files that are not candidates themselves are searched. Any git error keeps the file (fails safe).
 */
async function referencedCandidates(repoDir: string, candidates: readonly string[]): Promise<Set<string>> {
  const referenced = new Set<string>();
  const excludes = candidates.map((c) => `:(exclude,literal)${c}`);
  for (const rel of candidates) {
    const base = rel.split("/").pop() ?? rel;
    const stem = base.replace(/\.[^.]*$/, "") || base;
    const pattern = `[/'"\`]${escapeEre(stem)}(\\.[A-Za-z0-9]+)?(['"\`) ;,]|$)`;
    const result = await runProcess({
      command: "git",
      args: ["grep", "-l", "-I", "-E", "--untracked", "-e", pattern, "--", ".", ":(exclude).osa", ...excludes],
      cwd: repoDir,
      timeoutMs: GIT_TIMEOUT_MS,
    });
    if (result.exitCode !== 1) referenced.add(rel); // 0 = found; any other code = could not tell, so keep the file
  }
  return referenced;
}

async function addedSince(repoDir: string, sinceCommit: string): Promise<string[]> {
  const result = await runProcess({ command: "git", args: ["diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", `${sinceCommit}..HEAD`], cwd: repoDir, timeoutMs: GIT_TIMEOUT_MS });
  if (result.exitCode !== 0) return [];
  return result.stdout.split("\0").filter((p) => p !== "").map(await projectNames(repoDir));
}

/**
 * Moves every file that {@link looksLikeScratch} and that the turn itself created out of the working tree into {@link reviewerScratchDir}, and returns the
 * repo-relative paths it moved. Two kinds of file: new untracked files (not ignored, and not already there before the turn), and files the reviewer added in a
 * commit of its own since `sinceCommit` (the commit that follows then records their removal). A file that another file of the repository refers to is never moved,
 * and nothing is deleted. `failed` lists files that looked like scratch but could not be moved (they stay in place). Call it before the commit of a turn's leftovers.
 */
export async function setAsideScratchFiles(repoDir: string, runId: string, options: SetAsideOptions = {}): Promise<{ readonly moved: string[]; readonly failed: string[] }> {
  const { untracked } = await workingTreeChanges(repoDir, [OSA_DIR_NAME]);
  const before = options.untrackedBefore ?? new Set<string>();
  const found = new Set(untracked.filter((p) => looksLikeScratch(p) && !before.has(p)));
  if (options.sinceCommit !== undefined) for (const p of await addedSince(repoDir, options.sinceCommit)) if (looksLikeScratch(p) && (await exists(join(repoDir, p)))) found.add(p);
  const candidates = [...found].filter((p) => !p.startsWith("../")); // a file outside the project is not ours to move
  const kept = candidates.length === 0 ? new Set<string>() : await referencedCandidates(repoDir, candidates);
  const moved: string[] = [];
  const failed: string[] = [];
  const root = reviewerScratchDir(repoDir, runId);
  for (const rel of candidates.filter((c) => !kept.has(c))) {
    try {
      let target = join(root, rel);
      for (let n = 1; await exists(target); n += 1) target = join(root, `${rel}.${String(n)}`);
      await mkdir(dirname(target), { recursive: true });
      await rename(join(repoDir, rel), target);
      moved.push(rel);
    } catch {
      // A file that could not be moved stays where it is, and the caller says so: the turn must not fail over a throwaway script.
      failed.push(rel);
    }
  }
  return { moved, failed };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
