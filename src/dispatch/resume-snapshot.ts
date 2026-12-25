// A byte-exact copy of what a cut-off turn left uncommitted, taken when its resume begins, so the hard reset before a continuity retry of the
// resumed attempt (`runTurnLoop`) cannot lose it.
//
// The files are copied as plain bytes into `.osa/runs/<run-id>/resume-snapshot/<NNN>/files/`, not stored as git objects: a git checkout or
// restore applies `core.autocrlf` and `.gitattributes` eol/filter rules, so an LF file under autocrlf=true came back with CRLF. Git only
// decides WHICH paths are uncommitted (ignored files and `.osa/` are never listed). The directory carries its own `.gitignore` (`*`), so an
// agent's `git add -A` cannot commit the copies and the reset cannot delete them, and a durable `manifest.json` names every path, the HEAD
// they sit on and how to put them back by hand -- after a crash between the reset and the restore, the work is there for a person to find.
// No ref is created and nothing in HEAD, the index or the working tree changes when the snapshot is taken.

import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { InternalError } from "../domain/errors.ts";
import { OSA_DIR_NAME, repoRelToAbs, resumeSnapshotDir } from "../util/paths.ts";
import type { UncommittedPath } from "../verify/git.ts";
import { repositoryTop, revParse, uncommittedPaths } from "../verify/git.ts";
import { writeDurably } from "./turn-ledger.ts";

export interface ResumeSnapshot {
  /** Absolute directory holding `manifest.json` and `files/`. */
  readonly dir: string;
  /** HEAD when the snapshot was taken (where the resume began). */
  readonly base: string;
  /** The file paths that are copied and put back. Never a nested repository or submodule. */
  readonly paths: readonly UncommittedPath[];
  /** Nested repositories and submodules the cut-off turn changed: not copied and never touched on restore (see {@link GITLINK_SKIPPED}). */
  readonly skipped: readonly string[];
}

/** Checked against git 2.54: `git reset --hard` leaves a nested repository's or submodule's files and history as they are. */
const GITLINK_SKIPPED =
  "a nested git repository or submodule: not copied, because a hard reset leaves its files and its own history in place (a deleted submodule comes back as an empty folder); restore never touches it";

function howToRestore(dir: string, base: string): string {
  return (
    `The cut-off turn's uncommitted files are kept in ${dir}/files (listed in ${dir}/manifest.json, on top of commit ${base}). ` +
    "To get them back, copy each file under files/ to the same path in the repository, and delete every path the manifest marks as deleted."
  );
}

/** Copies every uncommitted path's bytes into the run's snapshot directory and writes the manifest last. Null when nothing is uncommitted. */
export async function takeResumeSnapshot(repoDir: string, runId: string, turnIndex: number): Promise<ResumeSnapshot | null> {
  const paths = await uncommittedPaths(repoDir, [OSA_DIR_NAME]);
  if (paths.length === 0) {
    return null;
  }
  const base = await revParse(repoDir, "HEAD");
  const top = await repositoryTop(repoDir);
  const dir = resumeSnapshotDir(repoDir, runId, turnIndex);
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/.gitignore`, "*\n", "utf8");
  for (const p of paths) {
    if (!p.deleted && !p.gitlink) {
      await cp(repoRelToAbs(top, p.path), `${dir}/files/${p.path}`, { verbatimSymlinks: true, force: true });
    }
  }
  const skipped = paths.filter((p) => p.gitlink).map((p) => ({ path: p.path, reason: GITLINK_SKIPPED }));
  const kept = paths.filter((p) => !p.gitlink);
  const manifest = { schema_version: 1, base, taken_at: new Date().toISOString(), paths: kept, skipped, how_to_restore: howToRestore(dir, base) };
  await writeDurably(`${dir}/manifest.json`, JSON.stringify(manifest, null, 2) + "\n");
  return { dir, base, paths: kept, skipped: skipped.map((s) => s.path) };
}

/**
 * Writes every snapshotted path back with its exact bytes and removes the ones that were deleted. Only the working tree changes: HEAD and the
 * index stay where the reset left them, so the work is uncommitted again. A failure throws {@link InternalError} saying where the files are
 * and how to get them back.
 */
export async function restoreResumeSnapshot(repoDir: string, snapshot: ResumeSnapshot): Promise<void> {
  try {
    const top = await repositoryTop(repoDir);
    for (const p of snapshot.paths) {
      if (p.gitlink) continue;
      const target = repoRelToAbs(top, p.path);
      // Without `recursive`, rm refuses a directory, so a folder (a nested repository among them) is never deleted here.
      await rm(target, { force: true });
      if (!p.deleted) {
        await mkdir(dirname(target), { recursive: true });
        await cp(`${snapshot.dir}/files/${p.path}`, target, { verbatimSymlinks: true, force: true });
      }
    }
  } catch (err) {
    throw new InternalError(
      `Could not put back the cut-off turn's uncommitted files after the reset to ${snapshot.base}: ${err instanceof Error ? err.message : String(err)}. ` +
        howToRestore(snapshot.dir, snapshot.base),
      { dir: snapshot.dir, base: snapshot.base },
    );
  }
}

/** Removes the snapshot directory once its slot has moved on; the files are in the working tree or committed by then. */
export async function discardResumeSnapshot(snapshot: ResumeSnapshot): Promise<void> {
  await rm(snapshot.dir, { recursive: true, force: true });
}
