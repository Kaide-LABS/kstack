// Implements PHASE_1_SPEC.md §6.5 -- [DET]
//
// Thin, typed wrappers over the exact git plumbing commands the deterministic verifiers need. No
// function in this module parses porcelain output; all use plumbing or explicitly stable formats
// (`-z`, `--format=%B`), because porcelain output is documented by git as subject to change.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { ContinuityError, InternalError } from "../domain/errors.ts";
import { commitsAreWhole, currentRunCancelled, outsideCancelScope, runProcess } from "../util/exec.ts";
import { mapOrdered } from "../util/ordered-map.ts";
import { OSA_DIR_NAME } from "../util/paths.ts";
import { recordOwnCommit } from "./own-commits.ts";

const GIT_TIMEOUT_MS = 30_000;

/** How many independent read-only git calls of one list run at once (see `mapOrdered`). */
const READS_IN_PARALLEL = 6;

async function git(repoDir: string, args: readonly string[], extra: { readonly env?: Readonly<Record<string, string>> } = {}) {
  return runProcess({ command: "git", args, cwd: repoDir, timeoutMs: GIT_TIMEOUT_MS, ...extra });
}

/** `git --version`'s raw stdout, trimmed, or `null` if git is not found or fails to run. */
export async function gitVersion(repoDir: string): Promise<string | null> {
  const result = await git(repoDir, ["--version"]);
  if (result.exitCode !== 0) {
    return null;
  }
  return result.stdout.trim();
}

/** Resolves `rev` (e.g. `HEAD`, a short SHA, a ref name) to its full object id. Throws on failure. */
export async function revParse(repoDir: string, rev: string): Promise<string> {
  const result = await git(repoDir, ["rev-parse", rev]);
  if (result.exitCode !== 0) {
    throw new InternalError(`git rev-parse ${rev} failed in ${repoDir}: ${result.stderr.trim()}`, {
      repoDir,
      rev,
      exitCode: result.exitCode,
      stderr: result.stderr,
    });
  }
  return result.stdout.trim();
}

/** `git rev-parse --abbrev-ref HEAD`. Returns the literal string `HEAD` in a detached-HEAD state. */
export async function currentBranch(repoDir: string): Promise<string> {
  const result = await git(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (result.exitCode !== 0) {
    throw new InternalError(`git rev-parse --abbrev-ref HEAD failed in ${repoDir}: ${result.stderr.trim()}`, {
      repoDir,
      exitCode: result.exitCode,
      stderr: result.stderr,
    });
  }
  return result.stdout.trim();
}

/**
 * `git merge-base --is-ancestor <ancestor> <descendant>`. Exit `0` -> `true`; exit `1` -> `false`;
 * exit `128` (a malformed/unknown object) -> throws {@link ContinuityError} with
 * `code: "GIT_BAD_OBJECT"` -- a bad object must never be silently read as "not an ancestor".
 */
export async function isAncestor(repoDir: string, ancestor: string, descendant: string): Promise<boolean> {
  const result = await git(repoDir, ["merge-base", "--is-ancestor", ancestor, descendant]);
  if (result.exitCode === 0) {
    return true;
  }
  if (result.exitCode === 1) {
    return false;
  }
  throw new ContinuityError(
    `git merge-base --is-ancestor ${ancestor} ${descendant} returned exit ${String(result.exitCode)} ` +
      `(bad object) in ${repoDir}: ${result.stderr.trim()}`,
    { code: "GIT_BAD_OBJECT", repoDir, ancestor, descendant, exitCode: result.exitCode, stderr: result.stderr },
  );
}

/** The project's folder as git counts it from the top of the repository (`packages/app`), or "" when the project is the whole repository. */
export async function projectPrefix(repoDir: string): Promise<string> {
  if (existsSync(join(repoDir, ".git"))) return "";
  return (await git(repoDir, ["rev-parse", "--show-prefix"])).stdout.replace(/\/?\r?\n?$/, "");
}

/** The top of the repository `repoDir` lies in: only that can be cloned, and {@link uncommittedPaths} counts from it. */
export async function repositoryTop(repoDir: string): Promise<string> {
  const prefix = await projectPrefix(repoDir);
  return prefix === "" ? repoDir : join(repoDir, ...prefix.split("/").map(() => ".."));
}

/** The project's folder in `copy`, a clone or a worktree of the whole repository. */
export async function projectIn(copy: string, repoDir: string): Promise<string> {
  const prefix = await projectPrefix(repoDir);
  return prefix === "" ? copy : join(copy, prefix);
}

/**
 * Turns a name that `git diff` counts from the top of the repository into the name the project uses, counted from `repoDir`: the plan, the hand-over
 * records and the parts' file lists are written that way. A file outside the project starts with `../`.
 */
export async function projectNames(repoDir: string): Promise<(name: string) => string> {
  const prefix = await projectPrefix(repoDir);
  return prefix === "" ? (name) => name : (name) => posix.relative(`/${prefix}`, `/${name}`);
}

/**
 * `git diff --name-only -z <fromOid>..<toOid>`, the names counted from `repoDir` ({@link projectNames}). `-z` is mandatory: paths with spaces or
 * non-ASCII characters break the newline-separated form. Splits on `\0` and drops the trailing
 * empty element.
 */
export async function changedPaths(repoDir: string, fromOid: string, toOid: string): Promise<readonly string[]> {
  return namesBetween(repoDir, fromOid, toOid, []);
}

/**
 * {@link changedPaths} with `--no-renames`: a rename lists both its old and its new path, so a deletion is never hidden behind the rename. Use it
 * wherever every path that changed matters.
 */
export async function changedPathsNoRenames(repoDir: string, fromOid: string, toOid: string): Promise<readonly string[]> {
  return namesBetween(repoDir, fromOid, toOid, ["--no-renames"]);
}

async function namesBetween(repoDir: string, fromOid: string, toOid: string, flags: readonly string[]): Promise<readonly string[]> {
  const args = ["diff", "--name-only", ...flags, "-z", `${fromOid}..${toOid}`];
  const result = await git(repoDir, args);
  if (result.exitCode !== 0) {
    throw new InternalError(
      `git ${args.join(" ")} failed in ${repoDir}: ${result.stderr.trim()}`,
      { repoDir, fromOid, toOid, exitCode: result.exitCode, stderr: result.stderr },
    );
  }
  const parts = result.stdout.split("\0");
  if (parts.length > 0 && parts[parts.length - 1] === "") {
    parts.pop();
  }
  return parts.map(await projectNames(repoDir));
}

/**
 * `git rev-parse <oid>:./<repoRelPath>`. Exit `0` -> the blob OID (trimmed); non-zero -> `null`
 * (the path did not exist at that commit). `./` makes git count the path from `repoDir`; without it git counts from the top of the repository,
 * which is another place when the project is a subfolder.
 */
export async function blobOidAt(repoDir: string, oid: string, repoRelPath: string): Promise<string | null> {
  const result = await git(repoDir, ["rev-parse", `${oid}:./${repoRelPath}`]);
  if (result.exitCode !== 0) {
    return null;
  }
  return result.stdout.trim();
}

/**
 * The content of `repoRelPath` **as it existed at commit `oid`**, or `null` if that path did not
 * exist at that commit -- deliberately mirroring {@link blobOidAt}'s `null`-on-absent convention,
 * because callers use "absent at that commit" as a real signal rather than an error (see
 * `src/dispatch/record.ts`, which drops rather than fails on such an entry).
 *
 * The path is first read with a single `git cat-file blob <oid>:<path>`, which gives the same bytes; the rest of this comment describes the two-step form
 * that decides every case that call does not succeed in. Built as two plumbing calls, not one: {@link blobOidAt} (`git rev-parse <oid>:<path>`) resolves
 * the blob first, which is what supplies the clean absent signal, and `git cat-file blob <blobOid>`
 * then emits that blob's stored bytes verbatim. `git show <oid>:<path>` would have collapsed both
 * steps into one command, but at the cost of the distinct absent signal and of `show`'s
 * user-facing-output remit; `cat-file blob` is the plumbing form whose entire contract is "write
 * this object's raw content, unmodified" -- it applies no smudge/EOL filter and adds no trailing
 * newline of its own, so the bytes hash identically to the file `git checkout` of that commit would
 * produce under a `core.autocrlf`-neutral configuration.
 *
 * Returned as a string rather than a `Buffer` because `src/util/exec.ts` -- the only module allowed
 * to spawn -- decodes child stdout as UTF-8. That is exact for the text artifacts OSA
 * reconciles (source files, Markdown specs, JSON), and is a deliberate, documented narrowing for a
 * genuinely binary blob, whose invalid UTF-8 sequences would decode lossily. Requesting a
 * non-blob object (e.g. a directory path, which resolves to a *tree*) throws {@link InternalError}
 * rather than returning `null`, matching how the on-disk equivalent (`sha256File` on a directory)
 * also raises rather than reporting "missing".
 */
export async function blobContentAt(repoDir: string, oid: string, repoRelPath: string): Promise<string | null> {
  // Fast path: `git cat-file blob <oid>:<path>` resolves and reads in one process start and emits the very bytes the two-step form below does. Whenever it
  // does not succeed (the path is absent, or is not a blob), the two-step form decides between `null` and the error exactly as before.
  const direct = await git(repoDir, ["cat-file", "blob", `${oid}:./${repoRelPath}`]);
  if (direct.exitCode === 0) {
    return direct.stdout;
  }
  const blobOid = await blobOidAt(repoDir, oid, repoRelPath);
  if (blobOid === null) {
    return null;
  }
  const result = await git(repoDir, ["cat-file", "blob", blobOid]);
  if (result.exitCode !== 0) {
    throw new InternalError(
      `git cat-file blob ${blobOid} (for "${repoRelPath}" at ${oid}) failed in ${repoDir}: ${result.stderr.trim()}`,
      { repoDir, oid, repoRelPath, blobOid, exitCode: result.exitCode, stderr: result.stderr },
    );
  }
  return result.stdout;
}

/**
 * `git rev-list --reverse <fromOid>..<toOid>`. Oldest-first list of commit ids; empty output
 * yields an empty array.
 */
export async function commitsBetween(repoDir: string, fromOid: string, toOid: string): Promise<readonly string[]> {
  const result = await git(repoDir, ["rev-list", "--reverse", `${fromOid}..${toOid}`]);
  if (result.exitCode !== 0) {
    throw new InternalError(
      `git rev-list --reverse ${fromOid}..${toOid} failed in ${repoDir}: ${result.stderr.trim()}`,
      { repoDir, fromOid, toOid, exitCode: result.exitCode, stderr: result.stderr },
    );
  }
  const trimmed = result.stdout.trim();
  return trimmed === "" ? [] : trimmed.split("\n");
}

/**
 * The newest commit in HEAD's history whose message contains `text` (a fixed string, not a pattern), or `null` when there is none. Used to find the
 * commit OSA made to close a build phase. A non-zero exit throws {@link InternalError}.
 */
export async function findCommitByMessage(repoDir: string, text: string): Promise<string | null> {
  const result = await git(repoDir, ["log", "--fixed-strings", `--grep=${text}`, "--format=%H", "-n", "1"]);
  if (result.exitCode !== 0) {
    throw new InternalError(`git log --grep failed in ${repoDir}: ${result.stderr.trim()}`, { repoDir, exitCode: result.exitCode, stderr: result.stderr });
  }
  const oid = result.stdout.trim();
  return oid === "" ? null : oid;
}

/**
 * `git diff <fromOid>..<toOid>` -- the full unified diff body (no `--name-only`), unlike
 * {@link changedPaths}, which intentionally returns only names. Exit non-zero -> {@link InternalError},
 * matching this file's existing wrapper convention exactly. Implements PHASE_3_SPEC.md §1.6.
 */
export async function diffText(repoDir: string, fromOid: string, toOid: string): Promise<string> {
  const result = await git(repoDir, ["diff", `${fromOid}..${toOid}`]);
  if (result.exitCode !== 0) {
    throw new InternalError(`git diff ${fromOid}..${toOid} failed in ${repoDir}: ${result.stderr.trim()}`, {
      repoDir,
      fromOid,
      toOid,
      exitCode: result.exitCode,
      stderr: result.stderr,
    });
  }
  return result.stdout;
}

/**
 * Builds the pathspec list every working-tree primitive below passes after `--`: one positive
 * `:(top)` (the whole repository, resolved from its root rather than from the process cwd) followed
 * by two exclusions per caller-supplied path: from the top, and from `repoDir`. They differ when the project is a subfolder of a larger repository, where
 * its `.osa/` lies in that subfolder (a part's worktree has it at the top).
 *
 * `:(top)` is mandatory as the positive element. An `:(exclude)` pathspec only ever *subtracts*
 * from the set some positive pathspec already selected, so an exclude-only list matches nothing at
 * all. [Verified empirically on git 2.x/Windows: with `:/` used as the positive element and
 * `:(exclude):/.osa` as the exclusion, `git ls-files --others` still listed
 * `.osa/runs/x/rec.json` -- `:/` is only valid as *shorthand* magic for a whole pathspec,
 * not as a prefix inside another pathspec's `:(...)` magic, so that form silently excludes nothing.
 * `:(top)` on both sides excludes correctly.]
 */
function treePathspecs(excludeDirs: readonly string[]): readonly string[] {
  return [":(top)", ...excludeDirs.flatMap((d) => [`:(exclude,top)${d}`, `:(exclude)${d}`])];
}

/**
 * `git diff --quiet [--cached] -- <pathspecs>`. Exit `0` -> `false` (no difference); exit `1` ->
 * `true` (a difference exists); anything else -> {@link InternalError}. `--quiet` is a *plumbing-safe*
 * predicate: it produces no output to parse at all and communicates purely through its exit code,
 * which is exactly why this module uses it rather than `git status --porcelain` (see the file
 * header -- porcelain output is documented by git as subject to change; a `--quiet` exit code is not).
 */
async function diffHasChanges(repoDir: string, cached: boolean, excludeDirs: readonly string[]): Promise<boolean> {
  const args = cached
    ? ["diff", "--cached", "--quiet", "--", ...treePathspecs(excludeDirs)]
    : ["diff", "--quiet", "--", ...treePathspecs(excludeDirs)];
  const result = await git(repoDir, args);
  if (result.exitCode === 0) {
    return false;
  }
  if (result.exitCode === 1) {
    return true;
  }
  throw new InternalError(`git ${args.join(" ")} returned exit ${String(result.exitCode)} in ${repoDir}: ${result.stderr.trim()}`, {
    repoDir,
    args,
    exitCode: result.exitCode,
    stderr: result.stderr,
  });
}

/** What {@link workingTreeChanges} found, broken out by the three independent kinds of change. */
export interface WorkingTreeChanges {
  /** A tracked file differs between the working tree and the index (`git diff --quiet`). */
  readonly trackedModified: boolean;
  /** The index differs from `HEAD` -- work the agent staged but never committed (`git diff --cached --quiet`). */
  readonly staged: boolean;
  /** Repo-relative POSIX paths of new, non-ignored files git does not track yet. */
  readonly untracked: readonly string[];
  /** `true` iff any of the three above is non-empty -- the single predicate callers act on. */
  readonly hasAny: boolean;
}

/**
 * [DET] Whether `repoDir`'s working tree carries anything not yet in `HEAD`, checked across all
 * three independent kinds of change -- unstaged edits to tracked files, a staged-but-uncommitted
 * index, and brand-new untracked files. All three are required: an agent's newly created file is
 * untracked until something runs `git add`, so a tracked-only check would report a genuinely
 * productive turn as having changed nothing.
 *
 * Every probe is plumbing or an exit-code-only predicate, never `git status --porcelain`:
 * `git diff --quiet` and `git diff --cached --quiet` communicate solely through exit status (`0` =
 * no difference, `1` = difference), and `git ls-files --others --exclude-standard -z` is plumbing
 * whose `-z` NUL-separated output is an explicitly stable format. `--exclude-standard` is what makes
 * the untracked probe honour `.gitignore`/`.git/info/exclude`, so a repo's own ignored build output
 * never counts as "the agent left work behind".
 *
 * `excludeDirs` holds directories to leave out of all three probes, at the top of the repository and in `repoDir`.
 */
export async function workingTreeChanges(
  repoDir: string,
  excludeDirs: readonly string[] = [],
): Promise<WorkingTreeChanges> {
  const [trackedModified, staged] = await Promise.all([
    diffHasChanges(repoDir, false, excludeDirs),
    diffHasChanges(repoDir, true, excludeDirs),
  ]);

  const listed = await git(repoDir, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...treePathspecs(excludeDirs)]);
  if (listed.exitCode !== 0) {
    throw new InternalError(`git ls-files --others --exclude-standard -z failed in ${repoDir}: ${listed.stderr.trim()}`, {
      repoDir,
      exitCode: listed.exitCode,
      stderr: listed.stderr,
    });
  }
  const parts = listed.stdout.split("\0");
  if (parts.length > 0 && parts[parts.length - 1] === "") {
    parts.pop();
  }

  return {
    trackedModified,
    staged,
    untracked: parts,
    hasAny: trackedModified || staged || parts.length > 0,
  };
}

/**
 * Keeps `git add -A` from even opening the files under `.osa/`. They are rewritten and renamed while OSA runs (the live turn record is written in the
 * background), and an `add` that reads one mid-write fails as a whole ("short read while indexing", "unable to stat"). Unstaging them afterwards is
 * too late for that. The `[a]` is on purpose: a plain `:(exclude,top).osa` names the directory, which makes `git add` exit 1 when the repository
 * ignores it; a wildcard names nothing. One for the top of the repository and one for the folder git runs in, see {@link treePathspecs}.
 */
const SKIP_OSA_PATHSPECS: readonly string[] = [":(exclude,top,glob).os[a]/**", ":(exclude,glob).os[a]/**"];

/** The directories to unstage, at the top of the repository and in the folder git runs in (see {@link treePathspecs}). */
const unstagePathspecs = (dirs: readonly string[]): readonly string[] => dirs.flatMap((d) => [`:(top)${d}`, `:(literal)${d}`]);

/**
 * [DET] `git add -A` (skipping `.osa/`, then undoing `excludeDirs` and always `.osa/` again with `git reset`) followed by
 * `git commit -m <message>`, returning the new commit's full object id. `-A` is what makes this
 * total over all three change kinds {@link workingTreeChanges} detects -- modifications, additions
 * *and* deletions -- so the resulting commit is exactly "the working tree as the turn left it".
 *
 * The `excludeDirs` are unstaged by a second `git reset -- <dir>` pass rather than named as `:(exclude)` pathspecs on the `git add` itself, and
 * that is a bug fix, not a stylistic choice. `git add -A -- ':(top)' ':(exclude,top).osa'` **exits 1** whenever the excluded directory
 * also happens to be listed in the repo's own `.gitignore`: naming a path in *any* pathspec, even a
 * negative one, trips `git add`'s "the following paths are ignored by one of your .gitignore files"
 * check. [Observed directly against a real repo: staging was still entirely correct in every case
 * -- the excluded directory was never added -- but the non-zero exit made this wrapper throw, which
 * killed a real end-to-end run whose target repo sensibly gitignored `.osa/`. Neither
 * `-c advice.addIgnoredFile=false` nor `--ignore-errors` changes the exit code; both only suppress
 * the text.] `.osa/` alone is also skipped by the `add`, through {@link SKIP_OSA_PATHSPECS}, which does not trip that check.
 *
 * `git reset -q -- <dir>` has exactly the right semantics for undoing the over-broad `add` in both
 * possible states, and was verified against both: when the directory is absent from `HEAD` its
 * entries are dropped from the index entirely (back to untracked), and when it *is* tracked in
 * `HEAD` its entries are restored to their `HEAD` state (so no spurious deletion is staged). It is
 * always runs with `.osa/` among its pathspecs, so it can never degenerate into a bare `git reset --`
 * that would reset the whole index.
 *
 * `message` is passed as a single `-m` argv element, never through a shell and never through a
 * file: `runProcess` spawns with `shell: false`, so no character in the message is interpretable.
 * Callers are responsible for the message's *content* being neutral (PRD §7 I4); this wrapper
 * neither composes nor inspects it.
 *
 * Throws {@link InternalError} if any step fails -- including the "nothing to commit" case, which
 * `git commit` reports as exit `1`. Callers must therefore establish that there is something to
 * commit (via {@link workingTreeChanges}) before calling this.
 */
export async function stageAllAndCommit(
  repoDir: string,
  message: string,
  excludeDirs: readonly string[] = [],
): Promise<string> {
  return wholeWhenAsked(() => addAllAndCommit(repoDir, message, excludeDirs));
}

/** Runs a commit of KStack's own so that it is finished once begun, when the surrounding run asked for that (`runWithWholeCommits`). */
function wholeWhenAsked<T>(commit: () => Promise<T>): Promise<T> {
  return commitsAreWhole() && !currentRunCancelled() ? outsideCancelScope(commit) : commit();
}

async function addAllAndCommit(repoDir: string, message: string, excludeDirs: readonly string[]): Promise<string> {
  const added = await git(repoDir, ["add", "-A", "--", ":(top)", ...SKIP_OSA_PATHSPECS]);
  if (added.exitCode !== 0) {
    throw new InternalError(`git add -A failed in ${repoDir}: ${added.stderr.trim()}`, {
      repoDir,
      exitCode: added.exitCode,
      stderr: added.stderr,
    });
  }

  const excluded = [...new Set([OSA_DIR_NAME, ...excludeDirs])];
  const reset = await git(repoDir, ["reset", "--quiet", "--", ...unstagePathspecs(excluded)]);
  if (reset.exitCode !== 0) {
    throw new InternalError(`git reset of excluded paths failed in ${repoDir}: ${reset.stderr.trim()}`, {
      repoDir,
      excludeDirs: excluded,
      exitCode: reset.exitCode,
      stderr: reset.stderr,
    });
  }

  const committed = await git(repoDir, ["commit", "--quiet", "-m", message]);
  if (committed.exitCode !== 0) {
    throw new InternalError(`git commit failed in ${repoDir}: ${committed.stderr.trim() || committed.stdout.trim()}`, {
      repoDir,
      exitCode: committed.exitCode,
      stderr: committed.stderr,
      stdout: committed.stdout,
    });
  }

  return revParse(repoDir, "HEAD");
}

/**
 * [DET] Records an EMPTY commit (`git commit --allow-empty`) and returns the new HEAD. Used only as an explicit "audit pass" marker for a turn that
 * found nothing left to change (see `runTurn`); it never stages or alters any file. Throws {@link InternalError} if git refuses.
 */
export async function commitEmpty(repoDir: string, message: string): Promise<string> {
  const committed = await wholeWhenAsked(() => git(repoDir, ["commit", "--quiet", "--allow-empty", "-m", message]));
  if (committed.exitCode !== 0) {
    throw new InternalError(`git commit --allow-empty failed in ${repoDir}: ${committed.stderr.trim() || committed.stdout.trim()}`, {
      repoDir,
      exitCode: committed.exitCode,
      stderr: committed.stderr,
      stdout: committed.stdout,
    });
  }
  return revParse(repoDir, "HEAD");
}

/**
 * [DET] `git reset --hard <rev>` -- moves the current branch ref to `rev` and forces **both** the
 * index and the working tree to match it, the standard destructive form. Any commit on this branch
 * beyond `rev`, and any uncommitted edit to a tracked file, is discarded outright.
 *
 * The single caller is `runTurnLoop`'s continuity-retry path (`src/dispatch/run-loop.ts`), which
 * rewinds the repository to the last known-good turn's `head_after` before dispatching a retry --
 * see that call site for the full rationale. Destroying work is the *point* there, not a tolerated
 * side effect: a non-`CONTINUED` verdict is a deterministic judgement that the attempt's work is
 * invalid.
 *
 * Untracked files are deliberately left alone (`--hard` resets tracked content only; it is not
 * `git clean`). That is the behaviour this module wants: OSA's own `.osa/` run
 * bookkeeping -- including the failed attempt's draft `HandoffRecord`, which
 * `captureTurnLeftovers()` deliberately never commits -- must survive the rewind so the run's audit
 * trail stays complete.
 *
 * A non-zero exit throws {@link InternalError}, exactly as {@link revParse} does. Every realistic
 * cause (a bad object, an unwritable index, a locked file) is a genuinely unexpected operator- or
 * environment-level condition, not a modelled outcome this wrapper should report by returning.
 */
export async function resetHard(repoDir: string, rev: string): Promise<void> {
  const result = await git(repoDir, ["reset", "--hard", "--quiet", rev]);
  if (result.exitCode !== 0) {
    throw new InternalError(`git reset --hard ${rev} failed in ${repoDir}: ${result.stderr.trim()}`, {
      repoDir,
      rev,
      exitCode: result.exitCode,
      stderr: result.stderr,
    });
  }
}

/**
 * `git reset --soft <rev>`: move `HEAD` back to `rev` but keep every change from the commits it
 * steps over staged in the index and the working tree. Used when a turn ended without its
 * hand-over record: the work is not judged invalid (unlike {@link resetHard}'s caller), so it is
 * kept, while the retry is made to start from the commit the slot began at -- its own commit then
 * covers all of that work, and its `head_before` is the baseline the continuity checks expect.
 *
 * A non-zero exit throws {@link InternalError}, as {@link resetHard} does.
 */
export async function resetSoft(repoDir: string, rev: string): Promise<void> {
  const result = await git(repoDir, ["reset", "--soft", "--quiet", rev]);
  if (result.exitCode !== 0) {
    throw new InternalError(`git reset --soft ${rev} failed in ${repoDir}: ${result.stderr.trim()}`, {
      repoDir,
      rev,
      exitCode: result.exitCode,
      stderr: result.stderr,
    });
  }
}

/** One path that differs between HEAD and the working tree, as {@link uncommittedPaths} reports it. */
export interface UncommittedPath {
  /** Repo-root-relative POSIX path. */
  readonly path: string;
  /** True when the path is in HEAD but no longer in the working tree. */
  readonly deleted: boolean;
  /**
   * True for a nested git repository or a submodule (mode 160000), before or after the change: a directory with its own history, not a file.
   * `git reset --hard` (no `--recurse-submodules`) never rewrites or removes the files inside one; a deleted submodule comes back empty.
   */
  readonly gitlink: boolean;
}

const GITLINK_MODE = "160000";

function inheritedEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/**
 * [DET] Every path outside `excludeDirs` whose working-tree state differs from HEAD -- edited or staged tracked files, deleted tracked
 * files, new non-ignored files -- without moving HEAD, touching the real index or changing any file. Empty when nothing is uncommitted.
 *
 * Computed in a temporary copy of the index (`GIT_INDEX_FILE`), with the same `git add -A` then `git reset -- <dir>` sequence as
 * {@link stageAllAndCommit} (so ignored files and `excludeDirs` are never listed), then `git diff-index --cached --name-status -z HEAD`.
 */
export async function uncommittedPaths(repoDir: string, excludeDirs: readonly string[] = []): Promise<readonly UncommittedPath[]> {
  if (!(await workingTreeChanges(repoDir, excludeDirs)).hasAny) {
    return [];
  }
  const base = await revParse(repoDir, "HEAD");
  const scratch = await mkdtemp(join(tmpdir(), "osa-snapshot-"));
  const indexFile = join(scratch, "index");
  const env = { ...inheritedEnv(), GIT_INDEX_FILE: indexFile };
  try {
    const step = async (args: readonly string[]) => {
      const result = await git(repoDir, args, { env });
      if (result.exitCode !== 0) {
        throw new InternalError(`git ${args.join(" ")} (working-tree snapshot) failed in ${repoDir}: ${result.stderr.trim()}`, {
          repoDir,
          args,
          exitCode: result.exitCode,
          stderr: result.stderr,
        });
      }
      return result.stdout;
    };
    // A copy of the real index keeps git's stat cache, so unchanged files are not re-hashed; without one, start from HEAD.
    try {
      await copyFile(await gitPathOf(repoDir, "index"), indexFile);
    } catch {
      await step(["read-tree", base]);
    }
    await step(["add", "-A", "--", ":(top)", ...(excludeDirs.includes(OSA_DIR_NAME) ? SKIP_OSA_PATHSPECS : [])]);
    if (excludeDirs.length > 0) {
      await step(["reset", "--quiet", "--", ...unstagePathspecs(excludeDirs)]);
    }
    // `--raw -z`: ":<old mode> <new mode> <old oid> <new oid> <status>\0<path>\0" per path.
    const fields = (await step(["diff-index", "--cached", "--raw", "--no-renames", "-z", base])).split("\0");
    const out: UncommittedPath[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const [oldMode = "", newMode = "", , , status = ""] = (fields[i] as string).replace(/^:/, "").split(" ");
      const path = fields[i + 1] as string;
      if (status === "" || path === "") continue;
      out.push({ path, deleted: status === "D", gitlink: oldMode === GITLINK_MODE || newMode === GITLINK_MODE });
    }
    return out;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * `git show -s --format=%B <oid>`, called once per OID (never batched with a separator, which
 * could appear inside a message body), a few at a time. Returns each commit's full raw message body,
 * in the same order as `oids`.
 */
export async function commitMessages(repoDir: string, oids: readonly string[]): Promise<readonly string[]> {
  return mapOrdered(oids, READS_IN_PARALLEL, async (oid) => {
    const result = await git(repoDir, ["show", "-s", "--format=%B", oid]);
    if (result.exitCode !== 0) {
      throw new InternalError(`git show -s --format=%B ${oid} failed in ${repoDir}: ${result.stderr.trim()}`, {
        repoDir,
        oid,
        exitCode: result.exitCode,
        stderr: result.stderr,
      });
    }
    return result.stdout;
  });
}

/** One commit as a person reads it: the abbreviated id and the first line of the message. */
export interface CommitSummary {
  readonly id: string;
  readonly subject: string;
}

/**
 * The abbreviated id (`%h`) and subject (`%s`) of each of `oids`, in the same order, one `git show` per commit. Read-only. A failure throws
 * {@link InternalError}.
 */
export async function commitSummaries(repoDir: string, oids: readonly string[]): Promise<readonly CommitSummary[]> {
  return mapOrdered(oids, READS_IN_PARALLEL, async (oid): Promise<CommitSummary> => {
    const result = await git(repoDir, ["show", "-s", "--format=%h%x00%s", oid]);
    if (result.exitCode !== 0) {
      throw new InternalError(`git show -s ${oid} failed in ${repoDir}: ${result.stderr.trim()}`, { repoDir, oid, exitCode: result.exitCode, stderr: result.stderr });
    }
    const [id = oid.slice(0, 7), subject = ""] = result.stdout.replace(/\r?\n$/, "").split("\0");
    return { id, subject };
  });
}

/** True for `.osa` and anything under it: OSA's own local files, which no OSA commit step may ever stage. */
export function isOsaPath(path: string): boolean {
  const p = path.replace(/\\/g, "/").replace(/^\.\//, "");
  return p === OSA_DIR_NAME || p.startsWith(`${OSA_DIR_NAME}/`);
}

/** Unstages `paths` only (`git reset -q -- <paths>`); the rest of the index is left as it is. */
export async function unstagePaths(repoDir: string, paths: readonly string[]): Promise<void> {
  const reset = await git(repoDir, ["reset", "-q", "--", ...paths]);
  if (reset.exitCode !== 0) {
    throw new InternalError(`git reset failed in ${repoDir}: ${reset.stderr.trim()}`, { repoDir, paths, stderr: reset.stderr });
  }
}

/**
 * Stages exactly `paths` (new or modified) and commits exactly them, leaving every other staged or
 * unstaged change alone -- unlike {@link stageAllAndCommit}, which sweeps the whole tree. Returns the
 * resulting HEAD; when `paths` introduce no change relative to HEAD, nothing is committed and the
 * current HEAD is returned. Used by OSA to commit its own artifacts (locked PRD, research, spec) so the
 * dispatch layer can attest them as read at `head_before`. A commit it makes is also recorded in `.osa/own-commits.jsonl` (`./own-commits.ts`), which is how
 * a later resume tells OSA's own bookkeeping commits from anyone else's.
 */
export async function commitPaths(repoDir: string, message: string, paths: readonly string[]): Promise<string> {
  const osaPath = paths.find(isOsaPath);
  if (osaPath !== undefined) {
    throw new InternalError(`refusing to commit "${osaPath}": files under ${OSA_DIR_NAME}/ are Harnessify's own and are never committed`, { repoDir, path: osaPath });
  }
  return wholeWhenAsked(() => addAndCommit(repoDir, message, paths));
}

async function addAndCommit(repoDir: string, message: string, paths: readonly string[]): Promise<string> {
  const added = await git(repoDir, ["add", "--", ...paths]);
  if (added.exitCode !== 0) {
    throw new InternalError(`git add failed in ${repoDir}: ${added.stderr.trim()}`, { repoDir, paths, stderr: added.stderr });
  }
  const unchanged = await git(repoDir, ["diff", "--cached", "--quiet", "--", ...paths]);
  if (unchanged.exitCode === 0) {
    return revParse(repoDir, "HEAD");
  }
  const committed = await git(repoDir, ["commit", "--quiet", "-m", message, "--", ...paths]);
  if (committed.exitCode !== 0) {
    throw new InternalError(`git commit failed in ${repoDir}: ${committed.stderr.trim() || committed.stdout.trim()}`, {
      repoDir,
      paths,
      stderr: committed.stderr,
      stdout: committed.stdout,
    });
  }
  const head = await revParse(repoDir, "HEAD");
  await recordOwnCommit(repoDir, head);
  return head;
}

/** A read-only git call: `--no-optional-locks` keeps even `git status`-style index refreshes from writing to the repository. */
async function gitReadOnly(repoDir: string, args: readonly string[]) {
  return git(repoDir, ["--no-optional-locks", ...args]);
}

/** Absolute paths of git's in-progress sentinels, resolved with `git rev-parse --git-path <name>` (works in linked worktrees). */
export async function gitPathOf(repoDir: string, name: string): Promise<string> {
  const result = await gitReadOnly(repoDir, ["rev-parse", "--git-path", name]);
  if (result.exitCode !== 0) {
    throw new InternalError(`git rev-parse --git-path ${name} failed in ${repoDir}: ${result.stderr.trim()}`, { repoDir, name, exitCode: result.exitCode, stderr: result.stderr });
  }
  // The path is printed relative to the working directory git ran in (repoDir) unless it is already absolute.
  return resolve(repoDir, result.stdout.trim());
}

/** {@link gitPathOf} for several names in ONE git call (`rev-parse` accepts repeated `--git-path`), in the order of `names`. */
export async function gitPathsOf(repoDir: string, names: readonly string[]): Promise<readonly string[]> {
  const result = await gitReadOnly(repoDir, ["rev-parse", ...names.flatMap((name) => ["--git-path", name])]);
  const lines = result.stdout.split(/\r?\n/).filter((line) => line !== "");
  if (result.exitCode !== 0 || lines.length !== names.length) {
    throw new InternalError(`git rev-parse --git-path ${names.join(" --git-path ")} failed in ${repoDir}: ${result.stderr.trim()}`, { repoDir, names, exitCode: result.exitCode, stderr: result.stderr });
  }
  return lines.map((line) => resolve(repoDir, line.trim()));
}

/** True when `git ls-files -u -z` lists any unmerged index entry. */
export async function hasUnmergedEntries(repoDir: string): Promise<boolean> {
  const result = await gitReadOnly(repoDir, ["ls-files", "-u", "-z"]);
  if (result.exitCode !== 0) {
    throw new InternalError(`git ls-files -u failed in ${repoDir}: ${result.stderr.trim()}`, { repoDir, exitCode: result.exitCode, stderr: result.stderr });
  }
  return result.stdout.length > 0;
}

/** True when `git rev-parse --is-inside-work-tree` prints "true" (false for a bare repo, a missing directory, or no repository). Never throws. */
export async function isInsideWorkTree(repoDir: string): Promise<boolean> {
  try {
    if (!(await stat(repoDir)).isDirectory()) return false;
    const result = await gitReadOnly(repoDir, ["rev-parse", "--is-inside-work-tree"]);
    return result.exitCode === 0 && result.stdout.trim() === "true";
  } catch {
    return false;
  }
}

/** Where HEAD points: a branch with at least one commit, a branch with none yet (unborn), or a commit directly (detached). */
export async function headState(repoDir: string): Promise<"branch" | "unborn" | "detached"> {
  const symbolic = await gitReadOnly(repoDir, ["symbolic-ref", "-q", "HEAD"]);
  if (symbolic.exitCode !== 0) return "detached";
  const verified = await gitReadOnly(repoDir, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
  return verified.exitCode === 0 ? "branch" : "unborn";
}

/**
 * A sha256 over the uncommitted state outside `excludeDirs`: `git diff --no-ext-diff --binary HEAD -- :(top) :(exclude,top)<dir>...`
 * stdout, then each untracked non-ignored path (sorted) with its size and mtimeMs. Equal fingerprints = nothing changed in between.
 */
export async function workingTreeFingerprint(repoDir: string, excludeDirs: readonly string[] = []): Promise<string> {
  const diff = await gitReadOnly(repoDir, ["diff", "--no-ext-diff", "--binary", "HEAD", "--", ...treePathspecs(excludeDirs)]);
  if (diff.exitCode !== 0) {
    throw new InternalError(`git diff HEAD failed in ${repoDir}: ${diff.stderr.trim()}`, { repoDir, exitCode: diff.exitCode, stderr: diff.stderr });
  }
  const listed = await gitReadOnly(repoDir, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...treePathspecs(excludeDirs)]);
  if (listed.exitCode !== 0) {
    throw new InternalError(`git ls-files --others failed in ${repoDir}: ${listed.stderr.trim()}`, { repoDir, exitCode: listed.exitCode, stderr: listed.stderr });
  }
  const hash = createHash("sha256");
  hash.update(diff.stdout);
  hash.update("\0untracked\0");
  const paths = listed.stdout.split("\0").filter((p) => p !== "").sort();
  for (const p of paths) {
    let size = -1;
    let mtimeMs = -1;
    try {
      const s = await stat(resolve(repoDir, p));
      size = s.size;
      mtimeMs = s.mtimeMs;
    } catch {
      // Removed between the listing and the stat: recorded as such.
    }
    hash.update(`${p}\0${String(size)}\0${String(mtimeMs)}\0`);
  }
  return hash.digest("hex");
}
